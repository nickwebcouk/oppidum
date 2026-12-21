import crypto from 'node:crypto';
import { APP_URL } from './config.ts';
import { randomToken } from './util.ts';

// ---------------------------------------------------------------------------
// TOTP (RFC 6238, SHA-1, 30s steps, 6 digits) and recovery codes
// ---------------------------------------------------------------------------

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=.-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(bytes = 20): string {
  return base32Encode(crypto.randomBytes(bytes));
}

export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const buf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  buf.writeUInt32BE(high, 0);
  buf.writeUInt32BE(low, 4);
  const digest = crypto.createHmac('sha1', secret).update(buf).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const code = ((digest[offset]! & 0x7f) << 24) | ((digest[offset + 1]! & 0xff) << 16) | ((digest[offset + 2]! & 0xff) << 8) | (digest[offset + 3]! & 0xff);
  return String(code % 10 ** digits).padStart(digits, '0');
}

export function totpCode(secretBase32: string, timeMs = Date.now(), digits = 6, stepSeconds = 30): string {
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  return hotp(base32Decode(secretBase32), counter, digits);
}

/**
 * Verify a TOTP code and return the matched time-step counter (for replay
 * protection), or null when the code is invalid. The ±1 step window tolerates
 * clock drift; callers must reject a step that is not greater than the last
 * accepted step for the member.
 */
export function verifyTotpStep(
  secretBase32: string,
  code: string,
  nowMs = Date.now(),
  opts: { window?: number; stepSeconds?: number; digits?: number } = {},
): number | null {
  const clean = String(code || '').replace(/\s+/g, '');
  const digits = opts.digits ?? 6;
  if (!new RegExp(`^\\d{${digits}}$`).test(clean)) return null;
  const step = opts.stepSeconds ?? 30;
  const window = opts.window ?? 1;
  const counter = Math.floor(nowMs / 1000 / step);
  let secret: Buffer;
  try {
    secret = base32Decode(secretBase32);
  } catch {
    return null;
  }
  const expected = Buffer.from(clean);
  for (let drift = -window; drift <= window; drift++) {
    const candidateStep = counter + drift;
    const candidate = Buffer.from(hotp(secret, candidateStep, digits));
    if (candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected)) return candidateStep;
  }
  return null;
}

export function verifyTotp(
  secretBase32: string,
  code: string,
  nowMs = Date.now(),
  opts: { window?: number; stepSeconds?: number; digits?: number } = {},
): boolean {
  return verifyTotpStep(secretBase32, code, nowMs, opts) !== null;
}

export function otpauthUrl(secretBase32: string, accountName: string, issuer = 'Oppidum'): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const params = new URLSearchParams({ secret: secretBase32, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
  return `otpauth://totp/${label}?${params.toString()}`;
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRecoveryCodes(count = 8): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j++) raw += RECOVERY_ALPHABET[bytes[j]! % RECOVERY_ALPHABET.length];
    out.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return out;
}

export function normalizeRecoveryCode(input: string): string {
  return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ---------------------------------------------------------------------------
// WebAuthn config + short-lived ceremony flows (in-memory)
// ---------------------------------------------------------------------------

export function webauthnConfig(): { rpID: string; rpName: string; expectedOrigin: string } {
  const url = new URL(APP_URL);
  return { rpID: url.hostname, rpName: 'Oppidum', expectedOrigin: url.origin };
}

export interface WebAuthnFlow {
  kind: 'webauthn-reg' | 'webauthn-auth';
  challenge: string;
  memberId?: string;
  expiresAt: number;
}

const flows = new Map<string, WebAuthnFlow>();
const FLOW_TTL_MS = 5 * 60_000;

export function putFlow(kind: WebAuthnFlow['kind'], data: { challenge: string; memberId?: string }): string {
  cleanupFlows();
  const id = randomToken(18);
  flows.set(id, { kind, challenge: data.challenge, memberId: data.memberId, expiresAt: Date.now() + FLOW_TTL_MS });
  return id;
}

export function takeFlow(id: string, kind: WebAuthnFlow['kind']): WebAuthnFlow | null {
  const flow = flows.get(id);
  flows.delete(id);
  if (!flow || flow.kind !== kind || flow.expiresAt < Date.now()) return null;
  return flow;
}

function cleanupFlows(): void {
  const now = Date.now();
  for (const [id, flow] of flows) if (flow.expiresAt < now) flows.delete(id);
}

setInterval(cleanupFlows, 60_000).unref();
