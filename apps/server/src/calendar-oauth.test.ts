import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-oauth-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { getEntity, qAll, qGet, qRun } = await import('./db.ts');
const Ics = await import('./ics.ts');
const { _graphEventToIcsForTests } = await import('./calendarProviders.ts');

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
function cookieHeader() {
  return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
}
async function admin(method: string, url: string, payload?: any) {
  const res = await app.inject({
    method: method as any,
    url,
    payload,
    headers: { cookie: cookieHeader(), ...(method !== 'GET' ? { 'x-csrf-token': cookies.oppidum_csrf || '' } : {}) },
  });
  absorb(res);
  return res;
}
async function device(method: string, url: string, token: string, payload?: any) {
  return app.inject({ method: method as any, url, payload, headers: { 'x-device-token': token } });
}

function json(status: number, obj: any, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
}

test('Google Calendar OAuth connect, link, two-way sync, token refresh & Microsoft mapping', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'OAuth Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);
  const adminMember = qGet<any>("SELECT * FROM members WHERE role = 'admin'");

  // Provider config UI/API.
  const providers0 = await admin('GET', '/api/admin/calendar-oauth');
  assert.equal(providers0.statusCode, 200, providers0.body);
  assert.equal(providers0.json().providers.find((p: any) => p.provider === 'google').configured, false);
  const putGoogle = await admin('PUT', '/api/admin/calendar-oauth/google', { client_id: 'google-client-id', client_secret: 'google-client-secret' });
  assert.equal(putGoogle.statusCode, 200, putGoogle.body);
  assert.equal(putGoogle.json().provider.configured, true);
  assert.equal(putGoogle.json().provider.source, 'settings');
  assert.equal(putGoogle.json().provider.has_secret, true);
  assert.equal(putGoogle.json().provider.client_secret, undefined);
  const putMs = await admin('PUT', '/api/admin/calendar-oauth/microsoft', { client_id: 'ms-client-id', client_secret: 'ms-secret', tenant: 'contoso.onmicrosoft.com' });
  assert.equal(putMs.statusCode, 200, putMs.body);
  assert.equal(putMs.json().provider.tenant, 'contoso.onmicrosoft.com');

  // Start OAuth: returns provider URL with state + PKCE, and stores flow.
  const start = await admin('POST', '/api/admin/calendar-oauth/google/start');
  assert.equal(start.statusCode, 200, start.body);
  const authUrl = new URL(start.json().url);
  assert.equal(authUrl.origin, 'https://accounts.google.com');
  assert.equal(authUrl.pathname, '/o/oauth2/v2/auth');
  assert.equal(authUrl.searchParams.get('client_id'), 'google-client-id');
  assert.equal(authUrl.searchParams.get('redirect_uri'), 'https://oppidum.test/api/oauth/google/callback');
  assert.equal(authUrl.searchParams.get('response_type'), 'code');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.match(authUrl.searchParams.get('scope') || '', /calendar/);
  assert.equal(authUrl.searchParams.get('access_type'), 'offline');
  assert.equal(authUrl.searchParams.get('prompt'), 'consent');
  const state = authUrl.searchParams.get('state')!;
  const challenge = authUrl.searchParams.get('code_challenge')!;
  assert.ok(state && challenge);

  const msStart = await admin('POST', '/api/admin/calendar-oauth/microsoft/start');
  const msUrl = new URL(msStart.json().url);
  assert.equal(msUrl.origin, 'https://login.microsoftonline.com');
  assert.equal(msUrl.pathname, '/contoso.onmicrosoft.com/oauth2/v2.0/authorize');
  assert.match(msUrl.searchParams.get('scope') || '', /offline_access/);
  assert.match(msUrl.searchParams.get('scope') || '', /Calendars\.ReadWrite/);

  // Mock provider HTTP endpoints.
  const requests: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];
  const metadataDescription = Ics.composeDescription('Notes body', {
    owner_slug: adminMember.slug,
    visible_all: true,
    tags: ['health'],
    site_url: 'https://oppidum.test',
    open_url: 'https://oppidum.test/calendar',
  });
  const googleEvent1: any = {
    id: 'g-ev-1',
    etag: '"e1"',
    status: 'confirmed',
    iCalUID: 'g-uid-1@google.com',
    summary: 'Dentist',
    description: metadataDescription,
    location: 'Clinic',
    start: { dateTime: '2026-12-24T10:00:00.000Z', timeZone: 'UTC' },
    end: { dateTime: '2026-12-24T11:00:00.000Z', timeZone: 'UTC' },
  };
  const googleEvent2: any = {
    id: 'g-ev-2',
    etag: '"e2"',
    status: 'confirmed',
    iCalUID: 'g-uid-2@google.com',
    summary: 'Legacy no block',
    description: 'No privacy block here',
    start: { dateTime: '2026-12-25T10:00:00.000Z', timeZone: 'UTC' },
    end: { dateTime: '2026-12-25T11:00:00.000Z', timeZone: 'UTC' },
  };
  const googleEvents = new Map<string, any>([
    ['g-ev-1', googleEvent1],
    ['g-ev-2', googleEvent2],
  ]);
  let googleRefreshCount = 0;
  let createdPayload: any = null;
  let updatedPayload: any = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : String(input.url || input);
    const method = String(init.method || 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    for (const [k, v] of new Headers(init.headers || {}).entries()) headers[k] = v;
    const body = typeof init.body === 'string' ? init.body : '';
    requests.push({ url, method, headers, body });

    if (url === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(body);
      if (params.get('grant_type') === 'authorization_code') {
        assert.equal(params.get('code'), 'auth-code-1');
        assert.equal(params.get('client_id'), 'google-client-id');
        assert.equal(params.get('client_secret'), 'google-client-secret');
        assert.equal(params.get('redirect_uri'), 'https://oppidum.test/api/oauth/google/callback');
        assert.ok(params.get('code_verifier'));
        return json(200, { access_token: 'g-access-1', refresh_token: 'g-refresh-1', expires_in: 3600, scope: 'https://www.googleapis.com/auth/calendar' });
      }
      if (params.get('grant_type') === 'refresh_token') {
        googleRefreshCount++;
        assert.equal(params.get('refresh_token'), 'g-refresh-1');
        return json(200, { access_token: 'g-access-2', expires_in: 3600 });
      }
      return json(400, { error: 'unsupported_grant_type' });
    }
    if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
      assert.equal(headers.authorization, 'Bearer g-access-1');
      return json(200, { sub: 'acct-1', email: 'family@gmail.com' });
    }
    if (url.startsWith('https://www.googleapis.com/calendar/v3/users/me/calendarList')) {
      assert.match(headers.authorization || '', /^Bearer g-access-/);
      return json(200, {
        items: [
          { id: 'primary', summary: 'Family', backgroundColor: '#112233', primary: true, timeZone: 'Europe/London' },
          { id: 'holidays@group', summary: 'Holidays', backgroundColor: '#445566' },
        ],
      });
    }
    if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events?')) {
      if (method === 'POST') {
        createdPayload = JSON.parse(body);
        const created: any = {
          id: 'g-created-1',
          etag: '"new1"',
          status: 'confirmed',
          iCalUID: 'g-created-uid@google.com',
          ...createdPayload,
          start: createdPayload.start?.date ? { date: createdPayload.start.date } : createdPayload.start,
          end: createdPayload.end?.date ? { date: createdPayload.end.date } : createdPayload.end,
        };
        googleEvents.set('g-created-1', created);
        return json(200, created);
      }
      if (method === 'GET') {
        return json(200, { items: [...googleEvents.values()] });
      }
    }
    if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/holidays%40group/events')) {
      return json(200, { items: [] });
    }
    if (url.includes('/calendars/primary/events/')) {
      const id = decodeURIComponent(url.split('/calendars/primary/events/')[1]!.split('?')[0]!);
      if (method === 'PUT') {
        updatedPayload = JSON.parse(body);
        const existing = googleEvents.get(id) || {};
        const updated: any = {
          ...existing,
          ...updatedPayload,
          id,
          etag: '"new2"',
          status: 'confirmed',
        };
        googleEvents.set(id, updated);
        return json(200, updated);
      }
      if (method === 'GET') {
        const ev = googleEvents.get(id);
        return ev ? json(200, ev) : json(404, { error: 'not found' });
      }
      if (method === 'DELETE') {
        googleEvents.delete(id);
        return new Response(null, { status: 204 });
      }
    }
    return json(404, { error: 'unmocked ' + method + ' ' + url });
  }) as typeof fetch;

  try {
    // OAuth callback requires the admin session and a valid one-time state.
    const noSession = await app.inject({ method: 'GET', url: `/api/oauth/google/callback?state=${encodeURIComponent(state)}&code=auth-code-1` });
    assert.equal(noSession.statusCode, 302);
    assert.match(String(noSession.headers.location), /oauth=error&reason=session/);
    // That consumed state is now single-use; get a fresh flow.
    assert.equal(qAll<any>("SELECT * FROM oauth_flows WHERE provider = 'google'").length, 0);
    const startAgain = await admin('POST', '/api/admin/calendar-oauth/google/start');
    const state2 = new URL(startAgain.json().url).searchParams.get('state')!;
    const cb = await app.inject({
      method: 'GET',
      url: `/api/oauth/google/callback?state=${encodeURIComponent(state2)}&code=auth-code-1`,
      headers: { cookie: cookieHeader() },
    });
    assert.equal(cb.statusCode, 302, cb.body);
    absorb(cb);
    const loc = new URL(String(cb.headers.location));
    assert.equal(loc.pathname, '/admin');
    assert.equal(loc.searchParams.get('oauth'), 'connected');
    const connId = loc.searchParams.get('connection_id')!;
    assert.ok(connId);
    const conn0 = qGet<any>('SELECT * FROM caldav_connections WHERE id = ?', connId);
    assert.equal(conn0.provider, 'google');
    assert.equal(conn0.account_email, 'family@gmail.com');
    assert.match(conn0.access_token_enc, /^v1:/);
    assert.ok(!conn0.access_token_enc.includes('g-access-1'));
    assert.ok(!conn0.refresh_token_enc.includes('g-refresh-1'));
    assert.equal(conn0.username, 'family@gmail.com');
    assert.equal(conn0.password_enc, '');
    // Reusing the state must fail.
    const replay = await app.inject({
      method: 'GET',
      url: `/api/oauth/google/callback?state=${encodeURIComponent(state2)}&code=auth-code-1`,
      headers: { cookie: cookieHeader() },
    });
    assert.match(String(replay.headers.location), /oauth=error&reason=state/);

    // Remote calendar list.
    const remote = await admin('GET', `/api/admin/calendar-oauth/connections/${connId}/calendars`);
    assert.equal(remote.statusCode, 200, remote.body);
    assert.equal(remote.json().calendars.length, 2);
    assert.equal(remote.json().calendars[0].id, 'primary');
    assert.equal(remote.json().calendars[0].primary, true);

    // Link the primary Google calendar into Oppidum; it syncs in the background.
    const link = await admin('POST', `/api/admin/calendar-oauth/connections/${connId}/link`, { calendars: [{ id: 'primary', name: 'Family Google', color: '#3B82C4' }] });
    assert.equal(link.statusCode, 200, link.body);
    assert.equal(link.json().calendars.length, 1);
    const calId = link.json().calendars[0].id as string;
    assert.equal(link.json().calendars[0].kind, 'google');
    assert.equal(link.json().calendars[0].href, 'primary');
    // Linking the same remote calendar again is a no-op.
    const linkDup = await admin('POST', `/api/admin/calendar-oauth/connections/${connId}/link`, { calendars: [{ id: 'primary' }] });
    assert.equal(linkDup.statusCode, 200, linkDup.body);
    assert.equal(linkDup.json().calendars.length, 0);
    assert.deepEqual(linkDup.json().skipped, ['primary']);

    // Explicit sync waits for the background sync lock and reconciles remote events.
    const syncRes = await admin('POST', `/api/admin/calendars/${calId}/sync`);
    assert.equal(syncRes.statusCode, 200, syncRes.body);
    const ev1 = qAll<any>('SELECT * FROM events WHERE calendar_id = ? AND deleted_at IS NULL', calId);
    assert.equal(ev1.length, 1, 'only the event with a privacy block becomes visible');
    assert.equal(ev1[0].title, 'Dentist');
    assert.equal(ev1[0].href, 'g-ev-1');
    assert.equal(ev1[0].etag, '"e1"');
    assert.equal(ev1[0].uid, 'g-uid-1@google.com');
    assert.equal(ev1[0].owner_id, adminMember.id);
    assert.equal(ev1[0].visibility, 'all');
    const ev1Decoded = getEntity('event', ev1[0].id);
    assert.deepEqual(ev1Decoded.tags, ['health']);
    assert.equal(ev1Decoded.description, 'Notes body');
    const pending = qAll<any>('SELECT * FROM pending_events WHERE calendar_id = ?', calId);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].href, 'g-ev-2');

    // Admin listing exposes provider + linked calendars.
    const list = await admin('GET', '/api/admin/caldav');
    assert.equal(list.statusCode, 200, list.body);
    const listed = list.json().connections.find((c: any) => c.id === connId);
    assert.equal(listed.provider, 'google');
    assert.equal(listed.calendars.length, 1);
    assert.equal(listed.calendars[0].name, 'Family Google');
    assert.equal(listed.calendar.id, calId);

    // Local event creation pushes to Google with metadata footer + If-None-Match semantics (POST insert).
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password: 'adminpassword123' } });
    const deviceToken = login.json().token as string;
    const newEventId = 'ev-local-google-0000000000001';
    const pushCreate = await device('POST', '/api/sync/push', deviceToken, {
      ops: [
        {
          op_id: 'op-create-event-000000000001',
          entity: 'event',
          action: 'create',
          entity_id: newEventId,
          data: {
            id: newEventId,
            calendar_id: calId,
            title: 'School run',
            description: 'Bring the form',
            location: 'Gate',
            start_at: '2026-12-26T09:00:00.000Z',
            end_at: '2026-12-26T10:00:00.000Z',
            all_day: false,
            owner_id: adminMember.id,
            visibility: 'all',
            visible_member_ids: [],
            tags: [],
          },
        },
      ],
    });
    assert.equal(pushCreate.statusCode, 200, pushCreate.body);
    assert.equal(pushCreate.json().results[0].ok, true, JSON.stringify(pushCreate.json()));
    assert.ok(createdPayload, 'Google insert was called');
    assert.equal(createdPayload.summary, 'School run');
    assert.equal(createdPayload.location, 'Gate');
    assert.equal(createdPayload.start.dateTime, '2026-12-26T09:00:00.000Z');
    assert.match(createdPayload.description, /Bring the form/);
    assert.match(createdPayload.description, /Added by Oppidum/);
    assert.match(createdPayload.description, /owner: admin/);
    assert.match(createdPayload.description, /visible: all/);
    assert.match(createdPayload.description, new RegExp(`open in oppidum: https://oppidum\\.test/calendar\\?event=${newEventId}`, 'i'));
    const localCreated = getEntity('event', newEventId);
    assert.equal(localCreated.href, 'g-created-1');
    assert.equal(localCreated.etag, '"new1"');
    assert.equal(localCreated.uid, 'g-created-uid@google.com');

    // Local update sends PUT with If-Match and stores the provider's new etag.
    const pushUpdate = await device('POST', '/api/sync/push', deviceToken, {
      ops: [
        {
          op_id: 'op-update-event-00000000001',
          entity: 'event',
          action: 'update',
          entity_id: newEventId,
          data: { title: 'School run (updated)', description: 'Bring the form and lunch' },
        },
      ],
    });
    assert.equal(pushUpdate.statusCode, 200, pushUpdate.body);
    assert.equal(pushUpdate.json().results[0].ok, true, JSON.stringify(pushUpdate.json()));
    assert.ok(updatedPayload);
    assert.equal(updatedPayload.summary, 'School run (updated)');
    const putReq = requests.find((r) => r.method === 'PUT' && r.url.includes('/events/g-created-1'));
    assert.ok(putReq);
    assert.equal(putReq!.headers['if-match'], '"new1"');
    const localUpdated = getEntity('event', newEventId);
    assert.equal(localUpdated.title, 'School run (updated)');
    assert.equal(localUpdated.etag, '"new2"');

    // Expired access token refreshes via refresh_token and keeps new token encrypted.
    qRun('UPDATE caldav_connections SET token_expires_at = ? WHERE id = ?', '2020-01-01T00:00:00.000Z', connId);
    const sync2 = await admin('POST', `/api/admin/calendars/${calId}/sync`);
    assert.equal(sync2.statusCode, 200, sync2.body);
    assert.equal(googleRefreshCount, 1);
    const conn1 = qGet<any>('SELECT * FROM caldav_connections WHERE id = ?', connId);
    const listAfterRefresh = [...requests].reverse().find((r) => r.method === 'GET' && r.url.includes('/calendars/primary/events?'));
    assert.ok(listAfterRefresh);
    assert.equal(listAfterRefresh!.headers.authorization, 'Bearer g-access-2');
    assert.ok(!conn1.access_token_enc.includes('g-access-2'));
    assert.equal(getEntity('event', newEventId).deleted_at, null, 'local event still exists after sync');

    // Delete external-origin event -> tombstone PUT; deleting local-origin calls Google DELETE.
    const deleteRemote = await device('POST', '/api/sync/push', deviceToken, {
      ops: [{ op_id: 'op-del-remote-0000000000001', entity: 'event', action: 'delete', entity_id: ev1[0].id }],
    });
    assert.equal(deleteRemote.statusCode, 200, deleteRemote.body);
    assert.equal(deleteRemote.json().results[0].ok, true, JSON.stringify(deleteRemote.json()));
    const tomb = googleEvents.get('g-ev-1');
    assert.ok(tomb);
    assert.match(tomb.summary, /^DELETED: /);
    assert.match(tomb.description, /deleted: \d{4}-\d{2}-\d{2}/);
    assert.equal((await device('POST', '/api/sync/push', deviceToken, {
      ops: [{ op_id: 'op-del-local-00000000000001', entity: 'event', action: 'delete', entity_id: newEventId }],
    })).json().results[0].ok, true);
    const delReq = requests.find((r) => r.method === 'DELETE' && r.url.includes('/events/g-created-1'));
    assert.ok(delReq);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Microsoft Graph event mapping helper (recurrence, HTML body → text, all-day UTC).
  const raw = _graphEventToIcsForTests(
    {
      id: 'ms-ev-1',
      iCalUId: 'ms-uid-1@outlook.com',
      subject: 'Football practice',
      body: { contentType: 'text', content: 'Kit needed\n\n---\n🏛️ Added by Oppidum at https://oppidum.test\nPlease don\'t edit or remove these lines — change owner, visibility or tags in Oppidum.\nowner: admin\nvisible: all\ntags: sport' },
      location: { displayName: 'Park' },
      start: { dateTime: '2026-12-21T18:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-12-21T19:00:00.0000000', timeZone: 'UTC' },
      isAllDay: false,
      recurrence: {
        pattern: { type: 'weekly', interval: 2, daysOfWeek: ['monday', 'wednesday'] },
        range: { type: 'endDate', startDate: '2026-12-21', endDate: '2027-02-28' },
      },
      '@odata.etag': 'W/"etag-1"',
      changeKey: 'ck1',
    },
    'Europe/London',
  );
  assert.ok(raw);
  assert.equal(raw.etag, 'W/"etag-1"');
  const parsed = Ics.parseVcalendar(raw.raw, 'Europe/London').find((e) => e.recurrence_id === null);
  assert.ok(parsed);
  assert.equal(parsed!.title, 'Football practice');
  assert.equal(parsed!.rrule, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20270228T235959Z');
  assert.equal(parsed!.meta.owner_slug, 'admin');
  assert.equal(parsed!.meta.visible_all, true);
  assert.deepEqual(parsed!.meta.tags, ['sport']);
  assert.equal(parsed!.description, 'Kit needed');
  assert.equal(parsed!.start_at, '2026-12-21T18:00:00.000Z');
  assert.equal(_graphEventToIcsForTests({ id: 'cancelled', isCancelled: true, start: { dateTime: '2026-12-21T18:00:00.0000000' } }, 'UTC'), null);
  assert.equal(_graphEventToIcsForTests({ id: 'instance', seriesMasterId: 'master', start: { dateTime: '2026-12-21T18:00:00.0000000' } }, 'UTC'), null);
});
