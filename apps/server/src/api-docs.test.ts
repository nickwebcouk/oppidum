import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-api-docs-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');

const app = Fastify({ logger: false, trustProxy: '127.0.0.1' });
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code, ...(err.extra || {}) });
  if (err instanceof ZodError) return reply.code(422).send({ error: 'Some fields need attention.', code: 'VALIDATION_FAILED' });
  return reply.code(500).send({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' });
});
await app.register(cookie);
await registerRoutes(app);
registerSecurityHeaders(app);
await app.ready();

test.after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let cookies: Record<string, string> = {};
function absorb(res: any) {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const c of arr) {
    const kv = String(c).split(';')[0]!;
    const i = kv.indexOf('=');
    if (i > 0) cookies[kv.slice(0, i)] = kv.slice(i + 1);
  }
}
async function admin(method: string, url: string, payload?: any) {
  const res = await app.inject({
    method: method as any,
    url,
    payload,
    headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': cookies.oppidum_csrf || '' },
  });
  absorb(res);
  return res;
}

test('Swagger API docs are opt-in, require an active API key, and disappear when the last key is revoked', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/setup',
    payload: {
      householdName: 'Docs Test',
      timezone: 'Europe/London',
      adminName: 'Admin',
      adminEmail: 'admin@example.com',
      password: 'adminpassword123',
    },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'admin@example.com', password: 'adminpassword123', deviceName: 'Admin phone' },
  });
  assert.equal(login.statusCode, 200, login.body);
  const deviceToken = login.json().token as string;

  // Off by default; docs routes are plain 404s.
  const before = await admin('GET', '/api/admin/api-docs');
  assert.equal(before.statusCode, 200, before.body);
  assert.equal(before.json().enabled, false);
  assert.equal(before.json().active_api_keys, 0);
  assert.equal(before.json().url, 'https://oppidum.test/api/docs/');
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs/' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs/json' })).statusCode, 404);

  // Can't switch on without an API key.
  const refused = await admin('PUT', '/api/admin/api-docs', { enabled: true });
  assert.equal(refused.statusCode, 409, refused.body);
  assert.equal(refused.json().code, 'API_KEY_REQUIRED');

  // Creating a key makes the switch available, but docs stay off until enabled.
  const createdKey = await app.inject({
    method: 'POST',
    url: '/api/me/api-keys',
    headers: { 'x-device-token': deviceToken },
    payload: { name: 'Docs reader', scope: 'admin' },
  });
  assert.equal(createdKey.statusCode, 200, createdKey.body);
  const keyId = createdKey.json().api_key.id as string;
  const keyToken = createdKey.json().token as string;
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs/' })).statusCode, 404);

  // Enable via an admin API key (not just the console cookie).
  const enabled = await app.inject({
    method: 'PUT',
    url: '/api/admin/api-docs',
    headers: { authorization: `Bearer ${keyToken}` },
    payload: { enabled: true },
  });
  assert.equal(enabled.statusCode, 200, enabled.body);
  assert.equal(enabled.json().enabled, true);
  assert.equal(enabled.json().active_api_keys, 1);

  // Docs index, alias redirect, OpenAPI doc and UI asset are served while enabled.
  const html = await app.inject({ method: 'GET', url: '/api/docs/' });
  assert.equal(html.statusCode, 200, html.body);
  assert.match(String(html.headers['content-type']), /text\/html/);
  assert.match(html.body, /Oppidum API docs/);
  assert.match(html.headers['content-security-policy'] || '', /default-src 'self'/);

  const alias = await app.inject({ method: 'GET', url: '/api/docs' });
  assert.ok([200, 301, 302, 307, 308].includes(alias.statusCode), String(alias.statusCode));
  if (alias.statusCode === 200) assert.match(alias.body, /Oppidum API docs/);

  const spec = await app.inject({ method: 'GET', url: '/api/docs/json' });
  assert.equal(spec.statusCode, 200, spec.body);
  const doc = spec.json();
  assert.equal(doc.openapi, '3.0.3');
  assert.equal(doc.info.title, 'Oppidum API');
  assert.ok(doc.paths['/api/sync/pull']);
  assert.ok(doc.paths['/api/sync/push']);
  assert.ok(doc.paths['/api/admin/api-docs']);
  assert.ok(doc.components.securitySchemes.bearerAuth);
  assert.ok(doc.components.securitySchemes.deviceAuth);
  assert.ok(!doc.paths['/api/setup']);
  assert.ok(!doc.paths['/api/join/preview']);
  assert.ok(doc.paths['/api/members']);
  assert.ok(doc.paths['/api/me/weatherlocation']);
  assert.ok(!doc.paths['/api/me/weather-location']);

  const asset = await app.inject({ method: 'GET', url: '/api/docs/static/swagger-ui.css' });
  assert.equal(asset.statusCode, 200, asset.body.slice(0, 200));
  assert.match(String(asset.headers['content-type']), /text\/css/);

  const deviceTokenScript = await app.inject({ method: 'GET', url: '/api/docs/static/theme/device-token.js' });
  assert.equal(deviceTokenScript.statusCode, 200, deviceTokenScript.body.slice(0, 200));
  assert.match(String(deviceTokenScript.body), /oppidum_device_token/);
  assert.match(String(deviceTokenScript.body), /x-device-token/);

  // The OpenAPI document is usable by API devs, and the key still works on data endpoints.
  const pull = await app.inject({ method: 'GET', url: '/api/sync/pull?since=0', headers: { authorization: `Bearer ${keyToken}` } });
  assert.equal(pull.statusCode, 200, pull.body);
  assert.ok(Array.isArray(pull.json().entities.members));

  // A member/user-scoped key cannot toggle the docs.
  const userKeyRes = await app.inject({
    method: 'POST',
    url: '/api/me/api-keys',
    headers: { 'x-device-token': deviceToken },
    payload: { name: 'User key', scope: 'user' },
  });
  assert.equal(userKeyRes.statusCode, 200, userKeyRes.body);
  const userKey = userKeyRes.json().token as string;
  const userCannotToggle = await app.inject({
    method: 'PUT',
    url: '/api/admin/api-docs',
    headers: { authorization: `Bearer ${userKey}` },
    payload: { enabled: false },
  });
  assert.equal(userCannotToggle.statusCode, 403, userCannotToggle.body);

  // Revoke both keys; docs turn off automatically and can't be re-enabled.
  const revokedUserKey = await app.inject({
    method: 'DELETE',
    url: `/api/me/api-keys/${userKeyRes.json().api_key.id}`,
    headers: { 'x-device-token': deviceToken },
  });
  assert.equal(revokedUserKey.statusCode, 200, revokedUserKey.body);
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs/' })).statusCode, 200, 'docs stay on while one active key remains');
  const revokedLastKey = await app.inject({
    method: 'DELETE',
    url: `/api/me/api-keys/${keyId}`,
    headers: { 'x-device-token': deviceToken },
  });
  assert.equal(revokedLastKey.statusCode, 200, revokedLastKey.body);

  assert.equal((await app.inject({ method: 'GET', url: '/api/docs/' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs/json' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs' })).statusCode, 404);
  const afterRevoke = await admin('GET', '/api/admin/api-docs');
  assert.equal(afterRevoke.json().enabled, false);
  assert.equal(afterRevoke.json().active_api_keys, 0);
  const reEnable = await admin('PUT', '/api/admin/api-docs', { enabled: true });
  assert.equal(reEnable.statusCode, 409, reEnable.body);

  // A newly created key does not silently revive the old switch state.
  const freshKey = await app.inject({
    method: 'POST',
    url: '/api/me/api-keys',
    headers: { 'x-device-token': deviceToken },
    payload: { name: 'Fresh key', scope: 'user' },
  });
  assert.equal(freshKey.statusCode, 200, freshKey.body);
  assert.equal((await app.inject({ method: 'GET', url: '/api/docs/' })).statusCode, 404);
});
