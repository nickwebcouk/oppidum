import {
  PRIORITIES,
  STATUS_CATEGORIES,
  canSee,
  newId,
  type MemberRecord,
  type PullResponse,
  type PushResponse,
  type SyncOp,
  type SyncOpResult,
} from '@oppidum/shared';
import { announce } from './bus.ts';
import {
  createEventRecord,
  deleteEventRecord,
  syncTaskExport,
  updateEventRecord,
} from './calendarService.ts';
import {
  ENTITY_DEFS,
  createEntity,
  currentSeq,
  decodeRow,
  getEntity,
  logChange,
  qAll,
  qGet,
  qRun,
  softDeleteEntity,
  toClientRecord,
  updateEntity,
  type EntityName,
} from './db.ts';
import { HttpError, badRequest, conflict, forbidden, notFound } from './errors.ts';
import { notifyMany } from './notifications.ts';
import {
  createCategoryForActor,
  createLabelForActor,
  deleteCategoryAndRefs,
  deleteLabelAndRefs,
  requireAdminTaxonomy,
} from './taxonomyService.ts';
import { nowIso } from './util.ts';

const PLURAL: Record<string, keyof PullResponse['entities']> = {
  member: 'members',
  status: 'statuses',
  label: 'labels',
  category: 'categories',
  task: 'tasks',
  comment: 'comments',
  attachment: 'attachments',
  list: 'lists',
  list_item: 'list_items',
  calendar: 'calendars',
  event: 'events',
  rsvp: 'rsvps',
};

function asIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0))];
}

