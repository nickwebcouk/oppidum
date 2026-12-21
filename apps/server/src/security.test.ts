import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hotp,
  normalizeRecoveryCode,
  otpauthUrl,
  totpCode,
  verifyTotp,
  verifyTotpStep,
} from './security.ts';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32("12345678901234567890")

test('base32 round-trips and generated secrets are valid', () => {
  const buf = Buffer.from('12345678901234567890');
  assert.equal(base32Encode(buf), RFC_SECRET);
  assert.deepEqual(base32Decode(RFC_SECRET), buf);
  const secret = generateTotpSecret();
  assert.ok(secret.length >= 32);
  assert.doesNotThrow(() => base32Decode(secret));
});

test('TOTP matches the RFC 6238 SHA-1 test vector', () => {
  // T = 59s -> counter 1; 8-digit RFC value 94287082 -> 6-digit 287082.
  assert.equal(hotp(base32Decode(RFC_SECRET), 1, 8), '94287082');
  assert.equal(totpCode(RFC_SECRET, 59_000, 6), '287082');
  assert.equal(verifyTotp(RFC_SECRET, '287082', 59_000), true);
  assert.equal(verifyTotp(RFC_SECRET, '287083', 59_000), false);
  // Adjacent step accepted within the ±1 window, far away rejected.
  assert.equal(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, 89_000), 59_000), true);
  assert.equal(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, 149_000), 59_000), false);
  assert.equal(verifyTotp(RFC_SECRET, 'abcdef', 59_000), false);
});

test('verifyTotpStep returns the matched step for replay protection', () => {
  // T=59s -> counter/step 1.
  assert.equal(verifyTotpStep(RFC_SECRET, '287082', 59_000), 1);
  assert.equal(verifyTotpStep(RFC_SECRET, '287083', 59_000), null);
  // Adjacent step is accepted with its own counter so callers can reject replays.
  const next = totpCode(RFC_SECRET, 89_000);
  assert.equal(verifyTotpStep(RFC_SECRET, next, 59_000), 2);
  assert.equal(verifyTotpStep(RFC_SECRET, 'abcdef', 59_000), null);
});

test('otpauth URL and recovery codes', () => {
  const url = new URL(otpauthUrl('ABCDEF', 'alex@example.com'));
  assert.equal(url.protocol, 'otpauth:');
  assert.equal(url.searchParams.get('secret'), 'ABCDEF');
  assert.equal(url.searchParams.get('issuer'), 'Oppidum');
  assert.equal(url.searchParams.get('digits'), '6');
  const codes = generateRecoveryCodes(8);
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  for (const c of codes) assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(normalizeRecoveryCode(' abcd-efgh '), 'ABCDEFGH');
});
