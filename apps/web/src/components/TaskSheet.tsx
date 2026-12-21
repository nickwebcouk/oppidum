import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Archive, Check, MessageSquare, Paperclip, Plus, Send, Trash2, Upload } from 'lucide-react';
import type { CalendarRecord, CategoryRecord, LabelRecord, MemberRecord, Priority, StatusRecord, TaskRecord } from '@oppidum/shared';
import { db } from '../app/db';
import { useApp } from '../app/context';
import { Sheet } from './Sheet';
import { AttachmentView } from './AttachmentView';
import { MemberAvatar } from './Avatar';
import { VisibilityPicker } from './VisibilityPicker';
import { QuickAddForm } from './QuickAddForm';
import {
  createComment,
  createTask,
  deleteComment,
  deleteTask,
  toggleTaskDone,
  updateTask,
  uploadAttachment,
} from '../app/actions';
import {
  buildRRule,
  dateLabel,
  dateStrToDate,
  dateTimeInTz,
  describeRRule,
  formatTaskDue,
  fromDatetimeLocalInput,
  localDateStr,
  pad2,
  parseRRule,
  relativeToNowText,
  toDatetimeLocalInput,
  todayStr,
} from '../app/time';
import { toast } from '../app/toast';

interface Draft {
  title: string;
  notes: string;
  status_id: string;
  category_id: string | null;
  priority: Priority;
  assignees: string[];
  labels: string[];
  owner_id: string | null;
  visibility: 'all' | 'selected';
  visible_member_ids: string[];
  due_at: string | null;
  all_day: boolean;
  start_at: string | null;
  recurrence_rule: string | null;
  export_calendar_id: string | null;
}

const FIELD_KEYS: (keyof Draft)[] = [
  'title',
  'notes',
  'status_id',
  'category_id',
  'priority',
  'assignees',
  'labels',
  'owner_id',
  'visibility',
  'visible_member_ids',
  'due_at',
  'all_day',
  'start_at',
  'recurrence_rule',
  'export_calendar_id',
];

function draftFromTask(task: TaskRecord): Draft {
  return {
    title: task.title,
    notes: task.notes || '',
    status_id: task.status_id,
    category_id: task.category_id ?? null,
    priority: task.priority || 'none',
    assignees: task.assignees || [],
    labels: task.labels || [],
    owner_id: task.owner_id ?? null,
    visibility: task.visibility || 'all',
    visible_member_ids: task.visible_member_ids || [],
    due_at: task.due_at ?? null,
    all_day: !!task.all_day,
    start_at: task.start_at ?? null,
    recurrence_rule: task.recurrence_rule ?? null,
    export_calendar_id: task.export_calendar_id ?? null,
  };
}

function weekdayCode(draft: Draft, tz: string): string {
  const [y, m, d] = (draft.due_at ? (draft.all_day ? draft.due_at.slice(0, 10) : localDateStr(draft.due_at, tz)) : todayStr(tz)).split('-').map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!, 12)).getUTCDay();
  return ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][day] || 'MO';
}