function asTrimmed(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function asOptionalIso(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function visibleTask(member: MemberRecord, taskId: string): any {
  const task = getEntity('task', taskId);
  if (!task || task.deleted_at) throw notFound('Task not found.');
  if (!canSee(member, task.owner_id, task.visibility, task.visible_member_ids || [])) throw notFound('Task not found.');
  return task;
}

function validCategoryId(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const cat = getEntity('category', value);
  return cat && !cat.deleted_at ? cat.id : null;
}

function visibleEvent(member: MemberRecord, eventId: string): any {
  const ev = getEntity('event', eventId);
  if (!ev || ev.deleted_at) throw notFound('Event not found.');
  if (!canSee(member, ev.owner_id, ev.visibility, ev.visible_member_ids || [])) throw notFound('Event not found.');
  return ev;
}

function exportWarning(err: unknown, fallback: string): string {
  console.warn('[sync] external calendar export failed:', err instanceof Error ? err.message : err);
  return fallback;
}

export function pullForMember(member: MemberRecord, since: number): PullResponse {
  const cursor = currentSeq();
  const entities: PullResponse['entities'] = {};
  const removed: Array<{ entity: string; id: string }> = [];
  const sinceNum = Number.isFinite(since) ? Math.max(0, Math.floor(since)) : 0;
  if (sinceNum >= cursor) {
    return { cursor, server_time: nowIso(), entities, removed };
  }
  const rows = qAll<{ seq: number; entity: string; entity_id: string }>(
    'SELECT seq, entity, entity_id FROM change_log WHERE seq > ? ORDER BY seq ASC',
    sinceNum,
  );
  // Also make sure a fresh pull always includes canonical base records even if
  // they predate the change log (e.g. seeded statuses).
  const latest = new Map<string, { entity: string; id: string }>();
  for (const r of rows) latest.set(`${r.entity}:${r.entity_id}`, { entity: r.entity, id: r.entity_id });

  if (sinceNum === 0) {
    for (const entity of ['member', 'status', 'label', 'category', 'list', 'calendar'] as EntityName[]) {
      const table = ENTITY_DEFS[entity].table;
      for (const row of qAll<any>(`SELECT id FROM ${table} WHERE deleted_at IS NULL`)) {
        latest.set(`${entity}:${row.id}`, { entity, id: row.id });
      }
    }
  }

  for (const { entity, id } of latest.values()) {
    const key = PLURAL[entity];
    if (!key) continue;
    if (!['member', 'status', 'label', 'category', 'task', 'comment', 'attachment', 'list', 'list_item', 'calendar', 'event', 'rsvp'].includes(entity)) continue;
    const rec = getEntity(entity as EntityName, id);
    if (!rec) {
      removed.push({ entity, id });
      continue;
    }
    let include = false;
    switch (entity) {
      case 'member':
      case 'status':
      case 'label':
      case 'category':
      case 'list':
      case 'list_item':
      case 'calendar':
        include = true;
        break;
      case 'task':
      case 'event':
        include = canSee(member, rec.owner_id, rec.visibility, rec.visible_member_ids || []);
        break;
      case 'comment':
      case 'attachment': {
        const task = getEntity('task', rec.task_id);
        include = !!task && canSee(member, task.owner_id, task.visibility, task.visible_member_ids || []);
        break;
      }
      case 'rsvp': {
        const ev = getEntity('event', rec.event_id);
        include = !!ev && canSee(member, ev.owner_id, ev.visibility, ev.visible_member_ids || []);
        break;
      }
    }
    if (!include) {
      // Visibility was narrowed (or an entity became hidden): tell clients to
      // drop any stale local copy instead of silently leaving it on-device.
      if (['task', 'event', 'comment', 'attachment', 'rsvp'].includes(entity)) removed.push({ entity, id });
      continue;
    }
    const client = toClientRecord(entity as EntityName, rec);
    const arr = ((entities as any)[key] ||= []) as any[];
    const idx = arr.findIndex((x) => x.id === id);
    if (idx >= 0) arr[idx] = client;
    else arr.push(client);
  }
  return { cursor, server_time: nowIso(), entities, removed };
}

// ---------------------------------------------------------------------------
// Push helpers
// ---------------------------------------------------------------------------

function firstStatusId(category?: string): string {
  const statuses = qAll<any>('SELECT * FROM statuses WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC');
  const found = category ? statuses.find((s) => s.category === category) : null;
  return (found || statuses[0] || { id: '' }).id;
}

function statusRow(id: string): any | undefined {
  const s = getEntity('status', id);
  return s && !s.deleted_at ? s : undefined;
}

function notifyNewAssignees(task: any, actorId: string, previousAssignees: string[] = [], previousOwner: string | null = null): void {
  const fresh = new Set<string>();
  for (const id of task.assignees || []) if (!previousAssignees.includes(id)) fresh.add(id);
  if (task.owner_id && task.owner_id !== previousOwner && task.owner_id !== actorId) fresh.add(task.owner_id);
  fresh.delete(actorId);
  if (fresh.size === 0) return;
  notifyMany([...fresh], {
    kind: 'task_assigned',
    title: `Task assigned: ${task.title}`,
    body: 'Tap to open it.',
    url: `/tasks?task=${task.id}`,
  });
}

function normalizeTaskFields(data: Record<string, any>, actorId: string, existing?: any): Record<string, any> {
  const pick = (k: string, fb: any) => (data[k] !== undefined ? data[k] : existing ? existing[k] : fb);
  const title = String(pick('title', '') || '').trim().slice(0, 500);
  if (!title) throw badRequest('A task needs a title.');
  let statusId = String(pick('status_id', '') || '');
  if (!statusId || !statusRow(statusId)) statusId = firstStatusId('open');
  const status = statusRow(statusId);
  const priority = PRIORITIES.includes(pick('priority', 'none')) ? pick('priority', 'none') : 'none';
  const visibility = pick('visibility', 'all') === 'selected' ? 'selected' : 'all';
  const visibleIds = visibility === 'selected' ? asIds(pick('visible_member_ids', [])) : [];
  const allDay = !!pick('all_day', false);
  const dueAt = asOptionalIso(pick('due_at', null));
  const startAt = asOptionalIso(pick('start_at', null));
  let rrule = pick('recurrence_rule', null);
  if (rrule !== null && rrule !== undefined) rrule = String(rrule).trim().replace(/^RRULE:/i, '').toUpperCase().slice(0, 500) || null;
  const exportCalendarId = pick('export_calendar_id', null) || null;
  const parentId = pick('parent_id', null) || null;
  let reminder = pick('reminder_minutes', null);
  if (reminder !== null && reminder !== undefined && reminder !== '') {
    reminder = Number(reminder);
    if (!Number.isFinite(reminder) || reminder < 0 || reminder > 10080) reminder = null;
  } else reminder = null;
  const sortOrder = Number.isFinite(Number(pick('sort_order', 0))) ? Number(pick('sort_order', 0)) : 0;
  const archived = !!pick('archived', false);
  const completedAtRaw = pick('completed_at', null);
  const completedAt = status?.category === 'done' ? completedAtRaw || existing?.completed_at || nowIso() : null;
  return {
    title,
    notes: String(pick('notes', '') ?? '').slice(0, 20_000),
    status_id: statusId,
    category_id: validCategoryId(pick('category_id', existing?.category_id ?? null)),
    priority,
    assignees: asIds(pick('assignees', [])),
    labels: asIds(pick('labels', [])),
    owner_id: pick('owner_id', actorId) || null,
    visibility,
    visible_member_ids: visibleIds,
    due_at: dueAt,
    all_day: allDay,
    start_at: startAt,
    parent_id: parentId,
    recurrence_rule: rrule,
    sort_order: sortOrder,
    archived,
    completed_at: status?.category === 'done' ? completedAt : null,
    export_calendar_id: exportCalendarId,
    reminder_minutes: reminder,
  };
}

function addRecurrence(next: Date, rule: string): Date | null {
  const parts = Object.fromEntries(
    rule
      .split(';')
      .map((p) => p.split('='))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k!.toUpperCase(), v!.toUpperCase()]),
  ) as Record<string, string>;
  const interval = Math.max(1, Number(parts.INTERVAL || 1));
  const d = new Date(next.getTime());
  switch (parts.FREQ) {
    case 'DAILY':
      d.setUTCDate(d.getUTCDate() + interval);
      break;
    case 'WEEKLY':
      d.setUTCDate(d.getUTCDate() + 7 * interval);
      break;
    case 'MONTHLY':
      d.setUTCMonth(d.getUTCMonth() + interval);
      break;
    case 'YEARLY':
      d.setUTCFullYear(d.getUTCFullYear() + interval);
      break;
    default:
      return null;
  }
  if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?Z?)?$/.exec(parts.UNTIL);
    if (m) {
      const until = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 23), Number(m[5] || 59), Number(m[6] || 59));
      if (d.getTime() > until) return null;
    }
  }
  return d;
}

