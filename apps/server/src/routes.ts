import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyRateLimit from '@fastify/rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import {
  COLOUR_THEMES,
  DEFAULT_STATUSES,
  MEMBER_COLORS,
  MEMBER_EMOJIS,
  PRIORITIES,
  STATUS_CATEGORIES,
  SWATCHES,
  canSee,
  isSingleGrapheme,
  newId,
  type ColourThemeId,
  type MemberRecord,
} from '@oppidum/shared';
import { APP_URL, BACKUPS_DIR, DEMO_MODE, DEMO_RESET_MINUTES, DEMO_SEED_TOKEN, MAX_UPLOAD_BYTES, SYNC_INTERVAL_MS, UPLOADS_DIR, VERSION } from './config.ts';
import { demoBlockMessage, enforceDemoEntityLimit, validateDemoSyncOps } from './demo.ts';
import {
  authAdmin,
  authDevice,
  clearAdminSession,
  createAdminSession,
  createSseTicket,
  currentAdmin,
  deviceStillValid,
  readApiKeyToken,
  readDeviceToken,
  publicMember,
  rateLimit,
  takeSseTicket,
} from './auth.ts';
import { announce, bus } from './bus.ts';
import {
  buildCalendarFeed,
  countHiddenEvents,
  countPendingEvents,
  deleteEventRecord,
  getCaldavConnection,
  hideAllPending,
  hidePendingEvent,
  importPendingEvent,
  listPendingEvents,
  mergeNativeEventsInto,
  moveLinkedEventsToNative,
  syncCalendar,
  testCaldav,
} from './calendarService.ts';
import {
  createBackup,
  createEntity,
  currentSeq,
  decodeRow,
  getEntity,
  getSetting,
  listBackups,
  logChange,
  qAll,
  qGet,
  qRun,
  setSetting,
  softDeleteEntity,
  toClientRecord,
  updateEntity,
} from './db.ts';
import { HttpError, badRequest, conflict, forbidden, notFound } from './errors.ts';
import * as Ics from './ics.ts';
import { applySyncPush, pullForMember } from './sync.ts';
import {
  asString,
  decryptSecret,
  encryptSecret,
  formatInviteCode,
  generateInviteCode,
  hashApiKeyToken,
  hashPassword,
  hashRecoveryCode,
  hashToken,
  isValidTimezone,
  normalizeInviteCode,
  nowIso,
  parseCookies,
  randomToken,
  sha256Hex,
  slugify,
  tokenPrefix,
  verifyPassword,
} from './util.ts';
import { notifyMany, publicVapidKey } from './notifications.ts';
import {
  createCategoryForActor,
  createLabelForActor,
  deleteCategoryAndRefs,
  deleteLabelAndRefs,
  mergeCategories,
  mergeLabels,
  updateLabelRecord,
} from './taxonomyService.ts';
import { fetchWeather, geocodePlace } from './weather.ts';
import { getHouseholdWeatherLocation, resolveWeatherLocation, setHouseholdWeatherLocation } from './locationService.ts';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  putFlow,
  takeFlow,
  verifyTotp,
  verifyTotpStep,
  webauthnConfig,
} from './security.ts';
import fsSync from 'node:fs';
import { DISPLAY_ASSET_CSP, DISPLAY_APP_ENTRY, CORE_DISPLAY_ID, CORE_DISPLAY_NAME, CORE_DISPLAY_VERSION, resolveDisplayAsset } from './displayApp.ts';
import {
  approveDisplayPairing,
  buildDisplaySnapshotWithWeather,
  denyDisplayPairing,
  displayOrientationForRow,
  getDemoDisplaySession,
  getDisplayBoardLibrary,
  listDisplayPairings,
  listDisplayTokens,
  moveDisplayDevice,
  normalizeDisplayBoard,
  pollDisplayPairing,
  renameDisplayProfile,
  resolveAdminDisplayProfile,
  resolveDisplayToken,
  revokeDisplayDevice,
  revokeDisplayToken,
  saveDisplayBoard,
  saveDisplayBoardLibrary,
  startDisplayPairing,
} from './displayService.ts';
import { DISPLAY_SHELL_HTML, DISPLAY_SHELL_JS } from './displayShell.ts';
import {
  DEMO_PHOTO_ALBUM_ID,
  DEMO_PHOTO_SOURCE_ID,
  createPhotoSource,
  deletePhotoSource,
  demoPhotoAlbums,
  demoPhotoSource,
  displayAllowsPhotoAlbum,
  listPhotoAlbums,
  listPhotoSources,
  readCachedPhoto,
  verifyPhotoMediaSig,
} from './photoService.ts';
import {
  consumeOAuthFlow,
  createOAuthConnection,
  isOAuthProvider,
  listOAuthProviders,
  listRemoteCalendars,
  saveOAuthProviderConfig,
  startOAuthFlow,
  type OAuthConnectionRow,
} from './calendarOAuth.ts';
import { connectionProvider, isOAuthConnection, providerDisplayName } from './calendarProviders.ts';
import { activeApiKeyCount, apiDocsStatus, disableApiDocsIfNoKeys, isApiDocsEnabled, registerApiDocs, setApiDocsEnabled } from './apiDocs.ts';

const emailSchema = z.string().trim().toLowerCase().email();
const passwordSchema = z.string().min(10).max(200);
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const memberEmojiSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[^\u0000-\u001f\u007f]+$/)
  .refine((value) => isSingleGrapheme(value), { message: 'Use a single emoji or character.' });

function requireRateKey(key: string, limit: number, windowMs: number): void {
  if (!rateLimit(key, limit, windowMs)) {
    throw new HttpError(429, 'RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.');
  }
}

function requireRate(req: FastifyRequest, key: string, limit: number, windowMs: number): void {
  const ip = req.ip || 'unknown';
  requireRateKey(`${key}:${ip}`, limit, windowMs);
}

// Constant-work password check: verify against a dummy Argon2 hash when the
// email is unknown so response timing can't be used to enumerate accounts.
let dummyHashPromise: Promise<string> | null = null;
async function verifyLoginPassword(password: string, passwordHash: string | null | undefined): Promise<boolean> {
  const hash = passwordHash || (await (dummyHashPromise ??= hashPassword(randomToken(24))));
  const ok = await verifyPassword(password, hash);
  return ok && !!passwordHash;
}

// Revoke a member's other devices/sessions, API keys and outstanding MFA
// challenges after credential or security changes. The caller can keep its own
// current session (and optionally long-lived API keys for self-service password
// changes so integrations aren't disconnected).
function revokeAccess(memberId: string, keep: { deviceId?: string; sessionId?: string; keepApiKeys?: boolean } = {}): void {
  const ts = nowIso();
  if (keep.deviceId) {
    qRun('UPDATE devices SET revoked_at = ? WHERE member_id = ? AND id != ? AND revoked_at IS NULL', ts, memberId, keep.deviceId);
    qRun('DELETE FROM push_subscriptions WHERE device_id IN (SELECT id FROM devices WHERE member_id = ? AND id != ?)', memberId, keep.deviceId);
  } else {
    qRun('UPDATE devices SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', ts, memberId);
    qRun('DELETE FROM push_subscriptions WHERE device_id IN (SELECT id FROM devices WHERE member_id = ?)', memberId);
  }
  if (keep.sessionId) qRun('DELETE FROM sessions WHERE member_id = ? AND id != ?', memberId, keep.sessionId);
  else qRun('DELETE FROM sessions WHERE member_id = ?', memberId);
  if (!keep.keepApiKeys) {
    qRun('UPDATE api_keys SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', ts, memberId);
  }
  qRun('DELETE FROM mfa_challenges WHERE member_id = ?', memberId);
  disableApiDocsIfNoKeys();
}

function currentAdminSessionId(req: FastifyRequest): string | null {
  const cookies = ((req as any).cookies as Record<string, string> | undefined) || parseCookies(req.headers.cookie as string | undefined);
  const token = cookies['oppidum_session'];
  if (!token) return null;
  const row = qGet<any>('SELECT id FROM sessions WHERE token_hash = ?', hashToken(token));
  return row?.id || null;
}

function demoInfo() {
  if (!DEMO_MODE) return null;
  const rows = qAll<any>(
    `SELECT name, role, emoji, color FROM members
     WHERE kind = 'adult' AND active = 1 AND deleted_at IS NULL AND role IN ('admin', 'member')
     ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, created_at ASC`,
  );
  const seen = new Set<string>();
  const users: Array<{ role: 'admin' | 'member'; name: string; emoji: string; color: string }> = [];
  for (const row of rows) {
    if (seen.has(row.role)) continue;
    seen.add(row.role);
    users.push({ role: row.role, name: row.name, emoji: row.emoji || '🙂', color: row.color || '#E8AE1F' });
    if (users.length === 2) break;
  }
  return { enabled: true, reset_minutes: DEMO_RESET_MINUTES, users };
}

function publicBootstrap() {
  const configured = getSetting<boolean>('configured', false);
  return {
    configured,
    household: {
      name: getSetting<string>('household_name', 'Our household'),
      timezone: getSetting<string>('timezone', 'UTC'),
    },
    version: VERSION,
    vapidPublicKey: configured ? publicVapidKey() : null,
    external_sharing_enabled: !!getSetting<boolean>('external_sharing_enabled', false),
    demo: demoInfo(),
  };
}

function memberWithAdminFields(m: any) {
  return {
    ...publicMember(m),
    email: m.email || null,
    has_password: !!m.password_hash,
    has_totp: !!m.totp_enabled,
  };
}

function createMfaChallenge(memberId: string, kind: 'app' | 'admin', deviceName?: string | null, platform?: string | null): string {
  const token = randomToken(32);
  const now = Date.now();
  qRun(
    'INSERT INTO mfa_challenges (token_hash, member_id, kind, device_name, platform, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    hashToken(token),
    memberId,
    kind,
    deviceName || null,
    platform || null,
    new Date(now + 5 * 60_000).toISOString(),
    new Date(now).toISOString(),
  );
  return token;
}

function getMfaChallenge(token: string, kind: 'app' | 'admin'): any | null {
  const row = qGet<any>('SELECT * FROM mfa_challenges WHERE token_hash = ? AND kind = ?', hashToken(token), kind);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    qRun('DELETE FROM mfa_challenges WHERE token_hash = ?', row.token_hash);
    return null;
  }
  return row;
}

function consumeMfaChallenge(token: string): void {
  qRun('DELETE FROM mfa_challenges WHERE token_hash = ?', hashToken(token));
}

async function verifySecondFactor(member: any, codeRaw: string): Promise<boolean> {
  if (!member?.totp_secret_enc) return false;
  const clean = String(codeRaw || '').trim();
  if (/^\d{6}$/.test(clean.replace(/\s+/g, ''))) {
    try {
      const step = verifyTotpStep(decryptSecret(member.totp_secret_enc), clean.replace(/\s+/g, ''));
      if (step === null) return false;
      // Replay protection: each time step can be accepted at most once per member.
      const last = Number(qGet<any>('SELECT totp_last_step FROM members WHERE id = ?', member.id)?.totp_last_step || 0);
      if (step <= last) return false;
      const res = qRun('UPDATE members SET totp_last_step = ? WHERE id = ? AND COALESCE(totp_last_step, 0) < ?', step, member.id, step);
      return Number(res.changes) === 1;
    } catch {
      return false;
    }
  }
  // One-time recovery code (e.g. ABCD-EFGH). New codes use a keyed HMAC; legacy
  // unsalted SHA-256 hashes are still accepted and upgraded on first use.
  const norm = normalizeRecoveryCode(clean);
  if (norm.length < 6) return false;
  const keyed = hashRecoveryCode(norm);
  let row = qGet<any>('SELECT id FROM recovery_codes WHERE member_id = ? AND code_hash = ? AND used_at IS NULL LIMIT 1', member.id, keyed);
  if (!row) {
    row = qGet<any>('SELECT id FROM recovery_codes WHERE member_id = ? AND code_hash = ? AND used_at IS NULL LIMIT 1', member.id, sha256Hex(norm));
    if (row) qRun('UPDATE recovery_codes SET code_hash = ? WHERE id = ?', keyed, row.id);
  }
  if (!row) return false;
  const claimed = qRun('UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL', nowIso(), row.id);
  return Number(claimed.changes) === 1;
}

function rowDevice(d: any) {
  return {
    id: d.id,
    name: d.name,
    platform: d.platform || null,
    member_id: d.member_id,
    created_at: d.created_at,
    last_seen_at: d.last_seen_at || null,
    revoked_at: d.revoked_at || null,
  };
}

function rowApiKey(k: any) {
  return {
    id: k.id,
    member_id: k.member_id,
    name: k.name,
    scope: k.scope === 'admin' ? 'admin' : 'user',
    token_prefix: k.token_prefix,
    created_at: k.created_at,
    last_used_at: k.last_used_at || null,
    expires_at: k.expires_at || null,
    revoked_at: k.revoked_at || null,
  };
}

function createLoginSession(memberId: string, deviceName?: string | null, platform?: string | null) {
  const token = randomToken(32);
  const deviceId = newId();
  const ts = nowIso();
  const expiresAt = new Date(Date.now() + 90 * 86_400_000).toISOString();
  const name = (deviceName || 'Device').trim().slice(0, 80) || 'Device';
  qRun(
    `INSERT INTO devices (id, member_id, name, platform, token_hash, created_at, last_seen_at, expires_at, revoked_at, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)`,
    deviceId,
    memberId,
    name,
    platform || null,
    hashToken(token),
    ts,
    ts,
    expiresAt,
  );
  return {
    token,
    device: { id: deviceId, name, platform: platform || null, member_id: memberId, created_at: ts, last_seen_at: ts },
  };
}

const P = (req: FastifyRequest): Record<string, string> => ((req.params || {}) as Record<string, string>);

// Demo mode lets visitors rearrange the pre-paired `demo` display, but nothing
// else in the admin console. RSS widgets (server-side fetches) and external
// photo sources are refused here as well as in the UI.
function assertDemoBoardAllowed(board: unknown): void {
  if (!DEMO_MODE || !board || typeof board !== 'object') return;
  const widgets = (board as Record<string, any>).widgets;
  if (!Array.isArray(widgets)) return;
  for (const widget of widgets) {
    if (!widget || typeof widget !== 'object') continue;
    if (widget.type === 'rss') throw new HttpError(403, 'DEMO_DISABLED', 'RSS feed widgets are disabled in the demo.');
    if (widget.type === 'photos') {
      const sourceId = typeof widget.config?.sourceId === 'string' ? widget.config.sourceId.trim() : '';
      const albumId = typeof widget.config?.albumId === 'string' ? widget.config.albumId.trim() : '';
      if ((sourceId && sourceId !== DEMO_PHOTO_SOURCE_ID) || (albumId && albumId !== DEMO_PHOTO_ALBUM_ID)) {
        throw new HttpError(403, 'DEMO_DISABLED', 'Only the pretend Immich demo album can be used in the demo.');
      }
    }
  }
}

