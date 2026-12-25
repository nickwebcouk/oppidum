import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

// Point the server at an isolated temporary data directory BEFORE importing modules
// that read config/db at import time.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-api-test-'));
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
const { MAX_UPLOAD_BYTES } = await import('./config.ts');
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES + 1024 }, (_req, body, done) => {
  done(null, body);
});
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
function cookieHeader() {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}
async function admin(method: string, url: string, payload?: any) {
  const res = await app.inject({
    method: method as any,
    url,
    payload,
    headers: { cookie: cookieHeader(), 'x-csrf-token': cookies.oppidum_csrf || '' },
  });
  absorb(res);
  return res;
}
async function device(method: string, url: string, token: string, payload?: any, headers: Record<string, string> = {}) {
  return app.inject({ method: method as any, url, payload, headers: { 'x-device-token': token, ...headers } });
}
async function syncPush(token: string, ops: any[]) {
  const res = await device('POST', '/api/sync/push', token, { ops });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

test('API security regressions', async () => {
  // Security headers
  const ver = await app.inject({ method: 'GET', url: '/api/version' });
  assert.equal(ver.headers['x-content-type-options'], 'nosniff');
  assert.equal(ver.headers['x-frame-options'], 'DENY');
  assert.equal(ver.headers['referrer-policy'], 'no-referrer');
  assert.match(String(ver.headers['strict-transport-security']), /max-age=31536000/);
  assert.match(String(ver.headers['content-security-policy']), /frame-ancestors 'none'/);

  // Setup + admin session
  const setup = await app.inject({
    method: 'POST',
    url: '/setup',
    payload: { householdName: 'Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);
  assert.ok(cookies.oppidum_session && cookies.oppidum_csrf);
  assert.equal(setup.json().member.email, undefined, 'setup response must not expose email');

  const invite = await admin('POST', '/api/admin/invites', { label: 'Bob', max_uses: 1, expires_in_days: 7 });
  assert.equal(invite.statusCode, 200, invite.body);
  const code = invite.json().invite.code;

  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { code, name: 'Bob', email: 'bob@example.com', password: 'bobpassword123', deviceName: 'Bob device' },
  });
  assert.equal(reg.statusCode, 200, reg.body);
  const bobToken = reg.json().token as string;
  const bobId = reg.json().member.id as string;

  const adminLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password: 'adminpassword123' } });
  assert.equal(adminLogin.statusCode, 200, adminLogin.body);
  const adminToken = adminLogin.json().token as string;

  // API scoping: bootstrap requires auth, setup/join-preview are gone, /me is self-only and /members is separate
  assert.equal((await app.inject({ method: 'GET', url: '/api/bootstrap' })).statusCode, 401);
  const bootDevice = await device('GET', '/api/bootstrap', bobToken);
  assert.equal(bootDevice.statusCode, 200, bootDevice.body);
  assert.equal(bootDevice.json().household.name, 'Test');
  assert.equal((await admin('GET', '/api/bootstrap')).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: '/api/setup', payload: {} })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/join/preview?code=ABCD-EFGH' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/demo/config' })).statusCode, 404);

  const meRes = await device('GET', '/api/me', bobToken);
  assert.equal(meRes.statusCode, 200);
  const me = meRes.json();
  assert.ok(!('members' in me), '/api/me must not include other members');
  assert.ok(!('feed_urls' in me), '/api/me should not include unused feed_urls');
  assert.equal(me.member.id, bobId);
  assert.equal((await app.inject({ method: 'GET', url: '/api/members' })).statusCode, 401);
  const membersRes = await device('GET', '/api/members', bobToken);
  assert.equal(membersRes.statusCode, 200, membersRes.body);
  const members = membersRes.json().members;
  assert.ok(members.length >= 2);
  for (const m of members) {
    for (const k of ['email', 'password_hash', 'totp_secret_enc', 'totp_enabled', 'latitude', 'longitude', 'location_name']) {
      assert.ok(!(k in m), `members list leaked ${k}`);
    }
  }
  assert.equal((await device('DELETE', '/api/me/location', bobToken)).statusCode, 404);
  assert.equal((await device('DELETE', '/api/me/weatherlocation', bobToken)).statusCode, 200);
  for (const k of ['email', 'password_hash', 'totp_secret_enc', 'totp_enabled']) assert.ok(!(k in me.member), `own member leaked ${k}`);
  assert.ok(!('totp_secret_enc' in reg.json().member));

  // Colour theme self-service preference persists on the member
  const themeSet = await device('PUT', '/api/me/colour-theme', adminToken, { colour_theme: 'berry' });
  assert.equal(themeSet.statusCode, 200, themeSet.body);
  assert.equal(themeSet.json().member.colour_theme, 'berry');
  const themeMe = await device('GET', '/api/me', adminToken);
  assert.equal(themeMe.json().member.colour_theme, 'berry');
  const themeBad = await device('PUT', '/api/me/colour-theme', adminToken, { colour_theme: 'neon' });
  assert.equal(themeBad.statusCode, 422);

  // H1: sync create-existing IDOR rejected
  const privId = 'privtask0000000000000000a';
  await syncPush(adminToken, [
    { op_id: 'op1', entity: 'task', action: 'create', entity_id: privId, data: { title: 'Admin secret task', notes: 'private', visibility: 'selected', visible_member_ids: [] } },
  ]);
  const probe = await syncPush(bobToken, [{ op_id: 'op2', entity: 'task', action: 'create', entity_id: privId, data: { title: 'probe' } }]);
  assert.equal(probe.results[0].ok, false);
  assert.equal(probe.results[0].code, 'ID_IN_USE');
  assert.equal(probe.results[0].entity, undefined);
  assert.ok(!JSON.stringify(probe).includes('Admin secret task'));

  // C2/H5: attachments are downloads with header auth only; query token rejected
  const sharedId = 'attachtask0000000000000a';
  await syncPush(adminToken, [{ op_id: 'op3', entity: 'task', action: 'create', entity_id: sharedId, data: { title: 'Shared', visibility: 'all' } }]);
  const upload = await device('POST', '/api/attachments', adminToken, Buffer.from('<html><script>alert(1)</script></html>'), {
    'content-type': 'application/octet-stream',
    'x-task-id': sharedId,
    'x-filename': 'evil.html',
    'x-mime': 'text/html',
  });
  assert.equal(upload.statusCode, 200, upload.body);
  const attId = upload.json().attachment.id as string;
  const viaQuery = await app.inject({ method: 'GET', url: `/api/attachments/${attId}?token=${bobToken}` });
  assert.equal(viaQuery.statusCode, 401);
  const dl = await device('GET', `/api/attachments/${attId}`, bobToken);
  assert.equal(dl.statusCode, 200);
  assert.equal(dl.headers['content-type'], 'application/octet-stream');
  assert.match(String(dl.headers['content-disposition']), /^attachment;/);
  assert.equal(dl.headers['x-content-type-options'], 'nosniff');
  assert.match(String(dl.headers['content-security-policy']), /sandbox/);

  // H5/M2: logout revokes on the server
  const out = await device('POST', '/api/auth/logout', bobToken, {});
  assert.equal(out.statusCode, 200, out.body);
  const afterLogout = await device('GET', '/api/me', bobToken);
  assert.equal(afterLogout.statusCode, 401);

  // M6: second setup is rejected (no second admin)
  const setup2 = await app.inject({
    method: 'POST',
    url: '/setup',
    payload: { householdName: 'Again', timezone: 'UTC', adminName: 'Evil', adminEmail: 'evil@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup2.statusCode, 409);
  assert.ok(bobId);
});
