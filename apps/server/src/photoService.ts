import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { newId } from '@oppidum/shared';
import { DEMO_MODE, PHOTO_CACHE_DIR } from './config.ts';
import { qAll, qGet, qRun } from './db.ts';
import { HttpError, badRequest, notFound } from './errors.ts';
import { sanitizeOutboundUrl } from './urlSafety.ts';
import { decryptSecret, encryptSecret, getMasterKey, nowIso } from './util.ts';

const ALBUM_CACHE_TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_ALBUM_PHOTOS = 36;
const MAX_THUMB_BYTES = 6 * 1024 * 1024;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const IMAGE_MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

interface PhotoSourceRow {
  id: string;
  provider: string;
  name: string;
  base_url: string;
  api_key_enc: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface CachedPhoto {
  id: string;
  file: string;
  mime: string;
  title: string;
  created_at: string | null;
}

export interface AlbumManifest {
  fetched_at: number;
  source_id: string;
  album_id: string;
  name: string;
  asset_count: number;
  photos: CachedPhoto[];
}

export interface DisplayPhotoAlbum {
  source_id: string;
  album_id: string;
  name: string;
  asset_count: number;
  photos: Array<{ id: string; title: string; url: string }>;
  error?: string;
}

export const DEMO_PHOTO_SOURCE_ID = 'demo-immich';
export const DEMO_PHOTO_ALBUM_ID = 'demo-family';
export const DEMO_PHOTO_ITEMS = [
  { id: 'picnic', title: 'Summer picnic', file: 'demo-1.jpg' },
  { id: 'beach', title: 'Beach day', file: 'demo-2.jpg' },
  { id: 'bike', title: 'Pelican bike ride', file: 'demo-3.jpg' },
  { id: 'christmas', title: 'Christmas morning', file: 'demo-4.jpg' },
  { id: 'garden', title: 'Garden helper', file: 'demo-5.jpg' },
  { id: 'roast', title: 'Sunday roast', file: 'demo-6.jpg' },
] as const;

/** Pretend Immich source offered in demo mode (no external server or key). */
export function demoPhotoSource() {
  return {
    id: DEMO_PHOTO_SOURCE_ID,
    provider: 'immich',
    name: 'Demo family album (pretend Immich)',
    base_url: 'Demo mode — bundled pretend album',
    has_key: true,
    created_at: '2026-12-24T00:00:00.000Z',
    updated_at: '2026-12-24T00:00:00.000Z',
  };
}

export function demoPhotoAlbums() {
  return [{ id: DEMO_PHOTO_ALBUM_ID, name: 'Demo family album', asset_count: DEMO_PHOTO_ITEMS.length }];
}

const albumInflight = new Map<string, Promise<AlbumManifest>>();
// The bundled demo photos are small and immutable; keep them in memory so the
// Photos board never touches disk while polling.
const demoPhotoBuffers = new Map<string, Buffer>();

function publicSource(row: PhotoSourceRow) {
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    base_url: row.base_url,
    has_key: !!row.api_key_enc,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listPhotoSources() {
  return qAll<PhotoSourceRow>('SELECT * FROM photo_sources ORDER BY created_at ASC').map(publicSource);
}

export function getPhotoSourceRow(id: string): PhotoSourceRow {
  const row = qGet<PhotoSourceRow>('SELECT * FROM photo_sources WHERE id = ?', id);
  if (!row) throw notFound('Photo source not found.');
  return row;
}

export function normalizePhotoBaseUrl(raw: unknown): string {
  const input = String(raw || '').trim();
  if (!input) throw badRequest('Enter the Immich server URL.');
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw badRequest('Enter a valid Immich server URL (https://…).');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw badRequest('Immich URL must start with http:// or https://.');
  if (url.username || url.password) throw badRequest('Do not put credentials in the Immich URL — use the API key field.');
  if (url.search || url.hash) throw badRequest('Use the Immich server URL without a query string or #fragment.');
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

async function immichFetch(
  source: Pick<PhotoSourceRow, 'base_url' | 'api_key_enc'>,
  endpoint: string,
  accept = 'application/json',
  init: { method?: string; body?: string } = {},
): Promise<Response> {
  const url = sanitizeOutboundUrl(`${source.base_url.replace(/\/+$/, '')}${endpoint}`);
  let apiKey = '';
  try {
    apiKey = decryptSecret(source.api_key_enc);
  } catch {
    throw new HttpError(500, 'PHOTO_SOURCE_KEY_ERROR', 'The saved Immich API key could not be read. Remove and reconnect this photo source.');
  }
  try {
    return await fetch(url, {
      method: init.method || 'GET',
      headers: {
        'x-api-key': apiKey,
        Accept: accept,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: init.body } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, 'PHOTO_SOURCE_UNREACHABLE', 'Could not reach Immich. Check the server URL and that it is online.');
  }
}

function immichHttpError(status: number, action: string, permission = 'album.read'): HttpError {
  if (status === 401 || status === 403) {
    return new HttpError(502, 'PHOTO_SOURCE_AUTH', `Immich rejected the API key or it lacks the ${permission} permission while trying to ${action}. Allow album.read, asset.read and asset.view on the Immich API key.`);
  }
  if (status === 404) return new HttpError(404, 'PHOTO_ALBUM_NOT_FOUND', `Immich could not find that album while trying to ${action}.`);
  return new HttpError(502, 'PHOTO_SOURCE_ERROR', `Immich returned HTTP ${status} while trying to ${action}.`);
}

interface ImmichAlbum {
  id: string;
  name: string;
  asset_count: number;
}

async function fetchImmichAlbums(source: PhotoSourceRow): Promise<ImmichAlbum[]> {
  const res = await immichFetch(source, '/api/albums');
  if (!res.ok) throw immichHttpError(res.status, 'list albums', 'album.read');
  let data: any;
  try {
    data = await res.json();
  } catch {
    throw new HttpError(502, 'PHOTO_SOURCE_ERROR', 'Immich returned an unexpected response while listing albums.');
  }
  if (!Array.isArray(data)) throw new HttpError(502, 'PHOTO_SOURCE_ERROR', 'Immich returned an unexpected response while listing albums.');
  const albums: ImmichAlbum[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!SAFE_ID_RE.test(id)) continue;
    const name = String(item.albumName ?? item.name ?? 'Untitled album').trim().slice(0, 120) || 'Untitled album';
    const assetCount = Number(item.assetCount ?? (Array.isArray(item.assets) ? item.assets.length : 0)) || 0;
    albums.push({ id, name, asset_count: assetCount });
  }
  albums.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return albums;
}

export async function listPhotoAlbums(sourceId: string) {
  if (DEMO_MODE && sourceId === DEMO_PHOTO_SOURCE_ID) return demoPhotoAlbums();
  const source = getPhotoSourceRow(sourceId);
  if (source.provider !== 'immich') throw badRequest('That photo source is not supported.');
  return fetchImmichAlbums(source);
}

export async function createPhotoSource(input: { provider?: string; name?: string; base_url: string; api_key: string }) {
  const provider = String(input.provider || 'immich').trim().toLowerCase();
  if (provider !== 'immich') throw badRequest('Only Immich photo sources are supported right now.');
  const baseUrl = normalizePhotoBaseUrl(input.base_url);
  const apiKey = String(input.api_key || '').trim();
  if (!apiKey || apiKey.length > 600) throw badRequest('Enter an Immich API key.');
  const name = String(input.name || '').trim().slice(0, 80) || 'Immich';
  const probe: PhotoSourceRow = {
    id: 'probe',
    provider,
    name,
    base_url: baseUrl,
    api_key_enc: encryptSecret(apiKey),
    created_at: '',
    updated_at: '',
    version: 1,
  };
  // Test the URL + key by listing albums before saving anything.
  await fetchImmichAlbums(probe);
  const id = newId();
  const ts = nowIso();
  qRun(
    `INSERT INTO photo_sources (id, provider, name, base_url, api_key_enc, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    id,
    provider,
    name,
    baseUrl,
    probe.api_key_enc,
    ts,
    ts,
  );
  return publicSource(getPhotoSourceRow(id));
}

export function deletePhotoSource(id: string): void {
  const source = qGet<PhotoSourceRow>('SELECT * FROM photo_sources WHERE id = ?', id);
  if (!source) throw notFound('Photo source not found.');
  qRun('DELETE FROM photo_sources WHERE id = ?', id);
  const dir = path.resolve(PHOTO_CACHE_DIR, id);
  if (dir.startsWith(path.resolve(PHOTO_CACHE_DIR) + path.sep)) fs.rmSync(dir, { recursive: true, force: true });
}

function assertSafeId(value: string, label: string): string {
  if (!SAFE_ID_RE.test(value)) throw notFound(`${label} not found.`);
  return value;
}

function albumDir(sourceId: string, albumId: string): string {
  const s = assertSafeId(sourceId, 'Photo source');
  const a = assertSafeId(albumId, 'Album');
  const base = path.resolve(PHOTO_CACHE_DIR);
  const dir = path.resolve(base, s, a);
  if (!dir.startsWith(base + path.sep)) throw notFound('Album not found.');
  return dir;
}

function manifestPath(sourceId: string, albumId: string): string {
  return path.join(albumDir(sourceId, albumId), 'manifest.json');
}

function readManifest(sourceId: string, albumId: string): AlbumManifest | null {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath(sourceId, albumId), 'utf8'));
    if (raw && typeof raw === 'object' && Array.isArray(raw.photos)) return raw as AlbumManifest;
  } catch {
    /* missing or corrupt */
  }
  return null;
}

function writeManifest(sourceId: string, albumId: string, manifest: AlbumManifest): void {
  const dir = albumDir(sourceId, albumId);
  fs.mkdirSync(path.join(dir, 'photos'), { recursive: true });
  const target = manifestPath(sourceId, albumId);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(manifest));
  fs.renameSync(tmp, target);
}

async function downloadThumbnail(source: PhotoSourceRow, albumId: string, assetId: string, photosDir: string): Promise<{ file: string; mime: string } | null> {
  let res = await immichFetch(source, `/api/assets/${encodeURIComponent(assetId)}/thumbnail?size=preview`, 'image/*');
  if (res.status === 400) {
    res = await immichFetch(source, `/api/assets/${encodeURIComponent(assetId)}/thumbnail`, 'image/*');
  }
  if (res.status === 401 || res.status === 403) throw immichHttpError(res.status, 'load a photo thumbnail', 'asset.view');
  if (!res.ok) return null;
  const mime = (res.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase();
  const ext = IMAGE_MIME_EXT[mime];
  if (!ext) return null;
  let buffer: Buffer;
  try {
    buffer = Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
  if (!buffer.length || buffer.length > MAX_THUMB_BYTES) return null;
  const file = `${assetId}.${ext}`;
  const target = path.join(photosDir, file);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, target);
  void albumId;
  return { file, mime };
}

async function refreshAlbum(source: PhotoSourceRow, albumId: string): Promise<AlbumManifest> {
  assertSafeId(albumId, 'Album');
  const res = await immichFetch(source, `/api/albums/${encodeURIComponent(albumId)}`);
  if (!res.ok) throw immichHttpError(res.status, 'load the album', 'album.read');
  let album: any;
  try {
    album = await res.json();
  } catch {
    throw new HttpError(502, 'PHOTO_SOURCE_ERROR', 'Immich returned an unexpected response while loading the album.');
  }
  if (!album || typeof album !== 'object') throw new HttpError(502, 'PHOTO_SOURCE_ERROR', 'Immich returned an unexpected response while loading the album.');
  // Immich v4 no longer includes `assets` in GET /api/albums/:id. Use metadata
  // search filtered by album (requires asset.read); keep supporting older
  // servers that still return album.assets inline.
  let assets: any[] = Array.isArray(album.assets) ? album.assets : [];
  if (!assets.length && Number(album.assetCount ?? 0) > 0) {
    const searchRes = await immichFetch(source, '/api/search/metadata', 'application/json', {
      method: 'POST',
      body: JSON.stringify({ albumIds: [albumId], size: MAX_ALBUM_PHOTOS, page: 1, type: 'IMAGE' }),
    });
    if (!searchRes.ok) throw immichHttpError(searchRes.status, 'list photos in the album', 'asset.read');
    let search: any;
    try {
      search = await searchRes.json();
    } catch {
      throw new HttpError(502, 'PHOTO_SOURCE_ERROR', 'Immich returned an unexpected response while listing album photos.');
    }
    const items = search && typeof search === 'object' ? search.assets?.items : null;
    if (!Array.isArray(items)) {
      throw new HttpError(502, 'PHOTO_SOURCE_ERROR', 'Immich returned an unexpected response while listing album photos.');
    }
    assets = items;
  }
  const images = assets
    .filter((a) => a && typeof a === 'object' && typeof a.id === 'string' && SAFE_ID_RE.test(a.id))
    .filter((a) => !a.type || String(a.type).toUpperCase() === 'IMAGE')
    .slice(0, MAX_ALBUM_PHOTOS);
  const dir = albumDir(source.id, albumId);
  const photosDir = path.join(dir, 'photos');
  fs.mkdirSync(photosDir, { recursive: true });
  const previous = readManifest(source.id, albumId);
  const prevById = new Map((previous?.photos || []).map((p) => [p.id, p]));
  const results: Array<CachedPhoto | null> = new Array(images.length).fill(null);
  let cursor = 0;
  let fatalError: HttpError | null = null;
  async function worker() {
    for (;;) {
      if (fatalError) return;
      const index = cursor++;
      if (index >= images.length) return;
      const asset = images[index]!;
      const assetId: string = asset.id;
      const old = prevById.get(assetId);
      const title = String(asset.originalFileName || old?.title || '').slice(0, 200);
      if (old && fs.existsSync(path.join(photosDir, old.file))) {
        results[index] = { ...old, title, created_at: asset.fileCreatedAt || old.created_at || null };
        continue;
      }
      try {
        const downloaded = await downloadThumbnail(source, albumId, assetId, photosDir);
        if (!downloaded) continue;
        results[index] = { id: assetId, file: downloaded.file, mime: downloaded.mime, title, created_at: asset.fileCreatedAt || null };
      } catch (err) {
        if (err instanceof HttpError && err.code === 'PHOTO_SOURCE_AUTH') {
          fatalError = err;
          return;
        }
        /* skip this photo; keep the rest of the album */
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, Math.max(1, images.length)) }, () => worker()));
  if (fatalError) throw fatalError;
  const photos = results.filter((p): p is CachedPhoto => !!p);
  if (images.length > 0 && photos.length === 0) {
    throw new HttpError(502, 'PHOTO_SOURCE_ERROR', 'Could not load photo thumbnails from Immich. Check that Immich is online and that the API key has album.read, asset.read and asset.view.');
  }
  const manifest: AlbumManifest = {
    fetched_at: Date.now(),
    source_id: source.id,
    album_id: albumId,
    name: String(album.albumName ?? album.name ?? 'Photo album').trim().slice(0, 120) || 'Photo album',
    asset_count: Number(album.assetCount ?? assets.length) || photos.length,
    photos,
  };
  writeManifest(source.id, albumId, manifest);
  const keep = new Set(photos.map((p) => p.file));
  for (const name of fs.readdirSync(photosDir)) {
    if (!keep.has(name)) fs.rmSync(path.join(photosDir, name), { force: true });
  }
  return manifest;
}

async function resolveAlbumManifest(source: PhotoSourceRow, albumId: string): Promise<AlbumManifest> {
  const cached = readManifest(source.id, albumId);
  if (cached && cached.photos.length && Date.now() - cached.fetched_at < ALBUM_CACHE_TTL_MS) return cached;
  const key = `${source.id}:${albumId}`;
  const existing = albumInflight.get(key);
  if (existing) return existing;
  const promise = (async () => {
    try {
      return await refreshAlbum(source, albumId);
    } catch (err) {
      if (cached && cached.photos.length) return cached;
      throw err;
    }
  })();
  albumInflight.set(key, promise);
  try {
    return await promise;
  } finally {
    albumInflight.delete(key);
  }
}

export function photoMediaSig(displayId: string, sourceId: string, albumId: string): string {
  return crypto
    .createHmac('sha256', getMasterKey())
    .update(`display-photo:${displayId}:${sourceId}:${albumId}`)
    .digest('base64url')
    .slice(0, 32);
}

export function verifyPhotoMediaSig(displayId: string, sourceId: string, albumId: string, sig: string): boolean {
  if (!sig) return false;
  const expected = photoMediaSig(displayId, sourceId, albumId);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function photoMediaUrl(displayId: string, sourceId: string, albumId: string, assetId: string): string {
  const sig = photoMediaSig(displayId, sourceId, albumId);
  return `/api/display/photo/${encodeURIComponent(displayId)}/${encodeURIComponent(sourceId)}/${encodeURIComponent(albumId)}/${encodeURIComponent(assetId)}?sig=${sig}`;
}

export async function buildDisplayPhotoAlbums(
  displayId: string,
  boards: Array<{ widgets?: Array<{ type?: string; config?: Record<string, any> }> }>,
): Promise<DisplayPhotoAlbum[]> {
  const refs = new Map<string, { sourceId: string; albumId: string }>();
  for (const board of boards) {
    for (const widget of board?.widgets || []) {
      if (widget?.type !== 'photos') continue;
      const sourceId = typeof widget.config?.sourceId === 'string' ? widget.config.sourceId.trim() : '';
      const albumId = typeof widget.config?.albumId === 'string' ? widget.config.albumId.trim() : '';
      if (!sourceId || !albumId) continue;
      refs.set(`${sourceId}:${albumId}`, { sourceId, albumId });
    }
  }
  const out: DisplayPhotoAlbum[] = [];
  for (const ref of refs.values()) {
    if (DEMO_MODE && ref.sourceId === DEMO_PHOTO_SOURCE_ID && ref.albumId === DEMO_PHOTO_ALBUM_ID) {
      out.push({
        source_id: ref.sourceId,
        album_id: ref.albumId,
        name: 'Demo family album',
        asset_count: DEMO_PHOTO_ITEMS.length,
        photos: DEMO_PHOTO_ITEMS.map((p) => ({
          id: p.id,
          title: p.title,
          url: photoMediaUrl(displayId, ref.sourceId, ref.albumId, p.id),
        })),
      });
      continue;
    }
    if (DEMO_MODE && ref.sourceId === DEMO_PHOTO_SOURCE_ID) {
      out.push({ source_id: ref.sourceId, album_id: ref.albumId, name: 'Demo family album', asset_count: 0, photos: [], error: 'Choose the Demo family album in Oppidum → Admin → Displays → Edit board.' });
      continue;
    }
    const source = qGet<PhotoSourceRow>('SELECT * FROM photo_sources WHERE id = ?', ref.sourceId);
    if (!source) {
      out.push({ source_id: ref.sourceId, album_id: ref.albumId, name: 'Photo album', asset_count: 0, photos: [], error: 'Photo source was removed.' });
      continue;
    }
    try {
      const manifest = await resolveAlbumManifest(source, ref.albumId);
      out.push({
        source_id: ref.sourceId,
        album_id: ref.albumId,
        name: manifest.name,
        asset_count: manifest.asset_count,
        photos: manifest.photos.map((p) => ({
          id: p.id,
          title: p.title || '',
          url: photoMediaUrl(displayId, ref.sourceId, ref.albumId, p.id),
        })),
      });
    } catch (err) {
      out.push({
        source_id: ref.sourceId,
        album_id: ref.albumId,
        name: 'Photo album',
        asset_count: 0,
        photos: [],
        error: err instanceof Error ? err.message : 'Could not load album.',
      });
    }
  }
  return out;
}

export async function readCachedPhoto(sourceId: string, albumId: string, assetId: string): Promise<{ buffer: Buffer; mime: string } | null> {
  assertSafeId(assetId, 'Photo');
  if (sourceId === DEMO_PHOTO_SOURCE_ID) {
    if (!DEMO_MODE || albumId !== DEMO_PHOTO_ALBUM_ID) return null;
    const item = DEMO_PHOTO_ITEMS.find((p) => p.id === assetId);
    if (!item) return null;
    const cached = demoPhotoBuffers.get(item.file);
    if (cached) return { buffer: cached, mime: 'image/jpeg' };
    try {
      const buffer = await fs.promises.readFile(new URL(`../display/demo-photos/${item.file}`, import.meta.url));
      if (!buffer.length) return null;
      demoPhotoBuffers.set(item.file, buffer);
      return { buffer, mime: 'image/jpeg' };
    } catch {
      return null;
    }
  }
  const manifest = readManifest(sourceId, albumId);
  if (!manifest) return null;
  const photo = manifest.photos.find((p) => p.id === assetId);
  if (!photo) return null;
  const base = albumDir(sourceId, albumId);
  const filePath = path.resolve(base, 'photos', photo.file);
  if (!filePath.startsWith(path.resolve(base, 'photos') + path.sep)) return null;
  try {
    const buffer = await fs.promises.readFile(filePath);
    return buffer.length ? { buffer, mime: photo.mime } : null;
  } catch {
    return null;
  }
}

export function displayAllowsPhotoAlbum(displayId: string, sourceId: string, albumId: string): boolean {
  const configs: string[] = [];
  const boards = qAll<any>('SELECT config FROM display_boards WHERE display_id = ?', displayId);
  for (const row of boards) if (row?.config) configs.push(row.config);
  const profile = qGet<any>('SELECT board_config FROM display_profiles WHERE id = ?', displayId);
  if (profile?.board_config) configs.push(profile.board_config);
  const token = qGet<any>('SELECT board_config FROM display_tokens WHERE id = ?', displayId);
  if (token?.board_config) configs.push(token.board_config);
  for (const raw of configs) {
    try {
      const cfg = JSON.parse(raw);
      const widgets = Array.isArray(cfg?.widgets) ? cfg.widgets : [];
      if (
        widgets.some(
          (w: any) =>
            w?.type === 'photos' &&
            w?.config?.sourceId === sourceId &&
            w?.config?.albumId === albumId,
        )
      ) {
        return true;
      }
    } catch {
      /* ignore malformed board */
    }
  }
  return false;
}
