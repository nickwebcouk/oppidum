import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-demo-display-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://demo.test';
process.env.DEMO_MODE = '1';
process.env.DEMO_RESET_MINUTES = '10';
process.env.DEMO_SEED_TOKEN = 'test-demo-seed-token';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { defaultBoardConfig } = await import('@oppidum/shared');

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

const SEED = { 'x-demo-seed-token': 'test-demo-seed-token' };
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
      ...SEED,
      cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
      'x-csrf-token': cookies.oppidum_csrf || '',
    },
  });
  absorb(res);
  return res;
}

test('demo mode exposes a pre-paired Big Screen without visitor pairing', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/setup',
    headers: SEED,
    payload: { householdName: 'Demo Household', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.test', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);

  const demoConfig = await app.inject({ method: 'GET', url: '/api/demo/config' });
  assert.equal(demoConfig.statusCode, 200, demoConfig.body);
  assert.equal(demoConfig.json().enabled, true);
  assert.ok(Array.isArray(demoConfig.json().users));

  // Before any display is seeded the endpoint reports not ready instead of pairing.
  const early = await app.inject({ method: 'GET', url: '/api/demo/display' });
  assert.equal(early.statusCode, 503, early.body);
  assert.equal(early.json().code, 'DEMO_DISPLAY_NOT_READY');

  // Seed a display through the normal admin flow (as seed-demo.mjs does).
  const start = await app.inject({
    method: 'POST',
    url: '/api/display/pair/start',
    headers: SEED,
    payload: { name: 'Demo Big Screen' },
  });
  assert.equal(start.statusCode, 200, start.body);
  const approve = await admin('POST', `/api/admin/display-pairings/${start.json().pairing_id}/approve`, {
    name: 'Demo Big Screen',
    view_member_id: null,
  });
  assert.equal(approve.statusCode, 200, approve.body);
  const displayId = approve.json().display.id as string;
  const seedDeviceId = approve.json().device.id as string;
  const poll = await app.inject({
    method: 'POST',
    url: '/api/display/pair/poll',
    headers: SEED,
    payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token },
  });
  assert.equal(poll.statusCode, 200, poll.body);
  assert.equal(poll.json().status, 'approved');
  // Remove the seed-only screen so the lazy demo token is the single demo screen.
  const revoke = await admin('DELETE', `/api/admin/displays/${displayId}/devices/${seedDeviceId}`);
  assert.equal(revoke.statusCode, 200, revoke.body);
  const rename = await admin('PATCH', `/api/admin/displays/${displayId}`, { name: 'Demo Big Screen', slug: 'demo' });
  assert.equal(rename.statusCode, 200, rename.body);
  const demoBoardBase = defaultBoardConfig('landscape');
  const photosBoard = {
    ...defaultBoardConfig('landscape'),
    name: 'Photos board',
    widgets: [
      { id: 'demo-photos', type: 'photos', x: 0, y: 0, w: 6, h: 8, config: { sourceId: 'demo-immich', albumId: 'demo-family', interval: 8, fit: 'cover', shuffle: true } },
    ],
  };
  const boards = await admin('PUT', `/api/admin/displays/${displayId}/boards`, {
    orientation: 'landscape',
    boards: [
      { name: 'Family board', config: demoBoardBase },
      { name: 'Month at a glance', config: { ...defaultBoardConfig('landscape'), name: 'Month at a glance' } },
      { name: 'Photos board', config: photosBoard },
    ],
    rotation: { enabled: true, interval_seconds: 30 },
  });
  assert.equal(boards.statusCode, 200, boards.body);

  // Visitors open /display -> shell asks /api/demo/display and receives the same
  // read-only token for the seeded display every time.
  const first = await app.inject({ method: 'GET', url: '/api/demo/display' });
  assert.equal(first.statusCode, 200, first.body);
  assert.match(first.json().token, /^opp_disp_/);
  assert.equal(first.json().display.slug, 'demo');
  assert.equal(first.json().display.name, 'Demo Big Screen');
  const second = await app.inject({ method: 'GET', url: '/api/demo/display' });
  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().token, first.json().token, 'demo display should reuse one shared token');

  const token = first.json().token as string;
  const me = await app.inject({ method: 'GET', url: '/api/display/me', headers: { authorization: `Bearer ${token}`, origin: 'null' } });
  assert.equal(me.statusCode, 200, me.body);
  assert.equal(me.json().display.slug, 'demo');
  const snap = await app.inject({ method: 'GET', url: '/api/display/snapshot', headers: { authorization: `Bearer ${token}`, origin: 'null' } });
  assert.equal(snap.statusCode, 200, snap.body);
  assert.equal(snap.json().rotation.enabled, true);
  assert.equal(snap.json().rotation.boards.length, 3);
  const boardNames = [snap.json().board.name, ...snap.json().rotation.boards.map((b: any) => b.name)];
  assert.ok(boardNames.includes('Family board'));
  assert.ok(boardNames.includes('Month at a glance'));
  assert.ok(boardNames.includes('Photos board'));
  const photoAlbum = snap.json().photo_albums.find((a: any) => a.source_id === 'demo-immich' && a.album_id === 'demo-family');
  assert.ok(photoAlbum, 'demo pretend Immich album should be in the snapshot');
  assert.equal(photoAlbum.photos.length, 6);
  const photoRes = await app.inject({ method: 'GET', url: photoAlbum.photos[0].url });
  assert.equal(photoRes.statusCode, 200, photoRes.body.slice(0, 120));
  assert.match(String(photoRes.headers['content-type']), /image\/jpeg/);
  assert.ok(photoRes.rawPayload.length > 5000);

  // Visitors (demo admin session, no seed bypass) can edit the demo boards and
  // use the pretend Immich source, but RSS and other displays are refused.
  async function visitAdmin(method: string, url: string, payload?: any) {
    const res = await app.inject({
      method: method as any,
      url,
      payload,
      headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': cookies.oppidum_csrf || '' },
    });
    absorb(res);
    return res;
  }
  const sources = await visitAdmin('GET', '/api/admin/photo-sources');
  assert.equal(sources.statusCode, 200, sources.body);
  assert.equal(sources.json().sources[0].id, 'demo-immich');
  const albums = await visitAdmin('GET', '/api/admin/photo-sources/demo-immich/albums');
  assert.equal(albums.statusCode, 200, albums.body);
  assert.equal(albums.json().albums[0].id, 'demo-family');
  assert.equal(albums.json().albums[0].asset_count, 6);

  const editedBoard = {
    ...demoBoardBase,
    name: 'Family board',
    fontScale: 1.4,
    widgets: [
      { id: 'demo-clock', type: 'clock', x: 0, y: 0, w: 6, h: 3, config: { showDate: true, format24: true } },
      { id: 'demo-photos', type: 'photos', x: 6, y: 0, w: 6, h: 5, config: { sourceId: 'demo-immich', albumId: 'demo-family', interval: 8 } },
    ],
  };
  const saveEdit = await visitAdmin('PUT', `/api/admin/displays/${displayId}/boards`, {
    orientation: 'landscape',
    boards: [{ id: boards.json().boards[0].id, name: 'Family board', config: editedBoard }],
    rotation: { enabled: true, interval_seconds: 30, board_ids: [boards.json().boards[0].id] },
  });
  assert.equal(saveEdit.statusCode, 200, saveEdit.body);
  assert.equal(saveEdit.json().boards[0].config.fontScale, 1.4);

  const rssBlocked = await visitAdmin('PUT', `/api/admin/displays/${displayId}/boards`, {
    orientation: 'landscape',
    boards: [{ name: 'RSS', config: { ...demoBoardBase, name: 'RSS', widgets: [{ id: 'rss-1', type: 'rss', x: 0, y: 0, w: 4, h: 4, config: { url: 'https://example.com/feed.xml' } }] } }],
  });
  assert.equal(rssBlocked.statusCode, 403, rssBlocked.body);
  assert.equal(rssBlocked.json().code, 'DEMO_DISABLED');

  const badPhotoBlocked = await visitAdmin('PUT', `/api/admin/displays/${displayId}/boards`, {
    orientation: 'landscape',
    boards: [{ name: 'Photos', config: { ...demoBoardBase, name: 'Photos', widgets: [{ id: 'p-1', type: 'photos', x: 0, y: 0, w: 4, h: 4, config: { sourceId: 'other-source', albumId: 'other-album' } }] } }],
  });
  assert.equal(badPhotoBlocked.statusCode, 403, badPhotoBlocked.body);

  const previewBlocked = await visitAdmin('POST', `/api/admin/displays/${displayId}/preview`, {
    board: { ...demoBoardBase, widgets: [{ id: 'rss-1', type: 'rss', x: 0, y: 0, w: 4, h: 4, config: { url: 'https://example.com/feed.xml' } }] },
  });
  assert.equal(previewBlocked.statusCode, 403, previewBlocked.body);

  // Other displays cannot be edited by demo visitors.
  const startOther = await app.inject({ method: 'POST', url: '/api/display/pair/start', headers: SEED, payload: { name: 'Other display' } });
  const approveOther = await admin('POST', `/api/admin/display-pairings/${startOther.json().pairing_id}/approve`, { name: 'Other display', view_member_id: null });
  const otherId = approveOther.json().display.id as string;
  const otherEdit = await visitAdmin('PUT', `/api/admin/displays/${otherId}/boards`, {
    orientation: 'landscape',
    boards: [{ name: 'Blocked', config: demoBoardBase }],
  });
  assert.equal(otherEdit.statusCode, 403, otherEdit.body);
  assert.equal(otherEdit.json().code, 'DEMO_DISABLED');

  // The shell knows how to use the demo endpoint, while visitor pairing remains blocked.
  const shellJs = await app.inject({ method: 'GET', url: '/display/shell.js' });
  assert.equal(shellJs.statusCode, 200, shellJs.body);
  assert.match(shellJs.body, /\/api\/demo\/display/);
  const pair = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  assert.equal(pair.statusCode, 403, pair.body);
  assert.equal(pair.json().code, 'DEMO_DISABLED');
});
