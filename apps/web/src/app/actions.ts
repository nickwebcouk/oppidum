import { newId, type CategoryRecord, type EventRecord, type LabelRecord, type ListItemRecord, type ListRecord, type MemberRecord, type RsvpRecord, type TaskRecord } from '@oppidum/shared';
import { db } from './db';
import { queueCreate, queueDelete, queueUpdate } from './sync';

export type TaskInput = Partial<Omit<TaskRecord, 'id' | 'created_at' | 'updated_at' | 'version' | 'deleted_at'>> & { title: string };
export type EventInput = Partial<Omit<EventRecord, 'id' | 'created_at' | 'updated_at' | 'version' | 'deleted_at' | 'origin'>> & {
  title: string;
  calendar_id?: string | null;
  start_at: string;
  end_at: string;
};

const LOCAL_STORAGE_TIMEOUT_MS = 6000;
const LOCAL_STORAGE_HELP =
  'Local storage on this device isn’t responding. Close other Oppidum tabs/windows, then use Reset local data in Settings.';

function storageTimeout<T>(work: Promise<T>, ms = LOCAL_STORAGE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(LOCAL_STORAGE_HELP));
    }, ms);
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function defaultStatusId(): Promise<string> {
  const statuses = (await storageTimeout(db.statuses.toArray())).filter((s) => !s.deleted_at).sort((a, b) => a.sort - b.sort);
  return (statuses.find((s) => s.category === 'open') || statuses[0])?.id || '';
}

