import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-share-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');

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

test('public share links expose only the guest’s own RSVP', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'Share Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password: 'adminpassword123' } });
  const token = login.json().token as string;
  const memberId = login.json().member.id as string;
  const setting = await admin('PATCH', '/api/admin/settings', { external_sharing_enabled: true });
  assert.equal(setting.statusCode, 200, setting.body);
  const cals = await admin('GET', '/api/admin/calendars');
  const calId = cals.json().calendars[0].id as string;
  const eventId = 'share-test-event-0000000000001';
  const push = await app.inject({
    method: 'POST',
    url: '/api/sync/push',
    headers: { 'x-device-token': token },
    payload: {
      ops: [
        {
          op_id: 'op-share-event-000000000000001',
          entity: 'event',
          action: 'create',
          entity_id: eventId,
          data: {
            id: eventId,
            calendar_id: calId,
            title: 'Big Dinner',
            description: 'Bring a dish',
            location: 'Hall',
            start_at: '2026-12-24T18:00:00.000Z',
            end_at: '2026-12-24T21:00:00.000Z',
            all_day: false,
            owner_id: memberId,
            visibility: 'all',
            visible_member_ids: [],
            tags: [],
          },
        },
      ],
    },
  });
  assert.equal(push.statusCode, 200, push.body);
  assert.equal(push.json().results[0].ok, true, push.body);
  const link = await app.inject({ method: 'POST', url: `/api/events/${eventId}/share-links`, headers: { 'x-device-token': token }, payload: { expires_in_days: 7 } });
  assert.equal(link.statusCode, 200, link.body);
  const shareToken = String(link.json().link.url).split('/share/')[1];

  const rsvp1 = await app.inject({
    method: 'POST',
    url: `/api/public/share/${shareToken}/rsvp`,
    payload: { name: 'Alex', response: 'yes', message: 'Coming with pie' },
  });
  assert.equal(rsvp1.statusCode, 200, rsvp1.body);
  const edit1 = rsvp1.json().edit_token as string;
  const rsvp2 = await app.inject({
    method: 'POST',
    url: `/api/public/share/${shareToken}/rsvp`,
    payload: { name: 'Sam', response: 'no', message: 'Away that week' },
  });
  assert.equal(rsvp2.statusCode, 200, rsvp2.body);
  const edit2 = rsvp2.json().edit_token as string;

  // Anonymous view: no guest replies at all (not even an empty list).
  const anon = await app.inject({ method: 'GET', url: `/api/public/share/${shareToken}` });
  assert.equal(anon.statusCode, 200, anon.body);
  assert.equal(anon.json().my_response, null);
  assert.equal('responses' in anon.json(), false, 'public payload must not include all responses');
  assert.ok(!anon.body.includes('Alex') && !anon.body.includes('Sam') && !anon.body.includes('Away'));

  // Each guest sees only their own reply via their edit token.
  const mine1 = await app.inject({ method: 'GET', url: `/api/public/share/${shareToken}`, headers: { 'x-rsvp-edit-token': edit1 } });
  assert.equal(mine1.statusCode, 200, mine1.body);
  assert.equal(mine1.json().my_response.guest_name, 'Alex');
  assert.equal(mine1.json().my_response.response, 'yes');
  assert.equal(mine1.json().my_response.message, 'Coming with pie');
  assert.ok(!mine1.body.includes('Sam') && !mine1.body.includes('Away'));
  const mine2 = await app.inject({ method: 'GET', url: `/api/public/share/${shareToken}`, headers: { 'x-rsvp-edit-token': edit2 } });
  assert.equal(mine2.statusCode, 200, mine2.body);
  assert.equal(mine2.json().my_response.guest_name, 'Sam');
  assert.equal(mine2.json().my_response.response, 'no');
  assert.ok(!mine2.body.includes('Alex') && !mine2.body.includes('Coming with pie'));

  // A bogus token reveals nothing.
  const bogus = await app.inject({ method: 'GET', url: `/api/public/share/${shareToken}`, headers: { 'x-rsvp-edit-token': 'not-a-real-token' } });
  assert.equal(bogus.statusCode, 200, bogus.body);
  assert.equal(bogus.json().my_response, null);
  assert.ok(!bogus.body.includes('Alex') && !bogus.body.includes('Sam'));
});