function spawnNextRecurringTask(task: any): void {
  if (!task.recurrence_rule || !task.due_at) return;
  const match = /(?:^|;)COUNT=(\d+)/.exec(task.recurrence_rule);
  if (match && Number(match[1]) <= 1) return;
  const nextDue = addRecurrence(new Date(task.due_at), task.recurrence_rule);
  if (!nextDue) return;
  const delta = nextDue.getTime() - new Date(task.due_at).getTime();
  const nextId = newId();
  const newRule = match ? task.recurrence_rule.replace(/COUNT=\d+/, `COUNT=${Math.max(0, Number(match[1]) - 1)}`) : task.recurrence_rule;
  if (match && Number(match[1]) <= 1) return;
  createEntity('task', {
    id: nextId,
    title: task.title,
    notes: task.notes,
    status_id: firstStatusId('open'),
    category_id: task.category_id || null,
    priority: task.priority,
    assignees: task.assignees || [],
    labels: task.labels || [],
    owner_id: task.owner_id,
    visibility: task.visibility,
    visible_member_ids: task.visible_member_ids || [],
    due_at: nextDue.toISOString(),
    all_day: task.all_day,
    start_at: task.start_at ? new Date(new Date(task.start_at).getTime() + delta).toISOString() : null,
    parent_id: task.parent_id,
    recurrence_rule: Number(match?.[1]) > 2 ? newRule : null,
    sort_order: task.sort_order,
    archived: false,
    completed_at: null,
    export_calendar_id: null,
    reminder_minutes: task.reminder_minutes ?? null,
    created_by: task.created_by,
  });
}

function versionConflict(entity: EntityName, existing: any): HttpError {
  return conflict('This item changed somewhere else. The newer version has been loaded.', 'VERSION_CONFLICT', {
    entity: { entity, record: toClientRecord(entity, existing) },
  });
}

function checkBaseVersion(entity: EntityName, existing: any, baseVersion: number | null | undefined): void {
  if (baseVersion !== undefined && baseVersion !== null && Number(baseVersion) !== Number(existing.version)) {
    throw versionConflict(entity, existing);
  }
}

