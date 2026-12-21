import * as rruleNs from 'rrule';
const { rrulestr } = ((rruleNs as any).default ?? rruleNs) as typeof import('rrule');
import { SYNC_INTERVAL_MS } from './config.ts';
import { getSetting, maybeDailyBackup, qAll, qGet, qRun } from './db.ts';
import { getHouseholdTz, syncAllCalendars } from './calendarService.ts';
import { createNotification } from './notifications.ts';
import { zonedDateTimeToUtcIso } from './ics.ts';
import { nowIso } from './util.ts';

function icsStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function recurrencesInWindow(ev: any, from: Date, to: Date): Date[] {
  const start = new Date(ev.start_at);
  if (!ev.rrule) return start >= from && start <= to ? [start] : [];
  try {
    const lines = [`DTSTART:${icsStamp(start)}`, `RRULE:${ev.rrule}`];
    for (const ex of ev.exdates || []) {
      const d = new Date(ex);
      if (!Number.isNaN(d.getTime())) lines.push(`EXDATE:${icsStamp(d)}`);
    }
    const rule = rrulestr(lines.join('\n'), { dtstart: start });
    return rule.between(from, to, true);
  } catch (err) {
    console.warn('[reminders] bad RRULE for event', ev.id, ev.rrule, err instanceof Error ? err.message : '');
    return [];
  }
}

function activeAdultMembers(): any[] {
  return qAll<any>("SELECT * FROM members WHERE deleted_at IS NULL AND active = 1 AND kind = 'adult'");
}

function eventAudience(ev: any, adultsById: Map<string, any>): string[] {
  const adults = [...adultsById.values()];
  if (ev.visibility === 'all') {
    const ids = new Set(adults.map((m) => m.id));
    if (ev.owner_id && adultsById.has(ev.owner_id)) ids.add(ev.owner_id);
    return [...ids];
  }
  const ids = new Set<string>();
  if (ev.owner_id && adultsById.has(ev.owner_id)) ids.add(ev.owner_id);
  for (const id of ev.visible_member_ids || []) if (adultsById.has(id)) ids.add(id);
  return [...ids];
}

function taskAudience(task: any, adultsById: Map<string, any>): string[] {
  const ids = new Set<string>();
  for (const id of [...(task.assignees || []), task.owner_id, task.created_by]) {
    if (id && adultsById.has(id)) ids.add(id);
  }
  return [...ids];
}

function alreadySent(key: string): boolean {
  const row = qGet<any>('SELECT key FROM reminders_sent WHERE key = ?', key);
  if (row) return true;
  qRun('INSERT OR IGNORE INTO reminders_sent (key, sent_at) VALUES (?, ?)', key, nowIso());
  return false;
}

function formatLocalTime(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString();
  }
}

export function processReminders(now = new Date()): void {
  const tz = getHouseholdTz();
  const adultsById = new Map<string, any>(activeAdultMembers().map((m) => [m.id, m]));
  const defaultEventReminder = Number(getSetting<number>('default_event_reminder', 30));
  const defaultTaskReminder = Number(getSetting<number>('default_task_reminder', 60));
  const WINDOW_MS = 60 * 60 * 1000;

  // ---- Events -------------------------------------------------------------
  const events = qAll<any>("SELECT * FROM events WHERE deleted_at IS NULL AND recurrence_id IS NULL AND start_at IS NOT NULL");
  for (const ev of events) {
    const offset = ev.reminder_minutes !== null && ev.reminder_minutes !== undefined ? Number(ev.reminder_minutes) : defaultEventReminder;
    const recips = eventAudience(ev, adultsById);
    if (recips.length === 0) continue;
    const from = new Date(now.getTime() - offset * 60_000);
    const to = new Date(now.getTime() + WINDOW_MS + offset * 60_000);
    const occurrences = recurrencesInWindow(ev, from, to);
    for (const occ of occurrences) {
      const remindAt = occ.getTime() - offset * 60_000;
      if (now.getTime() < remindAt || now.getTime() > remindAt + WINDOW_MS) continue;
      for (const memberId of recips) {
        const key = `event:${ev.id}:${occ.toISOString()}:${memberId}:${offset}`;
        if (alreadySent(key)) continue;
        const when = ev.all_day
          ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(occ)
          : formatLocalTime(occ.toISOString(), tz);
        createNotification(memberId, {
          kind: 'event_reminder',
          title: `Coming up: ${ev.title}`,
          body: `${when}${ev.location ? ` · ${ev.location}` : ''}`,
          url: `/calendar?event=${ev.id}`,
        });
      }
    }
  }

  // ---- Tasks --------------------------------------------------------------
  const tasks = qAll<any>(
    `SELECT t.*, s.category AS status_category FROM tasks t
     LEFT JOIN statuses s ON s.id = t.status_id
     WHERE t.deleted_at IS NULL AND t.archived = 0 AND t.completed_at IS NULL AND t.due_at IS NOT NULL
       AND COALESCE(s.category, 'open') != 'done'`,
  );
  for (const task of tasks) {
    const due = new Date(task.due_at);
    if (Number.isNaN(due.getTime())) continue;
    let remindAt: number;
    if (task.all_day) {
      const dateStr = due.toISOString().slice(0, 10);
      remindAt = new Date(zonedDateTimeToUtcIso(dateStr, '08:00', tz)).getTime();
    } else {
      const offset = task.reminder_minutes !== null && task.reminder_minutes !== undefined ? Number(task.reminder_minutes) : defaultTaskReminder;
      remindAt = due.getTime() - offset * 60_000;
    }
    if (now.getTime() < remindAt || now.getTime() > remindAt + WINDOW_MS) continue;
    const recips = taskAudience(task, adultsById);
    for (const memberId of recips) {
      const key = `task:${task.id}:${task.due_at}:${memberId}`;
      if (alreadySent(key)) continue;
      createNotification(memberId, {
        kind: 'task_due',
        title: task.all_day ? `Due today: ${task.title}` : `Task due: ${task.title}`,
        body: task.all_day ? 'Tap to open the task.' : formatLocalTime(task.due_at, tz),
        url: `/tasks?task=${task.id}`,
      });
    }
  }
}

export function startScheduler(): void {
  let stopped = false;
  const timers: NodeJS.Timeout[] = [];
  const safe = (label: string, fn: () => void | Promise<void>) => {
    void Promise.resolve()
      .then(fn)
      .catch((err) => console.warn(`[scheduler] ${label} failed:`, err instanceof Error ? err.message : err));
  };

  // Calendar sync: shortly after boot, then every SYNC_INTERVAL_MS.
  timers.push(setTimeout(() => safe('calendar sync', syncAllCalendars), 2_000));
  timers.push(setInterval(() => safe('calendar sync', syncAllCalendars), Math.max(15_000, SYNC_INTERVAL_MS)));

  // Reminders: every 30s.
  timers.push(setInterval(() => safe('reminders', () => processReminders()), 30_000));

  // Daily backups: check every 5 minutes.
  timers.push(setInterval(() => safe('backup', () => maybeDailyBackup()), 5 * 60_000));
  timers.push(setTimeout(() => safe('backup', () => maybeDailyBackup()), 10_000));

  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const t of timers) clearTimeout(t as any);
    for (const t of timers) clearInterval(t as any);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
