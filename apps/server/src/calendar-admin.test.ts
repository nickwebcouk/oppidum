import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-calendar-admin-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { createEntity, getEntity, qGet, qRun } = await import('./db.ts');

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
      'x-csrf-token': cookies.oppidum_csrf || '',
    },
  });
  absorb(res);
  return res;
}

function mkEvent(id: string, calendarId: string, extra: Record<string, any> = {}) {
  return createEntity('event', {
    id,
    calendar_id: calendarId,
    uid: extra.uid || `uid-${id}@example`,
    href: extra.href || `/alex/family/${id}.ics`,
    etag: extra.etag || `etag-${id}`,
    title: extra.title || `Event ${id}`,
    description: extra.description || 'Notes body',
    location: extra.location || '',
    start_at: '2026-12-24T10:00:00.000Z',
    end_at: '2026-12-24T11:00:00.000Z',
    all_day: false,
    timezone: 'Europe/London',
    rrule: null,
    exdates: [],
    recurrence_id: null,
    master_id: null,
    owner_id: null,
    visibility: 'all',
    visible_member_ids: [],
    tags: extra.tags || [],
    origin: extra.origin || 'external',
    task_id: extra.task_id || null,
    reminder_minutes: null,
    raw_ics: extra.raw_ics || 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n',
  });
}

