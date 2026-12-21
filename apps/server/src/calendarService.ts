import { canSee, newId, type EventRecord } from '@oppidum/shared';
import { announce } from './bus.ts';
import { APP_URL } from './config.ts';
import {
  createEntity,
  decodeRow,
  getEntity,
  getSetting,
  logChange,
  qAll,
  qGet,
  qRun,
  setSetting,
  softDeleteEntity,
  transaction,
  updateEntity,
} from './db.ts';
import { HttpError, badRequest, conflict, notFound } from './errors.ts';
import * as Ics from './ics.ts';
import { notifyMany } from './notifications.ts';
import { nowIso } from './util.ts';
import {
  adapterForConnection,
  connectionProvider,
  getProviderAdapter,
  providerDisplayName,
  testCaldav,
  type CalendarConnectionRow as CaldavConnRow,
} from './calendarProviders.ts';

// ---------------------------------------------------------------------------
// Household / member helpers
// ---------------------------------------------------------------------------

export function getHouseholdTz(): string {
  return getSetting<string>('timezone', 'UTC');
}

function memberBySlug(slug: string): any | undefined {
  return qGet<any>(
    'SELECT * FROM members WHERE lower(slug) = lower(?) AND deleted_at IS NULL AND active = 1',
    String(slug || '').trim().toLowerCase(),
  );
}

function activeAdultMembers(): any[] {
  return qAll<any>("SELECT * FROM members WHERE deleted_at IS NULL AND active = 1 AND kind = 'adult'");
}

function slugForMemberId(id: string | null | undefined): string | null {
  if (!id) return null;
  const m = getEntity('member', id);
  if (!m || m.deleted_at || !m.active) return null;
  return m.slug;
}

function memberIdsForSlugs(slugs: string[]): string[] {
  const out: string[] = [];
  for (const slug of slugs) {
    const m = memberBySlug(slug);
    if (m && m.kind === 'adult' && m.role) out.push(m.id);
  }
  return [...new Set(out)];
}

function fieldsFromMeta(meta: Ics.EventMeta): { owner_id: string | null; visibility: 'all' | 'selected'; visible_member_ids: string[] } {
  const owner = meta.owner_slug ? memberBySlug(meta.owner_slug) : null;
  return {
    owner_id: owner?.id ?? null,
    visibility: meta.visible_all ? 'all' : 'selected',
    visible_member_ids: meta.visible_all ? [] : memberIdsForSlugs(meta.visible_slugs),
  };
}

function metaFromRecord(rec: Record<string, any>, unknown: Record<string, string> = {}, deleted: string | null = null): Ics.ComposeMeta {
  const ownerSlug = rec.owner_id ? slugForMemberId(rec.owner_id) : null;
  const visibleSlugs: string[] = [];
  if (rec.visibility !== 'all') {
    for (const id of rec.visible_member_ids || []) {
      const m = getEntity('member', id);
      if (m && !m.deleted_at && m.active && m.kind === 'adult') visibleSlugs.push(m.slug);
    }
  }
  return {
    owner_slug: ownerSlug,
    visible_all: rec.visibility === 'all',
    visible_slugs: [...new Set(visibleSlugs)],
    tags: rec.tags || [],
    deleted,
    unknown,
    site_url: APP_URL,
    open_url: rec.id ? `${APP_URL}/calendar?event=${encodeURIComponent(rec.id)}` : undefined,
  };
}

function unknownMetaFromRaw(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = Ics.parseVcalendar(raw, getHouseholdTz());
    return parsed[0]?.meta.unknown ?? {};
  } catch {
    return {};
  }
}

function buildRawForEvent(rec: Record<string, any>, existingRaw?: string | null): string {
  const meta = metaFromRecord(rec, unknownMetaFromRaw(existingRaw));
  const description = Ics.composeDescription(rec.description || '', meta);
  const fields: Ics.IcsEventFields = {
    uid: rec.uid,
    title: rec.title,
    description,
    location: rec.location || '',
    start_at: rec.start_at,
    end_at: rec.end_at,
    all_day: !!rec.all_day,
    rrule: rec.rrule || null,
    exdates: rec.exdates || [],
    sequence: rec.version || 1,
  };
  return existingRaw ? Ics.patchVeventIcs(existingRaw, fields) : Ics.buildNewEventIcs(fields);
}

// ---------------------------------------------------------------------------
// Provider connections
// ---------------------------------------------------------------------------

export type { CaldavConnRow };

function getConnection(connId: string | null | undefined): CaldavConnRow | undefined {
  if (!connId) return undefined;
  return qGet<CaldavConnRow>('SELECT * FROM caldav_connections WHERE id = ?', connId);
}

function linkedErrorCode(conn: CaldavConnRow | undefined): string {
  return connectionProvider(conn) === 'caldav' ? 'CALDAV_ERROR' : 'CALENDAR_ERROR';
}

function linkedUnavailableCode(conn: CaldavConnRow | undefined): string {
  return connectionProvider(conn) === 'caldav' ? 'CALDAV_UNAVAILABLE' : 'CALENDAR_UNAVAILABLE';
}

function linkedUnavailableMessage(conn: CaldavConnRow | undefined): string {
  return `This calendar has no working ${providerDisplayName(connectionProvider(conn))} connection.`;
}

// ---------------------------------------------------------------------------
// Remote -> local reconciliation
// ---------------------------------------------------------------------------

function clearTaskLinkForEvent(event: any, notify: boolean): void {
  if (!event?.task_id) return;
  qRun('DELETE FROM task_exports WHERE task_id = ?', event.task_id);
  const task = getEntity('task', event.task_id);
  if (task && !task.deleted_at && task.export_calendar_id) {
    updateEntity('task', task.id, { export_calendar_id: null });
    if (notify) {
      notifyMany([task.owner_id, task.created_by, ...(task.assignees || [])], {
        kind: 'task_export_removed',
        title: 'Calendar event removed',
        body: `The external event for “${task.title}” was removed. The task is still here.`,
        url: `/tasks?task=${task.id}`,
      });
    }
  }
}

