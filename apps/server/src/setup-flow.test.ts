import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-setup-flow-test-'));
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
  if (err instanceof ZodError) return reply.code(422).send({ error: 'Some fields need attention.', code: 'VALIDATION_FAILED', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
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

test('first-run setup is a web form, not a JSON API endpoint', async () => {
  assert.equal((await app.inject({ method: 'GET', url: '/api/bootstrap' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/setup', payload: {} })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/api/demo/config' })).statusCode, 404);

  const form = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    new URLSearchParams(fields).toString();

  // Cross-site form posts are refused.
  const crossSite = await app.inject({
    method: 'POST',
    url: '/setup',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.test' },
    payload: form({ householdName: 'Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' }),
  });
  assert.equal(crossSite.statusCode, 403, crossSite.body);

  // Validation errors redirect back to the setup page with a readable message.
  const withoutCookie = await app.inject({
    method: 'POST',
    url: '/setup',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://oppidum.test' },
    payload: form({ householdName: 'Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' }),
  });
  assert.equal(withoutCookie.statusCode, 403, withoutCookie.body);

  const formHeaders = { 'content-type': 'application/x-www-form-urlencoded', origin: 'null', cookie: 'oppidum_setup=1' };
  const invalid = await app.inject({
    method: 'POST',
    url: '/setup',
    headers: formHeaders,
    payload: form({ householdName: 'Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'short' }),
  });
  assert.equal(invalid.statusCode, 303, invalid.body);
  assert.match(String(invalid.headers.location), /^\/setup\?error=/);

  // A valid form submission creates the household, sets the admin session and redirects into the console.
  const created = await app.inject({
    method: 'POST',
    url: '/setup',
    headers: formHeaders,
    payload: form({ householdName: 'Form Household', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' }),
  });
  assert.equal(created.statusCode, 303, created.body);
  assert.equal(created.headers.location, '/admin');
  const raw = created.headers['set-cookie'];
  const cookies = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((c: any) => String(c).split(';')[0]).join('; ');
  assert.match(cookies, /oppidum_session=/);
  assert.match(cookies, /oppidum_csrf=/);

  const session = await app.inject({ method: 'GET', url: '/api/admin/session', headers: { cookie: cookies } });
  assert.equal(session.statusCode, 200);
  assert.equal(session.json().authenticated, true);
  const boot = await app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: cookies } });
  assert.equal(boot.statusCode, 200, boot.body);
  assert.equal(boot.json().household.name, 'Form Household');
});
