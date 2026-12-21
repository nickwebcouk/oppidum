import * as webPushNs from 'web-push';
const webpush: typeof import('web-push') = ((webPushNs as any).default ?? webPushNs) as typeof import('web-push');
import { getSetting, qAll, qRun, setSetting } from './db.ts';
import { newId } from '@oppidum/shared';
import { decryptSecret, encryptSecret } from './util.ts';

export function getVapidKeys(): { publicKey: string; privateKey: string } {
  const stored = getSetting<{ publicKey?: string; privateKey?: string; privateKeyEnc?: string } | null>('vapid_keys', null);
  if (stored?.publicKey && stored?.privateKeyEnc) {
    return { publicKey: stored.publicKey, privateKey: decryptSecret(stored.privateKeyEnc) };
  }
  if (stored?.publicKey && stored?.privateKey) {
    // Migrate legacy plaintext VAPID private keys to encrypted-at-rest storage.
    setSetting('vapid_keys', { publicKey: stored.publicKey, privateKeyEnc: encryptSecret(stored.privateKey) });
    return { publicKey: stored.publicKey, privateKey: stored.privateKey };
  }
  const generated = webpush.generateVAPIDKeys();
  setSetting('vapid_keys', { publicKey: generated.publicKey, privateKeyEnc: encryptSecret(generated.privateKey) });
  return generated;
}

export function publicVapidKey(): string {
  return getVapidKeys().publicKey;
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export async function sendPushToMember(memberId: string, payload: PushPayload): Promise<void> {
  try {
    const subs = qAll<any>(
      `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscriptions s
       JOIN devices d ON d.id = s.device_id
       WHERE d.member_id = ? AND d.revoked_at IS NULL AND s.failed_at IS NULL`,
      memberId,
    );
    if (subs.length === 0) return;
    const keys = getVapidKeys();
    webpush.setVapidDetails(`mailto:admin@${new URL(process.env.APP_URL || 'http://localhost').hostname}`, keys.publicKey, keys.privateKey);
    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || '/today',
      tag: payload.tag || 'oppidum',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
    });
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 3600 });
        } catch (err: any) {
          const status = err?.statusCode;
          if (status === 404 || status === 410) {
            qRun('UPDATE push_subscriptions SET failed_at = ? WHERE id = ?', new Date().toISOString(), s.id);
          } else {
            console.warn('[push] send failed:', status || err?.message || err);
          }
        }
      }),
    );
  } catch (err) {
    console.warn('[push] error:', err);
  }
}

export function createNotification(
  memberId: string,
  input: { kind: string; title: string; body?: string; url?: string; data?: Record<string, unknown> },
): void {
  const id = newId();
  const ts = new Date().toISOString();
  qRun(
    'INSERT INTO notifications (id, member_id, kind, title, body, url, data, read_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
    id,
    memberId,
    input.kind,
    input.title,
    input.body || '',
    input.url || null,
    JSON.stringify(input.data || {}),
    ts,
  );
  void sendPushToMember(memberId, { title: input.title, body: input.body || '', url: input.url || '/today', tag: input.kind });
}

export function notifyMany(
  memberIds: Array<string | null | undefined>,
  input: { kind: string; title: string; body?: string; url?: string; data?: Record<string, unknown>; exclude?: string | null },
): void {
  const seen = new Set<string>();
  for (const id of memberIds) {
    if (!id || id === input.exclude || seen.has(id)) continue;
    seen.add(id);
    createNotification(id, input);
  }
}