test('native default calendars and moving linked events to native', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'Cal Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);

  const adminLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password: 'adminpassword123' } });
  assert.equal(adminLogin.statusCode, 200, adminLogin.body);
  const deviceToken = adminLogin.json().token as string;
  const statusId = (await import('./db.ts')).qGet<any>('SELECT id FROM statuses ORDER BY sort LIMIT 1').id as string;

  // Create a native calendar and make it default on creation.
  const native1 = await admin('POST', '/api/admin/calendars', { name: 'House', color: '#E5523A', make_default: true });
  assert.equal(native1.statusCode, 200, native1.body);
  const native1Id = native1.json().calendar.id as string;
  assert.equal(native1.json().default_calendar_id, native1Id);
  const list1 = await admin('GET', '/api/admin/calendars');
  assert.equal(list1.json().default_calendar_id, native1Id);
  const me1 = await app.inject({ method: 'GET', url: '/api/me', headers: { 'x-device-token': deviceToken } });
  assert.equal(me1.json().default_calendar_id, native1Id);
  assert.equal((await getEntity('calendar', native1Id)).kind, 'native');

  // Create a second native calendar and switch default via PATCH.
  const native2 = await admin('POST', '/api/admin/calendars', { name: 'Holidays', color: '#3B82C4' });
  assert.equal(native2.statusCode, 200, native2.body);
  const native2Id = native2.json().calendar.id as string;
  assert.notEqual(native1.json().default_calendar_id, native2Id);
  const patched = await admin('PATCH', `/api/admin/calendars/${native2Id}`, { make_default: true });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(patched.json().default_calendar_id, native2Id);
  assert.equal(patched.json().calendar.make_default, undefined, 'make_default must not leak onto the record');

  // Seed a linked CalDAV calendar (connection + two events + task export + RSVP + pending/hidden rows).
  const connId = 'conn-test-00000000000000001';
  const linkedId = 'linked-cal-0000000000000001';
  const taskId = 'task-export-000000000000001';
  const ev1 = 'linked-ev-00000000000000001';
  const ev2 = 'linked-ev-00000000000000002';
  const ts = new Date().toISOString();
  qRun(
    `INSERT INTO caldav_connections (id, name, url, username, password_enc, last_sync_at, last_error, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1)`,
    connId,
    'Test Radicale',
    'https://caldav.test/alex/family/',
    'alex',
    'v1:fake',
    ts,
    ts,
  );
  createEntity('calendar', {
    id: linkedId,
    name: 'Family',
    color: '#0E8F8B',
    kind: 'caldav',
    connection_id: connId,
    href: '/alex/family/',
    sort: 5,
  });
  mkEvent(ev1, linkedId, { title: 'Exported task event', origin: 'oppidum', task_id: taskId });
  mkEvent(ev2, linkedId, { title: 'Anniversary', origin: 'external', tags: ['family'] });
  createEntity('rsvp', {
    id: 'rsvp-000000000000000000001',
    event_id: ev2,
    member_id: null,
    guest_name: 'Guest',
    response: 'yes',
    message: 'Coming',
    share_link_id: null,
  });
  createEntity('task', {
    id: taskId,
    title: 'Exported task',
    notes: '',
    status_id: statusId,
    priority: 'none',
    assignees: [],
    labels: [],
    owner_id: null,
    visibility: 'all',
    visible_member_ids: [],
    due_at: '2026-12-24T10:00:00.000Z',
    all_day: false,
    start_at: null,
    parent_id: null,
    recurrence_rule: null,
    sort_order: 1,
    archived: false,
    completed_at: null,
    export_calendar_id: linkedId,
    reminder_minutes: null,
    created_by: null,
  });
  qRun('INSERT INTO task_exports (task_id, calendar_id, event_id, created_at) VALUES (?, ?, ?, ?)', taskId, linkedId, ev1, ts);
  qRun(
    `INSERT INTO pending_events (id, calendar_id, href, uid, title, start_at, end_at, all_day, etag, raw_ics, discovered_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)`,
    'pending-test-1',
    linkedId,
    '/alex/family/legacy.ics',
    'legacy@example',
    'Legacy',
    ts,
    ts,
    ts,
  );
  qRun(
    `INSERT INTO hidden_events (id, calendar_id, href, uid, title, start_at, end_at, all_day, hidden_at, etag)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
    'hidden-test-1',
    linkedId,
    '/alex/family/hidden.ics',
    'hidden@example',
    'Hidden',
    ts,
    ts,
    ts,
  );
  // Make the linked calendar the default, then move it into native1.
  const makeLinkedDefault = await admin('PATCH', `/api/admin/calendars/${linkedId}`, { make_default: true });
  assert.equal(makeLinkedDefault.statusCode, 200, makeLinkedDefault.body);
  assert.equal(makeLinkedDefault.json().default_calendar_id, linkedId);

  const movedRes = await admin('POST', `/api/admin/caldav/${connId}/move-to-native`, { calendar_id: native1Id });
  assert.equal(movedRes.statusCode, 200, movedRes.body);
  assert.equal(movedRes.json().moved, 2);
  assert.equal(movedRes.json().target_calendar_id, native1Id);
  assert.equal(movedRes.json().target_calendar_name, 'House');

  const e1 = getEntity('event', ev1);
  const e2 = getEntity('event', ev2);
  for (const ev of [e1, e2]) {
    assert.equal(ev.calendar_id, native1Id);
    assert.equal(ev.href, null);
    assert.equal(ev.etag, null);
    assert.equal(ev.origin, 'oppidum');
  }
  assert.equal(e1.task_id, null);
  assert.equal(e2.title, 'Anniversary');
  assert.deepEqual(e2.tags, ['family']);
  assert.equal(qGet<any>('SELECT raw_ics FROM events WHERE id = ?', ev1).raw_ics, null);
  assert.equal(qGet<any>('SELECT raw_ics FROM events WHERE id = ?', ev2).raw_ics, null);

  const task = getEntity('task', taskId);
  assert.equal(task.export_calendar_id, null);
  assert.equal(Number(qGet<any>('SELECT COUNT(*) AS c FROM task_exports WHERE task_id = ?', taskId).c), 0);
  assert.equal(Number(qGet<any>('SELECT COUNT(*) AS c FROM event_rsvps WHERE event_id = ? AND deleted_at IS NULL', ev2).c), 1);
  assert.ok(getEntity('rsvp', 'rsvp-000000000000000000001'));

  assert.ok(getEntity('calendar', linkedId).deleted_at, 'linked calendar should be archived');
  assert.equal(qGet<any>('SELECT id FROM caldav_connections WHERE id = ?', connId), undefined);
  assert.equal(qGet<any>('SELECT id FROM pending_events WHERE calendar_id = ?', linkedId), undefined);
  assert.equal(qGet<any>('SELECT id FROM hidden_events WHERE calendar_id = ?', linkedId), undefined);
  assert.equal((await admin('GET', '/api/admin/calendars')).json().default_calendar_id, native1Id);

  // Moving to a non-native calendar / missing target is rejected cleanly.
  // Re-create a small fixture connection for validation tests.
  const connId2 = 'conn-test-00000000000000002';
  const linkedId2 = 'linked-cal-0000000000000002';
  qRun(
    `INSERT INTO caldav_connections (id, name, url, username, password_enc, last_sync_at, last_error, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1)`,
    connId2,
    'Test 2',
    'https://caldav.test/alex/other/',
    'alex',
    'v1:fake',
    ts,
    ts,
  );
  createEntity('calendar', { id: linkedId2, name: 'Other', color: '#7A4A8C', kind: 'caldav', connection_id: connId2, href: '/alex/other/', sort: 6 });
  const badTarget = await admin('POST', `/api/admin/caldav/${connId2}/move-to-native`, { calendar_id: linkedId2 });
  assert.equal(badTarget.statusCode, 400, badTarget.body);
  const missingTarget = await admin('POST', `/api/admin/caldav/${connId2}/move-to-native`, { calendar_id: 'missing-calendar-id' });
  assert.equal(missingTarget.statusCode, 404, missingTarget.body);
  assert.equal((await admin('POST', '/api/admin/caldav/nope/move-to-native', { calendar_id: native1Id })).statusCode, 404);
});

test('import queue exposes pending event descriptions for admin review', async () => {
  const cal = qGet<any>("SELECT id FROM calendars WHERE kind != 'native' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1");
  assert.ok(cal?.id, 'expected a linked calendar fixture');
  const stamp = new Date().toISOString();
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:desc-review@example',
    'SUMMARY:Mon 27 Apr meeting',
    'DTSTART:20260427T083000Z',
    'DTEND:20260427T093000Z',
    'DESCRIPTION:First line\\nSecond line — bring forms',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  qRun(
    `INSERT INTO pending_events (id, calendar_id, href, uid, title, start_at, end_at, all_day, etag, raw_ics, discovered_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
    'pending-desc-review',
    cal.id,
    '/alex/other/desc-review.ics',
    'desc-review@example',
    'Mon 27 Apr meeting',
    '2026-04-27T08:30:00.000Z',
    '2026-04-27T09:30:00.000Z',
    raw,
    stamp,
  );
  qRun(
    `INSERT INTO pending_events (id, calendar_id, href, uid, title, start_at, end_at, all_day, etag, raw_ics, discovered_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)`,
    'pending-desc-missing',
    cal.id,
    '/alex/other/desc-missing.ics',
    'desc-missing@example',
    'No description event',
    '2026-04-28T08:30:00.000Z',
    '2026-04-28T09:30:00.000Z',
    stamp,
  );
  const res = await admin('GET', `/api/admin/import-queue?calendar_id=${cal.id}`);
  assert.equal(res.statusCode, 200, res.body);
  const rows = res.json().pending as any[];
  const withDesc = rows.find((r) => r.href === '/alex/other/desc-review.ics');
  assert.equal(withDesc.description, 'First line\nSecond line — bring forms');
  assert.equal('raw_ics' in withDesc, false);
  const withoutDesc = rows.find((r) => r.href === '/alex/other/desc-missing.ics');
  assert.equal(withoutDesc.description, '');
});