function cleanPayload(rec: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k === '_pending' || k === 'created_at' || k === 'updated_at' || k === 'version' || k === 'deleted_at') continue;
    out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export async function createTask(input: TaskInput, actor: MemberRecord): Promise<TaskRecord> {
  const id = newId();
  const ts = new Date().toISOString();
  const status_id = input.status_id || (await defaultStatusId());
  const rec: TaskRecord = {
    id,
    title: input.title.trim(),
    notes: input.notes || '',
    status_id,
    category_id: input.category_id ?? null,
    priority: input.priority || 'none',
    assignees: input.assignees || [],
    labels: input.labels || [],
    owner_id: input.owner_id === undefined ? actor.id : input.owner_id,
    visibility: input.visibility || 'all',
    visible_member_ids: input.visible_member_ids || [],
    due_at: input.due_at ?? null,
    all_day: !!input.all_day,
    start_at: input.start_at ?? null,
    parent_id: input.parent_id ?? null,
    recurrence_rule: input.recurrence_rule ?? null,
    sort_order: input.sort_order ?? Date.now() / 1000,
    archived: !!input.archived,
    completed_at: input.completed_at ?? null,
    export_calendar_id: input.export_calendar_id ?? null,
    reminder_minutes: input.reminder_minutes ?? null,
    created_by: actor.id,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  await storageTimeout(queueCreate('task', id, cleanPayload(rec as any), rec as any));
  return rec;
}

export async function updateTask(id: string, patch: Partial<TaskRecord>): Promise<void> {
  const clean: Record<string, any> = { ...patch };
  delete clean.id;
  delete clean.version;
  await queueUpdate('task', id, clean);
}

export async function deleteTask(id: string): Promise<void> {
  await queueDelete('task', id);
}

export async function toggleTaskDone(task: TaskRecord, statuses: Array<{ id: string; category: string; sort: number }>): Promise<void> {
  const current = statuses.find((s) => s.id === task.status_id);
  const done = statuses.filter((s) => s.category === 'done').sort((a, b) => a.sort - b.sort)[0];
  const open = statuses.filter((s) => s.category === 'open').sort((a, b) => a.sort - b.sort)[0] || statuses[0];
  if (!done) return;
  if (current?.category === 'done') {
    await updateTask(task.id, { status_id: open?.id || task.status_id });
  } else {
    await updateTask(task.id, { status_id: done.id });
  }
}

// ---------------------------------------------------------------------------
// Comments & attachments
// ---------------------------------------------------------------------------

export async function createComment(taskId: string, body: string, authorId: string): Promise<void> {
  const id = newId();
  const ts = new Date().toISOString();
  const rec = { id, task_id: taskId, author_id: authorId, body: body.trim(), created_at: ts, updated_at: ts, version: 1, deleted_at: null };
  await queueCreate('comment', id, { task_id: taskId, body: body.trim() }, rec);
}

export async function updateComment(id: string, body: string): Promise<void> {
  await queueUpdate('comment', id, { body: body.trim() });
}

export async function deleteComment(id: string): Promise<void> {
  await queueDelete('comment', id);
}

export async function uploadAttachment(taskId: string, file: File, memberId: string): Promise<{ ok: boolean; error?: string }> {
  const id = newId();
  const ts = new Date().toISOString();
  const rec = {
    id,
    task_id: taskId,
    comment_id: null,
    filename: file.name || 'photo',
    mime: file.type || 'application/octet-stream',
    size: file.size,
    sha256: '',
    author_id: memberId,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  try {
    const token = (() => {
      try {
        return localStorage.getItem('oppidum_device_token');
      } catch {
        return null;
      }
    })();
    if (!token) return { ok: false, error: 'Not signed in on this device.' };
    const res = await fetch('/api/attachments', {
      method: 'POST',
      headers: {
        'x-device-token': token,
        'x-task-id': taskId,
        'x-filename': encodeURIComponent(rec.filename),
        'x-mime': rec.mime,
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Upload failed.' };
    if (data?.attachment) await db.attachments.put({ ...data.attachment, _pending: 0 });
    return { ok: true };
  } catch {
    return { ok: false, error: 'Upload failed — check your connection and try again.' };
  }
}

// ---------------------------------------------------------------------------
// Shared categories & labels (members can add; admins review/rename/merge)
// ---------------------------------------------------------------------------

export async function createCategory(input: { name: string; color?: string; icon?: string }, actor: MemberRecord): Promise<CategoryRecord> {
  const id = newId();
  const ts = new Date().toISOString();
  const existing = await db.categories.toArray();
  const sort = Math.max(0, ...existing.map((c) => c.sort || 0)) + 1;
  const rec: CategoryRecord = {
    id,
    name: input.name.trim(),
    color: input.color || '#5A6684',
    icon: input.icon || '📁',
    sort,
    created_by: actor.id,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  await queueCreate('category', id, { name: rec.name, color: rec.color, icon: rec.icon, sort }, rec as any);
  return rec;
}

export async function createLabel(input: { name: string; color?: string }, actor: MemberRecord): Promise<LabelRecord> {
  const id = newId();
  const ts = new Date().toISOString();
  const rec: LabelRecord = {
    id,
    name: input.name.trim(),
    color: input.color || '#5A6684',
    created_by: actor.id,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  await queueCreate('label', id, { name: rec.name, color: rec.color }, rec as any);
  return rec;
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

export async function createList(input: { name: string; color?: string; icon?: string }, actor: MemberRecord): Promise<ListRecord> {
  const id = newId();
  const ts = new Date().toISOString();
  const existing = await db.lists.toArray();
  const sort = Math.max(0, ...existing.map((l) => l.sort || 0)) + 1;
  const rec: ListRecord = {
    id,
    name: input.name.trim(),
    color: input.color || '#0E8F8B',
    icon: input.icon || '📝',
    sort,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  await queueCreate('list', id, { name: rec.name, color: rec.color, icon: rec.icon, sort }, { ...rec, created_by: actor.id } as any);
  return rec;
}

export async function updateList(id: string, patch: Partial<ListRecord>): Promise<void> {
  const clean = { ...patch };
  delete clean.id;
  delete clean.version;
  await queueUpdate('list', id, clean);
}

export async function deleteList(id: string): Promise<void> {
  await queueDelete('list', id);
}

export async function createListItem(listId: string, text: string, extra: Partial<ListItemRecord> = {}): Promise<void> {
  const id = newId();
  const ts = new Date().toISOString();
  const items = await db.list_items.where('list_id').equals(listId).toArray();
  const sort = Math.max(0, ...items.map((i) => i.sort || 0)) + 1;
  const rec: ListItemRecord = {
    id,
    list_id: listId,
    category_id: extra.category_id ?? null,
    text: text.trim(),
    note: extra.note || '',
    qty: extra.qty || '',
    checked: false,
    checked_at: null,
    checked_by: null,
    sort,
    promoted_task_id: null,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  await queueCreate('list_item', id, { list_id: listId, category_id: rec.category_id, text: rec.text, note: rec.note, qty: rec.qty, sort }, rec as any);
}

export async function updateListItem(id: string, patch: Partial<ListItemRecord>): Promise<void> {
  const clean = { ...patch };
  delete clean.id;
  delete clean.version;
  if (clean.checked !== undefined) {
    const existing = await db.list_items.get(id);
    clean.checked_at = clean.checked ? existing?.checked_at || new Date().toISOString() : null;
  }
  await queueUpdate('list_item', id, clean);
}

export async function deleteListItem(id: string): Promise<void> {
  await queueDelete('list_item', id);
}

export async function promoteListItem(item: ListItemRecord, listName: string, actor: MemberRecord): Promise<TaskRecord> {
  const task = await createTask(
    { title: item.text, notes: item.note ? `${item.note}\nPromoted from “${listName}”.` : `Promoted from “${listName}”.`, category_id: item.category_id ?? null },
    actor,
  );
  await queueDelete('list_item', item.id);
  return task;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export async function pickDefaultCalendar(): Promise<string | null> {
  let preferred: string | null = null;
  try {
    preferred = localStorage.getItem('oppidum_default_calendar');
  } catch {
    /* ignore */
  }
  const meta = await db.meta.get('default_calendar_id');
  const defaultId = typeof meta?.value === 'string' ? meta.value : null;
  const cals = (await db.calendars.toArray()).filter((c) => !c.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0));
  const native = cals.find((c) => c.kind === 'native');
  return (
    cals.find((c) => c.id === defaultId)?.id ||
    cals.find((c) => c.id === preferred)?.id ||
    native?.id ||
    cals[0]?.id ||
    null
  );
}

export async function createEvent(input: EventInput, actor: MemberRecord, opts: { tz: string }): Promise<EventRecord> {
  const id = newId();
  const ts = new Date().toISOString();
  const calendarId = input.calendar_id || (await pickDefaultCalendar());
  if (!calendarId) throw new Error('No calendar is available yet.');
  const rec: EventRecord = {
    id,
    calendar_id: calendarId,
    uid: `oppidum-${id}@oppidum`,
    href: null,
    etag: null,
    title: input.title.trim(),
    description: input.description || '',
    location: input.location || '',
    start_at: input.start_at,
    end_at: input.end_at,
    all_day: !!input.all_day,
    timezone: input.timezone ?? opts.tz,
    rrule: input.rrule ?? null,
    exdates: input.exdates || [],
    recurrence_id: null,
    master_id: null,
    owner_id: input.owner_id === undefined ? actor.id : input.owner_id,
    visibility: input.visibility || 'all',
    visible_member_ids: input.visible_member_ids || [],
    tags: input.tags || [],
    origin: 'oppidum',
    task_id: null,
    reminder_minutes: input.reminder_minutes ?? null,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  const payload = cleanPayload(rec as any);
  await queueCreate('event', id, payload, rec as any);
  return rec;
}

export async function updateEvent(id: string, patch: Partial<EventRecord>): Promise<void> {
  const clean: Record<string, any> = { ...patch };
  delete clean.id;
  delete clean.version;
  delete clean.calendar_id;
  delete clean.origin;
  await queueUpdate('event', id, clean);
}

export async function deleteEvent(id: string): Promise<void> {
  await queueDelete('event', id);
}

export async function saveRsvp(eventId: string, response: 'yes' | 'maybe' | 'no', message: string, actor: MemberRecord): Promise<void> {
  const existing = (await db.rsvps.toArray()).find((r) => r.event_id === eventId && r.member_id === actor.id && !r.deleted_at);
  if (existing) {
    await queueUpdate('rsvp', existing.id, { event_id: eventId, response, message });
    return;
  }
  const id = newId();
  const ts = new Date().toISOString();
  const rec: RsvpRecord = {
    id,
    event_id: eventId,
    member_id: actor.id,
    guest_name: null,
    response,
    message,
    share_link_id: null,
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  await queueCreate('rsvp', id, { event_id: eventId, response, message }, rec as any);
}

export async function deleteRsvp(id: string): Promise<void> {
  await queueDelete('rsvp', id);
}
