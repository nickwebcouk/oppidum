import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

// Isolated data directory BEFORE importing config/db modules.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-api-keys-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { MAX_UPLOAD_BYTES } = await import('./config.ts');

const app = Fastify({ logger: false, trustProxy: '127.0.0.1' });
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code, ...(err.extra || {}) });
  if (err instanceof ZodError) return reply.code(422).send({ error: 'Some fields need attention.', code: 'VALIDATION_FAILED' });
  return reply.code(500).send({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' });
});
await app.register(cookie);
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
async function device(method: string, url: string, token: string, payload?: any) {
  return app.inject({ method: method as any, url, payload, headers: { 'x-device-token': token } });
}
async function bearer(method: string, url: string, token: string, payload?: any, header = 'authorization') {
  const headers: Record<string, string> = {};
  if (header === 'authorization') headers.authorization = `Bearer ${token}`;
  else headers['x-api-key'] = token;
  return app.inject({ method: method as any, url, payload, headers });
}
async function syncPush(method: 'device' | 'bearer', authToken: string, ops: any[]) {
  const res =
    method === 'device'
      ? await device('POST', '/api/sync/push', authToken, { ops })
      : await bearer('POST', '/api/sync/push', authToken, { ops });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

test('API keys, scopes and self-service profile', async () => {
  // Setup admin household.
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: {
      householdName: 'Key Test',
      timezone: 'Europe/London',
      adminName: 'Admin',
      adminEmail: 'admin@example.com',
      password: 'adminpassword123',
    },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);
  const adminId = setup.json().member.id as string;

  const invite = await admin('POST', '/api/admin/invites', { label: 'Bob', max_uses: 1, expires_in_days: 7 });
  assert.equal(invite.statusCode, 200, invite.body);
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: {
      code: invite.json().invite.code,
      name: 'Bob',
      email: 'bob@example.com',
      password: 'bobpassword123',
      deviceName: 'Bob phone',
    },
  });
  assert.equal(reg.statusCode, 200, reg.body);
  const bobToken = reg.json().token as string;
  const bobId = reg.json().member.id as string;

  const adminLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'admin@example.com', password: 'adminpassword123', deviceName: 'Admin phone' },
  });
  assert.equal(adminLogin.statusCode, 200, adminLogin.body);
  const adminToken = adminLogin.json().token as string;

  // Bob creates a personal key; only the token is returned once and stored hashed.
  const bobKeyRes = await device('POST', '/api/me/api-keys', bobToken, { name: 'Bob HA' });
  assert.equal(bobKeyRes.statusCode, 200, bobKeyRes.body);
  const bobKey = bobKeyRes.json().token as string;
  const bobKeyId = bobKeyRes.json().api_key.id as string;
  assert.match(bobKey, /^opp_[A-Za-z0-9_-]+$/);
  assert.equal(bobKeyRes.json().api_key.scope, 'user');
  assert.equal(bobKeyRes.json().api_key.token_prefix, bobKey.slice(0, 12));
  assert.ok(!('token_hash' in bobKeyRes.json().api_key));
  assert.ok(!JSON.stringify(bobKeyRes.json().api_key).includes(bobKey));

  // Members cannot mint admin keys.
  const badScope = await device('POST', '/api/me/api-keys', bobToken, { name: 'Sneaky', scope: 'admin' });
  assert.equal(badScope.statusCode, 403);
  assert.equal(badScope.json().code, 'ADMIN_REQUIRED');

  // Admin creates one admin key and one user-scoped key.
  const adminKeyRes = await device('POST', '/api/me/api-keys', adminToken, { name: 'Admin board', scope: 'admin' });
  assert.equal(adminKeyRes.statusCode, 200, adminKeyRes.body);
  const adminKey = adminKeyRes.json().token as string;
  assert.equal(adminKeyRes.json().api_key.scope, 'admin');
  const adminUserKeyRes = await device('POST', '/api/me/api-keys', adminToken, { name: 'Admin personal', scope: 'user' });
  assert.equal(adminUserKeyRes.statusCode, 200, adminUserKeyRes.body);
  const adminUserKey = adminUserKeyRes.json().token as string;

  // Listing never exposes the secret or hash.
  const listed = await device('GET', '/api/me/api-keys', bobToken);
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().keys.length, 1);
  assert.ok(!JSON.stringify(listed.json()).includes(bobKey));
  assert.ok(!JSON.stringify(listed.json()).includes('token_hash'));

  // Bearer and X-API-Key both authenticate as the member; bad keys are rejected.
  const bobMe = await bearer('GET', '/api/me', bobKey);
  assert.equal(bobMe.statusCode, 200, bobMe.body);
  assert.equal(bobMe.json().member.id, bobId);
  assert.equal(bobMe.json().member.role, 'member');
  assert.equal(bobMe.json().device.platform, 'api');
  assert.equal(bobMe.json().device.name, 'API key: Bob HA');
  const bobMeHeader = await bearer('GET', '/api/me', bobKey, undefined, 'x-api-key');
  assert.equal(bobMeHeader.statusCode, 200);
  const invalidKey = await bearer('GET', '/api/me', 'opp_not-a-real-key');
  assert.equal(invalidKey.statusCode, 401);
  assert.equal(invalidKey.json().code, 'API_KEY_INVALID');

  // API keys cannot manage credentials/devices or use device-only endpoints.
  for (const [method, url, payload] of [
    ['GET', '/api/me/api-keys', undefined],
    ['POST', '/api/me/password', { current: 'bobpassword123', new: 'bobpassword456' }],
    ['GET', '/api/me/security', undefined],
    ['POST', '/api/events/ticket', {}],
  ] as const) {
    const res = await bearer(method as any, url, bobKey, payload);
    assert.equal(res.statusCode, 403, `${method} ${url}: ${res.body}`);
    assert.equal(res.json().code, 'API_KEY_NOT_ALLOWED');
  }

  // User keys are never admin keys, even when their owner is an admin.
  const bobAdminAttempt = await bearer('GET', '/api/admin/overview', bobKey);
  assert.equal(bobAdminAttempt.statusCode, 403);
  assert.equal(bobAdminAttempt.json().code, 'ADMIN_KEY_REQUIRED');
  const adminUserKeyAttempt = await bearer('GET', '/api/admin/overview', adminUserKey);
  assert.equal(adminUserKeyAttempt.statusCode, 403);
  assert.equal(adminUserKeyAttempt.json().code, 'ADMIN_KEY_REQUIRED');
  const adminUserMe = await bearer('GET', '/api/me', adminUserKey);
  assert.equal(adminUserMe.statusCode, 200);
  assert.equal(adminUserMe.json().member.role, 'member');

  // Admin keys authenticate the admin API without cookies or CSRF.
  const overview = await bearer('GET', '/api/admin/overview', adminKey);
  assert.equal(overview.statusCode, 200, overview.body);
  const members = await bearer('GET', '/api/admin/members', adminKey);
  assert.equal(members.statusCode, 200);
  const adminKeyMe = await bearer('GET', '/api/me', adminKey);
  assert.equal(adminKeyMe.statusCode, 200);
  assert.equal(adminKeyMe.json().member.role, 'admin');

  // Seed tasks: Bob private + shared, admin private.
  const bobPrivateId = 'bobprivatetask00000000001';
  const bobSharedId = 'bobsharedtask00000000001';
  const adminPrivateId = 'adminprivtask00000000001';
  await syncPush('device', bobToken, [
    { op_id: 'b1', entity: 'task', action: 'create', entity_id: bobPrivateId, data: { title: 'Bob secret', visibility: 'selected', visible_member_ids: [] } },
    { op_id: 'b2', entity: 'task', action: 'create', entity_id: bobSharedId, data: { title: 'Shared chore', visibility: 'all' } },
  ]);
  await syncPush('device', adminToken, [
    { op_id: 'a1', entity: 'task', action: 'create', entity_id: adminPrivateId, data: { title: 'Admin secret', visibility: 'selected', visible_member_ids: [] } },
  ]);

  // Visibility isolation for user keys.
  const bobPull = await bearer('GET', '/api/sync/pull?since=0', bobKey);
  assert.equal(bobPull.statusCode, 200, bobPull.body);
  const bobTaskIds = (bobPull.json().entities.tasks || []).map((t: any) => t.id);
  assert.ok(bobTaskIds.includes(bobPrivateId));
  assert.ok(bobTaskIds.includes(bobSharedId));
  assert.ok(!bobTaskIds.includes(adminPrivateId));
  assert.ok(!bobPull.body.includes('Admin secret'));

  const adminUserPull = await bearer('GET', '/api/sync/pull?since=0', adminUserKey);
  assert.equal(adminUserPull.statusCode, 200);
  const adminUserTaskIds = (adminUserPull.json().entities.tasks || []).map((t: any) => t.id);
  assert.ok(adminUserTaskIds.includes(adminPrivateId), 'admin personal key sees their own data');
  assert.ok(adminUserTaskIds.includes(bobSharedId));
  assert.ok(!adminUserTaskIds.includes(bobPrivateId), 'admin personal key does not get all data');

  const adminPull = await bearer('GET', '/api/sync/pull?since=0', adminKey);
  assert.equal(adminPull.statusCode, 200);
  const adminTaskIds = (adminPull.json().entities.tasks || []).map((t: any) => t.id);
  assert.ok(adminTaskIds.includes(adminPrivateId));
  assert.ok(adminTaskIds.includes(bobPrivateId));
  assert.ok(adminTaskIds.includes(bobSharedId));

  // User keys can write data via sync push; admin keys can write too.
  const bobPush = await syncPush('bearer', bobKey, [
    { op_id: 'b3', entity: 'task', action: 'create', entity_id: 'bobfromha000000000000001', data: { title: 'From Bob API', visibility: 'all' } },
  ]);
  assert.equal(bobPush.results[0].ok, true, JSON.stringify(bobPush));
  const adminPush = await syncPush('bearer', adminKey, [
    { op_id: 'a2', entity: 'task', action: 'create', entity_id: 'adminfromboard0000000001', data: { title: 'From admin API', visibility: 'all' } },
  ]);
  assert.equal(adminPush.results[0].ok, true, JSON.stringify(adminPush));
  const bobPull2 = await bearer('GET', '/api/sync/pull?since=0', bobKey);
  assert.ok(JSON.stringify(bobPull2.json()).includes('From Bob API'));
  assert.ok(JSON.stringify(bobPull2.json()).includes('From admin API'));

  // Self-service emoji + colour (without an admin), with validation.
  const profile = await bearer('PUT', '/api/me/profile', bobKey, { emoji: '🦊', color: '#3C8C5A' });
  assert.equal(profile.statusCode, 200, profile.body);
  assert.equal(profile.json().member.emoji, '🦊');
  assert.equal(profile.json().member.color, '#3C8C5A');
  const bobMeAfter = await bearer('GET', '/api/me', bobKey);
  assert.equal(bobMeAfter.json().member.emoji, '🦊');
  assert.equal(bobMeAfter.json().member.color, '#3C8C5A');
  const invalidColor = await bearer('PUT', '/api/me/profile', bobKey, { color: 'red; background:url(x)' });
  assert.equal(invalidColor.statusCode, 422);
  const invalidEmoji = await bearer('PUT', '/api/me/profile', bobKey, { emoji: 'too\nlong' });
  assert.equal(invalidEmoji.statusCode, 422);
  const multipleEmoji = await bearer('PUT', '/api/me/profile', bobKey, { emoji: '🦊🐻' });
  assert.equal(multipleEmoji.statusCode, 422);
  const complexEmoji = await bearer('PUT', '/api/me/profile', bobKey, { emoji: '👨‍👩‍👧‍👦' });
  assert.equal(complexEmoji.statusCode, 200, complexEmoji.body);
  assert.equal(complexEmoji.json().member.emoji, '👨‍👩‍👧‍👦');
  const emptyProfile = await bearer('PUT', '/api/me/profile', bobKey, {});
  assert.equal(emptyProfile.statusCode, 422);
  const adminMe = await device('GET', '/api/me', adminToken);
  assert.notEqual(adminMe.json().member.emoji, '🦊', 'profile edit only changes the caller');

  // Member revokes their own key; it stops working immediately.
  const revoked = await device('DELETE', `/api/me/api-keys/${bobKeyId}`, bobToken);
  assert.equal(revoked.statusCode, 200, revoked.body);
  const revokedUse = await bearer('GET', '/api/me', bobKey);
  assert.equal(revokedUse.statusCode, 401);
  assert.equal(revokedUse.json().code, 'API_KEY_INVALID');

  // Admin can list all keys and revoke another member's key with an admin key.
  const bobKey2Res = await device('POST', '/api/me/api-keys', bobToken, { name: 'Bob second' });
  assert.equal(bobKey2Res.statusCode, 200);
  const bobKey2 = bobKey2Res.json().token as string;
  assert.equal((await bearer('GET', '/api/me', bobKey2)).statusCode, 200);
  const adminKeys = await bearer('GET', '/api/admin/api-keys', adminKey);
  assert.equal(adminKeys.statusCode, 200);
  assert.ok(adminKeys.json().keys.some((k: any) => k.id === bobKey2Res.json().api_key.id && k.member_name === 'Bob'));
  assert.ok(!JSON.stringify(adminKeys.json()).includes(bobKey2));
  const adminRevoke = await bearer('POST', `/api/admin/api-keys/${bobKey2Res.json().api_key.id}/revoke`, adminKey);
  assert.equal(adminRevoke.statusCode, 200, adminRevoke.body);
  assert.equal((await bearer('GET', '/api/me', bobKey2)).statusCode, 401);

  // Changing your own password keeps API keys; an admin security reset revokes them.
  const bobKey3Res = await device('POST', '/api/me/api-keys', bobToken, { name: 'Bob third' });
  assert.equal(bobKey3Res.statusCode, 200);
  const bobKey3 = bobKey3Res.json().token as string;
  const pwChange = await device('POST', '/api/me/password', bobToken, { current: 'bobpassword123', new: 'bobpassword456' });
  assert.equal(pwChange.statusCode, 200, pwChange.body);
  assert.equal((await bearer('GET', '/api/me', bobKey3)).statusCode, 200);
  const resetSec = await bearer('POST', `/api/admin/members/${bobId}/reset-security`, adminKey, {});
  assert.equal(resetSec.statusCode, 200, resetSec.body);
  assert.equal((await bearer('GET', '/api/me', bobKey3)).statusCode, 401);

  // Deactivating a member revokes their keys permanently (reactivation doesn't revive them).
  const relogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'bob@example.com', password: 'bobpassword456' } });
  assert.equal(relogin.statusCode, 200, relogin.body);
  const bobToken2 = relogin.json().token as string;
  const bobKey4Res = await device('POST', '/api/me/api-keys', bobToken2, { name: 'Bob fourth' });
  const bobKey4 = bobKey4Res.json().token as string;
  assert.equal((await bearer('GET', '/api/me', bobKey4)).statusCode, 200);
  const deactivate = await bearer('PATCH', `/api/admin/members/${bobId}`, adminKey, { active: false });
  assert.equal(deactivate.statusCode, 200, deactivate.body);
  assert.equal((await bearer('GET', '/api/me', bobKey4)).statusCode, 401);
  const reactivate = await bearer('PATCH', `/api/admin/members/${bobId}`, adminKey, { active: true });
  assert.equal(reactivate.statusCode, 200, reactivate.body);
  assert.equal((await bearer('GET', '/api/me', bobKey4)).statusCode, 401);

  // Demoting an admin revokes their admin keys.
  const promote = await bearer('PATCH', `/api/admin/members/${bobId}`, adminKey, { role: 'admin' });
  assert.equal(promote.statusCode, 200, promote.body);
  const bobLogin3 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'bob@example.com', password: 'bobpassword456' } });
  assert.equal(bobLogin3.statusCode, 200, bobLogin3.body);
  const bobDevice3 = bobLogin3.json().token as string;
  const bobAdminKeyRes = await device('POST', '/api/me/api-keys', bobDevice3, { name: 'Bob admin', scope: 'admin' });
  assert.equal(bobAdminKeyRes.statusCode, 200, bobAdminKeyRes.body);
  const bobAdminKey = bobAdminKeyRes.json().token as string;
  assert.equal((await bearer('GET', '/api/admin/overview', bobAdminKey)).statusCode, 200);
  const demote = await bearer('PATCH', `/api/admin/members/${bobId}`, adminKey, { role: 'member' });
  assert.equal(demote.statusCode, 200, demote.body);
  assert.equal((await bearer('GET', '/api/admin/overview', bobAdminKey)).statusCode, 401);
  const bobAdminKeyAfter = await bearer('GET', '/api/sync/pull?since=0', bobAdminKey);
  assert.equal(bobAdminKeyAfter.statusCode, 401);

  assert.ok(adminId);
});
