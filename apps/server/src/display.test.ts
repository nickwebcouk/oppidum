import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-display-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { createEntity, qGet } = await import('./db.ts');
const { newId } = await import('@oppidum/shared');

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
async function admin(method: string, url: string, payload?: any, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = {
    cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
    ...(method !== 'GET' && method !== 'HEAD' ? { 'x-csrf-token': cookies.oppidum_csrf || '' } : {}),
    ...extraHeaders,
  };
  const res = await app.inject({ method: method as any, url, payload, headers });
  absorb(res);
  return res;
}
async function displayGet(token: string, url: string) {
  return app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}`, origin: 'null' } });
}

test('core display: Big Screen shell/assets, pairing, scoped read-only snapshot and revocation', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'Display Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);

  const shell = await app.inject({ method: 'GET', url: '/display' });
  assert.equal(shell.statusCode, 200, shell.body);
  assert.match(shell.body, /Pair this display/);
  assert.match(shell.body, /sandbox="allow-scripts"/);
  assert.equal(shell.headers['x-frame-options'], 'DENY');
  assert.equal((await app.inject({ method: 'GET', url: '/display/shell.js' })).statusCode, 200);

  const asset = await app.inject({ method: 'GET', url: '/display/app/index.html' });
  assert.equal(asset.statusCode, 200, asset.body);
  assert.match(String(asset.headers['content-type']), /text\/html/);
  assert.equal(asset.headers['x-frame-options'], 'SAMEORIGIN');
  assert.match(String(asset.headers['content-security-policy']), /frame-ancestors 'self'/);
  assert.equal((await app.inject({ method: 'GET', url: '/display/app/app.js' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/display/app/style.css' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/display/app/..%2F..%2Fsecret.key' })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/addons/displays/bigscreen/index.html' })).statusCode, 404);

  const displayInfo = await admin('GET', '/api/admin/displays/app');
  assert.equal(displayInfo.statusCode, 200, displayInfo.body);
  assert.equal(displayInfo.json().id, 'bigscreen');
  assert.equal(displayInfo.json().entry_url, '/display/app/index.html');
  // Seed one public and one private task/event directly.
  const adminMember = qGet<any>("SELECT * FROM members WHERE role = 'admin'");
  const statusId = qGet<any>('SELECT id FROM statuses ORDER BY sort LIMIT 1').id;
  const other = createEntity('member', {
    name: 'Bob',
    slug: 'bob',
    kind: 'adult',
    role: 'member',
    active: true,
    color: '#234A78',
    emoji: '🙂',
    colour_theme: 'sunny',
  });
  const publicTaskId = newId();
  const privateTaskId = newId();
  createEntity('task', {
    id: publicTaskId,
    title: 'Public task',
    notes: '',
    status_id: statusId,
    priority: 'none',
    assignees: [],
    labels: [],
    owner_id: adminMember.id,
    visibility: 'all',
    visible_member_ids: [],
    due_at: null,
    all_day: false,
    start_at: null,
    parent_id: null,
    recurrence_rule: null,
    sort_order: 1,
    archived: false,
    completed_at: null,
    export_calendar_id: null,
    reminder_minutes: null,
    created_by: adminMember.id,
  });
  createEntity('task', {
    id: privateTaskId,
    title: 'Private task',
    notes: '',
    status_id: statusId,
    priority: 'none',
    assignees: [],
    labels: [],
    owner_id: adminMember.id,
    visibility: 'selected',
    visible_member_ids: [],
    due_at: null,
    all_day: false,
    start_at: null,
    parent_id: null,
    recurrence_rule: null,
    sort_order: 2,
    archived: false,
    completed_at: null,
    export_calendar_id: null,
    reminder_minutes: null,
    created_by: adminMember.id,
  });
  const calendar = createEntity('calendar', { id: newId(), name: 'House', color: '#0E8F8B', kind: 'native', connection_id: null, href: null, sort: 1 });
  const evStart = new Date(Date.now() + 3_600_000);
  const evIso = evStart.toISOString();
  const evEnd = new Date(evStart.getTime() + 3_600_000).toISOString();
  const pubEventId = newId();
  const privEventId = newId();
  for (const [id, title, visibility] of [
    [pubEventId, 'Public event', 'all'],
    [privEventId, 'Private event', 'selected'],
  ] as const) {
    createEntity('event', {
      id,
      calendar_id: calendar.id,
      uid: `uid-${id}@oppidum`,
      href: null,
      etag: null,
      title,
      description: 'secret notes',
      location: '',
      start_at: evIso,
      end_at: evEnd,
      all_day: false,
      timezone: 'Europe/London',
      rrule: null,
      exdates: [],
      recurrence_id: null,
      master_id: null,
      owner_id: adminMember.id,
      visibility,
      visible_member_ids: [],
      tags: [],
      origin: 'oppidum',
      task_id: null,
      reminder_minutes: null,
      raw_ics: null,
    });
  }
  createEntity('list', { id: newId(), name: 'Shopping', color: '#0E8F8B', icon: '🛒', sort: 1 });

  // Pair: start -> pending -> admin approve -> poll once returns token.
  const start = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  assert.equal(start.statusCode, 200, start.body);
  assert.match(start.json().code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const poll1 = await app.inject({
    method: 'POST',
    url: '/api/display/pair/poll',
    payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token },
  });
  assert.equal(poll1.statusCode, 200, poll1.body);
  assert.equal(poll1.json().status, 'pending');

  const pending = await admin('GET', '/api/admin/display-pairings');
  assert.equal(pending.statusCode, 200, pending.body);
  assert.equal(pending.json().pairings.length, 1);
  assert.equal(pending.json().pairings[0].code, start.json().code);

  const approve = await admin('POST', `/api/admin/display-pairings/${start.json().pairing_id}/approve`, {
    name: 'Kitchen TV',
    view_member_id: null,
  });
  assert.equal(approve.statusCode, 200, approve.body);
  const poll2 = await app.inject({
    method: 'POST',
    url: '/api/display/pair/poll',
    payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token },
  });
  assert.equal(poll2.statusCode, 200, poll2.body);
  assert.equal(poll2.json().status, 'approved');
  const displayToken = poll2.json().token as string;
  assert.match(displayToken, /^opp_disp_/);
  const poll3 = await app.inject({
    method: 'POST',
    url: '/api/display/pair/poll',
    payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token },
  });
  assert.equal(poll3.statusCode, 410, 'token can only be claimed once');

  const me = await displayGet(displayToken, '/api/display/me');
  assert.equal(me.statusCode, 200, me.body);
  assert.equal(me.json().display.name, 'Kitchen TV');
  const snap = await displayGet(displayToken, '/api/display/snapshot');
  assert.equal(snap.statusCode, 200, snap.body);
  const snapJson = snap.json();
  assert.equal(snapJson.household.name, 'Display Test');
  assert.equal(snapJson.display.name, 'Kitchen TV');
  const taskTitles = snapJson.tasks.map((t: any) => t.title);
  assert.ok(taskTitles.includes('Public task'));
  assert.ok(!taskTitles.includes('Private task'), 'household display must not see selected-only tasks');
  const occTitles = snapJson.occurrences.map((o: any) => o.title);
  assert.ok(occTitles.includes('Public event'));
  assert.ok(!occTitles.includes('Private event'), 'household display must not see selected-only events');
  assert.ok(!JSON.stringify(snapJson).includes('secret notes'), 'display snapshot omits event descriptions/notes');
  assert.equal(snapJson.occurrences[0].calendar_name, 'House');
  assert.ok(snapJson.statuses.length >= 1);
  assert.equal(snapJson.lists[0].name, 'Shopping');
  assert.ok(snapJson.members.some((m: any) => m.id === other.id));
  assert.ok(!('email' in snapJson.members[0]));

  // View-as-member display sees that member's selected events/tasks (with role downgraded to member).
  const start2 = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  const approve2 = await admin('POST', `/api/admin/display-pairings/${start2.json().pairing_id}/approve`, {
    name: 'Bob TV',
    view_member_id: other.id,
  });
  assert.equal(approve2.statusCode, 200, approve2.body);
  const pollBob = await app.inject({
    method: 'POST',
    url: '/api/display/pair/poll',
    payload: { pairing_id: start2.json().pairing_id, poll_token: start2.json().poll_token },
  });
  const bobToken = pollBob.json().token as string;
  const snapBob = await displayGet(bobToken, '/api/display/snapshot');
  assert.equal(snapBob.statusCode, 200, snapBob.body);
  assert.ok(snapBob.json().tasks.some((t: any) => t.title === 'Public task'));
  assert.ok(!snapBob.json().tasks.some((t: any) => t.title === 'Private task'));
  assert.equal(snapBob.json().display.view_member_name, 'Bob');

  // Displays cannot use cookie/admin endpoints and can be revoked.
  const badAdmin = await app.inject({ method: 'GET', url: '/api/admin/displays', headers: { authorization: `Bearer ${displayToken}` } });
  assert.equal(badAdmin.statusCode, 401);
  const displays = await admin('GET', '/api/admin/displays');
  assert.equal(displays.json().displays.length, 2);
  const revoke = await admin('DELETE', `/api/admin/displays/${snapJson.display.id}`);
  assert.equal(revoke.statusCode, 200, revoke.body);
  assert.equal((await displayGet(displayToken, '/api/display/snapshot')).statusCode, 401);

});