async function applyTaskOp(actor: MemberRecord, op: SyncOp): Promise<any> {
  const data = (op.data || {}) as Record<string, any>;
  const id = op.entity_id || String(data.id || '');
  if (op.action === 'create') {
    if (!id) throw badRequest('Task id is required.');
    const existing = getEntity('task', id);
    if (existing) throw conflict('That item already exists.', 'ID_IN_USE');
    const fields = normalizeTaskFields({ ...data, id }, actor.id);
    const rec = createEntity('task', { ...fields, id, created_by: actor.id });
    notifyNewAssignees(rec, actor.id);
    let warning: string | undefined;
    if (rec.export_calendar_id) {
      try {
        await syncTaskExport(rec.id);
      } catch (err) {
        warning = exportWarning(err, 'Could not export the task to the external calendar.');
      }
    }
    const fresh = getEntity('task', rec.id);
    return { entity: 'task', record: toClientRecord('task', fresh), warning };
  }
  if (op.action === 'update') {
    const existing = getEntity('task', id);
    if (!existing || existing.deleted_at) throw notFound('Task not found.');
    if (!canSee(actor, existing.owner_id, existing.visibility, existing.visible_member_ids || [])) throw notFound('Task not found.');
    checkBaseVersion('task', existing, op.base_version);
    const fields = normalizeTaskFields(data, actor.id, existing);
    // Don't let assignees/labels arrays silently drop when not supplied.
    const updated = updateEntity('task', id, fields);
    notifyNewAssignees(updated, actor.id, existing.assignees || [], existing.owner_id);
    if (updated.status_id !== existing.status_id) {
      const st = statusRow(updated.status_id);
      if (st?.category === 'done' && existing.completed_at === null) spawnNextRecurringTask(updated);
    }
    let warning: string | undefined;
    if (existing.export_calendar_id || updated.export_calendar_id || qGet('SELECT task_id FROM task_exports WHERE task_id = ?', id)) {
      try {
        await syncTaskExport(id);
      } catch (err) {
        warning = exportWarning(err, 'Could not update the external calendar event.');
      }
    }
    const fresh = getEntity('task', id);
    return { entity: 'task', record: toClientRecord('task', fresh), warning };
  }
  const existing = getEntity('task', id);
  if (!existing) throw notFound('Task not found.');
  if (!canSee(actor, existing.owner_id, existing.visibility, existing.visible_member_ids || [])) throw notFound('Task not found.');
  softDeleteEntity('task', id);
  let warning: string | undefined;
  if (qGet('SELECT task_id FROM task_exports WHERE task_id = ?', id)) {
    try {
      await syncTaskExport(id);
    } catch (err) {
      warning = exportWarning(err, 'Could not remove the external calendar event.');
    }
  }
  const fresh = getEntity('task', id);
  return { entity: 'task', record: toClientRecord('task', fresh), warning };
}

function applyCommentOp(actor: MemberRecord, op: SyncOp): any {
  const data = (op.data || {}) as Record<string, any>;
  const id = op.entity_id || String(data.id || '');
  if (op.action === 'create') {
    const existing = getEntity('comment', id);
    if (existing) throw conflict('That item already exists.', 'ID_IN_USE');
    const taskId = String(data.task_id || '');
    const task = visibleTask(actor, taskId);
    const body = asTrimmed(data.body, 10_000);
    if (!body) throw badRequest('Write a comment first.');
    const rec = createEntity('comment', { id, task_id: taskId, author_id: actor.id, body });
    notifyMany([task.owner_id, task.created_by, ...(task.assignees || [])], {
      kind: 'task_comment',
      title: `New comment on “${task.title}”`,
      body: body.slice(0, 140),
      url: `/tasks?task=${taskId}`,
      exclude: actor.id,
    });
    return { entity: 'comment', record: toClientRecord('comment', rec) };
  }
  const existing = getEntity('comment', id);
  if (!existing || existing.deleted_at) throw notFound('Comment not found.');
  visibleTask(actor, existing.task_id);
  if (existing.author_id !== actor.id && actor.role !== 'admin') throw forbidden('You can only edit your own comments.');
  if (op.action === 'update') {
    checkBaseVersion('comment', existing, op.base_version);
    const body = asTrimmed(data.body, 10_000);
    if (!body) throw badRequest('A comment cannot be empty.');
    const rec = updateEntity('comment', id, { body });
    return { entity: 'comment', record: toClientRecord('comment', rec) };
  }
  const rec = softDeleteEntity('comment', id);
  return { entity: 'comment', record: toClientRecord('comment', rec) };
}