function requireDemoEditableDisplay(id: string): any {
  const row = resolveAdminDisplayProfile(id);
  if (DEMO_MODE && row.slug !== 'demo') {
    throw new HttpError(403, 'DEMO_DISABLED', 'Only the demo Big Screen can be edited in the demo.');
  }
  return row;
}

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  // The first-run interface submits a normal HTML form to POST /setup.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    const out: Record<string, string> = {};
    try {
      for (const [k, v] of new URLSearchParams(String(body || ''))) if (!(k in out)) out[k] = v;
      done(null, out);
    } catch {
      done(null, {});
    }
  });
  // Global baseline rate limit for every route; individual routes can override
  // via config.rateLimit, and sensitive handlers keep their stricter limits.
  await app.register(fastifyRateLimit, { global: true, max: 600, timeWindow: 60_000 });
  await registerApiDocs(app);
  // Track open SSE streams so shutdown can end them cleanly instead of waiting
  // for a browser tab to disconnect.
  const activeSseStreams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const close of activeSseStreams) close();
    activeSseStreams.clear();
  });
  // The Big Screen board runs in a sandboxed iframe (opaque origin), so its
  // read-only API allows token-authenticated cross-origin requests without
  // cookies. Tokens are scoped read-only and revoked from Admin → Displays.
  app.addHook('onSend', async (req, reply, payload) => {
    if (DEMO_MODE) {
      reply.header('X-Robots-Tag', 'noindex, nofollow');
      // Signed display photo media is immutable for the lifetime of the demo
      // generation and may be cached briefly; everything else stays no-store.
      if (!(req.url || '').startsWith('/api/display/photo/')) reply.header('Cache-Control', 'no-store');
    }
    if ((req.url || '').startsWith('/api/display/')) {
      reply.header('Access-Control-Allow-Origin', '*');
      reply.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Display-Token');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      reply.header('Access-Control-Max-Age', '600');
    }
    return payload;
  });

  app.addHook('onRequest', async (req, reply) => {
    if (DEMO_SEED_TOKEN && req.headers['x-demo-seed-token'] === DEMO_SEED_TOKEN) return;
    const message = demoBlockMessage(req.method, req.url || '');
    if (!message) return;
    return reply.code(403).send({ error: message, code: 'DEMO_DISABLED' });
  });

  // Block cross-site state-changing calls to the admin API (including login)
  // even if a browser were coaxed into sending a form/fetch.
  const expectedOrigin = new URL(APP_URL).origin;
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/api/admin/')) return;
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if ((origin && origin !== expectedOrigin) || site === 'cross-site') {
      return reply.code(403).send({ error: 'Security check failed. Refresh the admin page and try again.', code: 'ORIGIN_MISMATCH' });
    }
  });

  // -------------------------------------------------------------------------
  // Public: bootstrap, setup, join
  // -------------------------------------------------------------------------

  app.get('/api/version', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async () => VERSION);

  function authenticatedBootstrap(req: FastifyRequest, reply: FastifyReply) {
    if (readDeviceToken(req) || readApiKeyToken(req)) {
      const ctx = authDevice(req, reply);
      return ctx ? publicBootstrap() : null;
    }
    const admin = currentAdmin(req);
    if (!admin) {
      reply.code(401).send({ error: 'Sign in or send an API key to load bootstrap.', code: 'UNAUTHENTICATED' });
      return null;
    }
    return publicBootstrap();
  }

  app.get('/api/bootstrap', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const data = authenticatedBootstrap(req, reply);
    if (!data) return reply;
    return data;
  });

  // Minimal public demo info so the demo sign-in screen can offer its accounts.
  app.get('/api/demo/config', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (_req, reply) => {
    if (!DEMO_MODE) throw notFound('Not found.');
    reply.header('Cache-Control', 'no-store');
    return demoInfo();
  });

  app.post('/api/demo/login', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!DEMO_MODE) throw notFound('Not found.');
    requireRate(req, 'demo-login', 120, 10 * 60_000);
    const body = z
      .object({
        role: z.enum(['admin', 'member']),
        deviceName: z.string().trim().max(80).optional(),
        platform: z.string().max(60).optional(),
      })
      .parse(req.body || {});
    const member = qGet<any>(
      `SELECT * FROM members WHERE role = ? AND kind = 'adult' AND active = 1 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`,
      body.role,
    );
    if (!member) throw new HttpError(503, 'DEMO_NOT_READY', 'The demo is still starting. Refresh in a moment.');
    const fallbackName = body.role === 'admin' ? 'Demo admin' : 'Demo member';
    const login = createLoginSession(member.id, body.deviceName || fallbackName, body.platform || 'demo');
    let csrfToken: string | null = null;
    if (member.role === 'admin') {
      ({ csrfToken } = createAdminSession(req, reply, member.id));
    } else {
      clearAdminSession(req, reply);
    }
    reply.header('Cache-Control', 'no-store');
    return {
      token: login.token,
      device: login.device,
      member: publicMember(member),
      ...(csrfToken ? { csrfToken } : {}),
    };
  });

  // Demo-mode pre-paired Big Screen: any visitor can open /display without
  // pairing. Issues/reuses one read-only token for the seeded `demo` profile.
  app.get('/api/demo/display', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (_req, reply) => {
    if (!DEMO_MODE) throw notFound('Not found.');
    const session = getDemoDisplaySession();
    reply.header('Cache-Control', 'no-store');
    if (!session) throw new HttpError(503, 'DEMO_DISPLAY_NOT_READY', 'The demo Big Screen is still starting. Refresh in a moment.');
    return session;
  });

  // ---- Display shell, core Big Screen assets and pairing ------------------
  const sendDisplayShell = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.header('Cache-Control', 'no-cache').header('Content-Type', 'text/html; charset=utf-8').send(DISPLAY_SHELL_HTML);
  app.get('/display', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, sendDisplayShell);
  app.get('/display/', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, sendDisplayShell);
  app.get('/display/shell.js', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (_req, reply) =>
    reply
      .header('Cache-Control', 'no-cache')
      .header('Content-Type', 'text/javascript; charset=utf-8')
      .send(DISPLAY_SHELL_JS),
  );

  app.get('/display/:slug', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, sendDisplayShell);

  app.get('/display/app/*', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const splat = String((req.params as any)['*'] || '');
    const asset = resolveDisplayAsset(splat || 'index.html');
    reply
      .header('Content-Type', asset.contentType)
      .header('Cache-Control', asset.cacheControl)
      .header('Content-Security-Policy', DISPLAY_ASSET_CSP)
      .header('X-Frame-Options', 'SAMEORIGIN');
    return reply.send(fs.createReadStream(asset.filePath));
  });

  app.options('/api/display/*', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (_req, reply) => reply.code(204).send());

  app.post('/api/display/pair/start', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'display-pair-start', 30, 10 * 60_000);
    const body = z
      .object({ addon_id: z.string().optional(), name: z.string().trim().max(80).optional(), slug: z.string().trim().max(80).optional() })
      .parse(req.body || {});
    if (body.addon_id && body.addon_id !== CORE_DISPLAY_ID) throw notFound('Display not found.');
    reply.header('Cache-Control', 'no-store');
    return startDisplayPairing(body.name, body.slug);
  });

  app.post('/api/display/pair/poll', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'display-pair-poll', 240, 10 * 60_000);
    const body = z.object({ pairing_id: z.string().trim().min(1).max(80), poll_token: z.string().trim().min(1).max(200) }).parse(req.body || {});
    reply.header('Cache-Control', 'no-store');
    return pollDisplayPairing(body.pairing_id, body.poll_token);
  });

  function displayCtxFromRequest(req: FastifyRequest, reply: FastifyReply) {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const headerToken = typeof req.headers['x-display-token'] === 'string' ? (req.headers['x-display-token'] as string).trim() : '';
    const token = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : headerToken;
    const ctx = resolveDisplayToken(token);
    if (!ctx) {
      reply.header('Cache-Control', 'no-store').code(401).send({ error: 'This display is not paired or was revoked.', code: 'DISPLAY_TOKEN_INVALID' });
      return null;
    }
    return ctx;
  }

  app.get('/api/display/me', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = displayCtxFromRequest(req, reply);
    if (!ctx) return reply;
    reply.header('Cache-Control', 'no-store');
    return {
      server_time: nowIso(),
      cursor: currentSeq(),
      household: {
        name: getSetting<string>('household_name', 'Our household'),
        timezone: getSetting<string>('timezone', 'UTC'),
      },
      display: {
        id: ctx.profile.id,
        name: ctx.profile.name,
        slug: ctx.profile.slug,
        device_id: ctx.device?.id || null,
        device_name: ctx.device?.name || null,
        view_member_id: ctx.profile.view_member_id || null,
        view_member_name: ctx.viewMember?.name || null,
      },
    };
  });

  app.get('/api/display/snapshot', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = displayCtxFromRequest(req, reply);
    if (!ctx) return reply;
    const query = req.query as Record<string, unknown>;
    reply.header('Cache-Control', 'no-store');
    return buildDisplaySnapshotWithWeather(ctx, {
      from: typeof query.from === 'string' ? query.from : undefined,
      to: typeof query.to === 'string' ? query.to : undefined,
    });
  });

  app.get('/api/display/photo/:displayId/:sourceId/:albumId/:assetId', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'display-photo', 3000, 10 * 60_000);
    const { displayId, sourceId, albumId, assetId } = P(req) as Record<string, string>;
    const sig = typeof req.query === 'object' && req.query && typeof (req.query as any).sig === 'string' ? String((req.query as any).sig) : '';
    if (!verifyPhotoMediaSig(displayId, sourceId, albumId, sig)) throw notFound('Photo not found.');
    const profile = qGet<any>('SELECT id FROM display_profiles WHERE id = ? AND addon_id = ?', displayId, CORE_DISPLAY_ID);
    if (!profile) throw notFound('Photo not found.');
    const activeDevice = qGet<any>('SELECT id FROM display_tokens WHERE profile_id = ? AND revoked_at IS NULL LIMIT 1', displayId);
    if (!activeDevice) throw notFound('Photo not found.');
    if (!displayAllowsPhotoAlbum(displayId, sourceId, albumId)) throw notFound('Photo not found.');
    const media = await readCachedPhoto(sourceId, albumId, assetId);
    if (!media) throw notFound('Photo not found.');
    return reply
      .header('Content-Type', media.mime)
      .header('Cache-Control', 'private, max-age=300')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(media.buffer);
  });

  app.post('/setup', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'setup', 10, 10 * 60_000);
    const wantsJson = String(req.headers['content-type'] || '').includes('application/json');
    if (getSetting<boolean>('configured', false)) {
      if (wantsJson) throw conflict('Oppidum is already set up. Sign in to the admin console instead.');
      return reply.code(303).redirect('/');
    }
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const site = req.headers['sec-fetch-site'];
    // Referrer-Policy: no-referrer can make Chrome send Origin: null on a
    // same-origin form post, so HTML forms are protected by a SameSite setup
    // cookie set when GET /setup is served instead.
    const badOrigin = !!origin && origin !== 'null' && origin !== expectedOrigin;
    if (badOrigin || site === 'cross-site') {
      throw forbidden('Security check failed. Reload the setup page and try again.', 'ORIGIN_MISMATCH');
    }
    if (!wantsJson && parseCookies(req.headers.cookie as string | undefined)['oppidum_setup'] !== '1') {
      throw forbidden('Setup session expired. Reload the setup page and try again.', 'SETUP_SESSION_REQUIRED');
    }
    try {
      const body = z
        .object({
          householdName: z.string().trim().min(1).max(80),
          timezone: z.string().trim().min(1).max(80),
          adminName: z.string().trim().min(1).max(80),
          adminEmail: emailSchema,
          password: passwordSchema,
          weatherLocation: z.string().trim().max(120).optional(),
        })
        .parse(req.body || {});
      if (!isValidTimezone(body.timezone)) throw badRequest('Pick a valid timezone, e.g. Europe/London.');
      if (qGet<any>('SELECT id FROM members LIMIT 1')) {
        throw conflict('Oppidum is already set up.');
      }
      let householdWeather: Awaited<ReturnType<typeof geocodePlace>> = null;
      const weatherQuery = (body.weatherLocation || '').trim();
      if (weatherQuery) {
        if (weatherQuery.length < 2) throw badRequest('Enter a town or city for the weather location, or leave it blank.');
        try {
          householdWeather = await geocodePlace(weatherQuery);
        } catch {
          throw new HttpError(502, 'GEOCODING_UNAVAILABLE', 'Could not look up that place right now. Leave the weather location blank or try again.');
        }
        if (!householdWeather) throw new HttpError(422, 'PLACE_NOT_FOUND', 'Could not find that place. Try a nearby town or city, or leave it blank.');
      }
      const password_hash = await hashPassword(body.password);
      // Re-check after the async hash so two concurrent setup requests can't both
      // create an admin (everything below is synchronous).
      if (getSetting<boolean>('configured', false) || qGet<any>('SELECT id FROM members LIMIT 1')) {
        throw conflict('Oppidum is already set up.');
      }
      const slug = slugify(body.adminName);
      const admin = createEntity('member', {
        id: newId(),
        name: body.adminName,
        slug,
        kind: 'adult',
        role: 'admin',
        email: body.adminEmail,
        color: MEMBER_COLORS[0],
        emoji: MEMBER_EMOJIS[0],
        active: true,
        password_hash,
      });
      setSetting('configured', true);
      setSetting('household_name', body.householdName);
      setSetting('timezone', body.timezone);
      setSetting('external_sharing_enabled', false);
      setSetting('default_event_reminder', 30);
      setSetting('default_task_reminder', 60);
      setHouseholdWeatherLocation(householdWeather);
      publicVapidKey();

      // Seed an inviting starting point: a native Family calendar and a Shopping list.
      createEntity('calendar', {
        id: newId(),
        name: 'Family',
        color: '#E8AE1F',
        kind: 'native',
        connection_id: null,
        href: null,
        sort: 1,
      });
      createEntity('list', {
        id: newId(),
        name: 'Shopping',
        color: '#0E8F8B',
        icon: '🛒',
        sort: 1,
      });
      announce();
      const { csrfToken } = createAdminSession(req, reply, admin.id);
      if (wantsJson) return { ok: true, csrfToken, member: publicMember(admin), household_weather_location: householdWeather?.name || null };
      return reply.code(303).redirect('/admin');
    } catch (err) {
      if (wantsJson) throw err;
      const message =
        err instanceof HttpError
          ? err.message
          : err instanceof z.ZodError
            ? err.issues.map((i) => i.message).join(' ')
            : 'Could not finish setup. Check the fields and try again.';
      return reply.code(303).redirect(`/setup?error=${encodeURIComponent(message)}`);
    }
  });

  app.post('/api/admin/login', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'login', 20, 10 * 60_000);
    const body = z.object({ email: z.string().trim().min(1), password: z.string().min(1) }).parse(req.body);
    requireRateKey(`admin-login:acct:${sha256Hex(body.email.trim().toLowerCase())}`, 10, 10 * 60_000);
    const member = qGet<any>(
      'SELECT * FROM members WHERE lower(email) = lower(?) AND role = ? AND active = 1 AND deleted_at IS NULL LIMIT 1',
      body.email,
      'admin',
    );
    const ok = await verifyLoginPassword(body.password, member?.password_hash);
    if (!ok) throw new HttpError(401, 'LOGIN_FAILED', 'Email or password is incorrect.');
    if (member.totp_enabled) {
      const mfaToken = createMfaChallenge(member.id, 'admin');
      return { mfa_required: true, mfaToken };
    }
    const { csrfToken } = createAdminSession(req, reply, member.id);
    return { ok: true, csrfToken, member: memberWithAdminFields(member) };
  });

  app.post('/api/admin/login/totp', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'admin-totp', 30, 10 * 60_000);
    const body = z.object({ mfaToken: z.string().min(1), code: z.string().trim().min(4).max(32) }).parse(req.body);
    requireRateKey(`admin-totp-challenge:${sha256Hex(body.mfaToken)}`, 5, 5 * 60_000);
    const challenge = getMfaChallenge(body.mfaToken, 'admin');
    if (!challenge) throw new HttpError(401, 'MFA_EXPIRED', 'That sign-in attempt expired. Please sign in again.');
    const member = getEntity('member', challenge.member_id);
    if (!member || member.deleted_at || !member.active || member.role !== 'admin') {
      consumeMfaChallenge(body.mfaToken);
      throw new HttpError(401, 'LOGIN_FAILED', 'Email or password is incorrect.');
    }
    if (!(await verifySecondFactor(member, body.code))) {
      throw new HttpError(401, 'TOTP_FAILED', 'That code didn’t work. Try again.');
    }
    consumeMfaChallenge(body.mfaToken);
    const { csrfToken } = createAdminSession(req, reply, member.id);
    return { ok: true, csrfToken, member: memberWithAdminFields(getEntity('member', member.id)) };
  });

  app.post('/api/admin/logout', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    clearAdminSession(req, reply);
    return { ok: true };
  });

  app.get('/api/admin/session', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req) => {
    const admin = currentAdmin(req);
    if (!admin) return { authenticated: false };
    const cookies = (req as any).cookies || {};
    return { authenticated: true, member: memberWithAdminFields(admin), csrfToken: cookies['oppidum_csrf'] || null };
  });

  app.post('/api/auth/register', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'register', 30, 10 * 60_000);
    const body = z
      .object({
        code: z.string().min(1),
        name: z.string().trim().min(1).max(80),
        email: emailSchema,
        password: passwordSchema,
        deviceName: z.string().trim().max(80).optional(),
        platform: z.string().max(60).optional(),
      })
      .parse(req.body);
    const code = normalizeInviteCode(body.code);
    const inv = qGet<any>('SELECT * FROM invites WHERE code = ?', code);
    if (!inv) throw notFound('That invite code wasn’t found. Check the code and try again.');
    if (inv.revoked_at) throw forbidden('This invite has been revoked.', 'INVITE_REVOKED');
    if (inv.expires_at && new Date(inv.expires_at).getTime() <= Date.now()) throw forbidden('This invite has expired.', 'INVITE_EXPIRED');
    if (inv.uses >= inv.max_uses) throw forbidden('This invite has already been used the maximum number of times.', 'INVITE_USED');
    const dup = qGet<any>('SELECT id FROM members WHERE lower(email) = lower(?) AND deleted_at IS NULL LIMIT 1', body.email);
    if (dup) throw conflict('An account with that email already exists. Try signing in instead.', 'EMAIL_IN_USE');
    const password_hash = await hashPassword(body.password);
    // Re-check after the async password hash so two simultaneous registrations can't over-use an invite or email.
    const invNow = qGet<any>('SELECT * FROM invites WHERE id = ?', inv.id);
    if (!invNow || invNow.revoked_at || (invNow.expires_at && new Date(invNow.expires_at).getTime() <= Date.now()) || invNow.uses >= invNow.max_uses) {
      throw forbidden('This invite is no longer valid.', 'INVITE_USED');
    }
    if (qGet<any>('SELECT id FROM members WHERE lower(email) = lower(?) AND deleted_at IS NULL LIMIT 1', body.email)) {
      throw conflict('An account with that email already exists. Try signing in instead.', 'EMAIL_IN_USE');
    }
    const memberId = newId();
    const ts = nowIso();
    const member = createEntity('member', {
      id: memberId,
      name: body.name,
      slug: uniqueSlug(body.name),
      kind: 'adult',
      role: 'member',
      email: body.email.toLowerCase(),
      password_hash,
      color: MEMBER_COLORS[Math.floor(Math.random() * MEMBER_COLORS.length)],
      emoji: MEMBER_EMOJIS[Math.floor(Math.random() * MEMBER_EMOJIS.length)],
      active: true,
    });
    qRun('UPDATE invites SET uses = uses + 1 WHERE id = ?', inv.id);
    qRun('INSERT INTO invite_redemptions (id, invite_id, member_id, created_at) VALUES (?, ?, ?, ?)', newId(), inv.id, memberId, ts);
    const login = createLoginSession(memberId, body.deviceName, body.platform);
    announce();
    return { token: login.token, device: login.device, member: publicMember(member) };
  });

  app.post('/api/auth/login', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'auth-login', 25, 10 * 60_000);
    const body = z
      .object({
        email: z.string().trim().min(1).max(200),
        password: z.string().min(1).max(200),
        deviceName: z.string().trim().max(80).optional(),
        platform: z.string().max(60).optional(),
      })
      .parse(req.body);
    requireRateKey(`auth-login:acct:${sha256Hex(body.email.trim().toLowerCase())}`, 10, 10 * 60_000);
    const member = qGet<any>(
      "SELECT * FROM members WHERE lower(email) = lower(?) AND kind = 'adult' AND active = 1 AND deleted_at IS NULL LIMIT 1",
      body.email,
    );
    const ok = await verifyLoginPassword(body.password, member?.password_hash);
    if (!ok) throw new HttpError(401, 'LOGIN_FAILED', 'Email or password is incorrect.');
    if (member.totp_enabled) {
      const mfaToken = createMfaChallenge(member.id, 'app', body.deviceName, body.platform);
      return { mfa_required: true, mfaToken };
    }
    const login = createLoginSession(member.id, body.deviceName, body.platform);
    return { token: login.token, device: login.device, member: publicMember(member) };
  });

  app.post('/api/auth/login/totp', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'auth-totp', 30, 10 * 60_000);
    const body = z
      .object({
        mfaToken: z.string().min(1),
        code: z.string().trim().min(4).max(32),
        deviceName: z.string().trim().max(80).optional(),
        platform: z.string().max(60).optional(),
      })
      .parse(req.body);
    requireRateKey(`auth-totp-challenge:${sha256Hex(body.mfaToken)}`, 5, 5 * 60_000);
    const challenge = getMfaChallenge(body.mfaToken, 'app');
    if (!challenge) throw new HttpError(401, 'MFA_EXPIRED', 'That sign-in attempt expired. Please sign in again.');
    const member = getEntity('member', challenge.member_id);
    if (!member || member.deleted_at || !member.active || member.kind !== 'adult') {
      consumeMfaChallenge(body.mfaToken);
      throw new HttpError(401, 'LOGIN_FAILED', 'Email or password is incorrect.');
    }
    if (!(await verifySecondFactor(member, body.code))) {
      throw new HttpError(401, 'TOTP_FAILED', 'That code didn’t work. Try again.');
    }
    consumeMfaChallenge(body.mfaToken);
    const login = createLoginSession(member.id, body.deviceName || challenge.device_name, body.platform || challenge.platform);
    return { token: login.token, device: login.device, member: publicMember(member) };
  });

  app.post('/api/auth/logout', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    qRun('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), ctx.device.id);
    qRun('DELETE FROM push_subscriptions WHERE device_id = ?', ctx.device.id);
    return { ok: true };
  });

  app.post('/api/auth/passkey/options', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req) => {
    requireRate(req, 'passkey-options', 60, 10 * 60_000);
    const { rpID } = webauthnConfig();
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    const flowId = putFlow('webauthn-auth', { challenge: options.challenge });
    return { flowId, options };
  });

  app.post('/api/auth/passkey/login', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'passkey-login', 30, 10 * 60_000);
    const body = z
      .object({
        flowId: z.string().min(1),
        response: z.record(z.string(), z.any()),
        deviceName: z.string().trim().max(80).optional(),
        platform: z.string().max(60).optional(),
      })
      .parse(req.body);
    const flow = takeFlow(body.flowId, 'webauthn-auth');
    if (!flow) throw new HttpError(401, 'PASSKEY_EXPIRED', 'That passkey sign-in expired. Please try again.');
    const credId = body.response?.id;
    if (typeof credId !== 'string') throw new HttpError(401, 'PASSKEY_UNKNOWN', 'That passkey isn’t recognised here.');
    const credRow = qGet<any>('SELECT * FROM webauthn_credentials WHERE credential_id = ?', credId);
    if (!credRow) throw new HttpError(401, 'PASSKEY_UNKNOWN', 'That passkey isn’t recognised here.');
    const member = getEntity('member', credRow.member_id);
    if (!member || member.deleted_at || !member.active || member.kind !== 'adult') {
      throw new HttpError(401, 'PASSKEY_UNKNOWN', 'That passkey isn’t recognised here.');
    }
    const { rpID, expectedOrigin } = webauthnConfig();
    let verification: any;
    try {
      verification = await verifyAuthenticationResponse({
        response: body.response as any,
        expectedChallenge: flow.challenge,
        expectedOrigin,
        expectedRPID: rpID,
        credential: {
          id: credRow.credential_id,
          publicKey: new Uint8Array(Buffer.from(credRow.public_key, 'base64url')),
          counter: Number(credRow.counter) || 0,
          transports: JSON.parse(credRow.transports || '[]'),
        },
        requireUserVerification: true,
      });
    } catch {
      verification = { verified: false };
    }
    if (!verification.verified) throw new HttpError(401, 'PASSKEY_FAILED', 'That passkey couldn’t be verified. Please try again.');
    qRun(
      'UPDATE webauthn_credentials SET counter = ?, last_used_at = ? WHERE id = ?',
      Number(verification.authenticationInfo?.newCounter ?? 0),
      nowIso(),
      credRow.id,
    );
    const login = createLoginSession(member.id, body.deviceName || 'Passkey device', body.platform);
    return { token: login.token, device: login.device, member: publicMember(member) };
  });

  app.post('/api/me/password', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    requireRateKey(`me-password:member:${ctx.member.id}`, 10, 10 * 60_000);
    const body = z.object({ current: z.string().min(1).max(200), new: passwordSchema }).parse(req.body);
    const m = getEntity('member', ctx.member.id);
    if (!m || !m.password_hash || !(await verifyPassword(body.current, m.password_hash))) {
      throw badRequest('Your current password is incorrect.');
    }
    updateEntity('member', m.id, { password_hash: await hashPassword(body.new) });
    revokeAccess(m.id, { deviceId: ctx.device.id, keepApiKeys: true });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Device API
  // -------------------------------------------------------------------------

  app.get('/api/me', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const { device, member } = ctx;
    return {
      device: {
        id: device.id,
        name: device.name,
        platform: device.platform || null,
        member_id: device.member_id,
        created_at: device.created_at,
        last_seen_at: device.last_seen_at || null,
      },
      member: publicMember(member, { includeLocation: true }),
      email: member.email || null,
      household: {
        name: getSetting<string>('household_name', 'Our household'),
        timezone: getSetting<string>('timezone', 'UTC'),
      },
      default_calendar_id: getSetting<string | null>('default_calendar_id', null),
      household_weather_location: getHouseholdWeatherLocation()?.name || null,
      settings: {
        external_sharing_enabled: !!getSetting<boolean>('external_sharing_enabled', false),
        default_event_reminder: Number(getSetting<number>('default_event_reminder', 30)),
        default_task_reminder: Number(getSetting<number>('default_task_reminder', 60)),
      },
    };
  });

  app.get('/api/members', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const members = qAll<any>('SELECT * FROM members WHERE deleted_at IS NULL ORDER BY kind DESC, created_at ASC').map((m) => publicMember(m));
    return { members };
  });

  app.put('/api/me/weatherlocation', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const body = z.object({ query: z.string().trim().min(2).max(100) }).parse(req.body);
    let hit;
    try {
      hit = await geocodePlace(body.query);
    } catch {
      throw new HttpError(502, 'GEOCODING_UNAVAILABLE', 'Could not look up that place right now. Check the connection and try a nearby town or city.');
    }
    if (!hit) throw new HttpError(422, 'PLACE_NOT_FOUND', 'Could not find that place. Try a nearby town or city.');
    const updated = updateEntity('member', ctx.member.id, {
      location_name: hit.name,
      latitude: hit.latitude,
      longitude: hit.longitude,
    });
    announce();
    return { ok: true, member: publicMember(updated, { includeLocation: true }) };
  });

  app.delete('/api/me/weatherlocation', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const updated = updateEntity('member', ctx.member.id, {
      location_name: null,
      latitude: null,
      longitude: null,
    });
    announce();
    return { ok: true, member: publicMember(updated, { includeLocation: true }) };
  });

  const colourThemeSchema = z.enum(COLOUR_THEMES.map((t) => t.id) as [ColourThemeId, ...ColourThemeId[]]);

  app.put('/api/me/colour-theme', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const body = z.object({ colour_theme: colourThemeSchema }).parse(req.body);
    const updated = updateEntity('member', ctx.member.id, { colour_theme: body.colour_theme });
    announce();
    return { ok: true, member: publicMember(updated, { includeLocation: true }) };
  });

  app.put('/api/me/profile', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const body = z
      .object({ emoji: memberEmojiSchema.optional(), color: hexColorSchema.optional() })
      .refine((b) => b.emoji !== undefined || b.color !== undefined, { message: 'Pick an emoji or colour to change.' })
      .parse(req.body);
    const patch: Record<string, any> = {};
    if (body.emoji !== undefined) patch.emoji = body.emoji;
    if (body.color !== undefined) patch.color = body.color;
    const updated = updateEntity('member', ctx.member.id, patch);
    announce();
    return { ok: true, member: publicMember(updated, { includeLocation: true }) };
  });

  app.get('/api/categories', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const rows = qAll<any>('SELECT * FROM categories WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC');
    return { categories: rows.map((c) => toClientRecord('category', decodeRow('category', c))) };
  });

  app.post('/api/categories', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    if (DEMO_MODE) {
      requireRate(req, 'demo-taxonomy', 120, 60_000);
      enforceDemoEntityLimit('category');
    }
    const body = z
      .object({
        name: z.string().trim().min(1).max(60),
        color: hexColorSchema.optional(),
        icon: z.string().trim().min(1).max(8).optional(),
      })
      .parse(req.body);
    const rec = createCategoryForActor(ctx.member, body);
    announce();
    return { category: toClientRecord('category', rec) };
  });

  app.get('/api/labels', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const rows = qAll<any>('SELECT * FROM labels WHERE deleted_at IS NULL ORDER BY name ASC');
    return { labels: rows.map((l) => toClientRecord('label', decodeRow('label', l))) };
  });

  app.post('/api/labels', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    if (DEMO_MODE) {
      requireRate(req, 'demo-taxonomy', 120, 60_000);
      enforceDemoEntityLimit('label');
    }
    const body = z
      .object({
        name: z.string().trim().min(1).max(40),
        color: hexColorSchema.optional(),
      })
      .parse(req.body);
    const rec = createLabelForActor(ctx.member, body);
    announce();
    return { label: toClientRecord('label', rec) };
  });

  // ---- Personal API keys (browser device session only) ---------------------
  app.get('/api/me/api-keys', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const rows = qAll<any>('SELECT * FROM api_keys WHERE member_id = ? ORDER BY created_at DESC LIMIT 100', ctx.member.id);
    return { keys: rows.map(rowApiKey) };
  });

  app.post('/api/me/api-keys', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    requireRateKey(`api-key-create:member:${ctx.member.id}`, 20, 10 * 60_000);
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        scope: z.enum(['user', 'admin']).default('user'),
        expires_in_days: z.number().int().min(1).max(3650).nullable().optional(),
      })
      .parse(req.body);
    if (body.scope === 'admin' && ctx.member.role !== 'admin') {
      throw forbidden('Only admins can create an admin API key.', 'ADMIN_REQUIRED');
    }
    disableApiDocsIfNoKeys();
    const ts = nowIso();
    const activeCount = Number(
      qGet<any>(
        'SELECT COUNT(*) AS c FROM api_keys WHERE member_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)',
        ctx.member.id,
        ts,
      )?.c || 0,
    );
    if (activeCount >= 20) throw conflict('You already have 20 active API keys. Revoke one before making another.', 'API_KEY_LIMIT');
    const token = `opp_${randomToken(32)}`;
    const id = newId();
    const expiresAt = body.expires_in_days ? new Date(Date.now() + body.expires_in_days * 86_400_000).toISOString() : null;
    qRun(
      `INSERT INTO api_keys (id, member_id, name, scope, token_prefix, token_hash, created_at, last_used_at, expires_at, revoked_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, 1)`,
      id,
      ctx.member.id,
      body.name,
      body.scope,
      token.slice(0, 12),
      hashApiKeyToken(token),
      ts,
      expiresAt,
    );
    const row = qGet<any>('SELECT * FROM api_keys WHERE id = ?', id);
    return { api_key: rowApiKey(row), token };
  });

  app.delete('/api/me/api-keys/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const key = qGet<any>('SELECT id FROM api_keys WHERE id = ? AND member_id = ?', P(req).id, ctx.member.id);
    if (!key) throw notFound('API key not found.');
    qRun('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), key.id);
    disableApiDocsIfNoKeys();
    return { ok: true };
  });

  app.get('/api/weather', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const m = getEntity('member', ctx.member.id);
    const location = resolveWeatherLocation(m);
    if (!location) {
      return { weather: null, reason: 'no_location' };
    }
    const weather = await fetchWeather(location.latitude, location.longitude, location.name);
    return { weather };
  });

  app.get('/api/me/security', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const m = getEntity('member', ctx.member.id);
    if (!m) return reply;
    const passkeys = qAll<any>(
      'SELECT id, name, created_at, last_used_at FROM webauthn_credentials WHERE member_id = ? ORDER BY created_at ASC',
      m.id,
    );
    const remaining = Number(qGet<any>('SELECT COUNT(*) AS c FROM recovery_codes WHERE member_id = ? AND used_at IS NULL', m.id)?.c || 0);
    return { totp_enabled: !!m.totp_enabled, recovery_codes_remaining: remaining, passkeys };
  });

  app.post('/api/me/totp/setup', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const m = getEntity('member', ctx.member.id);
    if (!m) return reply;
    if (m.totp_enabled) throw conflict('Two-factor authentication is already on. Turn it off first to set up a new authenticator.', 'TOTP_ALREADY_ENABLED');
    const secret = generateTotpSecret();
    updateEntity('member', m.id, { totp_secret_enc: encryptSecret(secret), totp_enabled: false });
    return { secret, otpauth_url: otpauthUrl(secret, m.email || m.name) };
  });

  app.post('/api/me/totp/confirm', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    requireRateKey(`totp-confirm:member:${ctx.member.id}`, 10, 10 * 60_000);
    const body = z.object({ code: z.string().trim().min(6).max(12) }).parse(req.body);
    const m = getEntity('member', ctx.member.id);
    if (!m || !m.totp_secret_enc) throw badRequest('Start authenticator setup first.', 'TOTP_NOT_SET_UP');
    if (m.totp_enabled) throw conflict('Two-factor authentication is already on.', 'TOTP_ALREADY_ENABLED');
    let ok = false;
    try {
      ok = verifyTotp(decryptSecret(m.totp_secret_enc), body.code);
    } catch {
      ok = false;
    }
    if (!ok) throw new HttpError(400, 'TOTP_INVALID', 'That code didn’t match. Check your authenticator app and try again.');
    updateEntity('member', m.id, { totp_enabled: true });
    qRun('UPDATE members SET totp_last_step = NULL WHERE id = ?', m.id);
    const codes = generateRecoveryCodes(8);
    qRun('DELETE FROM recovery_codes WHERE member_id = ?', m.id);
    const ts = nowIso();
    for (const c of codes) {
      qRun(
        'INSERT INTO recovery_codes (id, member_id, code_hash, used_at, created_at) VALUES (?, ?, ?, NULL, ?)',
        newId(),
        m.id,
        hashRecoveryCode(normalizeRecoveryCode(c)),
        ts,
      );
    }
    return { ok: true, recovery_codes: codes };
  });

  app.post('/api/me/totp/disable', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    requireRateKey(`totp-disable:member:${ctx.member.id}`, 10, 10 * 60_000);
    const body = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
    const m = getEntity('member', ctx.member.id);
    if (!m || !m.password_hash || !(await verifyPassword(body.password, m.password_hash))) {
      throw badRequest('Your password is incorrect.');
    }
    updateEntity('member', m.id, { totp_enabled: false, totp_secret_enc: null });
    qRun('UPDATE members SET totp_last_step = NULL WHERE id = ?', m.id);
    qRun('DELETE FROM recovery_codes WHERE member_id = ?', m.id);
    qRun('DELETE FROM mfa_challenges WHERE member_id = ?', m.id);
    return { ok: true };
  });

  app.post('/api/me/passkeys/options', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const { rpID, rpName } = webauthnConfig();
    const existing = qAll<any>('SELECT credential_id, transports FROM webauthn_credentials WHERE member_id = ?', ctx.member.id);
    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userName: ctx.member.email || ctx.member.slug,
      userDisplayName: ctx.member.name,
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: JSON.parse(c.transports || '[]') })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
    const flowId = putFlow('webauthn-reg', { challenge: options.challenge, memberId: ctx.member.id });
    return { flowId, options };
  });

  app.post('/api/me/passkeys', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const body = z
      .object({
        flowId: z.string().min(1),
        response: z.record(z.string(), z.any()),
        name: z.string().trim().max(60).optional(),
      })
      .parse(req.body);
    const flow = takeFlow(body.flowId, 'webauthn-reg');
    if (!flow || flow.memberId !== ctx.member.id) throw badRequest('Passkey setup expired. Try again.', 'PASSKEY_EXPIRED');
    const { rpID, expectedOrigin } = webauthnConfig();
    let verification: any;
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as any,
        expectedChallenge: flow.challenge,
        expectedOrigin,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
    } catch {
      throw badRequest('Could not verify that passkey. Please try again.', 'PASSKEY_FAILED');
    }
    if (!verification.verified || !verification.registrationInfo?.credential) {
      throw badRequest('Could not verify that passkey. Please try again.', 'PASSKEY_FAILED');
    }
    const cred = verification.registrationInfo.credential;
    if (qGet<any>('SELECT id FROM webauthn_credentials WHERE credential_id = ?', cred.id)) {
      throw conflict('That passkey is already registered.', 'PASSKEY_EXISTS');
    }
    const id = newId();
    const ts = nowIso();
    const name = (body.name || '').trim().slice(0, 60) || 'Passkey';
    qRun(
      'INSERT INTO webauthn_credentials (id, member_id, credential_id, public_key, counter, transports, name, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)',
      id,
      ctx.member.id,
      cred.id,
      Buffer.from(cred.publicKey).toString('base64url'),
      Number(cred.counter) || 0,
      JSON.stringify(cred.transports || []),
      name,
      ts,
    );
    return { ok: true, passkey: { id, name, created_at: ts, last_used_at: null } };
  });

  app.delete('/api/me/passkeys/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const row = qGet<any>('SELECT id FROM webauthn_credentials WHERE id = ? AND member_id = ?', P(req).id, ctx.member.id);
    if (!row) throw notFound('Passkey not found.');
    qRun('DELETE FROM webauthn_credentials WHERE id = ?', row.id);
    return { ok: true };
  });

  app.get('/api/sync/pull', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const since = Number((req.query as any).since || 0);
    return pullForMember(publicMember(ctx.member), since);
  });

  app.post('/api/sync/push', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const body = z.object({ ops: z.array(z.record(z.string(), z.any())).max(500) }).parse(req.body);
    if (DEMO_MODE) {
      requireRate(req, 'demo-sync-push', 180, 60_000);
      validateDemoSyncOps(body.ops as Array<Record<string, any>>);
    }
    return applySyncPush(publicMember(ctx.member), ctx.device.id, body.ops as any);
  });

  app.post('/api/events/ticket', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    requireRate(req, 'sse-ticket', 120, 60_000);
    return { ticket: createSseTicket(ctx.device.id, ctx.member.id), expires_in: 60 };
  });

  app.get('/api/events', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    // SSE change stream. EventSource can't set headers, so the browser first
    // exchanges its device token for a 60s single-use ticket and passes that
    // in the URL instead of the long-lived token.
    let ctx: { device: any; member: any } | null = null;
    const query = req.query as Record<string, unknown>;
    if (typeof query?.ticket === 'string' && query.ticket) {
      const ticket = takeSseTicket(query.ticket);
      if (ticket && deviceStillValid(ticket.deviceId, ticket.memberId)) {
        const device = qGet<any>('SELECT * FROM devices WHERE id = ?', ticket.deviceId);
        const member = device ? getEntity('member', device.member_id) : null;
        if (device && member) ctx = { device, member };
      }
      if (!ctx) {
        reply.code(401).send({ error: 'This live connection expired. Reconnecting…', code: 'SSE_TICKET_INVALID' });
        return reply;
      }
    } else {
      const headerCtx = authDevice(req, reply, { deviceOnly: true });
      if (!headerCtx) return reply;
      ctx = headerCtx;
    }
    const liveCtx = ctx;
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(`event: hello\ndata: {"cursor":${currentSeq()}}\n\n`);
    const onChange = () => {
      try {
        reply.raw.write(`event: change\ndata: {"cursor":${currentSeq()}}\n\n`);
      } catch {
        /* ignore */
      }
    };
    bus.on('change', onChange);
    let closed = false;
    const closeStream = () => {
      if (closed) return;
      closed = true;
      activeSseStreams.delete(closeStream);
      clearInterval(heartbeat);
      bus.off('change', onChange);
      try {
        reply.raw.end();
      } catch {
        /* ignore */
      }
    };
    activeSseStreams.add(closeStream);
    const heartbeat = setInterval(() => {
      // Revalidate the device/member periodically so revocations end the stream.
      if (!deviceStillValid(liveCtx.device.id, liveCtx.member.id)) {
        closeStream();
        return;
      }
      try {
        reply.raw.write(': keep-alive\n\n');
      } catch {
        /* ignore */
      }
    }, 25_000);
    req.raw.on('close', closeStream);
    return reply;
  });

  app.post('/api/attachments', { config: { rateLimit: { max: 600, timeWindow: 60_000 } }, bodyLimit: MAX_UPLOAD_BYTES + 1024 }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const taskId = String(req.headers['x-task-id'] || '');
    const commentId = req.headers['x-comment-id'] ? String(req.headers['x-comment-id']) : null;
    const filenameRaw = String(req.headers['x-filename'] || 'file');
    let filename = 'file';
    try {
      filename = decodeURIComponent(filenameRaw);
    } catch {
      filename = filenameRaw;
    }
    filename = filename.replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'file';
    const mime = (String(req.headers['x-mime'] || 'application/octet-stream').split(';')[0] || 'application/octet-stream').trim().toLowerCase();
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw badRequest('The file was empty.');
    if (buf.length > MAX_UPLOAD_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE', 'That file is too large.');
    const task = getEntity('task', taskId);
    if (!task || task.deleted_at || !canSee(ctx.member, task.owner_id, task.visibility, task.visible_member_ids || [])) {
      throw notFound('Task not found.');
    }
    if (commentId) {
      const comment = getEntity('comment', commentId);
      if (!comment || comment.deleted_at || comment.task_id !== taskId) throw badRequest('That comment does not belong to this task.');
    }
    const id = newId();
    const sha256 = sha256Hex(buf.toString('binary'));
    const filePath = path.join(UPLOADS_DIR, `${id}.bin`);
    fs.writeFileSync(filePath, buf, { mode: 0o600 });
    const rec = createEntity('attachment', {
      id,
      task_id: taskId,
      comment_id: commentId,
      filename,
      mime,
      size: buf.length,
      sha256: cryptoHashHex(buf),
      author_id: ctx.member.id,
    });
    announce();
    return { attachment: toClientRecord('attachment', rec) };
  });

  app.get('/api/attachments/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const att = getEntity('attachment', P(req).id);
    if (!att || att.deleted_at) throw notFound('Attachment not found.');
    const task = getEntity('task', att.task_id);
    if (!task || task.deleted_at || !canSee(ctx.member, task.owner_id, task.visibility, task.visible_member_ids || [])) throw notFound('Attachment not found.');
    const filePath = path.join(UPLOADS_DIR, `${att.id}.bin`);
    if (!fs.existsSync(filePath)) throw notFound('Attachment file is missing.');
    // Never serve uploader-controlled active content (HTML/SVG/XML/etc.) inline on
    // the app origin. Only a small raster-image allowlist keeps its declared type;
    // everything is sent as a download with nosniff + sandbox CSP.
    const SAFE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
    const declared = String(att.mime || '').toLowerCase().split(';')[0]!.trim();
    const mime = SAFE_MIME.has(declared) ? declared : 'application/octet-stream';
    reply
      .header('Content-Type', mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(att.filename)}`)
      .header('Cache-Control', 'private, max-age=3600');
    return reply.send(fs.createReadStream(filePath));
  });

  // ---- Notifications & push ------------------------------------------------
  app.get('/api/notifications', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const limit = Math.min(100, Math.max(1, Number((req.query as any).limit || 50)));
    const rows = qAll<any>('SELECT * FROM notifications WHERE member_id = ? ORDER BY created_at DESC LIMIT ?', ctx.member.id, limit);
    const unread = Number(qGet<any>('SELECT COUNT(*) AS c FROM notifications WHERE member_id = ? AND read_at IS NULL', ctx.member.id)?.c || 0);
    return {
      unread,
      items: rows.map((r) => ({
        id: r.id,
        member_id: r.member_id,
        kind: r.kind,
        title: r.title,
        body: r.body,
        url: r.url,
        read_at: r.read_at,
        created_at: r.created_at,
      })),
    };
  });

  app.post('/api/notifications/:id/read', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    qRun('UPDATE notifications SET read_at = ? WHERE id = ? AND member_id = ? AND read_at IS NULL', nowIso(), P(req).id, ctx.member.id);
    return { ok: true };
  });

  app.post('/api/notifications/read-all', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    qRun('UPDATE notifications SET read_at = ? WHERE member_id = ? AND read_at IS NULL', nowIso(), ctx.member.id);
    return { ok: true };
  });

  app.post('/api/push/subscribe', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const body = z
      .object({
        endpoint: z.string().url(),
        keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
      })
      .parse(req.body);
    const existing = qGet<any>('SELECT id, device_id FROM push_subscriptions WHERE endpoint = ?', body.endpoint);
    const ts = nowIso();
    if (existing) {
      if (existing.device_id !== ctx.device.id) {
        const oldDevice = qGet<any>('SELECT id, revoked_at, expires_at FROM devices WHERE id = ?', existing.device_id);
        const oldDead = !oldDevice || !!oldDevice.revoked_at || (oldDevice.expires_at && new Date(oldDevice.expires_at).getTime() <= Date.now());
        if (!oldDead) throw conflict('That browser is already subscribed on another signed-in device. Sign out there first.', 'PUSH_ENDPOINT_IN_USE');
      }
      qRun(
        'UPDATE push_subscriptions SET device_id = ?, p256dh = ?, auth = ?, updated_at = ?, failed_at = NULL WHERE id = ?',
        ctx.device.id,
        body.keys.p256dh,
        body.keys.auth,
        ts,
        existing.id,
      );
    } else {
      qRun(
        'INSERT INTO push_subscriptions (id, device_id, endpoint, p256dh, auth, created_at, updated_at, failed_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
        newId(),
        ctx.device.id,
        body.endpoint,
        body.keys.p256dh,
        body.keys.auth,
        ts,
        ts,
      );
    }
    return { ok: true };
  });

  app.post('/api/push/unsubscribe', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply, { deviceOnly: true });
    if (!ctx) return reply;
    const body = z.object({ endpoint: z.string().min(1) }).parse(req.body);
    qRun('DELETE FROM push_subscriptions WHERE endpoint = ? AND device_id = ?', body.endpoint, ctx.device.id);
    return { ok: true };
  });

  // ---- Share links ---------------------------------------------------------
  app.get('/api/events/:id/share-links', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const ev = getEntity('event', P(req).id);
    if (!ev || ev.deleted_at || !canSee(ctx.member, ev.owner_id, ev.visibility, ev.visible_member_ids || [])) throw notFound('Event not found.');
    const enabled = !!getSetting<boolean>('external_sharing_enabled', false);
    const links = qAll<any>("SELECT * FROM share_links WHERE event_id = ? AND revoked_at IS NULL ORDER BY created_at DESC", ev.id).map((l) => ({
      id: l.id,
      event_id: l.event_id,
      expires_at: l.expires_at,
      revoked_at: l.revoked_at,
      created_at: l.created_at,
      created_by: l.created_by,
      rsvp_count: Number(qGet<any>('SELECT COUNT(*) AS c FROM event_rsvps WHERE share_link_id = ? AND deleted_at IS NULL', l.id)?.c || 0),
    }));
    return { enabled, links };
  });

  app.post('/api/events/:id/share-links', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    if (!getSetting<boolean>('external_sharing_enabled', false)) {
      throw forbidden('External invite links are turned off. An admin can enable them in Admin → Sharing.', 'SHARING_DISABLED');
    }
    const ev = getEntity('event', P(req).id);
    if (!ev || ev.deleted_at || !canSee(ctx.member, ev.owner_id, ev.visibility, ev.visible_member_ids || [])) throw notFound('Event not found.');
    const body = z.object({ expires_in_days: z.number().int().min(0).max(365).nullable().optional() }).parse(req.body || {});
    const days = body.expires_in_days === undefined ? 30 : body.expires_in_days;
    const expiresAt = days && days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
    const token = randomToken(32);
    const id = newId();
    qRun(
      'INSERT INTO share_links (id, event_id, token_hash, expires_at, revoked_at, created_at, created_by, version) VALUES (?, ?, ?, ?, NULL, ?, ?, 1)',
      id,
      ev.id,
      hashToken(token),
      expiresAt,
      nowIso(),
      ctx.member.id,
    );
    return {
      link: {
        id,
        event_id: ev.id,
        url: `${APP_URL}/share/${token}`,
        expires_at: expiresAt,
        created_at: nowIso(),
      },
    };
  });

  app.delete('/api/share-links/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const ctx = authDevice(req, reply);
    if (!ctx) return reply;
    const link = qGet<any>('SELECT * FROM share_links WHERE id = ?', P(req).id);
    if (!link) throw notFound('Link not found.');
    const privileged = link.created_by === ctx.member.id || ctx.member.role === 'admin';
    if (!privileged) {
      const ev = getEntity('event', link.event_id);
      if (!ev || ev.deleted_at || !canSee(ctx.member, ev.owner_id, ev.visibility, ev.visible_member_ids || [])) throw notFound('Link not found.');
      throw forbidden('Only the person who made the link or an admin can revoke it.');
    }
    qRun('UPDATE share_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), link.id);
    return { ok: true };
  });

  // ---- Public share endpoints (no auth) ------------------------------------
  function activeShareLink(token: string): { link: any; event: any } {
    const link = qGet<any>('SELECT * FROM share_links WHERE token_hash = ?', hashToken(token));
    const inactive = () => new HttpError(410, 'LINK_INACTIVE', 'This invite link is no longer active.');
    if (!link || link.revoked_at) throw inactive();
    if (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()) throw inactive();
    // Turning external sharing off (or the event no longer being visible to the
    // person who created the link) immediately deactivates existing links.
    if (!getSetting<boolean>('external_sharing_enabled', false)) throw inactive();
    const event = getEntity('event', link.event_id);
    if (!event || event.deleted_at) throw inactive();
    const calendar = getEntity('calendar', event.calendar_id);
    if (!calendar || calendar.deleted_at) throw inactive();
    const creator = link.created_by ? getEntity('member', link.created_by) : null;
    if (!creator || creator.deleted_at || !creator.active || creator.kind !== 'adult') throw inactive();
    if (!canSee(creator, event.owner_id, event.visibility, event.visible_member_ids || [])) throw inactive();
    return { link, event };
  }

  function publicSharePayload(token: string, link: any, event: any, editToken?: string | null) {
    // Never list other guests' replies on a public link. A guest can retrieve only
    // their own reply by presenting the edit token they were given when they replied.
    let myResponse: { guest_name: string; response: string; message: string; created_at: string } | null = null;
    if (editToken) {
      const row = qGet<any>(
        'SELECT guest_name, response, message, created_at FROM event_rsvps WHERE event_id = ? AND share_link_id = ? AND edit_token_hash = ? AND deleted_at IS NULL LIMIT 1',
        event.id,
        link.id,
        sha256Hex(editToken),
      );
      if (row) myResponse = { guest_name: row.guest_name || 'Guest', response: row.response, message: row.message || '', created_at: row.created_at };
    }
    return {
      token,
      event: {
        title: event.title,
        description: event.description || '',
        location: event.location || '',
        start_at: event.start_at,
        end_at: event.end_at,
        all_day: !!event.all_day,
        timezone: event.timezone || getSetting<string>('timezone', 'UTC'),
        rrule: event.rrule || null,
        ics_url: `${APP_URL}/api/public/share/${token}/ics`,
      },
      my_response: myResponse,
      expires_at: link.expires_at || null,
      revoked: false,
    };
  }

  function buildSingleEventIcs(event: any): string {
    const tz = getSetting<string>('timezone', 'UTC');
    const fields: Ics.IcsEventFields = {
      uid: event.uid,
      title: event.title,
      description: event.description || '',
      location: event.location || '',
      start_at: event.start_at,
      end_at: event.end_at,
      all_day: !!event.all_day,
      rrule: event.rrule || null,
      exdates: event.exdates || [],
      sequence: event.version || 1,
    };
    void tz;
    return Ics.buildFeedVcalendar([fields], event.title);
  }

  app.get('/api/public/share/:token', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'share-view', 120, 10 * 60_000);
    const { link, event } = activeShareLink(P(req).token);
    const editToken = typeof req.headers['x-rsvp-edit-token'] === 'string' ? req.headers['x-rsvp-edit-token'].trim() : '';
    return publicSharePayload(P(req).token, link, event, editToken || null);
  });

  app.get('/api/public/share/:token/ics', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'share-ics', 120, 10 * 60_000);
    const { event } = activeShareLink(P(req).token);
    return reply
      .header('Content-Type', 'text/calendar; charset=utf-8')
      .header('Content-Disposition', 'inline; filename="oppidum-event.ics"')
      .header('Cache-Control', 'no-store')
      .send(buildSingleEventIcs(event));
  });

  app.post('/api/public/share/:token/rsvp', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'share-rsvp', 40, 10 * 60_000);
    const { link, event } = activeShareLink(P(req).token);
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        response: z.enum(['yes', 'maybe', 'no']),
        message: z.string().trim().max(500).optional().default(''),
        edit_token: z.string().trim().max(200).optional(),
      })
      .parse(req.body);
    const existing = qGet<any>(
      'SELECT id, edit_token_hash FROM event_rsvps WHERE event_id = ? AND share_link_id = ? AND lower(guest_name) = lower(?) AND deleted_at IS NULL',
      event.id,
      link.id,
      body.name,
    );
    let recId: string;
    let editToken: string;
    if (existing) {
      // Returning guests must prove they own this name via the secret phrase
      // returned when they first replied, so nobody with the link can overwrite
      // another guest's response.
      const providedHash = body.edit_token ? sha256Hex(body.edit_token) : '';
      if (existing.edit_token_hash && providedHash !== existing.edit_token_hash) {
        throw conflict('Someone already replied with that name. Add a surname or initial to reply separately.', 'RSVP_NAME_TAKEN');
      }
      updateEntity('rsvp', existing.id, { response: body.response, message: body.message });
      recId = existing.id;
      if (existing.edit_token_hash) {
        editToken = body.edit_token || '';
      } else {
        // Upgrade legacy RSVPs (created before edit tokens existed) on first update.
        editToken = randomToken(18);
        qRun('UPDATE event_rsvps SET edit_token_hash = ? WHERE id = ?', sha256Hex(editToken), existing.id);
      }
    } else {
      recId = newId();
      editToken = randomToken(18);
      createEntity('rsvp', {
        id: recId,
        event_id: event.id,
        member_id: null,
        guest_name: body.name,
        response: body.response,
        message: body.message,
        share_link_id: link.id,
      });
      qRun('UPDATE event_rsvps SET edit_token_hash = ? WHERE id = ?', sha256Hex(editToken), recId);
    }
    notifyMany([event.owner_id, event.created_by], {
      kind: 'event_guest_rsvp',
      title: `${body.name} replied “${body.response}”`,
      body: event.title,
      url: `/calendar?event=${event.id}`,
    });
    return { ok: true, edit_token: editToken, response: { id: recId, guest_name: body.name, response: body.response, message: body.message } };
  });

  // ---- ICS feeds for native calendars --------------------------------------
  app.get('/feeds/:token', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'feed', 240, 10 * 60_000);
    let token = String(P(req).token || '');
    if (token.endsWith('.ics')) token = token.slice(0, -4);
    const feed = qGet<any>('SELECT * FROM calendar_feeds WHERE token = ? AND revoked_at IS NULL', token);
    if (!feed) throw notFound('Feed not found.');
    const built = buildCalendarFeed(feed.calendar_id, feed.member_id);
    if (!built) throw notFound('Feed not found.');
    return reply
      .header('Content-Type', 'text/calendar; charset=utf-8')
      .header('Content-Disposition', 'inline; filename="oppidum-calendar.ics"')
      .header('Cache-Control', 'no-store')
      .send(built.raw);
  });

  // -------------------------------------------------------------------------
  // Admin API
  // -------------------------------------------------------------------------

  app.get('/api/admin/overview', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const counts = {
      members: Number(qGet<any>('SELECT COUNT(*) AS c FROM members WHERE deleted_at IS NULL')?.c || 0),
      children: Number(qGet<any>("SELECT COUNT(*) AS c FROM members WHERE deleted_at IS NULL AND kind = 'child'")?.c || 0),
      devices: Number(qGet<any>('SELECT COUNT(*) AS c FROM devices WHERE revoked_at IS NULL')?.c || 0),
      tasks: Number(qGet<any>('SELECT COUNT(*) AS c FROM tasks WHERE deleted_at IS NULL AND archived = 0')?.c || 0),
      lists: Number(qGet<any>('SELECT COUNT(*) AS c FROM lists WHERE deleted_at IS NULL')?.c || 0),
      calendars: Number(qGet<any>('SELECT COUNT(*) AS c FROM calendars WHERE deleted_at IS NULL')?.c || 0),
      pending_events: countPendingEvents(),
      hidden_events: countHiddenEvents(),
    };
    const connById = new Map(qAll<any>('SELECT * FROM caldav_connections ORDER BY created_at ASC').map((c) => [c.id, c]));
    const conns = qAll<any>("SELECT * FROM calendars WHERE kind != 'native' AND deleted_at IS NULL ORDER BY sort ASC, created_at ASC").map((cal) => {
      const conn: any = connById.get(cal.connection_id) || null;
      return {
        id: conn?.id || cal.connection_id,
        name: conn?.name || cal.name,
        provider: connectionProvider(conn),
        provider_label: providerDisplayName(connectionProvider(conn)),
        url: conn?.url || '',
        calendar_id: cal.id,
        calendar_name: cal.name,
        last_sync_at: conn?.last_sync_at || null,
        last_error: conn?.last_error || null,
      };
    });
    return {
      counts,
      caldav: conns,
      backups: listBackups().slice(0, 5),
      version: VERSION,
      app_url: APP_URL,
      household: {
        name: getSetting<string>('household_name', 'Our household'),
        timezone: getSetting<string>('timezone', 'UTC'),
        weather_location: getHouseholdWeatherLocation(),
      },
      settings: {
        external_sharing_enabled: !!getSetting<boolean>('external_sharing_enabled', false),
        default_event_reminder: Number(getSetting<number>('default_event_reminder', 30)),
        default_task_reminder: Number(getSetting<number>('default_task_reminder', 60)),
        api_docs_enabled: isApiDocsEnabled(),
      },
    };
  });

  // ---- Members -------------------------------------------------------------
  app.get('/api/admin/members', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>('SELECT * FROM members WHERE deleted_at IS NULL ORDER BY kind DESC, created_at ASC');
    return {
      members: rows.map((m) => ({
        ...memberWithAdminFields(m),
        passkey_count: Number(qGet<any>('SELECT COUNT(*) AS c FROM webauthn_credentials WHERE member_id = ?', m.id)?.c || 0),
      })),
    };
  });

  function uniqueSlug(base: string, ignoreId?: string): string {
    let slug = slugify(base);
    let candidate = slug;
    let n = 2;
    while (true) {
      const row = qGet<any>('SELECT id FROM members WHERE lower(slug) = lower(?)', candidate);
      if (!row || row.id === ignoreId) return candidate;
      candidate = `${slug}-${n++}`;
    }
  }

  app.post('/api/admin/members', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        slug: z.string().trim().max(40).optional(),
        kind: z.enum(['adult', 'child']).default('adult'),
        role: z.enum(['admin', 'member']).default('member'),
        email: z.string().trim().email().optional().or(z.literal('')),
        password: z.string().min(10).max(200).optional().or(z.literal('')),
        color: hexColorSchema.optional(),
        emoji: memberEmojiSchema.optional(),
      })
      .parse(req.body);
    if (body.kind === 'adult') {
      if (!body.email) throw badRequest('Adults need a login email.');
      if (!body.password) throw badRequest('Adults need a password of at least 10 characters.');
      const dupEmail = qGet<any>('SELECT id FROM members WHERE lower(email) = lower(?) AND deleted_at IS NULL LIMIT 1', body.email);
      if (dupEmail) throw conflict('Another member already uses that email.', 'EMAIL_IN_USE');
    }
    if (body.kind === 'child' && body.role === 'admin') throw badRequest('Children can’t be admins.');
    const password_hash = body.kind === 'adult' && body.password ? await hashPassword(body.password) : null;
    const rec = createEntity('member', {
      id: newId(),
      name: body.name,
      slug: uniqueSlug(body.slug || body.name),
      kind: body.kind,
      role: body.kind === 'adult' ? body.role : 'member',
      email: body.kind === 'adult' && body.email ? body.email.toLowerCase() : null,
      password_hash,
      color: body.color || MEMBER_COLORS[Math.floor(Math.random() * MEMBER_COLORS.length)],
      emoji: body.emoji || MEMBER_EMOJIS[Math.floor(Math.random() * MEMBER_EMOJIS.length)],
      active: true,
    });
    announce();
    return { member: memberWithAdminFields(rec) };
  });

  app.patch('/api/admin/members/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const existing = getEntity('member', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Member not found.');
    const body = z
      .object({
        name: z.string().trim().min(1).max(80).optional(),
        slug: z.string().trim().max(40).optional(),
        kind: z.enum(['adult', 'child']).optional(),
        role: z.enum(['admin', 'member']).optional(),
        email: z.string().trim().email().optional().or(z.literal('')).or(z.null()),
        password: z.string().min(10).max(200).optional().or(z.literal('')),
        color: hexColorSchema.optional(),
        emoji: memberEmojiSchema.optional(),
        active: z.boolean().optional(),
      })
      .parse(req.body);
    const patch: Record<string, any> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.slug !== undefined) patch.slug = uniqueSlug(body.slug, existing.id);
    if (body.kind !== undefined) patch.kind = body.kind;
    if (body.role !== undefined) patch.role = body.role;
    if (body.color !== undefined) patch.color = body.color;
    if (body.emoji !== undefined) patch.emoji = body.emoji;
    if (body.active !== undefined) patch.active = body.active;
    if (body.email !== undefined) patch.email = body.email ? body.email.toLowerCase() : null;
    if (body.password) patch.password_hash = await hashPassword(body.password);
    const resultingKind = patch.kind ?? existing.kind;
    if (resultingKind === 'child') {
      patch.role = 'member';
      patch.email = null;
      patch.password_hash = null;
    }
    const resultingRole = patch.role ?? existing.role;
    const resultingEmail = patch.email !== undefined ? patch.email : existing.email;
    const resultingHash = patch.password_hash ?? existing.password_hash;
    if (resultingKind === 'child' && resultingRole === 'admin') throw badRequest('Children can’t be admins.');
    if (resultingKind === 'adult') {
      if (!resultingEmail || !resultingHash) {
        throw badRequest('Adults need a login email and a password of at least 10 characters.');
      }
      if (patch.email) {
        const dupEmail = qGet<any>('SELECT id FROM members WHERE lower(email) = lower(?) AND deleted_at IS NULL AND id != ? LIMIT 1', resultingEmail, existing.id);
        if (dupEmail) throw conflict('Another member already uses that email.', 'EMAIL_IN_USE');
      }
    }
    const resultingActive = patch.active !== undefined ? !!patch.active : !!existing.active;
    if (existing.role === 'admin' && existing.active && (resultingRole !== 'admin' || !resultingActive)) {
      const otherAdmins = Number(
        qGet<any>("SELECT COUNT(*) AS c FROM members WHERE role = 'admin' AND active = 1 AND deleted_at IS NULL AND id != ?", existing.id)?.c || 0,
      );
      if (otherAdmins < 1) throw badRequest('There must always be at least one active admin.');
    }
    const rec = updateEntity('member', existing.id, patch);
    if (body.password) {
      // Password resets invalidate other devices/sessions and any pending MFA challenges.
      const keep = existing.id === admin.id ? { sessionId: currentAdminSessionId(req) || undefined } : undefined;
      revokeAccess(existing.id, keep);
    }
    if (patch.email !== undefined || patch.role !== undefined || patch.kind !== undefined) {
      qRun('DELETE FROM mfa_challenges WHERE member_id = ?', existing.id);
    }
    if (existing.role === 'admin' && resultingRole !== 'admin') {
      // End admin console sessions and admin API keys on demotion so old
      // credentials can't revive if re-promoted.
      qRun('DELETE FROM sessions WHERE member_id = ?', existing.id);
      qRun("UPDATE api_keys SET revoked_at = ? WHERE member_id = ? AND scope = 'admin' AND revoked_at IS NULL", nowIso(), existing.id);
      disableApiDocsIfNoKeys();
    }
    if (resultingKind === 'child' && existing.kind !== 'child') {
      revokeAccess(existing.id);
    }
    if (resultingActive === false) {
      revokeAccess(existing.id);
      qRun('UPDATE calendar_feeds SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', nowIso(), existing.id);
    }
    announce();
    return { member: memberWithAdminFields(rec) };
  });

  app.delete('/api/admin/members/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const existing = getEntity('member', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Member not found.');
    if (existing.id === admin.id) throw badRequest('You can’t remove your own admin account.');
    if (existing.role === 'admin') {
      const adminCount = Number(qGet<any>("SELECT COUNT(*) AS c FROM members WHERE role = 'admin' AND active = 1 AND deleted_at IS NULL")?.c || 0);
      if (adminCount <= 1) throw badRequest('There must always be at least one admin.');
    }
    softDeleteEntity('member', existing.id);
    revokeAccess(existing.id);
    qRun('UPDATE calendar_feeds SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', nowIso(), existing.id);
    announce();
    return { ok: true };
  });

  app.post('/api/admin/members/:id/reset-security', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const existing = getEntity('member', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Member not found.');
    updateEntity('member', existing.id, { totp_enabled: false, totp_secret_enc: null });
    qRun('UPDATE members SET totp_last_step = NULL WHERE id = ?', existing.id);
    qRun('DELETE FROM webauthn_credentials WHERE member_id = ?', existing.id);
    qRun('DELETE FROM recovery_codes WHERE member_id = ?', existing.id);
    revokeAccess(existing.id);
    announce();
    return { ok: true };
  });

  app.post('/api/admin/me/password', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    requireRateKey(`admin-password:member:${admin.id}`, 10, 10 * 60_000);
    const body = z.object({ current: z.string().min(1), new: passwordSchema }).parse(req.body);
    if (!admin.password_hash || !(await verifyPassword(body.current, admin.password_hash))) {
      throw badRequest('Your current password is incorrect.');
    }
    updateEntity('member', admin.id, { password_hash: await hashPassword(body.new) });
    revokeAccess(admin.id, { sessionId: currentAdminSessionId(req) || undefined, keepApiKeys: true });
    return { ok: true };
  });

  // ---- Invites -------------------------------------------------------------
  app.get('/api/admin/invites', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>('SELECT * FROM invites ORDER BY created_at DESC LIMIT 100');
    const redemptions = qAll<any>(
      `SELECT r.invite_id, m.name FROM invite_redemptions r JOIN members m ON m.id = r.member_id ORDER BY r.created_at ASC`,
    );
    const byInvite = new Map<string, string[]>();
    for (const r of redemptions) {
      const list = byInvite.get(r.invite_id) || [];
      list.push(r.name);
      byInvite.set(r.invite_id, list);
    }
    return {
      invites: rows.map((i) => ({
        id: i.id,
        code: i.code,
        display_code: formatInviteCode(i.code),
        label: i.label || null,
        registered_names: byInvite.get(i.id) || [],
        expires_at: i.expires_at,
        max_uses: i.max_uses,
        uses: i.uses,
        revoked_at: i.revoked_at,
        created_at: i.created_at,
        join_url: `${APP_URL}/register?code=${formatInviteCode(i.code)}`,
      })),
    };
  });

  app.post('/api/admin/invites', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        label: z.string().trim().max(80).optional().or(z.literal('')),
        max_uses: z.number().int().min(1).max(100).default(1),
        expires_in_days: z.number().int().min(1).max(365).nullable().optional(),
      })
      .parse(req.body || {});
    let code = generateInviteCode();
    while (qGet<any>('SELECT id FROM invites WHERE code = ?', code)) code = generateInviteCode();
    const id = newId();
    const expiresAt = body.expires_in_days ? new Date(Date.now() + body.expires_in_days * 86_400_000).toISOString() : null;
    const ts = nowIso();
    const label = (body.label || '').trim() || null;
    qRun(
      'INSERT INTO invites (id, code, label, member_id, expires_at, max_uses, uses, revoked_at, created_at, created_by) VALUES (?, ?, ?, NULL, ?, ?, 0, NULL, ?, ?)',
      id,
      code,
      label,
      expiresAt,
      body.max_uses,
      ts,
      (req as any).admin?.id || null,
    );
    return {
      invite: {
        id,
        code,
        display_code: formatInviteCode(code),
        label,
        registered_names: [],
        expires_at: expiresAt,
        max_uses: body.max_uses,
        uses: 0,
        revoked_at: null,
        created_at: ts,
        join_url: `${APP_URL}/register?code=${formatInviteCode(code)}`,
      },
    };
  });

  app.post('/api/admin/invites/:id/revoke', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const inv = qGet<any>('SELECT id FROM invites WHERE id = ?', P(req).id);
    if (!inv) throw notFound('Invite not found.');
    qRun('UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), inv.id);
    return { ok: true };
  });

  // ---- Devices -------------------------------------------------------------
  app.get('/api/admin/devices', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>(
      'SELECT d.*, m.name AS member_name FROM devices d LEFT JOIN members m ON m.id = d.member_id ORDER BY d.created_at DESC LIMIT 200',
    );
    return {
      devices: rows.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform || null,
        member_id: d.member_id,
        member_name: d.member_name || 'Unknown member',
        created_at: d.created_at,
        last_seen_at: d.last_seen_at || null,
        revoked_at: d.revoked_at || null,
      })),
    };
  });

  app.post('/api/admin/devices/:id/revoke', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const d = qGet<any>('SELECT id FROM devices WHERE id = ?', P(req).id);
    if (!d) throw notFound('Device not found.');
    qRun('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), d.id);
    qRun('DELETE FROM push_subscriptions WHERE device_id = ?', d.id);
    return { ok: true };
  });

  app.patch('/api/admin/devices/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
    const d = qGet<any>('SELECT id FROM devices WHERE id = ?', P(req).id);
    if (!d) throw notFound('Device not found.');
    qRun('UPDATE devices SET name = ? WHERE id = ?', body.name, d.id);
    return { ok: true };
  });

  // ---- API keys ------------------------------------------------------------
  app.get('/api/admin/api-keys', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>(
      `SELECT k.*, m.name AS member_name FROM api_keys k
       LEFT JOIN members m ON m.id = k.member_id
       ORDER BY k.created_at DESC LIMIT 500`,
    );
    return { keys: rows.map((k) => ({ ...rowApiKey(k), member_name: k.member_name || 'Unknown member' })) };
  });

  app.post('/api/admin/api-keys/:id/revoke', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const key = qGet<any>('SELECT id FROM api_keys WHERE id = ?', P(req).id);
    if (!key) throw notFound('API key not found.');
    qRun('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), key.id);
    disableApiDocsIfNoKeys();
    return { ok: true };
  });

  // ---- Swagger API docs toggle --------------------------------------------
  app.get('/api/admin/api-docs', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return apiDocsStatus();
  });

  app.put('/api/admin/api-docs', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ enabled: z.boolean() }).parse(req.body || {});
    if (body.enabled && activeApiKeyCount() < 1) {
      throw conflict('Create an API key before turning on the API docs.', 'API_KEY_REQUIRED');
    }
    setApiDocsEnabled(body.enabled);
    announce();
    return apiDocsStatus();
  });

  // ---- Statuses ------------------------------------------------------------
  app.get('/api/admin/statuses', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return { statuses: qAll<any>('SELECT * FROM statuses WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC').map((r) => toClientRecord('status', r)) };
  });

  app.post('/api/admin/statuses', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ name: z.string().trim().min(1).max(40), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), category: z.enum(STATUS_CATEGORIES) }).parse(req.body);
    const maxSort = Number(qGet<any>('SELECT COALESCE(MAX(sort), 0) AS m FROM statuses WHERE deleted_at IS NULL')?.m || 0);
    const rec = createEntity('status', { id: newId(), name: body.name, color: body.color, category: body.category, sort: maxSort + 1 });
    announce();
    return { status: toClientRecord('status', rec) };
  });

  app.patch('/api/admin/statuses/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const existing = getEntity('status', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Status not found.');
    const body = z
      .object({
        name: z.string().trim().min(1).max(40).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        category: z.enum(STATUS_CATEGORIES).optional(),
        sort: z.number().optional(),
      })
      .parse(req.body);
    const rec = updateEntity('status', existing.id, body);
    announce();
    return { status: toClientRecord('status', rec) };
  });

  app.delete('/api/admin/statuses/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const existing = getEntity('status', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Status not found.');
    const count = Number(qGet<any>('SELECT COUNT(*) AS c FROM statuses WHERE deleted_at IS NULL')?.c || 0);
    if (count <= 1) throw badRequest('Keep at least one status.');
    const others = qAll<any>('SELECT * FROM statuses WHERE deleted_at IS NULL AND id != ? ORDER BY sort ASC', existing.id);
    const replacement = others.find((s) => s.category === existing.category) || others[0];
    const tasks = qAll<any>('SELECT * FROM tasks WHERE status_id = ? AND deleted_at IS NULL', existing.id);
    for (const t of tasks) {
      updateEntity('task', t.id, {
        status_id: replacement.id,
        completed_at: replacement.category === 'done' ? t.completed_at || nowIso() : null,
      });
    }
    softDeleteEntity('status', existing.id);
    announce();
    return { ok: true, moved_to: replacement.id };
  });

  // ---- Labels --------------------------------------------------------------
  app.get('/api/admin/labels', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>(
      `SELECT l.*, m.name AS created_by_name, m.role AS created_by_role
       FROM labels l LEFT JOIN members m ON m.id = l.created_by
       WHERE l.deleted_at IS NULL ORDER BY l.name ASC`,
    );
    return {
      labels: rows.map((l) => ({
        ...toClientRecord('label', decodeRow('label', l)),
        created_by_name: l.created_by_name || null,
        created_by_role: l.created_by_role || null,
      })),
    };
  });

  app.post('/api/admin/labels', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const body = z
      .object({
        name: z.string().trim().min(1).max(40),
        color: hexColorSchema.optional(),
      })
      .parse(req.body);
    const rec = createLabelForActor(admin, body);
    announce();
    return { label: toClientRecord('label', rec) };
  });

  app.patch('/api/admin/labels/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        name: z.string().trim().min(1).max(40).optional(),
        color: hexColorSchema.optional(),
      })
      .parse(req.body);
    const rec = updateLabelRecord(P(req).id, body);
    announce();
    return { label: toClientRecord('label', rec) };
  });

  app.post('/api/admin/labels/:id/merge', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ into_id: z.string().min(1) }).parse(req.body);
    const result = mergeLabels(P(req).id, body.into_id);
    announce();
    return { ok: true, ...result };
  });

  app.delete('/api/admin/labels/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    deleteLabelAndRefs(P(req).id);
    announce();
    return { ok: true };
  });

  // ---- Categories / work streams -------------------------------------------
  app.get('/api/admin/categories', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>(
      `SELECT c.*, m.name AS created_by_name, m.role AS created_by_role
       FROM categories c LEFT JOIN members m ON m.id = c.created_by
       WHERE c.deleted_at IS NULL ORDER BY c.sort ASC, c.created_at ASC`,
    );
    return {
      categories: rows.map((c) => ({
        ...toClientRecord('category', decodeRow('category', c)),
        created_by_name: c.created_by_name || null,
        created_by_role: c.created_by_role || null,
      })),
    };
  });

  app.post('/api/admin/categories', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const body = z
      .object({
        name: z.string().trim().min(1).max(60),
        color: hexColorSchema.optional(),
        icon: z.string().trim().min(1).max(8).optional(),
      })
      .parse(req.body);
    const maxSort = Number(qGet<any>('SELECT COALESCE(MAX(sort), 0) AS m FROM categories WHERE deleted_at IS NULL')?.m || 0);
    const rec = createCategoryForActor(admin, { ...body, sort: maxSort + 1 });
    announce();
    return { category: toClientRecord('category', rec) };
  });

  app.patch('/api/admin/categories/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const existing = getEntity('category', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Category not found.');
    const body = z
      .object({
        name: z.string().trim().min(1).max(60).optional(),
        color: hexColorSchema.optional(),
        icon: z.string().trim().min(1).max(8).optional(),
        sort: z.number().optional(),
      })
      .parse(req.body);
    const patch: Record<string, any> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.color !== undefined) patch.color = body.color;
    if (body.icon !== undefined) patch.icon = body.icon;
    if (body.sort !== undefined) patch.sort = body.sort;
    const rec = Object.keys(patch).length > 0 ? updateEntity('category', existing.id, patch) : existing;
    announce();
    return { category: toClientRecord('category', rec) };
  });

  app.post('/api/admin/categories/:id/merge', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ into_id: z.string().min(1) }).parse(req.body);
    const result = mergeCategories(P(req).id, body.into_id);
    announce();
    return { ok: true, ...result };
  });

  app.delete('/api/admin/categories/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    deleteCategoryAndRefs(P(req).id);
    announce();
    return { ok: true };
  });

  // ---- Photo sources (display Photos widget) -------------------------------
  app.get('/api/admin/photo-sources', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return {
      providers: [{ id: 'immich', name: 'Immich', description: 'Self-hosted photo library — paste its server URL and an API key.' }],
      sources: DEMO_MODE ? [demoPhotoSource()] : listPhotoSources(),
    };
  });

  app.post('/api/admin/photo-sources', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        provider: z.enum(['immich']).default('immich'),
        name: z.string().trim().max(80).optional(),
        base_url: z.string().trim().min(1).max(500),
        api_key: z.string().trim().min(1).max(600),
      })
      .parse(req.body || {});
    const source = await createPhotoSource(body);
    return { source };
  });

  app.get('/api/admin/photo-sources/:id/albums', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    if (DEMO_MODE) {
      if (P(req).id !== DEMO_PHOTO_SOURCE_ID) throw notFound('Photo source not found.');
      return { albums: demoPhotoAlbums() };
    }
    return { albums: await listPhotoAlbums(P(req).id) };
  });

  app.delete('/api/admin/photo-sources/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    deletePhotoSource(P(req).id);
    return { ok: true };
  });

  // ---- Paired displays -----------------------------------------------------
  app.get('/api/admin/displays/app', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return { id: CORE_DISPLAY_ID, name: CORE_DISPLAY_NAME, version: CORE_DISPLAY_VERSION, entry_url: DISPLAY_APP_ENTRY };
  });

  app.get('/api/admin/display-pairings', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return { pairings: listDisplayPairings() };
  });

  app.post('/api/admin/display-pairings/:id/approve', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        name: z.string().trim().max(80).optional(),
        view_member_id: z.string().trim().min(1).max(80).nullable().optional(),
        profile_id: z.string().trim().min(1).max(80).nullable().optional(),
      })
      .parse(req.body || {});
    const result = approveDisplayPairing(P(req).id, body);
    announce();
    return { ok: true, ...result };
  });

  app.post('/api/admin/display-pairings/:id/deny', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return denyDisplayPairing(P(req).id);
  });

  app.get('/api/admin/displays', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return { displays: listDisplayTokens() };
  });

  app.patch('/api/admin/displays/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({ name: z.string().trim().max(80).optional(), slug: z.string().trim().max(80).optional() })
      .parse(req.body || {});
    const display = renameDisplayProfile(P(req).id, body);
    announce();
    return { ok: true, display };
  });

  app.delete('/api/admin/displays/:id/devices/:deviceId', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const result = revokeDisplayDevice(P(req).id, P(req).deviceId);
    announce();
    return result;
  });

  app.post('/api/admin/displays/:id/devices/:deviceId/move', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ profile_id: z.string().trim().min(1).max(80) }).parse(req.body || {});
    const display = moveDisplayDevice(P(req).id, P(req).deviceId, body.profile_id);
    announce();
    return { ok: true, display };
  });

  app.get('/api/admin/displays/:id/board', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const row = resolveAdminDisplayProfile(P(req).id);
    const library = getDisplayBoardLibrary(row);
    return {
      board: library.boards[0]?.config || null,
      board_customized: !!row.board_config,
      boards: library.boards,
      rotation: library.rotation,
      orientation: library.orientation,
    };
  });

  app.put('/api/admin/displays/:id/board', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const row = requireDemoEditableDisplay(P(req).id);
    const body = (req.body || {}) as Record<string, unknown>;
    if (!body.board || typeof body.board !== 'object') throw badRequest('Send a board configuration.');
    assertDemoBoardAllowed(body.board);
    const board = saveDisplayBoard(row.id, body.board);
    announce();
    return { ok: true, board, board_customized: true };
  });

  app.put('/api/admin/displays/:id/boards', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const row = requireDemoEditableDisplay(P(req).id);
    const body = (req.body || {}) as Record<string, unknown>;
    if (!Array.isArray(body.boards)) throw badRequest('Send a board library.');
    if (DEMO_MODE) {
      for (const entry of body.boards) assertDemoBoardAllowed((entry as any)?.config);
    }
    const result = saveDisplayBoardLibrary(row.id, body);
    announce();
    return { ok: true, ...result };
  });

  app.post('/api/admin/displays/:id/preview', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const row = requireDemoEditableDisplay(P(req).id);
    let viewMember: any = null;
    if (row.view_member_id) {
      viewMember = getEntity('member', row.view_member_id);
      if (!viewMember || viewMember.deleted_at || !viewMember.active || viewMember.kind !== 'adult') {
        throw badRequest('The display’s view member is no longer active.');
      }
    }
    const body = (req.body || {}) as Record<string, unknown>;
    if (body.orientation !== undefined && body.orientation !== 'landscape' && body.orientation !== 'portrait') {
      throw badRequest('Orientation must be landscape or portrait.', 'BOARD_INVALID');
    }
    const orientation = body.orientation === 'portrait' || body.orientation === 'landscape' ? body.orientation : displayOrientationForRow(row);
    if (body.board !== undefined) assertDemoBoardAllowed(body.board);
    const boardOverride = body.board !== undefined ? normalizeDisplayBoard(body.board, orientation) : undefined;
    const snapshot = await buildDisplaySnapshotWithWeather(
      { token: row, device: row, profile: row, viewMember },
      { ...(boardOverride !== undefined ? { board: boardOverride } : {}), orientation },
    );
    reply.header('Cache-Control', 'no-store');
    return { snapshot };
  });

  app.delete('/api/admin/displays/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const result = revokeDisplayToken(P(req).id);
    announce();
    return result;
  });

  // ---- OAuth calendar providers (Google Calendar / Microsoft 365) ----------
  app.get('/api/admin/calendar-oauth', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return { providers: listOAuthProviders() };
  });

  app.put('/api/admin/calendar-oauth/:provider', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const provider = P(req).provider;
    if (!isOAuthProvider(provider)) throw notFound('Calendar provider not found.');
    const body = z
      .object({ client_id: z.string().trim().min(1).max(300), client_secret: z.string().max(500).optional(), tenant: z.string().trim().max(120).optional() })
      .parse(req.body || {});
    const info = saveOAuthProviderConfig(provider, body);
    return { provider: info };
  });

  app.post('/api/admin/calendar-oauth/:provider/start', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const provider = P(req).provider;
    if (!isOAuthProvider(provider)) throw notFound('Calendar provider not found.');
    return startOAuthFlow(provider, admin.id);
  });

  app.get('/api/oauth/:provider/callback', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    requireRate(req, 'oauth-callback', 120, 10 * 60_000);
    const adminUrl = (params: string) => `${APP_URL}/admin?tab=calendars&${params}`;
    const provider = P(req).provider;
    if (!isOAuthProvider(provider)) return reply.redirect(adminUrl('oauth=error&reason=provider'));
    const query = req.query as Record<string, unknown>;
    if (typeof query.error === 'string' || typeof query.code !== 'string' || typeof query.state !== 'string') {
      return reply.redirect(adminUrl('oauth=error&reason=cancelled'));
    }
    const consumed = consumeOAuthFlow(provider, query.state);
    if (!consumed) return reply.redirect(adminUrl('oauth=error&reason=state'));
    const admin = currentAdmin(req);
    if (!admin || admin.id !== consumed.flow.member_id) {
      return reply.redirect(adminUrl('oauth=error&reason=session'));
    }
    try {
      const result = await createOAuthConnection(provider, consumed.flow, consumed.verifier, query.code);
      return reply.redirect(adminUrl(`oauth=connected&provider=${encodeURIComponent(provider)}&connection_id=${encodeURIComponent(result.connectionId)}`));
    } catch (err) {
      console.warn('[oauth] callback failed:', err instanceof Error ? err.message : err);
      return reply.redirect(adminUrl('oauth=error&reason=exchange'));
    }
  });

  app.get('/api/admin/calendar-oauth/connections/:id/calendars', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const conn = getCaldavConnection(P(req).id);
    if (!conn) throw notFound('Calendar connection not found.');
    if (!isOAuthConnection(conn)) throw badRequest('This connection uses CalDAV sign-in.');
    const calendars = await listRemoteCalendars(conn as OAuthConnectionRow);
    const linked = qAll<any>('SELECT id, name, color, href FROM calendars WHERE connection_id = ? AND deleted_at IS NULL ORDER BY sort ASC', conn.id);
    return { calendars, linked };
  });

  app.post('/api/admin/calendar-oauth/connections/:id/link', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const conn = getCaldavConnection(P(req).id);
    if (!conn) throw notFound('Calendar connection not found.');
    if (!isOAuthConnection(conn)) throw badRequest('This connection uses CalDAV sign-in.');
    const body = z
      .object({
        calendars: z
          .array(
            z.object({
              id: z.string().min(1).max(500),
              name: z.string().trim().min(1).max(60).optional(),
              color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
              make_primary: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(20),
      })
      .parse(req.body || {});
    const remote = await listRemoteCalendars(conn as OAuthConnectionRow);
    const byId = new Map(remote.map((r) => [r.id, r]));
    const provider = connectionProvider(conn);
    const maxSort = Number(qGet<any>('SELECT COALESCE(MAX(sort), 0) AS m FROM calendars WHERE deleted_at IS NULL')?.m || 0);
    const created: any[] = [];
    const skipped: string[] = [];
    let sort = maxSort;
    let primaryCalendarId: string | null = null;
    for (const selection of body.calendars) {
      const target = byId.get(selection.id);
      if (!target) throw badRequest('Pick calendars from the connected account’s list.');
      const dup = qGet<any>('SELECT id FROM calendars WHERE connection_id = ? AND href = ? AND deleted_at IS NULL', conn.id, target.id);
      if (dup) {
        skipped.push(target.id);
        if (selection.make_primary) primaryCalendarId = dup.id;
        continue;
      }
      const cal = createEntity('calendar', {
        id: newId(),
        name: selection.name || target.name || 'Calendar',
        color: selection.color || target.color || SWATCHES[4].value,
        kind: provider,
        connection_id: conn.id,
        href: target.id,
        sort: ++sort,
      });
      created.push(cal);
      if (selection.make_primary) primaryCalendarId = cal.id;
    }
    let merged: Awaited<ReturnType<typeof mergeNativeEventsInto>> | null = null;
    let mergeError: string | null = null;
    if (primaryCalendarId) {
      try {
        merged = await mergeNativeEventsInto(primaryCalendarId, admin.id);
      } catch (err) {
        mergeError = err instanceof Error ? err.message : 'Could not move native events into the linked calendar.';
      }
    }
    for (const cal of created) {
      void syncCalendar(cal.id).catch((err) => console.warn('[calendar] initial OAuth sync failed:', err instanceof Error ? err.message : err));
    }
    if (created.length) announce();
    return { ok: true, calendars: created, skipped, merged, merge_error: mergeError };
  });

  // ---- Native calendars (name/colour/default) -------------------------------
  app.get('/api/admin/calendars', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>('SELECT * FROM calendars WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC');
    return {
      calendars: rows.map((c) => toClientRecord('calendar', decodeRow('calendar', c))),
      default_calendar_id: getSetting<string | null>('default_calendar_id', null),
    };
  });

  app.post('/api/admin/calendars', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        name: z.string().trim().min(1).max(60),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        make_default: z.boolean().optional(),
      })
      .parse(req.body);
    const maxSort = Number(qGet<any>('SELECT COALESCE(MAX(sort), 0) AS m FROM calendars WHERE deleted_at IS NULL')?.m || 0);
    const rec = createEntity('calendar', {
      id: newId(),
      name: body.name,
      color: body.color,
      kind: 'native',
      connection_id: null,
      href: null,
      sort: maxSort + 1,
    });
    if (body.make_default) setSetting('default_calendar_id', rec.id);
    announce();
    return { calendar: toClientRecord('calendar', rec), default_calendar_id: getSetting<string | null>('default_calendar_id', null) };
  });

  app.patch('/api/admin/calendars/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const existing = getEntity('calendar', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Calendar not found.');
    const body = z
      .object({
        name: z.string().trim().min(1).max(60).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        sort: z.number().optional(),
        make_default: z.boolean().optional(),
      })
      .parse(req.body);
    const patch: Record<string, any> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.color !== undefined) patch.color = body.color;
    if (body.sort !== undefined) patch.sort = body.sort;
    const rec = Object.keys(patch).length > 0 ? updateEntity('calendar', existing.id, patch) : existing;
    if (body.make_default) setSetting('default_calendar_id', existing.id);
    if (Object.keys(patch).length > 0 || body.make_default) announce();
    return { calendar: toClientRecord('calendar', rec), default_calendar_id: getSetting<string | null>('default_calendar_id', null) };
  });

  app.delete('/api/admin/calendars/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const existing = getEntity('calendar', P(req).id);
    if (!existing || existing.deleted_at) throw notFound('Calendar not found.');
    if (existing.kind !== 'native') throw badRequest('Linked calendars are removed with their connection under Linked calendars.');
    for (const ev of qAll<any>('SELECT id FROM events WHERE calendar_id = ? AND deleted_at IS NULL', existing.id)) {
      softDeleteEntity('event', ev.id);
    }
    softDeleteEntity('calendar', existing.id);
    if (getSetting<string | null>('default_calendar_id', null) === existing.id) setSetting('default_calendar_id', null);
    announce();
    return { ok: true };
  });

  // ---- CalDAV connections --------------------------------------------------
  app.get('/api/admin/caldav', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const conns = qAll<any>('SELECT * FROM caldav_connections ORDER BY created_at ASC');
    const syncIntervalSeconds = Math.max(15, Math.round(SYNC_INTERVAL_MS / 1000));
    return {
      connections: conns.map((c) => {
        const cals = qAll<any>('SELECT * FROM calendars WHERE connection_id = ? AND deleted_at IS NULL ORDER BY sort ASC, created_at ASC', c.id);
        const mapped = cals.map((cal) => ({
          id: cal.id,
          name: cal.name,
          color: cal.color,
          href: cal.href,
          provider: connectionProvider(c),
          event_count: Number(qGet<any>('SELECT COUNT(*) AS c FROM events WHERE calendar_id = ? AND deleted_at IS NULL', cal.id)?.c || 0),
        }));
        return {
          id: c.id,
          name: c.name,
          provider: connectionProvider(c),
          provider_label: providerDisplayName(connectionProvider(c)),
          account_email: c.account_email || null,
          url: c.url,
          username: c.provider === 'caldav' ? c.username : (c.account_email || ''),
          last_sync_at: c.last_sync_at,
          last_error: c.last_error,
          sync_interval_seconds: syncIntervalSeconds,
          next_sync_at: c.last_sync_at ? new Date(new Date(c.last_sync_at).getTime() + syncIntervalSeconds * 1000).toISOString() : null,
          created_at: c.created_at,
          updated_at: c.updated_at,
          calendars: mapped,
          calendar: mapped[0] || null,
        };
      }),
    };
  });

  app.post('/api/admin/caldav', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        name: z.string().trim().min(1).max(60),
        calendar_name: z.string().trim().min(1).max(60).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        url: z.string().trim().url(),
        username: z.string().trim().min(1).max(120),
        password: z.string().min(1).max(500),
        make_primary: z.boolean().optional().default(false),
      })
      .parse(req.body);
    if (!/^https?:\/\//i.test(body.url)) throw badRequest('Use an http:// or https:// CalDAV calendar URL.');
    const url = body.url.endsWith('/') ? body.url : `${body.url}/`;
    const test = await testCaldav(url, body.username, body.password);
    if (!test.ok) throw badRequest(test.message || 'Could not connect to that calendar.');
    const connId = newId();
    const ts = nowIso();
    qRun(
      'INSERT INTO caldav_connections (id, name, url, username, password_enc, last_sync_at, last_error, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1)',
      connId,
      body.name,
      url,
      body.username,
      encryptSecret(body.password),
      ts,
      ts,
    );
    let pathname = '/';
    try {
      pathname = new URL(url).pathname;
    } catch {
      /* ignore */
    }
    const maxSort = Number(qGet<any>('SELECT COALESCE(MAX(sort), 0) AS m FROM calendars WHERE deleted_at IS NULL')?.m || 0);
    const cal = createEntity('calendar', {
      id: newId(),
      name: body.calendar_name || body.name,
      color: body.color || SWATCHES[4].value,
      kind: 'caldav',
      connection_id: connId,
      href: pathname,
      sort: maxSort + 1,
    });
    let merged: Awaited<ReturnType<typeof mergeNativeEventsInto>> | null = null;
    let mergeError: string | null = null;
    if (body.make_primary) {
      try {
        merged = await mergeNativeEventsInto(cal.id, (req as any).admin?.id || null);
      } catch (err) {
        mergeError = err instanceof Error ? err.message : 'Could not move native events into the linked calendar.';
      }
    }
    void syncCalendar(cal.id).catch((err) => console.warn('[caldav] initial sync failed:', err instanceof Error ? err.message : err));
    announce();
    return { ok: true, connection_id: connId, calendar_id: cal.id, merged, merge_error: mergeError };
  });

  app.post('/api/admin/caldav/:id/merge-native', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const conn = getCaldavConnection(P(req).id);
    if (!conn) throw notFound('Calendar connection not found.');
    const body = z.object({ calendar_id: z.string().min(1).optional() }).parse(req.body || {});
    const cal = body.calendar_id
      ? qGet<any>('SELECT * FROM calendars WHERE id = ? AND connection_id = ? AND deleted_at IS NULL', body.calendar_id, conn.id)
      : qGet<any>('SELECT * FROM calendars WHERE connection_id = ? AND deleted_at IS NULL ORDER BY sort ASC LIMIT 1', conn.id);
    if (!cal) throw notFound('This connection has no calendar.');
    const merged = await mergeNativeEventsInto(cal.id, admin.id);
    void syncCalendar(cal.id).catch((err) => console.warn('[calendar] sync after merge failed:', err instanceof Error ? err.message : err));
    announce();
    return { ok: true, ...merged };
  });

  app.post('/api/admin/caldav/:id/move-to-native', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const conn = getCaldavConnection(P(req).id);
    if (!conn) throw notFound('Calendar connection not found.');
    const body = z.object({ calendar_id: z.string().min(1), source_calendar_id: z.string().min(1).optional() }).parse(req.body || {});
    const cal = body.source_calendar_id
      ? qGet<any>('SELECT * FROM calendars WHERE id = ? AND connection_id = ? AND deleted_at IS NULL', body.source_calendar_id, conn.id)
      : qGet<any>('SELECT * FROM calendars WHERE connection_id = ? AND deleted_at IS NULL ORDER BY sort ASC LIMIT 1', conn.id);
    if (!cal) throw notFound('This connection has no calendar.');
    const moved = moveLinkedEventsToNative(cal.id, body.calendar_id);
    return { ok: true, ...moved };
  });

  // Generic per-linked-calendar actions (work for CalDAV, Google and Microsoft).
  app.post('/api/admin/calendars/:id/merge-native', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    const admin = authAdmin(req, reply);
    if (!admin) return reply;
    const cal = getEntity('calendar', P(req).id);
    if (!cal || cal.deleted_at) throw notFound('Calendar not found.');
    if (cal.kind === 'native') throw badRequest('Only a linked calendar can become the primary calendar with a merge.');
    const merged = await mergeNativeEventsInto(cal.id, admin.id);
    void syncCalendar(cal.id).catch((err) => console.warn('[calendar] sync after merge failed:', err instanceof Error ? err.message : err));
    announce();
    return { ok: true, ...merged };
  });

  app.post('/api/admin/calendars/:id/move-to-native', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ calendar_id: z.string().min(1) }).parse(req.body || {});
    const moved = moveLinkedEventsToNative(P(req).id, body.calendar_id);
    return { ok: true, ...moved };
  });

  app.post('/api/admin/calendars/:id/sync', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const cal = getEntity('calendar', P(req).id);
    if (!cal || cal.deleted_at) throw notFound('Calendar not found.');
    if (cal.kind === 'native') throw badRequest('Native calendars are already stored in Oppidum.');
    try {
      await syncCalendar(cal.id);
    } catch (err) {
      console.warn('[calendar] sync failed:', err instanceof Error ? err.message : err);
      throw new HttpError(502, 'CALENDAR_SYNC_FAILED', 'Could not sync this calendar. Check the connection and try again.');
    }
    const conn = getCaldavConnection(cal.connection_id);
    return { ok: true, last_sync_at: conn?.last_sync_at || null, last_error: conn?.last_error || null };
  });

  app.delete('/api/admin/linked-calendars/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const cal = getEntity('calendar', P(req).id);
    if (!cal || cal.deleted_at) throw notFound('Calendar not found.');
    if (cal.kind === 'native') throw badRequest('Use the calendar delete action for native calendars.');
    for (const ev of qAll<any>('SELECT id FROM events WHERE calendar_id = ? AND deleted_at IS NULL', cal.id)) {
      softDeleteEntity('event', ev.id);
    }
    qRun('DELETE FROM pending_events WHERE calendar_id = ?', cal.id);
    qRun('DELETE FROM hidden_events WHERE calendar_id = ?', cal.id);
    qRun('DELETE FROM calendar_feeds WHERE calendar_id = ?', cal.id);
    softDeleteEntity('calendar', cal.id);
    if (cal.connection_id) {
      const remaining = Number(qGet<any>('SELECT COUNT(*) AS c FROM calendars WHERE connection_id = ? AND deleted_at IS NULL', cal.connection_id)?.c || 0);
      if (remaining === 0) qRun('DELETE FROM caldav_connections WHERE id = ?', cal.connection_id);
    }
    if (getSetting<string | null>('default_calendar_id', null) === cal.id) setSetting('default_calendar_id', null);
    announce();
    return { ok: true };
  });

  app.patch('/api/admin/caldav/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const conn = getCaldavConnection(P(req).id);
    if (!conn) throw notFound('Calendar connection not found.');
    const body = z
      .object({
        name: z.string().trim().min(1).max(60).optional(),
        calendar_name: z.string().trim().min(1).max(60).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        username: z.string().trim().min(1).max(120).optional(),
        password: z.string().min(1).max(500).optional(),
      })
      .parse(req.body);
    const cal = qGet<any>('SELECT * FROM calendars WHERE connection_id = ? AND deleted_at IS NULL LIMIT 1', conn.id);
    if (isOAuthConnection(conn)) {
      if (body.username !== undefined || body.password !== undefined) {
        throw badRequest('Reconnect the account to change its sign-in; name and colour can be edited here.');
      }
      if (body.name !== undefined) {
        qRun('UPDATE caldav_connections SET name = ?, updated_at = ?, version = version + 1 WHERE id = ?', body.name, nowIso(), conn.id);
      }
      if (cal) {
        const patch: Record<string, any> = {};
        if (body.calendar_name !== undefined) patch.name = body.calendar_name;
        if (body.color !== undefined) patch.color = body.color;
        if (Object.keys(patch).length > 0) updateEntity('calendar', cal.id, patch);
      }
      announce();
      return { ok: true };
    }
    if (body.name !== undefined || body.username !== undefined || body.password !== undefined) {
      const username = body.username || conn.username;
      const password = body.password || undefined;
      if (password) {
        const test = await testCaldav(conn.url, username, password);
        if (!test.ok) throw badRequest(test.message || 'Could not connect with those credentials.');
      }
      qRun(
        'UPDATE caldav_connections SET name = ?, username = ?, password_enc = ?, updated_at = ?, version = version + 1 WHERE id = ?',
        body.name || conn.name,
        username,
        password ? encryptSecret(password) : conn.password_enc,
        nowIso(),
        conn.id,
      );
    }
    if (cal) {
      const patch: Record<string, any> = {};
      if (body.calendar_name !== undefined) patch.name = body.calendar_name;
      if (body.color !== undefined) patch.color = body.color;
      if (Object.keys(patch).length > 0) updateEntity('calendar', cal.id, patch);
    }
    announce();
    return { ok: true };
  });

  app.post('/api/admin/caldav/:id/sync', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const conn = getCaldavConnection(P(req).id);
    if (!conn) throw notFound('Calendar connection not found.');
    const cals = qAll<any>('SELECT id FROM calendars WHERE connection_id = ? AND deleted_at IS NULL', conn.id);
    if (cals.length === 0) throw notFound('This connection has no calendar.');
    let firstError: unknown = null;
    for (const cal of cals) {
      try {
        await syncCalendar(cal.id);
      } catch (err) {
        firstError ||= err;
        console.warn('[calendar] sync failed:', err instanceof Error ? err.message : err);
      }
    }
    if (firstError) throw new HttpError(502, 'CALENDAR_SYNC_FAILED', 'Could not sync this calendar. Check the connection and try again.');
    const fresh = getCaldavConnection(conn.id);
    return { ok: true, synced: cals.length, last_sync_at: fresh?.last_sync_at || null, last_error: fresh?.last_error || null };
  });

  app.delete('/api/admin/caldav/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const conn = getCaldavConnection(P(req).id);
    if (!conn) throw notFound('Calendar connection not found.');
    const cals = qAll<any>('SELECT * FROM calendars WHERE connection_id = ? AND deleted_at IS NULL', conn.id);
    for (const cal of cals) {
      for (const ev of qAll<any>('SELECT id FROM events WHERE calendar_id = ? AND deleted_at IS NULL', cal.id)) {
        softDeleteEntity('event', ev.id);
      }
      qRun('DELETE FROM pending_events WHERE calendar_id = ?', cal.id);
      qRun('DELETE FROM hidden_events WHERE calendar_id = ?', cal.id);
      qRun('DELETE FROM calendar_feeds WHERE calendar_id = ?', cal.id);
      softDeleteEntity('calendar', cal.id);
      if (getSetting<string | null>('default_calendar_id', null) === cal.id) setSetting('default_calendar_id', null);
    }
    qRun('DELETE FROM caldav_connections WHERE id = ?', conn.id);
    announce();
    return { ok: true };
  });

  // ---- Import queue (events hidden without a metadata block) ---------------
  app.get('/api/admin/import-queue', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const calendarId = typeof (req.query as any).calendar_id === 'string' ? (req.query as any).calendar_id : undefined;
    const cals = qAll<any>("SELECT id, name, color FROM calendars WHERE kind != 'native' AND deleted_at IS NULL");
    const byId = new Map(cals.map((c) => [c.id, c]));
    const pending = listPendingEvents(calendarId).map((p) => ({
      ...p,
      calendar_name: byId.get(p.calendar_id)?.name || 'Calendar',
      calendar_color: byId.get(p.calendar_id)?.color || '#5A6684',
    }));
    const perCalendar = cals.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      pending: pending.filter((p) => p.calendar_id === c.id).length,
    }));
    return { pending, per_calendar: perCalendar, hidden_count: countHiddenEvents() };
  });

  app.post('/api/admin/import-queue/:id/import', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        owner_id: z.string().nullable().optional(),
        visibility: z.enum(['all', 'selected']).default('all'),
        visible_member_ids: z.array(z.string()).optional().default([]),
        tags: z.array(z.string()).optional().default([]),
      })
      .parse(req.body || {});
    const ev = await importPendingEvent(P(req).id, body);
    announce();
    return { ok: true, event: ev ? toClientRecord('event', ev) : null };
  });

  app.post('/api/admin/import-queue/:id/hide', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    hidePendingEvent(P(req).id);
    return { ok: true };
  });

  app.post('/api/admin/import-queue/hide-all', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ calendar_id: z.string().optional() }).parse(req.body || {});
    const count = hideAllPending(body.calendar_id);
    return { ok: true, hidden: count };
  });

  // ---- ICS feeds -----------------------------------------------------------
  app.get('/api/admin/feeds', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const rows = qAll<any>(
      `SELECT f.*, c.name AS calendar_name, c.color AS calendar_color, m.name AS member_name
       FROM calendar_feeds f
       LEFT JOIN calendars c ON c.id = f.calendar_id
       LEFT JOIN members m ON m.id = f.member_id
       ORDER BY f.created_at DESC`,
    );
    return {
      feeds: rows.map((f) => ({
        id: f.id,
        calendar_id: f.calendar_id,
        all_calendars: f.calendar_id === 'all',
        calendar_name: f.calendar_id === 'all' ? 'All calendars' : f.calendar_name || 'Calendar',
        calendar_color: f.calendar_id === 'all' ? '#5A6684' : f.calendar_color || '#0E8F8B',
        member_id: f.member_id,
        member_name: f.member_name || 'Member',
        token: f.token,
        url: `${APP_URL}/feeds/${f.token}.ics`,
        created_at: f.created_at,
        revoked_at: f.revoked_at,
      })),
    };
  });

  app.post('/api/admin/feeds', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z.object({ calendar_id: z.string().min(1), member_id: z.string().min(1) }).parse(req.body);
    const allCalendars = body.calendar_id === 'all';
    let cal: any = null;
    if (!allCalendars) {
      cal = getEntity('calendar', body.calendar_id);
      if (!cal || cal.deleted_at) throw notFound('Calendar not found.');
      if (cal.kind !== 'native') throw badRequest('Feeds are created for native calendars. Linked CalDAV calendars are already shared by their own server.');
    }
    const member = getEntity('member', body.member_id);
    if (!member || member.deleted_at || !member.active || member.kind !== 'adult') throw badRequest('Pick an active adult member as the feed’s view.');
    const id = newId();
    const token = randomToken(24);
    const ts = nowIso();
    const calendarId = allCalendars ? 'all' : cal.id;
    qRun('INSERT INTO calendar_feeds (id, calendar_id, member_id, token, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)', id, calendarId, member.id, token, ts);
    return {
      feed: {
        id,
        calendar_id: calendarId,
        all_calendars: allCalendars,
        calendar_name: allCalendars ? 'All calendars' : cal.name,
        calendar_color: allCalendars ? '#5A6684' : cal.color,
        member_id: member.id,
        member_name: member.name,
        token,
        url: `${APP_URL}/feeds/${token}.ics`,
        created_at: ts,
        revoked_at: null,
      },
    };
  });

  app.delete('/api/admin/feeds/:id', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const feed = qGet<any>('SELECT id FROM calendar_feeds WHERE id = ?', P(req).id);
    if (!feed) throw notFound('Feed not found.');
    qRun('UPDATE calendar_feeds SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), feed.id);
    return { ok: true };
  });

  // ---- Settings & backups --------------------------------------------------
  app.patch('/api/admin/settings', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const body = z
      .object({
        household_name: z.string().trim().min(1).max(80).optional(),
        timezone: z.string().trim().max(80).optional(),
        default_event_reminder: z.number().int().min(0).max(10080).optional(),
        default_task_reminder: z.number().int().min(0).max(10080).optional(),
        external_sharing_enabled: z.boolean().optional(),
        weather_location: z.string().trim().max(120).nullable().optional(),
      })
      .parse(req.body);
    if (body.timezone !== undefined) {
      if (!isValidTimezone(body.timezone)) throw badRequest('Pick a valid timezone, e.g. Europe/London.');
      setSetting('timezone', body.timezone);
    }
    if (body.household_name !== undefined) setSetting('household_name', body.household_name);
    if (body.default_event_reminder !== undefined) setSetting('default_event_reminder', body.default_event_reminder);
    if (body.default_task_reminder !== undefined) setSetting('default_task_reminder', body.default_task_reminder);
    if (body.external_sharing_enabled !== undefined) setSetting('external_sharing_enabled', body.external_sharing_enabled);
    if (body.weather_location !== undefined) {
      const query = (body.weather_location || '').trim();
      if (!query) {
        setHouseholdWeatherLocation(null);
      } else {
        const existing = getHouseholdWeatherLocation();
        if (!existing || existing.name.toLowerCase() !== query.toLowerCase()) {
          if (query.length < 2) throw badRequest('Enter a town or city for the weather location, or leave it blank.');
          let hit;
          try {
            hit = await geocodePlace(query);
          } catch {
            throw new HttpError(502, 'GEOCODING_UNAVAILABLE', 'Could not look up that place right now. Check the connection and try again.');
          }
          if (!hit) throw new HttpError(422, 'PLACE_NOT_FOUND', 'Could not find that place. Try a nearby town or city.');
          setHouseholdWeatherLocation(hit);
        }
      }
    }
    announce();
    return { ok: true, weather_location: getHouseholdWeatherLocation() };
  });

  app.get('/api/admin/backups', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    return { backups: listBackups() };
  });

  app.post('/api/admin/backups', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const backup = createBackup('manual');
    return { ok: true, backup };
  });

  app.get('/api/admin/backups/:name/download', { config: { rateLimit: { max: 600, timeWindow: 60_000 } } }, async (req, reply) => {
    if (!authAdmin(req, reply)) return reply;
    const name = P(req).name;
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*\.sqlite$/.test(name)) throw badRequest('Invalid backup name.');
    const backupsRoot = path.resolve(BACKUPS_DIR);
    const file = path.resolve(backupsRoot, name);
    if (!file.startsWith(`${backupsRoot}${path.sep}`)) throw badRequest('Invalid backup name.');
    if (!fs.existsSync(file)) throw notFound('Backup not found.');
    reply.header('Content-Type', 'application/octet-stream').header('Content-Disposition', `attachment; filename="${name}"`);
    return reply.send(fs.createReadStream(file));
  });
}

// Local import kept at the bottom to avoid extra module noise; sha256 of a Buffer.
import crypto from 'node:crypto';
function cryptoHashHex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

void DEFAULT_STATUSES;
void PRIORITIES;
void asString;
void tokenPrefix;
void getCaldavConnection;
void updateEntity;
void softDeleteEntity;
void logChange;
void currentSeq;
void fsSync;
