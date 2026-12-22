import crypto from 'node:crypto';
import fs from 'node:fs';
import { argon2id, argon2Verify } from 'hash-wasm';
import { SECRET_KEY_PATH } from './config.ts';

export function nowIso(): string {
  return new Date().toISOString();
}

export function addDaysIso(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * 86_400_000).toISOString();
}

export function addMinutesIso(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashToken(token: string): string {
  return sha256Hex(token);
}

/** API keys are stored with a slow hash even though they already have high entropy. */
export function hashApiKeyToken(token: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(token, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString('base64url')}:${hash.toString('base64url')}`;
}

export function verifyApiKeyToken(token: string, stored: string): boolean {
  if (!stored.startsWith('scrypt:')) return false;
  const [, saltB64, hashB64] = stored.split(':');
  if (!saltB64 || !hashB64) return false;
  try {
    const expected = Buffer.from(hashB64, 'base64url');
    const actual = crypto.scryptSync(token, Buffer.from(saltB64, 'base64url'), expected.length, { N: 16384, r: 8, p: 1 });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** Keyed hash for recovery codes so a leaked database/backup alone can't brute-force the 40-bit codes. */
export function hashRecoveryCode(normalizedCode: string): string {
  return crypto.createHmac('sha256', getMasterKey()).update(normalizedCode).digest('hex');
}

export function tokenPrefix(token: string): string {
  return token.slice(0, 8);
}

const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateInviteCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i++) raw += INVITE_ALPHABET[crypto.randomInt(0, INVITE_ALPHABET.length)];
  return raw;
}

export function formatInviteCode(normalized: string): string {
  return normalized.length === 8 ? `${normalized.slice(0, 4)}-${normalized.slice(4)}` : normalized;
}

export function normalizeInviteCode(input: string): string {
  return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return argon2id({
    password,
    salt,
    parallelism: 1,
    iterations: 3,
    memorySize: 19_456,
    hashLength: 32,
    outputType: 'encoded',
  });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await argon2Verify({ password, hash });
  } catch {
    return false;
  }
}

let masterKey: Buffer | null = null;

export function getMasterKey(): Buffer {
  if (masterKey) return masterKey;
  if (fs.existsSync(SECRET_KEY_PATH)) {
    masterKey = Buffer.from(fs.readFileSync(SECRET_KEY_PATH, 'utf8').trim(), 'base64');
  } else {
    masterKey = crypto.randomBytes(32);
    fs.writeFileSync(SECRET_KEY_PATH, masterKey.toString('base64') + '\n', { mode: 0o600 });
  }
  if (masterKey.length !== 32) throw new Error('Invalid secret key length');
  return masterKey;
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getMasterKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptSecret(payload: string): string {
  const [version, ivB64, tagB64, encB64] = payload.split(':');
  if (version !== 'v1' || !ivB64 || !tagB64 || !encB64) throw new Error('Unsupported secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getMasterKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(encB64, 'base64')), decipher.final()]).toString('utf8');
}

export function slugify(input: string): string {
  const normalized = String(input || '')
    .slice(0, 240)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const out: string[] = [];
  let pendingDash = false;
  for (const ch of normalized) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      if (pendingDash && out.length > 0) out.push('-');
      out.push(ch);
      pendingDash = false;
    } else if (out.length > 0) {
      pendingDash = true;
    }
  }
  return out.join('') || 'member';
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function pick<T>(arr: readonly T[], random = false): T {
  if (random) return arr[Math.floor(Math.random() * arr.length)]!;
  return arr[0]!;
}

export function clampString(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

export function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

export function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}
