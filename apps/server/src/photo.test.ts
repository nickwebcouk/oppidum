import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-photo-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { qGet } = await import('./db.ts');
const { normalizeWidgetConfig } = await import('@oppidum/shared');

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

test('photos widget: Immich source, album cache, snapshot URLs and scoped photo media', async () => {
  const normalized = normalizeWidgetConfig('photos', { sourceId: ' src-1 ', albumId: ' album-1 ', interval: 1, fit: 'nonsense' });
  assert.deepEqual(normalized, { sourceId: 'src-1', albumId: 'album-1', interval: 5, fit: 'cover', shuffle: true });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'Photo Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);

  const start = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  const approve = await admin('POST', `/api/admin/display-pairings/${start.json().pairing_id}/approve`, { name: 'Kitchen TV', view_member_id: null });
  assert.equal(approve.statusCode, 200, approve.body);
  const displayId = approve.json().display.id as string;
  const poll = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token } });
  assert.equal(poll.statusCode, 200, poll.body);
  const displayToken = poll.json().token as string;

  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 1, 2, 3, 4]);
  const webp = Buffer.from('RIFFxxxxWEBP');
  const originalFetch = globalThis.fetch;
  let albumFetchCount = 0;
  let thumbFetchCount = 0;
  let listFetchCount = 0;
  let searchFetchCount = 0;
  let denyThumbnails = false;
  let denySearch = false;
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : String(input.url || input);
    const headers = init.headers || {};
    const key = headers['x-api-key'];
    if (url.startsWith('http://immich.test/api/')) {
      if (key !== 'good-key') return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
      if (url === 'http://immich.test/api/albums') {
        listFetchCount++;
        return new Response(
          JSON.stringify([
            { id: 'album-1', albumName: 'Family', assetCount: 3 },
            { id: 'album-2', albumName: 'Holidays', assetCount: 0 },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'http://immich.test/api/albums/album-1') {
        albumFetchCount++;
        // Immich v4 album detail has no `assets` array.
        return new Response(
          JSON.stringify({ id: 'album-1', albumName: 'Family', assetCount: 3 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'http://immich.test/api/search/metadata' && init.method === 'POST') {
        searchFetchCount++;
        if (denySearch) return new Response(JSON.stringify({ message: 'Missing required permission: asset.read' }), { status: 403, headers: { 'content-type': 'application/json' } });
        const body = JSON.parse(String(init.body || '{}'));
        if (!Array.isArray(body.albumIds) || body.albumIds[0] !== 'album-1') return new Response(JSON.stringify({ message: 'bad album filter' }), { status: 400, headers: { 'content-type': 'application/json' } });
        return new Response(
          JSON.stringify({
            assets: {
              count: 3,
              nextPage: null,
              items: [
                { id: 'asset-1', type: 'IMAGE', originalFileName: 'one.jpg', fileCreatedAt: '2026-01-01T10:00:00.000Z' },
                { id: 'video-1', type: 'VIDEO', originalFileName: 'clip.mp4' },
                { id: 'asset-2', type: 'IMAGE', originalFileName: 'two.webp', fileCreatedAt: '2026-01-02T10:00:00.000Z' },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('http://immich.test/api/assets/asset-1/thumbnail')) {
        thumbFetchCount++;
        if (denyThumbnails) return new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
        return new Response(jpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }
      if (url.startsWith('http://immich.test/api/assets/asset-2/thumbnail')) {
        thumbFetchCount++;
        if (denyThumbnails) return new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
        return new Response(webp, { status: 200, headers: { 'content-type': 'image/webp' } });
      }
    }
    return new Response(JSON.stringify({ error: 'unmocked ' + url }), { status: 500, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    // Bad key is rejected before saving.
    const bad = await admin('POST', '/api/admin/photo-sources', { provider: 'immich', name: 'Bad', base_url: 'http://immich.test/', api_key: 'bad-key' });
    assert.equal(bad.statusCode, 502, bad.body);
    assert.match(bad.json().error, /rejected the API key/i);
    assert.equal((await admin('GET', '/api/admin/photo-sources')).json().sources.length, 0);

    const created = await admin('POST', '/api/admin/photo-sources', { provider: 'immich', name: 'Home Immich', base_url: 'http://immich.test/', api_key: 'good-key' });
    assert.equal(created.statusCode, 200, created.body);
    const source = created.json().source;
    assert.equal(source.provider, 'immich');
    assert.equal(source.name, 'Home Immich');
    assert.equal(source.base_url, 'http://immich.test');
    assert.equal(source.has_key, true);
    assert.equal(JSON.stringify(created.json()).includes('good-key'), false);
    const row = qGet<any>('SELECT api_key_enc FROM photo_sources WHERE id = ?', source.id);
    assert.match(row.api_key_enc, /^v1:/);
    assert.equal(row.api_key_enc.includes('good-key'), false);

    const albumList = await admin('GET', `/api/admin/photo-sources/${source.id}/albums`);
    assert.equal(albumList.statusCode, 200, albumList.body);
    assert.deepEqual(albumList.json().albums, [
      { id: 'album-1', name: 'Family', asset_count: 3 },
      { id: 'album-2', name: 'Holidays', asset_count: 0 },
    ]);

    // Save a board that uses the album in a photos widget.
    const saved = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
      board: {
        version: 1,
        name: 'Photo board',
        theme: { preset: 'sunny' },
        widgets: [{ id: 'photos-main', type: 'photos', x: 0, y: 0, w: 6, h: 6, config: { sourceId: source.id, albumId: 'album-1', interval: 15, fit: 'cover', shuffle: true } }],
      },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().board.widgets[0].type, 'photos');

    const snap1 = await displayGet(displayToken, '/api/display/snapshot');
    assert.equal(snap1.statusCode, 200, snap1.body);
    const albums = snap1.json().photo_albums;
    assert.equal(albums.length, 1);
    assert.equal(albums[0].name, 'Family');
    assert.equal(albums[0].asset_count, 3);
    assert.deepEqual(albums[0].photos.map((p: any) => p.id), ['asset-1', 'asset-2']);
    assert.equal(albums[0].photos[0].title, 'one.jpg');
    assert.match(albums[0].photos[0].url, new RegExp(`^/api/display/photo/${displayId}/${source.id}/album-1/asset-1\\?sig=`));
    assert.equal(albumFetchCount, 1);
    assert.equal(searchFetchCount, 1);
    assert.equal(thumbFetchCount, 2);

    // The snapshot reuses the cached album manifest/thumbnails.
    const snap2 = await displayGet(displayToken, '/api/display/snapshot');
    assert.equal(snap2.statusCode, 200, snap2.body);
    assert.equal(albumFetchCount, 1);
    assert.equal(searchFetchCount, 1);
    assert.equal(thumbFetchCount, 2);

    // Photo URLs work without a bearer header (for <img>) but require the valid signature.
    const photoUrl: string = albums[0].photos[0].url;
    const photoRes = await app.inject({ method: 'GET', url: photoUrl });
    assert.equal(photoRes.statusCode, 200, photoRes.body);
    assert.equal(photoRes.headers['content-type'], 'image/jpeg');
    assert.deepEqual(photoRes.rawPayload, jpeg);
    const webpRes = await app.inject({ method: 'GET', url: albums[0].photos[1].url });
    assert.equal(webpRes.statusCode, 200, webpRes.body);
    assert.equal(webpRes.headers['content-type'], 'image/webp');
    assert.equal((await app.inject({ method: 'GET', url: photoUrl.replace(/sig=.*/, 'sig=wrong') })).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: photoUrl.replace('/album-1/', '/album-2/') })).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: photoUrl.replace('/asset-1?', '/missing-asset?') })).statusCode, 404);

    // Creating a fresh source works without leaking credentials; removing clears cache and snapshot degrades cleanly.
    assert.equal(listFetchCount >= 2, true);
    const removed = await admin('DELETE', `/api/admin/photo-sources/${source.id}`);
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal(fs.existsSync(path.join(dataDir, 'photo-cache', source.id)), false);
    const snap3 = await displayGet(displayToken, '/api/display/snapshot');
    assert.equal(snap3.statusCode, 200, snap3.body);
    assert.equal(snap3.json().photo_albums.length, 1);
    assert.equal(snap3.json().photo_albums[0].photos.length, 0);
    assert.match(snap3.json().photo_albums[0].error, /removed/i);
    assert.equal((await app.inject({ method: 'GET', url: photoUrl })).statusCode, 404);

    // A key with album read but without asset.view connects, but snapshot surfaces the permission error instead of an empty album.
    denyThumbnails = true;
    const created2 = await admin('POST', '/api/admin/photo-sources', { provider: 'immich', name: 'No thumbnails', base_url: 'http://immich.test', api_key: 'good-key' });
    assert.equal(created2.statusCode, 200, created2.body);
    const source2 = created2.json().source;
    const saved2 = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
      board: {
        version: 1,
        name: 'Photo board',
        theme: { preset: 'sunny' },
        widgets: [{ id: 'photos-main', type: 'photos', x: 0, y: 0, w: 6, h: 6, config: { sourceId: source2.id, albumId: 'album-1' } }],
      },
    });
    assert.equal(saved2.statusCode, 200, saved2.body);
    const snapNoView = await displayGet(displayToken, '/api/display/snapshot');
    assert.equal(snapNoView.statusCode, 200, snapNoView.body);
    assert.equal(snapNoView.json().photo_albums.length, 1);
    assert.equal(snapNoView.json().photo_albums[0].photos.length, 0);
    assert.match(snapNoView.json().photo_albums[0].error, /asset\.view/);
    assert.equal((await admin('DELETE', `/api/admin/photo-sources/${source2.id}`)).statusCode, 200);

    // A key without asset.read fails while listing album photos (Immich v4 metadata search).
    denyThumbnails = false;
    denySearch = true;
    const created3 = await admin('POST', '/api/admin/photo-sources', { provider: 'immich', name: 'No search', base_url: 'http://immich.test', api_key: 'good-key' });
    assert.equal(created3.statusCode, 200, created3.body);
    const source3 = created3.json().source;
    const saved3 = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
      board: {
        version: 1,
        name: 'Photo board',
        theme: { preset: 'sunny' },
        widgets: [{ id: 'photos-main', type: 'photos', x: 0, y: 0, w: 6, h: 6, config: { sourceId: source3.id, albumId: 'album-1' } }],
      },
    });
    assert.equal(saved3.statusCode, 200, saved3.body);
    const snapNoRead = await displayGet(displayToken, '/api/display/snapshot');
    assert.equal(snapNoRead.statusCode, 200, snapNoRead.body);
    assert.equal(snapNoRead.json().photo_albums.length, 1);
    assert.equal(snapNoRead.json().photo_albums[0].photos.length, 0);
    assert.match(snapNoRead.json().photo_albums[0].error, /asset\.read/);
    assert.equal((await admin('DELETE', `/api/admin/photo-sources/${source3.id}`)).statusCode, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
