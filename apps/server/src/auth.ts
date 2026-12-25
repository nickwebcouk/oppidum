import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_URL } from './config.ts';
import { getEntity, qAll, qGet, qRun } from './db.ts';
import { hashToken, nowIso, parseCookies, randomToken, verifyApiKeyToken } from './util.ts';
import { newId, type ApiKeyScope, type MemberRecord } from '@oppidum/shared';

export interface ApiKeyContext {
  id: string;
  name: string;
  scope: ApiKeyScope;
}

export interface DeviceContext {
  device: any;
  member: MemberRecord;
  apiKey: ApiKeyContext | null;
}

export function readDeviceToken(req: FastifyRequest, opts: { allowQuery?: boolean } = {}): string | null {
  const header = req.headers['x-device-token'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Device\s+/i.test(auth)) return auth.replace(/^Device\s+/i, '').trim();
  // Long-lived device tokens must never be accepted in URLs (leaks via logs,
  // browser history and Referer). Short-lived one-time tickets are used for
  // EventSource (see createSseTicket); this escape hatch exists only for
  // explicitly opted-in compatibility paths.
  if (opts.allowQuery) {
    const query = req.query as Record<string, unknown> | undefined;
    if (query && typeof query.token === 'string' && query.token) return query.token;
  }
  return null;
}

/**
 * API keys use `Authorization: Bearer <key>` (or `X-API-Key: <key>`).
 * Long-lived device tokens use `x-device-token` or `Authorization: Device <token>`.
 */
export function readApiKeyToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (token) return token;
  }
  const header = req.headers['x-api-key'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  return null;
}

/**
 * Resolve a presented API key to an acting member.
 * - `user` keys act on the member's behalf with normal (non-admin) visibility.
 * - `admin` keys are only valid while their owner is still an active admin and
 *   grant admin API access plus household-wide data visibility.
 */
export function resolveApiKeyToken(token: string): { device: any; member: MemberRecord; apiKey: ApiKeyContext } | null {
  if (!token || token.length > 300) return null;
  const candidates = qAll<any>('SELECT * FROM api_keys WHERE token_prefix = ? AND revoked_at IS NULL', token.slice(0, 12));
  const row = candidates.find((candidate) => verifyApiKeyToken(token, String(candidate.token_hash || '')));
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return null;
  if (row.scope !== 'user' && row.scope !== 'admin') return null;
  const member = getEntity('member', row.member_id);
  if (!member || member.deleted_at || !member.active || member.kind !== 'adult') return null;
  if (row.scope === 'admin' && member.role !== 'admin') return null;
  const last = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
  if (Date.now() - last > 60_000) {
    qRun('UPDATE api_keys SET last_used_at = ? WHERE id = ?', nowIso(), row.id);
  }
  const effectiveMember = row.scope === 'user' ? ({ ...member, role: 'member' } as MemberRecord) : member;
  const device = {
    id: row.id,
    name: `API key: ${row.name}`,
    platform: 'api',
    member_id: row.member_id,
    created_at: row.created_at,
    last_seen_at: row.last_used_at || null,
  };
  return {
    device,
    member: effectiveMember,
    apiKey: { id: row.id, name: row.name, scope: row.scope as ApiKeyScope },
  };
}

export function authDevice(
  req: FastifyRequest,
  reply: FastifyReply,
  opts: { allowQuery?: boolean; deviceOnly?: boolean } = {},
): DeviceContext | null {
  const token = readDeviceToken(req, opts);
  if (!token) {
    const apiKeyToken = readApiKeyToken(req);
    if (apiKeyToken) {
      if (opts.deviceOnly) {
        reply.code(403).send({ error: 'This action needs a signed-in device, not an API key.', code: 'API_KEY_NOT_ALLOWED' });
        return null;
      }
      const resolved = resolveApiKeyToken(apiKeyToken);
      if (!resolved) {
        reply.code(401).send({ error: 'This API key is invalid or was revoked.', code: 'API_KEY_INVALID' });
        return null;
      }
      return resolved;
    }
    reply.code(401).send({ error: 'Sign in on a device (x-device-token) or send an API key.', code: 'DEVICE_REQUIRED' });
    return null;
  }
  const device = qGet<any>('SELECT * FROM devices WHERE token_hash = ?', hashToken(token));
  if (!device || device.revoked_at) {
    reply.code(401).send({ error: 'This device is not enrolled or was revoked.', code: 'DEVICE_UNKNOWN' });
    return null;
  }
  if (device.expires_at && new Date(device.expires_at).getTime() <= Date.now()) {
    qRun('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), device.id);
    reply.code(401).send({ error: 'This device session has expired. Please sign in again.', code: 'DEVICE_EXPIRED' });
    return null;
  }
  const member = getEntity('member', device.member_id);
  if (!member || member.deleted_at || !member.active || member.kind !== 'adult') {
    reply.code(401).send({ error: 'This household member is inactive.', code: 'MEMBER_INACTIVE' });
    return null;
  }
  // Touch last_seen_at at most once a minute.
  const last = device.last_seen_at ? new Date(device.last_seen_at).getTime() : 0;
  if (Date.now() - last > 60_000) {
    qRun('UPDATE devices SET last_seen_at = ? WHERE id = ?', nowIso(), device.id);
  }
  return { device, member, apiKey: null };
}

export function publicMember(member: any, opts: { includeLocation?: boolean } = {}): MemberRecord {
  const copy = { ...member };
  delete copy.email;
  delete copy.password_hash;
  delete copy.totp_secret_enc;
  delete copy.totp_enabled;
  delete copy.totp_last_step;
  // Exact coordinates / town are only returned for the caller's own member
  // record (Settings/Today); other members never receive them.
  if (!opts.includeLocation) {
    delete copy.location_name;
    delete copy.latitude;
    delete copy.longitude;
  }
  return copy as MemberRecord;
}

export function currentAdmin(req: FastifyRequest): any | null {
  const legacy = parseCookies(req.headers.cookie as string | undefined);
  const cookies = ((req as any).cookies as Record<string, string> | undefined) || legacy;
  const token = cookies['oppidum_session'];
  if (!token) return null;
  const session = qGet<any>('SELECT * FROM sessions WHERE token_hash = ?', hashToken(token));
  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) return null;
  const member = getEntity('member', session.member_id);
  if (!member || member.deleted_at || !member.active || member.role !== 'admin') return null;
  return member;
}