test('ICS feed can combine all visible calendars', async () => {
  const adminMember = qGet<any>("SELECT * FROM members WHERE role = 'admin' LIMIT 1");
  const cals = await admin('GET', '/api/admin/calendars');
  assert.equal(cals.statusCode, 200, cals.body);
  const nativeCals = (cals.json().calendars as any[]).filter((c) => c.kind === 'native');
  assert.ok(nativeCals.length >= 2, 'expected two native calendars from fixture');
  createEntity('event', {
    id: 'all-feed-event-00000000000001',
    calendar_id: nativeCals[1]!.id,
    uid: 'all-feed-event@oppidum',
    href: null,
    etag: null,
    title: 'Holiday in all feed',
    description: '',
    location: '',
    start_at: '2026-12-30T10:00:00.000Z',
    end_at: '2026-12-30T11:00:00.000Z',
    all_day: false,
    timezone: 'Europe/London',
    rrule: null,
    exdates: [],
    recurrence_id: null,
    master_id: null,
    owner_id: adminMember.id,
    visibility: 'all',
    visible_member_ids: [],
    tags: [],
    origin: 'oppidum',
    task_id: null,
    reminder_minutes: null,
    raw_ics: null,
  });
  const created = await admin('POST', '/api/admin/feeds', { calendar_id: 'all', member_id: adminMember.id });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(created.json().feed.calendar_id, 'all');
  assert.equal(created.json().feed.all_calendars, true);
  assert.equal(created.json().feed.calendar_name, 'All calendars');
  const token = created.json().feed.token as string;
  const ics = await app.inject({ method: 'GET', url: `/feeds/${token}.ics` });
  assert.equal(ics.statusCode, 200, ics.body);
  assert.match(ics.body, /SUMMARY:Holiday in all feed/);
  assert.match(ics.body, /SUMMARY:Anniversary/);
  const list = await admin('GET', '/api/admin/feeds');
  const row = (list.json().feeds as any[]).find((f) => f.token === token);
  assert.equal(row.all_calendars, true);
  assert.equal(row.calendar_name, 'All calendars');
  const revoke = await admin('DELETE', `/api/admin/feeds/${row.id}`);
  assert.equal(revoke.statusCode, 200, revoke.body);
  assert.equal((await app.inject({ method: 'GET', url: `/feeds/${token}.ics` })).statusCode, 404);
});