function applyListOp(actor: MemberRecord, op: SyncOp): any {
  const data = (op.data || {}) as Record<string, any>;
  const id = op.entity_id || String(data.id || '');
  if (op.action === 'create') {
    const existing = getEntity('list', id);
    if (existing) return { entity: 'list', record: toClientRecord('list', existing) };
    const name = asTrimmed(data.name, 120);
    if (!name) throw badRequest('A list needs a name.');
    const rec = createEntity('list', {
      id,
      name,
      color: asTrimmed(data.color, 20) || '#0E8F8B',
      icon: asTrimmed(data.icon, 8) || '📝',
      sort: Number.isFinite(Number(data.sort)) ? Number(data.sort) : Date.now() / 1000,
      created_by: actor.id,
    });
    return { entity: 'list', record: toClientRecord('list', rec) };
  }
  const existing = getEntity('list', id);
  if (!existing || existing.deleted_at) throw notFound('List not found.');
  if (op.action === 'update') {
    checkBaseVersion('list', existing, op.base_version);
    const patch: Record<string, any> = {};
    if (data.name !== undefined) {
      const name = asTrimmed(data.name, 120);
      if (!name) throw badRequest('A list needs a name.');
      patch.name = name;
    }
    if (data.color !== undefined) patch.color = asTrimmed(data.color, 20) || existing.color;
    if (data.icon !== undefined) patch.icon = asTrimmed(data.icon, 8) || existing.icon;
    if (data.sort !== undefined && Number.isFinite(Number(data.sort))) patch.sort = Number(data.sort);
    const rec = updateEntity('list', id, patch);
    return { entity: 'list', record: toClientRecord('list', rec) };
  }
  const rec = softDeleteEntity('list', id);
  return { entity: 'list', record: toClientRecord('list', rec) };
}

function applyListItemOp(actor: MemberRecord, op: SyncOp): any {
  const data = (op.data || {}) as Record<string, any>;
  const id = op.entity_id || String(data.id || '');
  if (op.action === 'create') {
    const existing = getEntity('list_item', id);
    if (existing) return { entity: 'list_item', record: toClientRecord('list_item', existing) };
    const listId = String(data.list_id || '');
    const list = getEntity('list', listId);
    if (!list || list.deleted_at) throw notFound('List not found.');
    const text = asTrimmed(data.text, 500);
    if (!text) throw badRequest('Type something to add first.');
    const checked = !!data.checked;
    const rec = createEntity('list_item', {
      id,
      list_id: listId,
      category_id: validCategoryId(data.category_id),
      text,
      note: asTrimmed(data.note, 500),
      qty: asTrimmed(data.qty, 40),
      checked,
      checked_at: checked ? nowIso() : null,
      checked_by: checked ? actor.id : null,
      sort: Number.isFinite(Number(data.sort)) ? Number(data.sort) : Date.now() / 1000,
      promoted_task_id: data.promoted_task_id || null,
    });
    return { entity: 'list_item', record: toClientRecord('list_item', rec) };
  }
  const existing = getEntity('list_item', id);
  if (!existing || existing.deleted_at) throw notFound('List item not found.');
  const parent = getEntity('list', existing.list_id);
  if (!parent || parent.deleted_at) throw notFound('List not found.');
  if (op.action === 'update') {
    checkBaseVersion('list_item', existing, op.base_version);
    const patch: Record<string, any> = {};
    if (data.text !== undefined) {
      const text = asTrimmed(data.text, 500);
      if (!text) throw badRequest('An item cannot be empty.');
      patch.text = text;
    }
    if (data.note !== undefined) patch.note = asTrimmed(data.note, 500);
    if (data.qty !== undefined) patch.qty = asTrimmed(data.qty, 40);
    if (data.category_id !== undefined) patch.category_id = validCategoryId(data.category_id);
    if (data.sort !== undefined && Number.isFinite(Number(data.sort))) patch.sort = Number(data.sort);
    if (data.promoted_task_id !== undefined) patch.promoted_task_id = data.promoted_task_id || null;
    if (data.checked !== undefined) {
      const checked = !!data.checked;
      patch.checked = checked;
      patch.checked_at = checked ? existing.checked ? existing.checked_at : nowIso() : null;
      patch.checked_by = checked ? existing.checked ? existing.checked_by : actor.id : null;
    }
    const rec = updateEntity('list_item', id, patch);
    return { entity: 'list_item', record: toClientRecord('list_item', rec) };
  }
  const rec = softDeleteEntity('list_item', id);
  return { entity: 'list_item', record: toClientRecord('list_item', rec) };
}

