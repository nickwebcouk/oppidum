import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-display-slug-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { qRun } = await import('./db.ts');
const { ensureDisplayProfiles } = await import('./displayService.ts');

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
    headers: {
      cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
      ...(method !== 'GET' ? { 'x-csrf-token': cookies.oppidum_csrf || '' } : {}),
    },
  });
  absorb(res);
  return res;
}
async function displayGet(token: string, url: string) {
  return app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}

async function pairAndApprove(name: string, extra: Record<string, any> = {}) {
  const start = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  assert.equal(start.statusCode, 200, start.body);
  const approve = await admin('POST', `/api/admin/display-pairings/${start.json().pairing_id}/approve`, { name, ...extra });
  assert.equal(approve.statusCode, 200, approve.body);
  const poll = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token } });
  assert.equal(poll.statusCode, 200, poll.body);
  assert.equal(poll.json().status, 'approved');
  return { approve: approve.json(), token: poll.json().token as string };
}

test('display profiles: rename/slugs, slug pairing, shared boards and device grouping', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'Display Slug Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);

  // A legacy display token (no profile yet) is migrated into a profile with a slug.
  const legacyId = 'legacy-display-row-00000001';
  const legacyTs = new Date().toISOString();
  qRun(
    `INSERT INTO display_tokens (id, addon_id, name, view_member_id, token_prefix, token_hash, created_at, last_seen_at, revoked_at)
     VALUES (?, 'bigscreen', 'Legacy Hall', NULL, 'opp_disp_leg', 'legacy-display-token-hash', ?, NULL, NULL)`,
    legacyId,
    legacyTs,
  );
  ensureDisplayProfiles();
  const migrated = (await admin('GET', '/api/admin/displays')).json().displays.find((d: any) => d.id === legacyId);
  assert.ok(migrated, 'legacy display token becomes a profile');
  assert.equal(migrated.slug, 'legacy-hall');
  assert.equal(migrated.devices.length, 1);

  // Pair the primary screen for a new display.
  const kitchenStart = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  const kitchenApprove = await admin('POST', `/api/admin/display-pairings/${kitchenStart.json().pairing_id}/approve`, { name: 'Kitchen TV', view_member_id: null });
  assert.equal(kitchenApprove.statusCode, 200, kitchenApprove.body);
  const profileId = kitchenApprove.json().display.id as string;
  const device1Id = kitchenApprove.json().device.id as string;
  assert.equal(kitchenApprove.json().display.slug, 'kitchen-tv');
  const kitchenPoll = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: kitchenStart.json().pairing_id, poll_token: kitchenStart.json().poll_token } });
  const token1 = kitchenPoll.json().token as string;

  // Rename the display and its slug.
  const renamed = await admin('PATCH', `/api/admin/displays/${profileId}`, { name: 'Kitchen', slug: 'kitchen' });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json().display.name, 'Kitchen');
  assert.equal(renamed.json().display.slug, 'kitchen');
  assert.equal(renamed.json().display.url, '/display/kitchen');

  const taken = await admin('PATCH', `/api/admin/displays/${legacyId}`, { slug: 'kitchen' });
  assert.equal(taken.statusCode, 409, taken.body);
  assert.equal(taken.json().code, 'DISPLAY_SLUG_TAKEN');
  const reserved = await admin('PATCH', `/api/admin/displays/${profileId}`, { slug: 'admin' });
  assert.equal(reserved.statusCode, 400, reserved.body);
  assert.equal(reserved.json().code, 'DISPLAY_SLUG_INVALID');

  // Save one board library on the profile; every screen attached to it should see the same board.
  const saved = await admin('PUT', `/api/admin/displays/${profileId}/board`, {
    board: {
      version: 1,
      name: 'Kitchen board',
      theme: { preset: 'sunny' },
      widgets: [{ id: 'kitchen-clock', type: 'clock', x: 0, y: 0, w: 4, h: 2, config: {} }],
    },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  const snap1 = await displayGet(token1, '/api/display/snapshot');
  assert.equal(snap1.statusCode, 200, snap1.body);
  assert.equal(snap1.json().display.id, profileId);
  assert.equal(snap1.json().display.slug, 'kitchen');
  assert.equal(snap1.json().display.name, 'Kitchen');
  assert.equal(snap1.json().board.name, 'Kitchen board');

  // Opening /display/kitchen on an unpaired screen creates a pairing request bound to the existing display.
  const shell = await app.inject({ method: 'GET', url: '/display/kitchen' });
  assert.equal(shell.statusCode, 200, shell.body);
  assert.match(shell.body, /Pair this display/);
  const slugStart = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: { slug: 'kitchen' } });
  assert.equal(slugStart.statusCode, 200, slugStart.body);
  assert.equal(slugStart.json().target.id, profileId);
  assert.equal(slugStart.json().target.name, 'Kitchen');
  const pairings = await admin('GET', '/api/admin/display-pairings');
  const pending = pairings.json().pairings.find((p: any) => p.id === slugStart.json().pairing_id);
  assert.equal(pending.target_profile_id, profileId);
  assert.equal(pending.target_slug, 'kitchen');
  const slugApprove = await admin('POST', `/api/admin/display-pairings/${slugStart.json().pairing_id}/approve`, { name: 'Kitchen tablet' });
  assert.equal(slugApprove.statusCode, 200, slugApprove.body);
  assert.equal(slugApprove.json().display.id, profileId);
  const device2Id = slugApprove.json().device.id as string;
  const slugPoll = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: slugStart.json().pairing_id, poll_token: slugStart.json().poll_token } });
  const token2 = slugPoll.json().token as string;
  const snap2 = await displayGet(token2, '/api/display/snapshot');
  assert.equal(snap2.statusCode, 200, snap2.body);
  assert.equal(snap2.json().display.id, profileId);
  assert.equal(snap2.json().display.name, 'Kitchen');
  assert.equal(snap2.json().board.name, 'Kitchen board');

  // A generic pairing request can also be approved into an existing display's board set.
  const genericStart = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  const genericApprove = await admin('POST', `/api/admin/display-pairings/${genericStart.json().pairing_id}/approve`, { name: 'Kitchen wall', profile_id: profileId });
  assert.equal(genericApprove.statusCode, 200, genericApprove.body);
  assert.equal(genericApprove.json().display.id, profileId);
  const genericPoll = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: genericStart.json().pairing_id, poll_token: genericStart.json().poll_token } });
  const token3 = genericPoll.json().token as string;
  assert.equal((await displayGet(token3, '/api/display/snapshot')).json().display.id, profileId);

  // Moving a screen to another display makes it use that display's boards.
  const { approve: hallApprove, token: hallToken } = await pairAndApprove('Hallway');
  const hallId = hallApprove.display.id as string;
  assert.notEqual(hallId, profileId);
  const moved = await admin('POST', `/api/admin/displays/${profileId}/devices/${device2Id}/move`, { profile_id: hallId });
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal(moved.json().display.id, hallId);
  const snapMoved = await displayGet(token2, '/api/display/snapshot');
  assert.equal(snapMoved.statusCode, 200, snapMoved.body);
  assert.equal(snapMoved.json().display.id, hallId);
  assert.equal(snapMoved.json().display.name, 'Hallway');

  // Revoking one screen leaves the other screens on the display working.
  const revokeDevice = await admin('DELETE', `/api/admin/displays/${hallId}/devices/${device2Id}`);
  assert.equal(revokeDevice.statusCode, 200, revokeDevice.body);
  assert.equal((await displayGet(token2, '/api/display/snapshot')).statusCode, 401);
  assert.equal((await displayGet(token1, '/api/display/snapshot')).statusCode, 200);
  assert.equal((await displayGet(hallToken, '/api/display/snapshot')).statusCode, 200);

  // Unknown slug returns a clear 404 from the pairing API.
  const unknown = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: { slug: 'does-not-exist' } });
  assert.equal(unknown.statusCode, 404, unknown.body);
  assert.equal(unknown.json().code, 'DISPLAY_NOT_FOUND');

  // Listing shows grouped screens and their active state.
  const list = await admin('GET', '/api/admin/displays');
  const kitchenRow = list.json().displays.find((d: any) => d.id === profileId);
  assert.equal(kitchenRow.devices.length, 2, 'Kitchen still has its own TV and wall screens');
  assert.equal(kitchenRow.active_devices, 2);
  assert.ok(kitchenRow.devices.some((d: any) => d.id === device1Id));
  assert.ok(!kitchenRow.devices.some((d: any) => d.id === device2Id));
});