function applyEventToTask(event: any): void {
  if (!event?.task_id) return;
  const task = getEntity('task', event.task_id);
  if (!task || task.deleted_at) return;
  const patch: Record<string, any> = {
    title: event.title,
    notes: event.description || '',
    all_day: !!event.all_day,
    due_at: event.all_day ? event.start_at : event.end_at,
    start_at: event.all_day ? null : event.start_at,
    owner_id: event.owner_id ?? task.owner_id ?? null,
    visibility: event.visibility,
    visible_member_ids: event.visible_member_ids || [],
  };
  const changed = Object.entries(patch).some(([k, v]) => JSON.stringify((task as any)[k] ?? null) !== JSON.stringify(v ?? null));
  if (!changed) return;
  updateEntity('task', task.id, patch);
}

function softDeleteLocalByHref(calendarId: string, href: string, notify: boolean): void {
  const rows = qAll<any>('SELECT id FROM events WHERE calendar_id = ? AND href = ? AND deleted_at IS NULL', calendarId, href);
  for (const row of rows) {
    const ev = getEntity('event', row.id);
    if (ev) {
      clearTaskLinkForEvent(ev, notify);
      softDeleteEntity('event', ev.id);
    }
  }
}

/** Reconcile one remote VEVENT resource into local state. */
export function reconcileRemoteEvent(
  calendar: { id: string; href: string | null },
  href: string,
  etag: string,
  raw: string,
  opts: { preferredId?: string } = {},
): 'visible' | 'pending' | 'ignored' | 'deleted' {
  const tz = getHouseholdTz();
  const parsedList = Ics.parseVcalendar(raw, tz);
  const parsed = parsedList.find((e) => e.recurrence_id === null) ?? null;
  const existingRow = qGet<any>(
    `SELECT * FROM events WHERE calendar_id = ? AND href = ? AND recurrence_id IS NULL
     ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
    calendar.id,
    href,
  );
  const existing = existingRow ? getEntity('event', existingRow.id) : null;

  if (!parsed) {
    if (existing && !existing.deleted_at) {
      clearTaskLinkForEvent(existing, true);
      softDeleteEntity('event', existing.id);
    }
    return 'ignored';
  }

  const meta = parsed.meta;

  if (meta.deleted) {
    if (existing && !existing.deleted_at) {
      clearTaskLinkForEvent(existing, true);
      softDeleteEntity('event', existing.id);
    }
    qRun('DELETE FROM pending_events WHERE calendar_id = ? AND href = ?', calendar.id, href);
    qRun('DELETE FROM hidden_events WHERE calendar_id = ? AND href = ?', calendar.id, href);
    announce();
    return 'deleted';
  }

  if (!meta.has_visibility) {
    if (existing && !existing.deleted_at) {
      clearTaskLinkForEvent(existing, true);
      softDeleteEntity('event', existing.id);
    }
    const hidden = qGet<any>('SELECT id FROM hidden_events WHERE calendar_id = ? AND href = ?', calendar.id, href);
    if (hidden) return 'ignored';
    const pendingRow = qGet<any>('SELECT id FROM pending_events WHERE calendar_id = ? AND href = ?', calendar.id, href);
    const pid = pendingRow?.id || newId();
    qRun(
      `INSERT INTO pending_events (id, calendar_id, href, uid, title, start_at, end_at, all_day, etag, raw_ics, discovered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(calendar_id, href) DO UPDATE SET
         uid = excluded.uid, title = excluded.title, start_at = excluded.start_at, end_at = excluded.end_at,
         all_day = excluded.all_day, etag = excluded.etag, raw_ics = excluded.raw_ics`,
      pid,
      calendar.id,
      href,
      parsed.uid,
      parsed.title || '(untitled)',
      parsed.start_at,
      parsed.end_at,
      parsed.all_day ? 1 : 0,
      etag,
      raw,
      nowIso(),
    );
    return 'pending';
  }

  qRun('DELETE FROM pending_events WHERE calendar_id = ? AND href = ?', calendar.id, href);
  qRun('DELETE FROM hidden_events WHERE calendar_id = ? AND href = ?', calendar.id, href);

  const resolved = fieldsFromMeta(meta);
  const uid = parsed.uid || existing?.uid || `external-${newId()}@oppidum`;
  const origin = existing?.origin ?? (uid.startsWith('oppidum-') ? 'oppidum' : 'external');
  const patch = {
    calendar_id: calendar.id,
    uid,
    href,
    etag,
    title: parsed.title || '(untitled)',
    description: parsed.description,
    location: parsed.location,
    start_at: parsed.start_at,
    end_at: parsed.end_at,
    all_day: parsed.all_day,
    timezone: parsed.timezone,
    rrule: parsed.rrule,
    exdates: parsed.exdates,
    recurrence_id: null,
    master_id: null,
    owner_id: resolved.owner_id,
    visibility: resolved.visibility,
    visible_member_ids: resolved.visible_member_ids,
    tags: meta.tags,
    origin,
  };

  if (!existing) {
    const rec = createEntity('event', {
      ...patch,
      ...(opts.preferredId ? { id: opts.preferredId } : {}),
      task_id: null,
      reminder_minutes: null,
      raw_ics: raw,
    });
    if (rec.task_id) applyEventToTask(rec);
  } else {
    // Avoid bumping the version when nothing except the etag changed from our own write.
    const same = (['title', 'description', 'location', 'start_at', 'end_at', 'all_day', 'timezone', 'rrule', 'owner_id', 'visibility', 'tags', 'origin'] as const).every(
      (k) => JSON.stringify((existing as any)[k] ?? null) === JSON.stringify((patch as any)[k] ?? null),
    ) && JSON.stringify(existing.exdates || []) === JSON.stringify(patch.exdates || []);
    if (existing.deleted_at || !same || existing.etag !== etag) {
      const updated = updateEntity('event', existing.id, {
        ...(same ? {} : patch),
        etag,
        raw_ics: raw,
        deleted_at: null,
      });
      if (updated.task_id) applyEventToTask(updated);
    }
  }
  announce();
  return 'visible';
}

async function refreshEventFromRemote(calendar: any, conn: CaldavConnRow, href: string): Promise<any | null> {
  const adapter = adapterForConnection(conn);
  const fetched = await adapter.fetchRemoteEvent(conn, calendar, href);
  if (!fetched) {
    softDeleteLocalByHref(calendar.id, href, true);
    announce();
    return null;
  }
  reconcileRemoteEvent(calendar, href, fetched.etag, fetched.raw);
  return qGet<any>(
    'SELECT id FROM events WHERE calendar_id = ? AND href = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1',
    calendar.id,
    href,
  );
}

// ---------------------------------------------------------------------------
// Event create / update / delete (native + linked)
// ---------------------------------------------------------------------------

function normalizeEventFields(input: Record<string, any>, existing?: any): Record<string, any> {
  const base = existing || {};
  const pick = (key: string, fallback: any) => (input[key] !== undefined ? input[key] : (base[key] !== undefined ? base[key] : fallback));
  const title = String(pick('title', '')).trim().slice(0, 500);
  const description = String(pick('description', '') ?? '').slice(0, 20_000);
  const location = String(pick('location', '') ?? '').slice(0, 500);
  const allDay = !!pick('all_day', false);
  const startRaw = pick('start_at', null);
  const start = startRaw ? new Date(startRaw) : null;
  if (!start || Number.isNaN(start.getTime())) throw badRequest('An event needs a valid start date and time.');
  let end = pick('end_at', null) ? new Date(pick('end_at', null)) : null;
  if (!end || Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    end = new Date(start.getTime() + (allDay ? 86_400_000 : 3_600_000));
  }
  const visibility = pick('visibility', 'all') === 'selected' ? 'selected' : 'all';
  const visibleIds = visibility === 'selected' ? [...new Set((pick('visible_member_ids', []) as string[]).filter((x) => typeof x === 'string'))] : [];
  const tags = [...new Set((pick('tags', []) as string[]).map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 30);
  let rrule = pick('rrule', null);
  if (rrule !== null && rrule !== undefined) {
    rrule = String(rrule).trim().replace(/^RRULE:/i, '').toUpperCase().slice(0, 500) || null;
  }
  const exdates = Array.isArray(pick('exdates', [])) ? (pick('exdates', []) as string[]).filter((x) => !Number.isNaN(new Date(x).getTime())).slice(0, 1000) : [];
  let reminder = pick('reminder_minutes', null);
  if (reminder !== null && reminder !== undefined && reminder !== '') {
    reminder = Number(reminder);
    if (!Number.isFinite(reminder) || reminder < 0 || reminder > 10080) reminder = null;
  } else reminder = null;
  return {
    title,
    description,
    location,
    start_at: start.toISOString(),
    end_at: end.toISOString(),
    all_day: allDay,
    rrule,
    exdates,
    owner_id: pick('owner_id', null) || null,
    visibility,
    visible_member_ids: visibleIds,
    tags,
    reminder_minutes: reminder,
  };
}

function validateEventTitle(title: string): void {
  if (!title) throw badRequest('An event needs a title.');
}

export async function createEventRecord(
  input: Record<string, any>,
  opts: { actorId?: string | null; taskId?: string | null; origin?: 'oppidum' | 'external'; uid?: string; href?: string | null; skipAnnounce?: boolean } = {},
): Promise<any> {
  const calendar = getEntity('calendar', input.calendar_id);
  if (!calendar || calendar.deleted_at) throw badRequest('Choose a calendar for this event.');
  const fields = normalizeEventFields(input);
  validateEventTitle(fields.title);
  const id = input.id || newId();
  // Security: href/uid/origin/task_id are server-controlled. Client sync input
  // must never be able to redirect CalDAV writes (credential leak) or attach an
  // event to someone else's task.
  const uid = opts.uid || `oppidum-${id}@oppidum`;
  const origin = opts.origin || 'oppidum';
  const taskId = opts.taskId ?? null;
  const ownerId = fields.owner_id || opts.actorId || null;
  const record: Record<string, any> = {
    ...fields,
    id,
    calendar_id: calendar.id,
    uid,
    href: null,
    etag: null,
    origin,
    task_id: taskId,
    recurrence_id: null,
    master_id: null,
    owner_id: ownerId,
    raw_ics: null,
  };

  if (calendar.kind === 'native') {
    const rec = createEntity('event', record);
    announce();
    return rec;
  }

  const conn = getConnection(calendar.connection_id);
  if (!conn) throw new HttpError(503, linkedUnavailableCode(conn), linkedUnavailableMessage(conn));
  const adapter = adapterForConnection(conn);
  const href = opts.href !== undefined ? opts.href : adapter.newResourceHref(conn, calendar, uid);
  let raw = buildRawForEvent(record, null);
  const res = await adapter.putRemoteEvent({ calendar, conn, href, raw, record, ifNoneMatch: '*' });
  if (res.status === 412 || res.status === 409) {
    throw conflict('An event with this identity already exists in the external calendar.', connectionProvider(conn) === 'caldav' ? 'CALDAV_CONFLICT' : 'CALENDAR_CONFLICT');
  }
  if (!res.ok) {
    throw new HttpError(502, linkedErrorCode(conn), `The external calendar rejected the new event (HTTP ${res.status}).`);
  }
  if (res.raw) raw = res.raw;
  let finalUid = uid;
  try {
    const parsed = Ics.parseVcalendar(raw, getHouseholdTz()).find((e) => e.recurrence_id === null);
    if (parsed?.uid) finalUid = parsed.uid;
  } catch {
    /* keep the local uid */
  }
  const rec = createEntity('event', { ...record, uid: finalUid, href: res.href ?? href, etag: res.etag || '', raw_ics: raw });
  if (!opts.skipAnnounce) announce();
  return getEntity('event', rec.id);
}

const UPDATABLE_EVENT_FIELDS = [
  'title',
  'description',
  'location',
  'start_at',
  'end_at',
  'all_day',
  'rrule',
  'exdates',
  'owner_id',
  'visibility',
  'visible_member_ids',
  'tags',
  'reminder_minutes',
] as const;

export async function updateEventRecord(
  id: string,
  patch: Record<string, any>,
  opts: { fromTask?: boolean } = {},
): Promise<any> {
  const existing = getEntity('event', id);
  if (!existing || existing.deleted_at) throw notFound('Event not found.');
  const calendar = getEntity('calendar', existing.calendar_id);
  if (!calendar || calendar.deleted_at) throw badRequest('The calendar for this event no longer exists.');

  const merged = normalizeEventFields({ ...existing, ...patch }, existing);
  validateEventTitle(merged.title);
  const changes: Record<string, any> = {};
  for (const key of ['title', 'description', 'location', 'start_at', 'end_at', 'all_day', 'rrule', 'exdates', 'owner_id', 'visibility', 'visible_member_ids', 'tags', 'reminder_minutes'] as const) {
    if (JSON.stringify((existing as any)[key] ?? null) !== JSON.stringify((merged as any)[key] ?? null)) {
      changes[key] = (merged as any)[key];
    }
  }
  if (Object.keys(changes).length === 0) return existing;

  if (calendar.kind === 'native') {
    const updated = updateEntity('event', id, changes);
    announce();
    return updated;
  }

  const conn = getConnection(calendar.connection_id);
  if (!conn) throw new HttpError(503, linkedUnavailableCode(conn), linkedUnavailableMessage(conn));
  const adapter = adapterForConnection(conn);
  const candidate = { ...existing, ...changes };
  let raw = buildRawForEvent(candidate, existing.raw_ics || null);
  const res = await adapter.putRemoteEvent({ calendar, conn, href: existing.href, raw, record: candidate, ifMatch: existing.etag });
  if (res.status === 412 || res.status === 409) {
    const refreshed = await refreshEventFromRemote(calendar, conn, existing.href);
    const serverEvent = refreshed ? getEntity('event', refreshed.id) : existing;
    throw conflict('This event changed in the external calendar. The newer calendar version has been loaded.', connectionProvider(conn) === 'caldav' ? 'CALDAV_CONFLICT' : 'CALENDAR_CONFLICT', {
      entity: { entity: 'event', record: serverEvent },
    });
  }
  if (!res.ok) throw new HttpError(502, linkedErrorCode(conn), `The external calendar rejected the change (HTTP ${res.status}).`);
  if (res.raw) raw = res.raw;
  const updated = updateEntity('event', id, { ...changes, href: res.href ?? existing.href, etag: res.etag || existing.etag, raw_ics: raw, deleted_at: null });
  if (updated.task_id && !opts.fromTask) applyEventToTask(updated);
  announce();
  return updated;
}

export async function deleteEventRecord(id: string, opts: { silentLink?: boolean } = {}): Promise<{ entity: string; record: any }> {
  const existing = getEntity('event', id);
  if (!existing || existing.deleted_at) throw notFound('Event not found.');
  const calendar = getEntity('calendar', existing.calendar_id);

  if (calendar && calendar.kind !== 'native' && !calendar.deleted_at) {
    const conn = getConnection(calendar.connection_id);
    if (!conn) throw new HttpError(503, linkedUnavailableCode(conn), linkedUnavailableMessage(conn));
    const adapter = adapterForConnection(conn);
    if (existing.origin === 'oppidum') {
      const res = await adapter.deleteRemoteEvent(conn, calendar, existing.href, existing.etag);
      if (!res.ok && res.status !== 404 && res.status !== 410) {
        throw new HttpError(502, linkedErrorCode(conn), `The external calendar rejected the delete (HTTP ${res.status}).`);
      }
      clearTaskLinkForEvent(existing, false);
      const deleted = softDeleteEntity('event', id);
      announce();
      return { entity: 'event', record: deleted };
    }
    // External-origin events are tombstoned in place.
    const tz = getHouseholdTz();
    const unknown = unknownMetaFromRaw(existing.raw_ics);
    const deletedOn = Ics.localDateInTz(nowIso(), tz);
    const newTitle = `DELETED: ${existing.title}`;
    const fields: Ics.IcsEventFields = {
      uid: existing.uid,
      title: newTitle,
      description: Ics.composeDescription(existing.description || '', {
        tags: existing.tags || [],
        deleted: deletedOn,
        unknown,
        site_url: APP_URL,
      }),
      location: existing.location || '',
      start_at: existing.start_at,
      end_at: existing.end_at,
      all_day: !!existing.all_day,
      rrule: existing.rrule || null,
      exdates: existing.exdates || [],
      sequence: (existing.version || 1) + 1,
    };
    let raw = existing.raw_ics ? Ics.patchVeventIcs(existing.raw_ics, fields) : Ics.buildNewEventIcs(fields);
    const res = await adapter.putRemoteEvent({ calendar, conn, href: existing.href, raw, record: { ...existing, ...fields }, ifMatch: existing.etag });
    if (res.status === 412 || res.status === 409) {
      await refreshEventFromRemote(calendar, conn, existing.href);
      throw conflict('This event changed in the external calendar. Reload and try again.', connectionProvider(conn) === 'caldav' ? 'CALDAV_CONFLICT' : 'CALENDAR_CONFLICT');
    }
    if (!res.ok && res.status !== 404) {
      throw new HttpError(502, linkedErrorCode(conn), `The external calendar rejected the delete tombstone (HTTP ${res.status}).`);
    }
    if (res.raw) raw = res.raw;
    updateEntity('event', id, { title: newTitle, href: res.href ?? existing.href, etag: res.etag || existing.etag, raw_ics: raw });
    clearTaskLinkForEvent(existing, false);
    const deleted = softDeleteEntity('event', id);
    announce();
    return { entity: 'event', record: deleted };
  }

  clearTaskLinkForEvent(existing, false);
  const deleted = softDeleteEntity('event', id);
  announce();
  return { entity: 'event', record: deleted };
}

// ---------------------------------------------------------------------------
// Task <-> external calendar export
// ---------------------------------------------------------------------------

function taskExportTimes(task: any): { start_at: string; end_at: string } {
  const due = task.due_at;
  if (task.all_day) {
    return { start_at: due, end_at: new Date(new Date(due).getTime() + 86_400_000).toISOString() };
  }
  const start = task.start_at || due;
  let end: string;
  if (task.start_at && new Date(due).getTime() > new Date(task.start_at).getTime()) {
    end = due;
  } else {
    end = new Date(new Date(start).getTime() + 3_600_000).toISOString();
    if (new Date(due).getTime() > new Date(end).getTime()) end = due;
  }
  return { start_at: start, end_at: end };
}

function taskExportFields(task: any): Record<string, any> {
  const times = taskExportTimes(task);
  const tags = (task.labels || [])
    .map((id: string) => getEntity('label', id)?.name)
    .filter(Boolean)
    .map((name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean);
  return {
    title: task.title,
    description: task.notes || '',
    location: '',
    start_at: times.start_at,
    end_at: times.end_at,
    all_day: !!task.all_day,
    owner_id: task.owner_id || task.created_by || null,
    visibility: task.visibility || 'all',
    visible_member_ids: task.visible_member_ids || [],
    tags: [...new Set(tags)],
    reminder_minutes: null,
  };
}

async function removeExportedEvent(mapping: { task_id: string; event_id: string }): Promise<void> {
  qRun('DELETE FROM task_exports WHERE task_id = ?', mapping.task_id);
  const ev = getEntity('event', mapping.event_id);
  if (ev && !ev.deleted_at) {
    // Mark the event so deleteEventRecord's clearTaskLink doesn't recurse/notify.
    await deleteEventRecord(ev.id);
  }
}

/**
 * Reconcile a task's export toggle after the task changes. Any errors here are
 * surfaced as warnings by the caller; the task itself remains saved locally.
 */
export async function syncTaskExport(taskId: string): Promise<void> {
  const task = getEntity('task', taskId);
  if (!task) return;
  const mapping = qGet<any>('SELECT * FROM task_exports WHERE task_id = ?', taskId);
  const targetId = !task.deleted_at && task.due_at ? task.export_calendar_id : null;

  if (!targetId) {
    if (mapping) await removeExportedEvent(mapping);
    if (!task.deleted_at && task.export_calendar_id && !task.due_at) {
      updateEntity('task', taskId, { export_calendar_id: null });
    }
    return;
  }

  const calendar = getEntity('calendar', targetId);
  if (!calendar || calendar.deleted_at || calendar.kind === 'native') {
    if (mapping) await removeExportedEvent(mapping);
    updateEntity('task', taskId, { export_calendar_id: null });
    return;
  }

  if (mapping && mapping.calendar_id !== targetId) {
    await removeExportedEvent(mapping);
    return syncTaskExport(taskId);
  }

  const desired = taskExportFields(task);

  if (!mapping) {
    const conn = getConnection(calendar.connection_id);
    if (!conn) throw new HttpError(503, linkedUnavailableCode(conn), linkedUnavailableMessage(conn));
    const adapter = adapterForConnection(conn);
    const eventId = newId();
    const uid = `oppidum-task-${taskId}@oppidum`;
    const href = adapter.newResourceHref(conn, calendar, uid);
    const rec = await createEventRecord(
      { id: eventId, calendar_id: targetId, ...desired },
      { taskId, origin: 'oppidum', uid, href, skipAnnounce: true },
    );
    qRun(
      'INSERT INTO task_exports (task_id, calendar_id, event_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET calendar_id = excluded.calendar_id, event_id = excluded.event_id',
      taskId,
      targetId,
      rec.id,
      nowIso(),
    );
    announce();
    return;
  }

  const ev = getEntity('event', mapping.event_id);
  if (!ev || ev.deleted_at) {
    qRun('DELETE FROM task_exports WHERE task_id = ?', taskId);
    return syncTaskExport(taskId);
  }
  const fieldsToCompare = ['title', 'description', 'start_at', 'end_at', 'all_day', 'owner_id', 'visibility'] as const;
  const changed = fieldsToCompare.some((k) => JSON.stringify(ev[k] ?? null) !== JSON.stringify(desired[k] ?? null))
    || JSON.stringify(ev.visible_member_ids || []) !== JSON.stringify(desired.visible_member_ids || [])
    || JSON.stringify(ev.tags || []) !== JSON.stringify(desired.tags || []);
  if (!changed) return;
  try {
    await updateEventRecord(ev.id, desired, { fromTask: true });
  } catch (err) {
    if (err instanceof HttpError && (err.code === 'CALDAV_CONFLICT' || err.code === 'CALENDAR_CONFLICT')) return; // newer remote version already loaded + applied to task
    throw err;
  }
}

// ---------------------------------------------------------------------------
// CalDAV sync worker
// ---------------------------------------------------------------------------

async function handleRemoteGone(calendarId: string, href: string): Promise<void> {
  softDeleteLocalByHref(calendarId, href, true);
  qRun('DELETE FROM pending_events WHERE calendar_id = ? AND href = ?', calendarId, href);
  qRun('DELETE FROM hidden_events WHERE calendar_id = ? AND href = ?', calendarId, href);
}

const syncLocks = new Map<string, Promise<void>>();

export function syncCalendar(calendarId: string): Promise<void> {
  const existing = syncLocks.get(calendarId);
  if (existing) return existing;
  const p = doSyncCalendar(calendarId).finally(() => syncLocks.delete(calendarId));
  syncLocks.set(calendarId, p);
  return p;
}

async function doSyncCalendar(calendarId: string): Promise<void> {
  const calendar = getEntity('calendar', calendarId);
  if (!calendar || calendar.deleted_at || calendar.kind === 'native') return;
  const conn = getConnection(calendar.connection_id);
  if (!conn) return;
  const adapter = adapterForConnection(conn);
  const started = nowIso();
  try {
    const remote = await adapter.listRemoteEvents(conn, calendar);
    const localRows = qAll<any>(
      'SELECT id, href, etag, raw_ics FROM events WHERE calendar_id = ? AND deleted_at IS NULL AND recurrence_id IS NULL AND href IS NOT NULL',
      calendarId,
    );
    const localByHref = new Map<string, any>();
    for (const r of localRows) if (!localByHref.has(r.href)) localByHref.set(r.href, r);

    for (const [href, etag] of remote) {
      const local = localByHref.get(href);
      if (local && local.etag === etag && local.raw_ics) continue;
      const fetched = await adapter.fetchRemoteEvent(conn, calendar, href);
      if (!fetched) continue;
      reconcileRemoteEvent(calendar, href, etag || fetched.etag, fetched.raw);
    }
    for (const href of localByHref.keys()) {
      if (!remote.has(href)) {
        await handleRemoteGone(calendarId, href);
      }
    }
    qRun('UPDATE caldav_connections SET last_sync_at = ?, last_error = NULL, updated_at = ? WHERE id = ?', nowIso(), nowIso(), conn.id);
    void started;
  } catch (err: any) {
    const message = err instanceof Error ? err.message : String(err);
    qRun('UPDATE caldav_connections SET last_sync_at = ?, last_error = ? WHERE id = ?', nowIso(), message.slice(0, 500), conn.id);
    throw err;
  }
}

export async function syncAllCalendars(): Promise<void> {
  const calendars = qAll<any>("SELECT id FROM calendars WHERE kind != 'native' AND deleted_at IS NULL");
  for (const cal of calendars) {
    try {
      await syncCalendar(cal.id);
    } catch (err) {
      console.warn(`[calendar] sync failed for calendar ${cal.id}:`, err instanceof Error ? err.message : err);
    }
  }
}

// ---------------------------------------------------------------------------
// Admin connection helpers
// ---------------------------------------------------------------------------

export { getConnection as getCaldavConnection, testCaldav };

export async function syncCalendarNow(calendarId: string): Promise<void> {
  await syncCalendar(calendarId);
}

// ---- Import queue ---------------------------------------------------------

export function listPendingEvents(calendarId?: string): any[] {
  const cols = 'id, calendar_id, href, uid, title, start_at, end_at, all_day, etag, discovered_at, raw_ics';
  const rows = calendarId
    ? qAll<any>(`SELECT ${cols} FROM pending_events WHERE calendar_id = ? ORDER BY start_at ASC`, calendarId)
    : qAll<any>(`SELECT ${cols} FROM pending_events ORDER BY start_at ASC`);
  const tz = getHouseholdTz();
  return rows.map((r) => {
    let description = '';
    if (typeof r.raw_ics === 'string' && r.raw_ics) {
      try {
        const parsed = Ics.parseVcalendar(r.raw_ics, tz);
        const master = parsed.find((e) => e.recurrence_id === null) ?? parsed[0];
        description = master?.description || '';
      } catch {
        description = '';
      }
    }
    return {
      id: r.id,
      calendar_id: r.calendar_id,
      href: r.href,
      uid: r.uid,
      title: r.title,
      start_at: r.start_at,
      end_at: r.end_at,
      all_day: !!r.all_day,
      etag: r.etag,
      discovered_at: r.discovered_at,
      description,
    };
  });
}

export function countPendingEvents(): number {
  return Number(qGet<any>('SELECT COUNT(*) AS c FROM pending_events')?.c || 0);
}

export function countHiddenEvents(): number {
  return Number(qGet<any>('SELECT COUNT(*) AS c FROM hidden_events')?.c || 0);
}

export async function importPendingEvent(
  pendingId: string,
  assign: { owner_id?: string | null; visibility?: 'all' | 'selected'; visible_member_ids?: string[]; tags?: string[] },
): Promise<any> {
  const pending = qGet<any>('SELECT * FROM pending_events WHERE id = ?', pendingId);
  if (!pending) throw notFound('Event is no longer waiting to be imported.');
  const calendar = getEntity('calendar', pending.calendar_id);
  if (!calendar || calendar.deleted_at) throw badRequest('The calendar no longer exists.');
  const conn = getConnection(calendar.connection_id);
  if (!conn) throw new HttpError(503, linkedUnavailableCode(conn), linkedUnavailableMessage(conn));
  const adapter = adapterForConnection(conn);
  const tz = getHouseholdTz();
  const parsed = Ics.parseVcalendar(pending.raw_ics, tz).find((e) => e.recurrence_id === null);
  if (!parsed) throw badRequest('Could not read this event.');
  const visibility = assign.visibility === 'selected' ? 'selected' : 'all';
  const owner = assign.owner_id ? getEntity('member', assign.owner_id) : null;
  if (assign.owner_id && (!owner || owner.deleted_at)) throw badRequest('Choose a valid owner.');
  const visibleSlugs: string[] = [];
  if (visibility === 'selected') {
    for (const id of assign.visible_member_ids || []) {
      const m = getEntity('member', id);
      if (m && !m.deleted_at && m.active && m.kind === 'adult') visibleSlugs.push(m.slug);
    }
  }
  const existingEvRow = qGet<any>(
    `SELECT id FROM events WHERE calendar_id = ? AND href = ?
     ORDER BY CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
    calendar.id,
    pending.href,
  );
  const eventId = existingEvRow?.id || newId();
  const meta: Ics.ComposeMeta = {
    owner_slug: owner?.slug || null,
    visible_all: visibility === 'all',
    visible_slugs: visibleSlugs,
    tags: [...new Set((assign.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
    unknown: parsed.meta.unknown,
    site_url: APP_URL,
    open_url: `${APP_URL}/calendar?event=${encodeURIComponent(eventId)}`,
  };
  if (!meta.owner_slug && !meta.visible_all && visibleSlugs.length === 0) {
    throw badRequest('Pick an owner or at least one visible member (or share with all).');
  }
  const fields: Ics.IcsEventFields = {
    uid: parsed.uid,
    title: parsed.title,
    description: Ics.composeDescription(parsed.description, meta),
    location: parsed.location,
    start_at: parsed.start_at,
    end_at: parsed.end_at,
    all_day: parsed.all_day,
    rrule: parsed.rrule,
    exdates: parsed.exdates,
    sequence: 1,
  };
  let raw = pending.raw_ics ? Ics.patchVeventIcs(pending.raw_ics, fields) : Ics.buildNewEventIcs(fields);
  const res = await adapter.putRemoteEvent({ calendar, conn, href: pending.href, raw, ifMatch: pending.etag || null });
  if (res.status === 412 || res.status === 409) {
    throw conflict('This event changed in the external calendar since it was found. Refresh and try again.');
  }
  if (!res.ok) throw new HttpError(502, linkedErrorCode(conn), `The external calendar rejected the update (HTTP ${res.status}).`);
  if (res.raw) raw = res.raw;
  const finalHref = res.href || pending.href;
  reconcileRemoteEvent(calendar, finalHref, res.etag || pending.etag || '', raw, { preferredId: eventId });
  const ev = qGet<any>('SELECT id FROM events WHERE calendar_id = ? AND href = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1', calendar.id, finalHref);
  return ev ? getEntity('event', ev.id) : null;
}

export function hidePendingEvent(pendingId: string): void {
  const pending = qGet<any>('SELECT * FROM pending_events WHERE id = ?', pendingId);
  if (!pending) throw notFound('Event is no longer waiting to be imported.');
  qRun(
    `INSERT INTO hidden_events (id, calendar_id, href, uid, title, start_at, end_at, all_day, hidden_at, etag)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(calendar_id, href) DO UPDATE SET hidden_at = excluded.hidden_at, etag = excluded.etag`,
    newId(),
    pending.calendar_id,
    pending.href,
    pending.uid,
    pending.title,
    pending.start_at,
    pending.end_at,
    pending.all_day ? 1 : 0,
    nowIso(),
    pending.etag,
  );
  qRun('DELETE FROM pending_events WHERE id = ?', pendingId);
}

export function hideAllPending(calendarId?: string): number {
  const rows = calendarId
    ? qAll<any>('SELECT * FROM pending_events WHERE calendar_id = ?', calendarId)
    : qAll<any>('SELECT * FROM pending_events');
  for (const r of rows) hidePendingEvent(r.id);
  return rows.length;
}

// ---------------------------------------------------------------------------
// Primary calendar & merging native events into a linked calendar
// ---------------------------------------------------------------------------

/**
 * Make a linked CalDAV calendar the household's default calendar and move all
 * events from native calendars into it (writing each as a proper Radicale event
 * with its owner/visible/tags metadata block). Native calendars left empty are
 * archived and their ICS feeds removed. Returns per-event failures without
 * aborting the rest; failed events stay in their native calendar.
 */
export async function mergeNativeEventsInto(
  targetCalendarId: string,
  actorId: string | null,
): Promise<{ moved: number; failed: Array<{ id: string; title: string; error: string }>; archived_calendars: number; default_calendar_id: string }> {
  const target = getEntity('calendar', targetCalendarId);
  if (!target || target.deleted_at) throw notFound('Calendar not found.');
  if (target.kind === 'native') throw badRequest('Only a linked calendar can become the primary calendar with a merge.');
  const conn = getConnection(target.connection_id);
  if (!conn) throw new HttpError(503, linkedUnavailableCode(conn), linkedUnavailableMessage(conn));
  const adapter = adapterForConnection(conn);
  const fallbackOwnerId =
    actorId ||
    qGet<any>("SELECT id FROM members WHERE role = 'admin' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1")?.id ||
    null;

  const rows = qAll<any>(
    `SELECT e.* FROM events e JOIN calendars c ON c.id = e.calendar_id
     WHERE c.kind = 'native' AND c.deleted_at IS NULL AND e.deleted_at IS NULL AND e.recurrence_id IS NULL`,
  );
  let moved = 0;
  const failed: Array<{ id: string; title: string; error: string }> = [];

  for (const row of rows) {
    const ev = decodeRow('event', row);
    const ownerId: string | null = ev.owner_id || ev.created_by || fallbackOwnerId;
    let visibility: 'all' | 'selected' = ev.visibility === 'selected' ? 'selected' : 'all';
    let visibleIds: string[] = Array.isArray(ev.visible_member_ids)
      ? ev.visible_member_ids.filter((id: string) => {
          const m = getEntity('member', id);
          return m && !m.deleted_at && m.active && m.kind === 'adult';
        })
      : [];
    const ownerSlug = ownerId ? slugForMemberId(ownerId) : null;
    const visibleSlugs = visibleIds.map((id) => slugForMemberId(id)).filter(Boolean);
    // A merged event must carry owner: or visible: or it would be hidden by the sync rules.
    if (visibility === 'selected' && !ownerSlug && visibleSlugs.length === 0) {
      visibility = 'all';
      visibleIds = [];
    }
    if (visibility === 'all') visibleIds = [];
    const uid = `oppidum-${ev.id}@oppidum`;
    const href = adapter.newResourceHref(conn, target, uid);
    const candidate = {
      ...ev,
      calendar_id: target.id,
      uid,
      href,
      etag: '',
      origin: 'oppidum',
      owner_id: ownerId,
      visibility,
      visible_member_ids: visibleIds,
      recurrence_id: null,
      master_id: null,
      raw_ics: null,
    };
    let raw = buildRawForEvent(candidate, null);
    try {
      const res = await adapter.putRemoteEvent({ calendar: target, conn, href, raw, record: candidate, ifNoneMatch: '*' });
      if (res.status === 412 || res.status === 409) throw new Error('An event with this identity already exists in the target calendar.');
      if (!res.ok) throw new Error(`The calendar server rejected the event (HTTP ${res.status}).`);
      if (res.raw) raw = res.raw;
      const finalHref = res.href ?? href;
      try {
        updateEntity('event', ev.id, {
          calendar_id: target.id,
          uid,
          href: finalHref,
          etag: res.etag || '',
          origin: 'oppidum',
          owner_id: ownerId,
          visibility,
          visible_member_ids: visibleIds,
          raw_ics: raw,
        });
        moved++;
      } catch (err) {
        // Roll back the remote copy so a failed move doesn't create a duplicate on the next scan.
        try {
          if (finalHref) await adapter.deleteRemoteEvent(conn, target, finalHref, res.etag || null);
        } catch {
          /* ignore */
        }
        throw err;
      }
    } catch (err: any) {
      const errText = err instanceof Error ? err.message : '';
      const safe =
        errText.startsWith('An event with this identity') || errText.startsWith('The calendar server rejected')
          ? errText
          : 'Could not write the event to the calendar server.';
      if (!errText.startsWith('An event with this identity') && !errText.startsWith('The calendar server rejected')) {
        console.warn('[calendar] merge write failed:', err instanceof Error ? err.message : err);
      }
      failed.push({ id: ev.id, title: ev.title, error: safe });
    }
  }

  // Archive native calendars that are now empty and remove their feeds.
  let archived = 0;
  for (const c of qAll<any>("SELECT * FROM calendars WHERE kind = 'native' AND deleted_at IS NULL")) {
    const remaining = Number(qGet<any>('SELECT COUNT(*) AS c FROM events WHERE calendar_id = ? AND deleted_at IS NULL', c.id)?.c || 0);
    if (remaining === 0) {
      softDeleteEntity('calendar', c.id);
      qRun('DELETE FROM calendar_feeds WHERE calendar_id = ?', c.id);
      archived++;
    }
  }
  setSetting('default_calendar_id', target.id);
  announce();
  return { moved, failed, archived_calendars: archived, default_calendar_id: target.id };
}

// ---------------------------------------------------------------------------
// Moving a linked calendar's events into a native calendar
// ---------------------------------------------------------------------------

/**
 * One-way migration opposite of mergeNativeEventsInto: move every visible event
 * from a linked CalDAV calendar into a native calendar, keeping event ids (so
 * RSVPs/share links/reminders survive), then disconnect the CalDAV connection.
 * Remote CalDAV events are left untouched; reconnecting later imports them again.
 */
export function moveLinkedEventsToNative(
  sourceCalendarId: string,
  targetCalendarId: string,
): { moved: number; target_calendar_id: string; target_calendar_name: string } {
  const source = getEntity('calendar', sourceCalendarId);
  if (!source || source.deleted_at) throw notFound('Calendar not found.');
  if (source.kind === 'native') throw badRequest('Only a linked calendar can be moved into a native calendar.');
  const target = getEntity('calendar', targetCalendarId);
  if (!target || target.deleted_at) throw notFound('Native calendar not found.');
  if (target.kind !== 'native') throw badRequest('Pick a native calendar to move events into.');
  if (target.id === source.id) throw badRequest('Pick a different calendar.');

  const eventIds = qAll<{ id: string }>('SELECT id FROM events WHERE calendar_id = ? AND deleted_at IS NULL', source.id);
  let moved = 0;

  transaction(() => {
    for (const row of eventIds) {
      const ev = getEntity('event', row.id);
      if (!ev || ev.deleted_at) continue;
      const patch: Record<string, any> = {
        calendar_id: target.id,
        href: null,
        etag: null,
        raw_ics: null,
        origin: 'oppidum',
      };
      if (ev.task_id) {
        patch.task_id = null;
        qRun('DELETE FROM task_exports WHERE task_id = ?', ev.task_id);
        const task = getEntity('task', ev.task_id);
        if (task && !task.deleted_at && task.export_calendar_id) {
          updateEntity('task', task.id, { export_calendar_id: null });
        }
      }
      updateEntity('event', ev.id, patch);
      moved++;
    }
    for (const task of qAll<any>('SELECT id FROM tasks WHERE export_calendar_id = ? AND deleted_at IS NULL', source.id)) {
      updateEntity('task', task.id, { export_calendar_id: null });
    }
    qRun('DELETE FROM task_exports WHERE calendar_id = ?', source.id);
    qRun('DELETE FROM pending_events WHERE calendar_id = ?', source.id);
    qRun('DELETE FROM hidden_events WHERE calendar_id = ?', source.id);
    qRun('DELETE FROM calendar_feeds WHERE calendar_id = ?', source.id);
    softDeleteEntity('calendar', source.id);
    if (source.connection_id) {
      const remaining = Number(qGet<any>('SELECT COUNT(*) AS c FROM calendars WHERE connection_id = ? AND deleted_at IS NULL', source.connection_id)?.c || 0);
      if (remaining === 0) qRun('DELETE FROM caldav_connections WHERE id = ?', source.connection_id);
    }
    const currentDefault = getSetting<string | null>('default_calendar_id', null);
    if (!currentDefault || currentDefault === source.id) setSetting('default_calendar_id', target.id);
  });

  announce();
  return { moved, target_calendar_id: target.id, target_calendar_name: target.name };
}

// ---------------------------------------------------------------------------
// Upgrade existing linked events to the Oppidum footer format
// ---------------------------------------------------------------------------

/**
 * One-off maintenance: rewrite metadata blocks on linked events that already have
 * owner:/visible: visibility (so they are real Oppidum-managed events) but were saved
 * before the footer banner + "Open in Oppidum" link existed. Events without visibility
 * (legacy hidden events) are left untouched.
 */
export async function refreshLegacyFooters(): Promise<{ checked: number; updated: number; failed: Array<{ id: string; error: string }> }> {
  const rows = qAll<any>(
    `SELECT e.* FROM events e JOIN calendars c ON c.id = e.calendar_id
     WHERE c.kind = 'caldav' AND c.deleted_at IS NULL AND e.deleted_at IS NULL
       AND e.href IS NOT NULL AND e.raw_ics IS NOT NULL AND e.recurrence_id IS NULL`,
  );
  let updated = 0;
  const failed: Array<{ id: string; error: string }> = [];
  for (const row of rows) {
    const raw: string = row.raw_ics || '';
    if (/Added by Oppidum/i.test(raw)) continue;
    const ev = decodeRow('event', row);
    const calendar = getEntity('calendar', ev.calendar_id);
    if (!calendar || calendar.deleted_at) continue;
    const conn = getConnection(calendar.connection_id);
    if (!conn) continue;
    const adapter = adapterForConnection(conn);
    try {
      const parsed = Ics.parseVcalendar(raw, getHouseholdTz()).find((p) => p.recurrence_id === null);
      if (!parsed || !parsed.meta.has_block || !parsed.meta.has_visibility) continue;
      const nextRaw = buildRawForEvent(ev, raw);
      const res = await adapter.putRemoteEvent({ calendar, conn, href: ev.href, raw: nextRaw, record: ev, ifMatch: ev.etag });
      if (res.status === 412 || res.status === 409) throw new Error('changed in the external calendar');
      if (!res.ok) throw new Error(`calendar server returned HTTP ${res.status}`);
      qRun('UPDATE events SET raw_ics = ?, etag = ? WHERE id = ?', res.raw || nextRaw, res.etag || ev.etag || '', ev.id);
      updated++;
    } catch (err) {
      failed.push({ id: ev.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { checked: rows.length, updated, failed };
}

// ---------------------------------------------------------------------------
// ICS feed builder
// ---------------------------------------------------------------------------

export function buildCalendarFeed(calendarId: string, viewerMemberId: string): { name: string; raw: string } | null {
  const allCalendars = calendarId === 'all';
  let calendar: any = null;
  if (!allCalendars) {
    calendar = getEntity('calendar', calendarId);
    if (!calendar || calendar.deleted_at) return null;
  }
  const viewer = getEntity('member', viewerMemberId);
  if (!viewer || viewer.deleted_at || !viewer.active || viewer.kind !== 'adult') return null;
  const tz = getHouseholdTz();
  const rows = allCalendars
    ? qAll<any>(
        'SELECT e.* FROM events e JOIN calendars c ON c.id = e.calendar_id WHERE e.deleted_at IS NULL AND e.recurrence_id IS NULL AND c.deleted_at IS NULL ORDER BY e.start_at ASC',
      )
    : qAll<any>('SELECT * FROM events WHERE calendar_id = ? AND deleted_at IS NULL AND recurrence_id IS NULL ORDER BY start_at ASC', calendarId);
  const fields: Ics.IcsEventFields[] = [];
  for (const row of rows) {
    const ev = decodeRow('event', row);
    if (!canSee(viewer, ev.owner_id, ev.visibility, ev.visible_member_ids || [])) continue;
    const meta = metaFromRecord(ev, unknownMetaFromRaw(row.raw_ics));
    fields.push({
      uid: ev.uid,
      title: ev.title,
      description: Ics.composeDescription(ev.description || '', meta),
      location: ev.location || '',
      start_at: ev.start_at,
      end_at: ev.end_at,
      all_day: !!ev.all_day,
      rrule: ev.rrule || null,
      exdates: ev.exdates || [],
      sequence: ev.version || 1,
    });
  }
  const name = allCalendars ? 'All calendars' : calendar.name;
  return { name, raw: Ics.buildFeedVcalendar(fields, name) };
  void tz;
}