async function applyEventOp(actor: MemberRecord, op: SyncOp): Promise<any> {
  const data = (op.data || {}) as Record<string, any>;
  const id = op.entity_id || String(data.id || '');
  if (op.action === 'create') {
    if (!id) throw badRequest('Event id is required.');
    const existing = getEntity('event', id);
    if (existing) throw conflict('That item already exists.', 'ID_IN_USE');
    const { href: _href, uid: _uid, origin: _origin, task_id: _taskId, ...safe } = data;
    const rec = await createEventRecord({ ...safe, id }, { actorId: actor.id });
    return { entity: 'event', record: toClientRecord('event', rec) };
  }
  if (op.action === 'update') {
    const existing = visibleEvent(actor, id);
    if (existing.deleted_at) throw notFound('Event not found.');
    checkBaseVersion('event', existing, op.base_version);
    const updated = await updateEventRecord(id, data);
    if (existing.owner_id !== updated.owner_id && updated.owner_id && updated.owner_id !== actor.id) {
      notifyMany([updated.owner_id], {
        kind: 'event_owner',
        title: `You own “${updated.title}”`,
        body: 'Tap to open the event.',
        url: `/calendar?event=${updated.id}`,
      });
    }
    return { entity: 'event', record: toClientRecord('event', updated) };
  }
  const existing = visibleEvent(actor, id);
  if (existing.deleted_at) throw notFound('Event not found.');
  const result = await deleteEventRecord(id);
  return { entity: 'event', record: toClientRecord('event', result.record) };
}

function applyRsvpOp(actor: MemberRecord, op: SyncOp): any {
  const data = (op.data || {}) as Record<string, any>;
  if (op.action === 'delete') {
    const existing = getEntity('rsvp', op.entity_id);
    if (!existing || existing.deleted_at) throw notFound('RSVP not found.');
    if (existing.member_id !== actor.id && actor.role !== 'admin') throw forbidden();
    const rec = softDeleteEntity('rsvp', op.entity_id);
    return { entity: 'rsvp', record: toClientRecord('rsvp', rec) };
  }
  const eventId = String(data.event_id || '');
  const ev = visibleEvent(actor, eventId);
  const response = ['yes', 'maybe', 'no'].includes(String(data.response)) ? String(data.response) : 'yes';
  const message = asTrimmed(data.message, 1000);
  const existing = qGet<any>(
    'SELECT * FROM event_rsvps WHERE event_id = ? AND member_id = ? AND deleted_at IS NULL LIMIT 1',
    eventId,
    actor.id,
  );
  let rec: any;
  if (existing) {
    rec = updateEntity('rsvp', existing.id, { response, message });
  } else {
    const rsvpId = op.entity_id || newId();
    if (getEntity('rsvp', rsvpId)) throw conflict('That RSVP id is already in use.', 'ID_IN_USE');
    rec = createEntity('rsvp', {
      id: rsvpId,
      event_id: eventId,
      member_id: actor.id,
      guest_name: null,
      response,
      message,
      share_link_id: null,
    });
  }
  if (!existing || existing.response !== response) {
    notifyMany([ev.owner_id, ev.created_by], {
      kind: 'event_rsvp',
      title: `${actor.name} replied “${response}”`,
      body: ev.title,
      url: `/calendar?event=${ev.id}`,
      exclude: actor.id,
    });
  }
  return { entity: 'rsvp', record: toClientRecord('rsvp', rec) };
}

function applyCategoryOp(actor: MemberRecord, op: SyncOp): any {
  const data = (op.data || {}) as Record<string, any>;
  const id = op.entity_id || String(data.id || '');
  if (op.action === 'create') {
    if (!id) throw badRequest('Category id is required.');
    const rec = createCategoryForActor(actor, {
      id,
      name: String(data.name || ''),
      color: typeof data.color === 'string' ? data.color : undefined,
      icon: typeof data.icon === 'string' ? data.icon : undefined,
      sort: Number(data.sort),
    });
    return { entity: 'category', record: toClientRecord('category', rec) };
  }
  requireAdminTaxonomy(actor);
  const existing = getEntity('category', id);
  if (!existing || existing.deleted_at) throw notFound('Category not found.');
  if (op.action === 'update') {
    checkBaseVersion('category', existing, op.base_version);
    const patch: Record<string, any> = {};
    if (data.name !== undefined) {
      const name = asTrimmed(data.name, 60);
      if (!name) throw badRequest('A category needs a name.');
      patch.name = name;
    }
    if (data.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(data.color))) patch.color = String(data.color);
    if (data.icon !== undefined) patch.icon = asTrimmed(data.icon, 8) || existing.icon;
    if (data.sort !== undefined && Number.isFinite(Number(data.sort))) patch.sort = Number(data.sort);
    const rec = Object.keys(patch).length > 0 ? updateEntity('category', id, patch) : existing;
    return { entity: 'category', record: toClientRecord('category', rec) };
  }
  const rec = deleteCategoryAndRefs(id);
  return { entity: 'category', record: toClientRecord('category', rec) };
}