export function TaskSheet({
  taskId,
  creating,
  onClose,
  onOpenTask,
  defaults,
}: {
  taskId: string | null;
  creating?: boolean;
  onClose: () => void;
  onOpenTask: (id: string) => void;
  defaults?: Record<string, any>;
}) {
  const { me, member, members, tz, bootstrap } = useApp();
  const demo = !!bootstrap?.demo?.enabled;
  const task = useLiveQuery(async () => (taskId ? db.tasks.get(taskId) : undefined), [taskId]) ?? null;
  const statusesRaw = (useLiveQuery(() => db.statuses.toArray(), []) ?? []) as StatusRecord[];
  const labelsRaw = (useLiveQuery(() => db.labels.toArray(), []) ?? []) as LabelRecord[];
  const categoriesRaw = (useLiveQuery(() => db.categories.toArray(), []) ?? []) as CategoryRecord[];
  const calendarsRaw = (useLiveQuery(() => db.calendars.toArray(), []) ?? []) as CalendarRecord[];
  const statuses = useMemo(() => statusesRaw.filter((s) => !s.deleted_at).sort((a, b) => a.sort - b.sort), [statusesRaw]);
  const labels = useMemo(() => labelsRaw.filter((l) => !l.deleted_at).sort((a, b) => a.name.localeCompare(b.name)), [labelsRaw]);
  const categories = useMemo(
    () => categoriesRaw.filter((c) => !c.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.name.localeCompare(b.name)),
    [categoriesRaw],
  );
  const calendars = useMemo(() => calendarsRaw.filter((c) => !c.deleted_at), [calendarsRaw]);
  const linkedCalendars = calendars.filter((c) => c.kind !== 'native').sort((a, b) => (a.sort || 0) - (b.sort || 0));

  const comments = useLiveQuery(async () => {
    if (!taskId) return [];
    const rows = await db.comments.where('task_id').equals(taskId).toArray();
    return rows.filter((c) => !c.deleted_at).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [taskId]) ?? [];
  const attachments = useLiveQuery(async () => {
    if (!taskId) return [];
    const rows = await db.attachments.where('task_id').equals(taskId).toArray();
    return rows.filter((a) => !a.deleted_at).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [taskId]) ?? [];
  const subtasks = useLiveQuery(async () => {
    if (!taskId) return [];
    const rows = await db.tasks.toArray();
    return rows.filter((t) => t.parent_id === taskId && !t.deleted_at).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  }, [taskId]) ?? [];

  const [draft, setDraft] = useState<Draft | null>(null);
  const initializedFor = useRef<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [subtaskText, setSubtaskText] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [addingLabel, setAddingLabel] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (creating && !taskId) {
      if (initializedFor.current === 'new') return;
      initializedFor.current = 'new';
      const open = statuses.find((s) => s.category === 'open') || statuses[0];
      setDraft({
        title: '',
        notes: '',
        status_id: open?.id || '',
        category_id: null,
        priority: 'none',
        assignees: member ? [member.id] : [],
        labels: [],
        owner_id: member?.id ?? null,
        visibility: 'all',
        visible_member_ids: [],
        due_at: null,
        all_day: false,
        start_at: null,
        recurrence_rule: null,
        export_calendar_id: null,
        ...(defaults || {}),
      });
      setConfirmDelete(false);
      setCommentText('');
      setSubtaskText('');
      return;
    }
    if (!creating && task && initializedFor.current !== task.id) {
      initializedFor.current = task.id;
      setDraft(draftFromTask(task));
      setConfirmDelete(false);
      setCommentText('');
      setSubtaskText('');
    }
  }, [creating, taskId, task, statuses, member]);

  // Reflect server-driven clearing of export_calendar_id (e.g. external event removed or needs date).
  useEffect(() => {
    if (!task || creating) return;
    setDraft((d) => (d && d.export_calendar_id && !task.export_calendar_id && !task._pending ? { ...d, export_calendar_id: null } : d));
  }, [task?.export_calendar_id, task?._pending, creating]);

  const open = !!(creating && !taskId) || (!!taskId && !!task) || (!!taskId && !task);
  if (!open) return null;
  if (!draft) {
    return (
      <Sheet open onClose={onClose} title="Task">
        <div className="empty">
          <strong>{taskId && !task ? 'Loading task…' : 'Preparing…'}</strong>
        </div>
      </Sheet>
    );
  }

  const admin = !!member && member.role === 'admin';
  const commit = (patch: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    if (!creating && taskId) void updateTask(taskId, patch as Partial<TaskRecord>);
  };

  const saveAndClose = async () => {
    if (creating) {
      if (!draft.title.trim()) {
        toast('Give the task a title first.', 'error');
        return;
      }
      if (draft.export_calendar_id && !draft.due_at) {
        toast('Add a due date before showing this task in an external calendar.', 'error');
        return;
      }
      if (!member) return;
      try {
        await createTask({ ...draft, title: draft.title.trim() }, member);
      } catch (err) {
        toast((err instanceof Error && err.message) || 'Couldn’t save that task on this device.', 'error');
        return;
      }
      toast(`Task added: ${draft.title.trim()}`, 'success');
      onClose();
      return;
    }
    if (!task || !taskId) return;
    const base = draftFromTask(task);
    const title = draft.title.trim() || task.title;
    const patches: Record<string, any> = {};
    for (const key of FIELD_KEYS) {
      const nextVal = key === 'title' ? title : (draft as any)[key];
      if (JSON.stringify(nextVal ?? null) !== JSON.stringify((base as any)[key] ?? null)) patches[key] = nextVal;
    }
    if (Object.keys(patches).length > 0) await updateTask(taskId, patches as Partial<TaskRecord>);
    onClose();
  };

  const removeTask = async () => {
    if (!taskId) return;
    await deleteTask(taskId);
    toast('Task deleted', 'success');
    onClose();
  };

  const toggleAssignee = (id: string) => {
    const next = draft.assignees.includes(id) ? draft.assignees.filter((x) => x !== id) : [...draft.assignees, id];
    commit({ assignees: next });
  };

  const toggleLabel = (id: string) => {
    const next = draft.labels.includes(id) ? draft.labels.filter((x) => x !== id) : [...draft.labels, id];
    commit({ labels: next });
  };

  const rec = parseRRule(draft.recurrence_rule);
  const knownFreq = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
  const updateRec = (patch: Partial<ReturnType<typeof parseRRule>>) => {
    const next = { ...parseRRule(draft.recurrence_rule), ...patch };
    if (next.freq === 'NONE') {
      commit({ recurrence_rule: null });
      return;
    }
    const byday = next.freq === 'WEEKLY' ? next.byday.length ? next.byday : [weekdayCode(draft, tz)] : [];
    const rule = buildRRule({ freq: next.freq, interval: next.interval || 1, byday, until: next.until, count: next.count });
    commit({ recurrence_rule: rule });
  };

  const typeDue = (value: string) => {
    if (!value) return commit({ due_at: null });
    if (draft.all_day) commit({ due_at: `${value}T00:00:00.000Z` });
    else commit({ due_at: fromDatetimeLocalInput(value, tz) });
  };

  const toggleAllDay = (checked: boolean) => {
    let due = draft.due_at;
    if (due) {
      const d = draft.all_day ? due.slice(0, 10) : localDateStr(due, tz);
      due = checked ? `${d}T00:00:00.000Z` : dateTimeInTz(d, '09:00', tz);
    }
    commit({ all_day: checked, due_at: due, start_at: checked ? null : draft.start_at });
  };

  const exportDisabled = !draft.due_at || linkedCalendars.length === 0;
  const selectedCalendarValue = draft.export_calendar_id && linkedCalendars.some((c) => c.id === draft.export_calendar_id) ? draft.export_calendar_id : '';

  const submitComment = async () => {
    if (!taskId || !member || !commentText.trim() || commentBusy) return;
    setCommentBusy(true);
    try {
      await createComment(taskId, commentText, member.id);
      setCommentText('');
    } finally {
      setCommentBusy(false);
    }
  };

  const submitSubtask = async () => {
    if (!member || !subtaskText.trim() || !taskId) return;
    try {
      await createTask({ title: subtaskText.trim(), parent_id: taskId, assignees: [] }, member);
      setSubtaskText('');
    } catch (err) {
      toast((err instanceof Error && err.message) || 'Couldn’t save that subtask on this device.', 'error');
    }
  };

  const pickFile = async (file: File | null) => {
    if (!file || !taskId || !member) return;
    if (file.size > 20 * 1024 * 1024) {
      toast('That file is over 20 MB.', 'error');
      return;
    }
    setUploading(true);
    const res = await uploadAttachment(taskId, file, member.id);
    setUploading(false);
    if (res.ok) toast('Photo added', 'success');
    else toast(res.error || 'Upload failed.', 'error');
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={creating ? 'New task' : 'Task'}
      footer={
        creating ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <div className="toolbar-spacer" />
            <button type="button" className="btn btn-primary" onClick={() => void saveAndClose()}>
              <Plus size={16} /> Add task
            </button>
          </>
        ) : (
          <>
            {confirmDelete ? (
              <>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeTask()}>
                  <Trash2 size={15} /> Really delete?
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={15} /> Delete
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void updateTask(taskId!, { archived: !task?.archived }).then(() => toast(task?.archived ? 'Task restored' : 'Task archived', 'success'))}
                >
                  <Archive size={15} /> {task?.archived ? 'Unarchive' : 'Archive'}
                </button>
              </>
            )}
            <div className="toolbar-spacer" />
            <button type="button" className="btn btn-primary" onClick={() => void saveAndClose()}>
              Save &amp; close
            </button>
          </>
        )
      }
    >
      <input
        className="title-input"
        value={draft.title}
        placeholder="What needs doing?"
        aria-label="Task title"
        maxLength={500}
        onChange={(e) => setDraft((d) => (d ? { ...d, title: e.target.value } : d))}
        onBlur={() => {
          const trimmed = draft.title.trim();
          if (!trimmed) {
            if (creating) return;
            setDraft((d) => (d ? { ...d, title: task?.title || '' } : d));
            toast('A task needs a title.', 'error');
            return;
          }
          if (creating) {
            if (trimmed !== draft.title) setDraft((d) => (d ? { ...d, title: trimmed } : d));
            return;
          }
          if (trimmed !== task?.title) {
            setDraft((d) => (d ? { ...d, title: trimmed } : d));
            if (taskId) void updateTask(taskId, { title: trimmed });
          }
        }}
      />

      <textarea
        className="input"
        placeholder="Notes, links, anything useful…"
        aria-label="Notes"
        value={draft.notes}
        onChange={(e) => setDraft((d) => (d ? { ...d, notes: e.target.value } : d))}
        onBlur={() => {
          if (!creating && taskId && draft.notes !== task?.notes) void updateTask(taskId, { notes: draft.notes });
        }}
      />

      <div className="two-col">
        <div className="field">
          <label htmlFor="task-status">Status</label>
          <select id="task-status" className="input" value={draft.status_id} onChange={(e) => commit({ status_id: e.target.value })}>
            {statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="task-priority">Priority</label>
          <select id="task-priority" className="input" value={draft.priority} onChange={(e) => commit({ priority: e.target.value as Priority })}>
            <option value="none">None</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </select>
        </div>
      </div>

      <div className="field">
        <label htmlFor="task-category">Category / work stream</label>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ flex: '1 1 180px' }}>
            <select
              id="task-category"
              className="input"
              value={draft.category_id && categories.some((c) => c.id === draft.category_id) ? draft.category_id : ''}
              onChange={(e) => commit({ category_id: e.target.value || null })}
            >
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon || '📁'} {c.name}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAddingCategory((v) => !v)}>
            {addingCategory ? 'Cancel' : '+ New category'}
          </button>
        </div>
        {addingCategory ? (
          <QuickAddForm
            kind="category"
            onCancel={() => setAddingCategory(false)}
            onCreated={(cat) => {
              setAddingCategory(false);
              commit({ category_id: cat.id });
            }}
          />
        ) : null}
      </div>

      <div className="field">
        <span className="label">Assigned to</span>
        <div className="chips" role="group" aria-label="Assignees">
          {members
            .filter((m) => m.active)
            .map((m) => (
              <button
                key={m.id}
                type="button"
                className={`chip ${draft.assignees.includes(m.id) ? 'active' : ''}`}
                aria-pressed={draft.assignees.includes(m.id)}
                onClick={() => toggleAssignee(m.id)}
              >
                <span>{m.emoji}</span> {m.name}
                {m.kind === 'child' ? ' · child' : ''}
              </button>
            ))}
        </div>
        <p className="help">Pick as many people or child profiles as you like.</p>
      </div>

      <div className="panel-soft stack-sm">
        <span className="label">Due</span>
        <div className="row" style={{ alignItems: 'center' }}>
          <div className="field" style={{ flex: '2 1 180px' }}>
            <label htmlFor="task-due" className="sr-only">
              Due {draft.all_day ? 'date' : 'date and time'}
            </label>
            <input
              id="task-due"
              className="input"
              type={draft.all_day ? 'date' : 'datetime-local'}
              value={draft.all_day ? (draft.due_at ? draft.due_at.slice(0, 10) : '') : toDatetimeLocalInput(draft.due_at, tz)}
              onChange={(e) => typeDue(e.target.value)}
            />
          </div>
          <label className="check-row">
            <input type="checkbox" checked={draft.all_day} onChange={(e) => toggleAllDay(e.target.checked)} /> All day
          </label>
        </div>
        {!draft.all_day ? (
          <div className="field">
            <label htmlFor="task-start">Starts (optional)</label>
            <input
              id="task-start"
              className="input"
              type="datetime-local"
              value={toDatetimeLocalInput(draft.start_at, tz)}
              onChange={(e) => commit({ start_at: fromDatetimeLocalInput(e.target.value, tz) })}
            />
          </div>
        ) : null}
        {draft.due_at ? (
          <p className="help">
            Due {formatTaskDue(draft.due_at, draft.all_day, tz)}
            {draft.recurrence_rule ? ` · ${describeRRule(draft.recurrence_rule)}` : ''}
          </p>
        ) : null}
      </div>

      <div className="field">
        <div className="row-center" style={{ justifyContent: 'space-between' }}>
          <span className="label">Labels</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAddingLabel((v) => !v)}>
            {addingLabel ? 'Cancel' : '+ New label'}
          </button>
        </div>
        {labels.length > 0 ? (
          <div className="chips" role="group" aria-label="Labels">
            {labels.map((l) => (
              <button
                key={l.id}
                type="button"
                className={`chip ${draft.labels.includes(l.id) ? 'active' : ''}`}
                aria-pressed={draft.labels.includes(l.id)}
                onClick={() => toggleLabel(l.id)}
              >
                <span className="chip-dot" style={{ background: l.color }} /> {l.name}
              </button>
            ))}
          </div>
        ) : !addingLabel ? (
          <p className="help">No labels yet. Add one here or an admin can manage them in the admin console.</p>
        ) : null}
        {addingLabel ? (
          <QuickAddForm
            kind="label"
            onCancel={() => setAddingLabel(false)}
            onCreated={(label) => {
              setAddingLabel(false);
              commit({ labels: Array.from(new Set([...draft.labels, label.id])) });
            }}
          />
        ) : null}
      </div>

      <div className="field">
        <span className="label">Repeat</span>
        <div className="row">
          <div className="field">
            <label htmlFor="task-repeat" className="sr-only">
              Repeat frequency
            </label>
            <select id="task-repeat" className="input" value={knownFreq.includes(rec.freq) ? rec.freq : rec.freq} onChange={(e) => updateRec({ freq: e.target.value })}>
              <option value="NONE">Does not repeat</option>
              <option value="DAILY">Daily</option>
              <option value="WEEKLY">Weekly</option>
              <option value="MONTHLY">Monthly</option>
              <option value="YEARLY">Yearly</option>
            </select>
          </div>
          {rec.freq !== 'NONE' ? (
            <div className="field" style={{ maxWidth: 110 }}>
              <label htmlFor="task-repeat-interval" className="sr-only">
                Every N
              </label>
              <input
                id="task-repeat-interval"
                className="input"
                type="number"
                min={1}
                max={99}
                value={rec.interval}
                onChange={(e) => updateRec({ interval: Math.max(1, Number(e.target.value) || 1) })}
                aria-label="Repeat interval"
              />
            </div>
          ) : null}
        </div>
        {rec.freq === 'WEEKLY' ? (
          <div className="chips" role="group" aria-label="Repeat on days">
            {(
              [
                ['MO', 'Mon'],
                ['TU', 'Tue'],
                ['WE', 'Wed'],
                ['TH', 'Thu'],
                ['FR', 'Fri'],
                ['SA', 'Sat'],
                ['SU', 'Sun'],
              ] as const
            ).map(([code, name]) => {
              const active = rec.byday.length ? rec.byday.includes(code) : weekdayCode(draft, tz) === code;
              return (
                <button
                  key={code}
                  type="button"
                  className={`chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    const base = rec.byday.length ? rec.byday : [weekdayCode(draft, tz)];
                    const next = base.includes(code) ? base.filter((x) => x !== code) : [...base, code];
                    if (next.length === 0) return;
                    updateRec({ byday: next });
                  }}
                >
                  {name}
                </button>
              );
            })}
          </div>
        ) : null}
        {rec.freq !== 'NONE' ? (
          <div className="field" style={{ maxWidth: 200 }}>
            <label htmlFor="task-repeat-until">Ends (optional)</label>
            <input id="task-repeat-until" className="input" type="date" value={rec.until || ''} onChange={(e) => updateRec({ until: e.target.value || null })} />
          </div>
        ) : null}
        <p className="help">{describeRRule(draft.recurrence_rule)}. Completing a repeating task creates the next one.</p>
      </div>

      <hr className="divider" />
      <VisibilityPicker
        members={members}
        ownerId={draft.owner_id}
        onOwnerChange={(id) => commit({ owner_id: id })}
        visibility={draft.visibility}
        onVisibilityChange={(v) => commit({ visibility: v })}
        visibleMemberIds={draft.visible_member_ids}
        onVisibleIdsChange={(ids) => commit({ visible_member_ids: ids })}
        hint="The owner and admins always see a task. Chosen people can see and edit it."
      />

      <hr className="divider" />
      <div className="field">
        <span className="label">External calendar</span>
        <label className="check-row">
          <input
            type="checkbox"
            checked={!!selectedCalendarValue}
            disabled={exportDisabled}
            onChange={(e) => {
              if (e.target.checked) commit({ export_calendar_id: selectedCalendarValue || linkedCalendars[0].id });
              else commit({ export_calendar_id: null });
            }}
          />
          Show in external calendar
        </label>
        {selectedCalendarValue ? (
          <select className="input" value={selectedCalendarValue} onChange={(e) => commit({ export_calendar_id: e.target.value || null })} aria-label="External calendar">
            {linkedCalendars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        ) : null}
        <p className="help">
          {linkedCalendars.length === 0
            ? 'No linked external calendars yet. An admin can connect one in Admin → Calendars.'
            : !draft.due_at
              ? 'Add a due date first, then tick this to export the task as a linked event.'
              : 'Exports a linked event carrying the same owner and visibility. Changes to title, notes, dates and visibility flow both ways. Unticking or deleting the task removes the Oppidum-created event.'}
        </p>
      </div>

      {!creating && taskId ? (
        <>
          <hr className="divider" />
          <div className="field">
            <span className="label">Subtasks</span>
            {subtasks.length === 0 ? (
              <p className="help">No subtasks yet.</p>
            ) : (
              <div className="stack-sm">
                {subtasks.map((s) => {
                  const done = statuses.find((st) => st.id === s.status_id)?.category === 'done';
                  return (
                    <div key={s.id} className={`subtask-row ${done ? 'done' : ''}`}>
                      <button
                        type="button"
                        className="task-check"
                        style={{ width: 22, height: 22, borderRadius: 7, marginTop: 0 }}
                        aria-label={done ? `Mark ${s.title} not done` : `Mark ${s.title} done`}
                        onClick={() => void toggleTaskDone(s as any, statuses)}
                      >
                        <Check size={13} />
                      </button>
                      <button type="button" className="subtask-title" style={{ background: 'none', border: 'none', textAlign: 'left', padding: 0 }} onClick={() => onOpenTask(s.id)}>
                        {s.title}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <form
              className="add-item-row"
              onSubmit={(e) => {
                e.preventDefault();
                void submitSubtask();
              }}
            >
              <input className="input input-sm" placeholder="Add a subtask…" value={subtaskText} onChange={(e) => setSubtaskText(e.target.value)} aria-label="New subtask" />
              <button type="submit" className="btn btn-ghost btn-sm" disabled={!subtaskText.trim()}>
                <Plus size={15} /> Add
              </button>
            </form>
          </div>

          <hr className="divider" />
          <div className="field">
            <span className="label">
              <Paperclip size={13} /> Attachments
            </span>
            {attachments.length > 0 ? (
              <div className="attachment-grid">
                {attachments.map((a) => (
                  <AttachmentView key={a.id} attachment={a} />
                ))}
              </div>
            ) : (
              <p className="help">No photos or files yet.</p>
            )}
            {demo ? (
              <p className="demo-disabled-note" role="note">File uploads are disabled in the demo.</p>
            ) : (
              <>
                <label className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start', cursor: uploading ? 'wait' : 'pointer' }}>
                  <Upload size={15} /> {uploading ? 'Uploading…' : 'Add photo or file'}
                  <input ref={fileRef} type="file" hidden disabled={uploading} onChange={(e) => void pickFile(e.target.files?.[0] || null)} />
                </label>
                <p className="help">Uploads need a connection; 20 MB max.</p>
              </>
            )}
          </div>

          <hr className="divider" />
          <div className="field">
            <span className="label">
              <MessageSquare size={13} /> Comments {comments.length > 0 ? `(${comments.length})` : ''}
            </span>
            {comments.length === 0 ? (
              <p className="help">No comments yet.</p>
            ) : (
              <div>
                {comments.map((c) => {
                  const author = members.find((m) => m.id === c.author_id);
                  return (
                    <div key={c.id} className="comment">
                      <MemberAvatar member={author} />
                      <div className="comment-body">
                        <div className="comment-meta">
                          <span>{author?.name || 'Someone'}</span>
                          <span>·</span>
                          <span>{relativeToNowText(c.created_at)}</span>
                          {c.author_id === member?.id || admin ? (
                            <button
                              type="button"
                              className="link-btn"
                              style={{ marginLeft: 'auto', fontSize: '0.7rem', color: 'var(--ink-soft)' }}
                              onClick={() => void deleteComment(c.id)}
                              aria-label="Delete comment"
                            >
                              Delete
                            </button>
                          ) : null}
                        </div>
                        <p>{c.body}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="add-item-row" style={{ alignItems: 'flex-end' }}>
              <textarea
                className="input"
                style={{ minHeight: 44, height: 44 }}
                placeholder="Add a comment…"
                aria-label="New comment"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void submitComment();
                  }
                }}
              />
              <button type="button" className="btn btn-secondary btn-sm" disabled={!commentText.trim() || commentBusy} onClick={() => void submitComment()} aria-label="Post comment">
                <Send size={15} />
              </button>
            </div>
          </div>
        </>
      ) : null}
    </Sheet>
  );
}