export function authAdmin(req: FastifyRequest, reply: FastifyReply, opts: { csrf?: boolean } = {}): any | null {
  const apiKeyToken = readApiKeyToken(req);
  if (apiKeyToken) {
    const resolved = resolveApiKeyToken(apiKeyToken);
    if (!resolved) {
      reply.code(401).send({ error: 'This API key is invalid or was revoked.', code: 'API_KEY_INVALID' });
      return null;
    }
    if (resolved.apiKey?.scope !== 'admin' || resolved.member.role !== 'admin') {
      reply.code(403).send({ error: 'An admin API key is required for this action.', code: 'ADMIN_KEY_REQUIRED' });
      return null;
    }
    (req as any).admin = resolved.member;
    (req as any).apiKey = resolved.apiKey;
    return resolved.member;
  }
  const admin = currentAdmin(req);
  if (!admin) {
    reply.code(401).send({ error: 'Admin sign-in required.', code: 'ADMIN_REQUIRED' });
    return null;
  }
  const method = (req.method || 'GET').toUpperCase();
  if (opts.csrf !== false && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const cookies = ((req as any).cookies as Record<string, string> | undefined) || parseCookies(req.headers.cookie as string | undefined);
    const csrfCookie = cookies['oppidum_csrf'];
    const csrfHeader = req.headers['x-csrf-token'];
    if (!csrfCookie || typeof csrfHeader !== 'string' || csrfHeader !== csrfCookie) {
      reply.code(403).send({ error: 'Security check failed. Refresh the admin page and try again.', code: 'CSRF_FAILED' });
      return null;
    }
  }
  (req as any).admin = admin;
  return admin;
}

export const ADMIN_SESSION_MS = 12 * 60 * 60_000;

export function createAdminSession(req: FastifyRequest, reply: FastifyReply, memberId: string): { csrfToken: string } {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const now = new Date();
  const expires = new Date(now.getTime() + ADMIN_SESSION_MS);
  qRun(
    'INSERT INTO sessions (id, member_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    newId(),
    memberId,
    hashToken(token),
    now.toISOString(),
    expires.toISOString(),
  );
  const secure = APP_URL.startsWith('https://');
  reply.setCookie('oppidum_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: ADMIN_SESSION_MS / 1000,
  });
  reply.setCookie('oppidum_csrf', csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: ADMIN_SESSION_MS / 1000,
  });
  return { csrfToken };
}

export function clearAdminSession(req: FastifyRequest, reply: FastifyReply): void {
  const cookies = ((req as any).cookies as Record<string, string> | undefined) || parseCookies(req.headers.cookie as string | undefined);
  const token = cookies['oppidum_session'];
  if (token) qRun('DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
  reply.clearCookie('oppidum_session', { path: '/' });
  reply.clearCookie('oppidum_csrf', { path: '/' });
}

// Tiny in-memory rate limiter for public endpoints.
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  b.count += 1;
  if (b.count > limit) return false;
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  for (const [k, t] of sseTickets) if (t.expiresAt <= now) sseTickets.delete(k);
}, 60_000).unref();

// ---------------------------------------------------------------------------
// Short-lived one-time tickets for EventSource (avoids long-lived tokens in URLs)
// ---------------------------------------------------------------------------

export interface SseTicket {
  deviceId: string;
  memberId: string;
  expiresAt: number;
}

const sseTickets = new Map<string, SseTicket>();
const SSE_TICKET_TTL_MS = 60_000;

export function createSseTicket(deviceId: string, memberId: string): string {
  const now = Date.now();
  for (const [k, t] of sseTickets) if (t.expiresAt <= now) sseTickets.delete(k);
  const ticket = randomToken(24);
  sseTickets.set(ticket, { deviceId, memberId, expiresAt: now + SSE_TICKET_TTL_MS });
  return ticket;
}

export function takeSseTicket(ticket: string): SseTicket | null {
  const t = sseTickets.get(ticket);
  sseTickets.delete(ticket);
  if (!t || t.expiresAt <= Date.now()) return null;
  return t;
}

/** Validate that a device row is still live (not revoked/expired) and its member active. */
export function deviceStillValid(deviceId: string, memberId?: string): boolean {
  const device = qGet<any>('SELECT * FROM devices WHERE id = ?', deviceId);
  if (!device || device.revoked_at) return false;
  if (device.expires_at && new Date(device.expires_at).getTime() <= Date.now()) return false;
  const member = getEntity('member', device.member_id);
  if (!member || member.deleted_at || !member.active || member.kind !== 'adult') return false;
  if (memberId && member.id !== memberId) return false;
  return true;
}