function applyLabelOp(actor: MemberRecord, op: SyncOp): any {
  const data = (op.data || {}) as Record<string, any>;
  const id = op.entity_id || String(data.id || '');
  if (op.action === 'create') {
    if (!id) throw badRequest('Label id is required.');
    const rec = createLabelForActor(actor, {
      id,
      name: String(data.name || ''),
      color: typeof data.color === 'string' ? data.color : undefined,
    });
    return { entity: 'label', record: toClientRecord('label', rec) };
  }
  requireAdminTaxonomy(actor);
  const existing = getEntity('label', id);
  if (!existing || existing.deleted_at) throw notFound('Label not found.');
  if (op.action === 'update') {
    checkBaseVersion('label', existing, op.base_version);
    const patch: Record<string, any> = {};
    if (data.name !== undefined) {
      const name = asTrimmed(data.name, 40);
      if (!name) throw badRequest('A label needs a name.');
      patch.name = name;
    }
    if (data.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(data.color))) patch.color = String(data.color);
    const rec = Object.keys(patch).length > 0 ? updateEntity('label', id, patch) : existing;
    return { entity: 'label', record: toClientRecord('label', rec) };
  }
  const rec = deleteLabelAndRefs(id);
  return { entity: 'label', record: toClientRecord('label', rec) };
}

export async function applySyncPush(
  actor: MemberRecord,
  _deviceId: string,
  ops: SyncOp[],
): Promise<PushResponse> {
  const results: SyncOpResult[] = [];
  let applied = false;
  for (const op of ops) {
    try {
      if (!op || typeof op !== 'object' || !op.entity_id || !op.op_id) throw badRequest('Malformed sync operation.');
      if (actor.kind !== 'adult' || !actor.active) throw forbidden('Only active adult members can change data.');
      let outcome: { entity: string; record: any; warning?: string };
      switch (op.entity) {
        case 'task':
          outcome = await applyTaskOp(actor, op);
          break;
        case 'comment':
          outcome = applyCommentOp(actor, op);
          break;
        case 'list':
          outcome = applyListOp(actor, op);
          break;
        case 'list_item':
          outcome = applyListItemOp(actor, op);
          break;
        case 'category':
          outcome = applyCategoryOp(actor, op);
          break;
        case 'label':
          outcome = applyLabelOp(actor, op);
          break;
        case 'event':
          outcome = await applyEventOp(actor, op);
          break;
        case 'rsvp':
          outcome = applyRsvpOp(actor, op);
          break;
        default:
          throw badRequest(`Unsupported sync entity: ${String((op as any).entity)}`);
      }
      applied = true;
      results.push({ op_id: op.op_id, ok: true, entity: { entity: outcome.entity, record: outcome.record }, ...(outcome.warning ? { code: 'EXPORT_WARNING', error: outcome.warning } : {}) });
    } catch (err: any) {
      if (err instanceof HttpError) {
        const extraEntity = err.extra?.entity as { entity: string; record: unknown } | undefined;
        results.push({ op_id: op.op_id, ok: false, code: err.code, error: err.message, ...(extraEntity ? { entity: extraEntity } : {}) });
      } else {
        console.error('[sync] op failed:', err);
        results.push({ op_id: op.op_id, ok: false, code: 'SERVER_ERROR', error: 'Server error' });
      }
    }
  }
  if (applied) {
    try {
      announce();
    } catch {
      /* ignore */
    }
  }
  return { results, cursor: currentSeq(), server_time: nowIso() };
}

void STATUS_CATEGORIES;
void decodeRow;
void logChange;
void qRun;
