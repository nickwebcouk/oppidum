import * as rruleNs from 'rrule';
const rruleLib = ((rruleNs as any).default ?? rruleNs) as typeof import('rrule');

// ---------------------------------------------------------------------------
// Time zone helpers (duplicated lightly from the server's ics.ts)
// ---------------------------------------------------------------------------

function tzParts(date: Date, tz: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || 0);
  const h = get('hour');
  return { year: get('year'), month: get('month'), day: get('day'), hour: h === 24 ? 0 : h, minute: get('minute'), second: get('second') };
}

export function wallTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, second: number, tz: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsetAt = (ms: number): number => {
    const p = tzParts(new Date(ms), tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  let utc = guess - offsetAt(guess);
  utc = guess - offsetAt(utc);
  return new Date(utc);
}

export function localDateStr(iso: string, tz: string): string {
  const p = tzParts(new Date(iso), tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function localTimeStr(iso: string, tz: string): string {
  const p = tzParts(new Date(iso), tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function dateTimeInTz(dateStr: string, timeStr: string, tz: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh = 0, mm = 0] = timeStr.split(':').map(Number);
  return wallTimeToUtc(y!, m!, d!, hh, mm, 0, tz).toISOString();
}

export function toDatetimeLocalInput(iso: string | null | undefined, tz: string): string {
  if (!iso) return '';
  return `${localDateStr(iso, tz)}T${localTimeStr(iso, tz)}`;
}

export function fromDatetimeLocalInput(value: string, tz: string): string | null {
  if (!value) return null;
  const [d, t] = value.split('T');
  if (!d) return null;
  return dateTimeInTz(d, (t || '00:00').slice(0, 5), tz);
}

export function dateStrFromIso(iso: string, tz: string, allDay = false): string {
  return allDay ? iso.slice(0, 10) : localDateStr(iso, tz);
}

// ---------------------------------------------------------------------------
// Plain date helpers (date strings are YYYY-MM-DD, treated as UTC noon)
// ---------------------------------------------------------------------------

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function todayStr(tz: string): string {
  return localDateStr(new Date().toISOString(), tz);
}

export function dateStrToDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y!, (m || 1) - 1, d || 1, 12, 0, 0));
}

export function dateToStr(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function addDaysStr(dateStr: string, days: number): string {
  const d = dateStrToDate(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return dateToStr(d);
}

export function addMonthsStr(dateStr: string, months: number): string {
  const d = dateStrToDate(dateStr);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const lastDay = new Date(Date.UTC(y, m + 1, 0, 12)).getUTCDate();
  const [origY, origM, origD] = dateStr.split('-').map(Number);
  const day = origM === m + 1 && origY === y ? Math.min(origD!, lastDay) : Math.min(1, lastDay);
  return `${y}-${pad2(m + 1)}-${pad2(day)}`;
}

export function monthDays(dateStr: string): string[] {
  const [y, m] = dateStr.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1, 1, 12));
  const firstWeekday = (first.getUTCDay() + 6) % 7; // Monday = 0
  const start = new Date(first.getTime() - firstWeekday * 86_400_000);
  const out: string[] = [];
  for (let i = 0; i < 42; i++) out.push(dateToStr(new Date(start.getTime() + i * 86_400_000)));
  return out;
}

export function weekDays(dateStr: string): string[] {
  const d = dateStrToDate(dateStr);
  const weekday = (d.getUTCDay() + 6) % 7;
  const start = addDaysStr(dateStr, -weekday);
  return Array.from({ length: 7 }, (_, i) => addDaysStr(start, i));
}

export function weekdayShort(dateStr: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(dateStrToDate(dateStr));
}

export function weekdayNarrow(dateStr: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'narrow', timeZone: 'UTC' }).format(dateStrToDate(dateStr));
}

export function dayNumber(dateStr: string): number {
  return Number(dateStr.slice(8, 10));
}

export function monthLabel(dateStr: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dateStrToDate(dateStr));
}

export function dateLabel(
  dateStr: string,
  opts: { weekday?: boolean | 'short' | 'long'; month?: 'short' | 'long' | false; day?: boolean | 'numeric' | '2-digit'; year?: boolean } = {},
): string {
  const { weekday = true, month = 'short', day = true, year = false } = opts;
  const parts: Intl.DateTimeFormatOptions = { timeZone: 'UTC' };
  if (weekday) parts.weekday = weekday === true ? 'short' : weekday;
  if (day) parts.day = day === true ? 'numeric' : day;
  if (month) parts.month = month;
  if (year) parts.year = 'numeric';
  return new Intl.DateTimeFormat('en-GB', parts).format(dateStrToDate(dateStr));
}

// ---------------------------------------------------------------------------
// Display formatting for event/task timestamps
// ---------------------------------------------------------------------------

export function fmtTime(iso: string, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

export function fmtDateShort(iso: string, tz: string, allDay = false): string {
  if (allDay) return dateLabel(iso.slice(0, 10), { weekday: true, day: 'numeric', month: 'short' });
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
}

export function fmtDateTime(iso: string, tz: string, allDay = false): string {
  if (allDay) return dateLabel(iso.slice(0, 10), { weekday: true, day: 'numeric', month: 'short', year: true });
  return `${fmtDateShort(iso, tz, false)} · ${fmtTime(iso, tz)}`;
}

export function formatEventWhen(ev: { start_at: string; end_at: string; all_day: boolean }, tz: string): string {
  if (ev.all_day) {
    const s = ev.start_at.slice(0, 10);
    const e = addDaysStr(ev.end_at.slice(0, 10), -1);
    if (e === s || e < s) return dateLabel(s, { weekday: true, day: 'numeric', month: 'long' });
    return `${dateLabel(s, { weekday: true, day: 'numeric', month: 'short' })} – ${dateLabel(e, { weekday: true, day: 'numeric', month: 'short' })}`;
  }
  const sameDay = localDateStr(ev.start_at, tz) === localDateStr(ev.end_at, tz);
  if (sameDay) return `${fmtDateShort(ev.start_at, tz)} · ${fmtTime(ev.start_at, tz)}–${fmtTime(ev.end_at, tz)}`;
  return `${fmtDateShort(ev.start_at, tz)} ${fmtTime(ev.start_at, tz)} – ${fmtDateShort(ev.end_at, tz)} ${fmtTime(ev.end_at, tz)}`;
}

export function formatTaskDue(dueAt: string, allDay: boolean, tz: string): string {
  if (allDay) {
    const d = dueAt.slice(0, 10);
    const today = todayStr(tz);
    if (d === today) return 'Today';
    if (d === addDaysStr(today, 1)) return 'Tomorrow';
    if (d === addDaysStr(today, -1)) return 'Yesterday';
    return dateLabel(d, { weekday: false, day: 'numeric', month: 'short' });
  }
  const d = localDateStr(dueAt, tz);
  const today = todayStr(tz);
  let prefix = '';
  if (d === today) prefix = 'Today';
  else if (d === addDaysStr(today, 1)) prefix = 'Tomorrow';
  else if (d === addDaysStr(today, -1)) prefix = 'Yesterday';
  else prefix = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(dueAt));
  return `${prefix} ${fmtTime(dueAt, tz)}`;
}

export function relativeToNowText(iso: string, now = new Date()): string {
  const diff = new Date(iso).getTime() - now.getTime();
  const mins = Math.round(diff / 60000);
  if (Math.abs(mins) < 1) return 'just now';
  if (Math.abs(mins) < 60) return mins > 0 ? `in ${mins} min` : `${-mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (Math.abs(hrs) < 24) return hrs > 0 ? `in ${hrs} h` : `${-hrs} h ago`;
  const days = Math.round(hrs / 24);
  return days > 0 ? `in ${days} d` : `${-days} d ago`;
}

// ---------------------------------------------------------------------------
// Recurrence helpers
// ---------------------------------------------------------------------------

function icsStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** Expand an event's start timestamps that occur in [from, to] (local Date objects). */
export function expandEvent(ev: { start_at: string; rrule: string | null; exdates?: string[] }, from: Date, to: Date): Date[] {
  const start = new Date(ev.start_at);
  if (!ev.rrule) return start >= from && start <= to ? [start] : [];
  try {
    const lines = [`DTSTART:${icsStamp(start)}`, `RRULE:${ev.rrule}`];
    for (const ex of ev.exdates || []) lines.push(`EXDATE:${icsStamp(new Date(ex))}`);
    const rule = rruleLib.rrulestr(lines.join('\n'), { dtstart: start });
    return rule.between(from, to, true);
  } catch {
    return [];
  }
}

export function describeRRule(rule: string | null | undefined): string {
  if (!rule) return 'Does not repeat';
  const parts = Object.fromEntries(
    rule
      .split(';')
      .map((p) => p.split('='))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k!.toUpperCase(), v!.toUpperCase()]),
  ) as Record<string, string>;
  const interval = Number(parts.INTERVAL || 1);
  const days = (parts.BYDAY || '')
    .split(',')
    .filter(Boolean)
    .map((d) => ({ MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' } as Record<string, string>)[d.slice(-2)] || d)
    .join(', ');
  let text = 'Repeats';
  switch (parts.FREQ) {
    case 'DAILY':
      text = interval === 1 ? 'Every day' : `Every ${interval} days`;
      break;
    case 'WEEKLY':
      text = interval === 1 ? 'Every week' : `Every ${interval} weeks`;
      if (days) text += ` on ${days}`;
      break;
    case 'MONTHLY':
      text = interval === 1 ? 'Every month' : `Every ${interval} months`;
      break;
    case 'YEARLY':
      text = interval === 1 ? 'Every year' : `Every ${interval} years`;
      break;
    default:
      text = rule;
  }
  if (parts.COUNT) text += `, ${parts.COUNT} times`;
  if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL);
    if (m) text += `, until ${dateLabel(`${m[1]}-${m[2]}-${m[3]}`, { weekday: false })}`;
  }
  return text;
}

const FREQ_ICAL: Record<string, string> = { DAILY: 'DAILY', WEEKLY: 'WEEKLY', MONTHLY: 'MONTHLY', YEARLY: 'YEARLY' };
export function buildRRule(opts: { freq: string; interval?: number; byday?: string[]; until?: string | null; count?: number | null }): string | null {
  const freq = FREQ_ICAL[opts.freq.toUpperCase()];
  if (!freq) return null;
  const parts = [`FREQ=${freq}`];
  if (opts.interval && opts.interval > 1) parts.push(`INTERVAL=${opts.interval}`);
  if (freq === 'WEEKLY' && opts.byday?.length) parts.push(`BYDAY=${opts.byday.join(',')}`);
  if (opts.count && opts.count > 0) parts.push(`COUNT=${opts.count}`);
  else if (opts.until) {
    const [y, m, d] = opts.until.split('-');
    parts.push(`UNTIL=${y}${m}${d}T235959Z`);
  }
  return parts.join(';');
}

export function parseRRule(rule: string | null | undefined): { freq: string; interval: number; byday: string[]; until: string | null; count: number | null } {
  if (!rule) return { freq: 'NONE', interval: 1, byday: [], until: null, count: null };
  const parts = Object.fromEntries(
    rule
      .split(';')
      .map((p) => p.split('='))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k!.toUpperCase(), v!.toUpperCase()]),
  ) as Record<string, string>;
  const untilMatch = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL || '');
  return {
    freq: parts.FREQ || 'NONE',
    interval: Number(parts.INTERVAL || 1) || 1,
    byday: (parts.BYDAY || '').split(',').filter(Boolean).map((d) => d.slice(-2)),
    until: untilMatch ? `${untilMatch[1]}-${untilMatch[2]}-${untilMatch[3]}` : null,
    count: parts.COUNT ? Number(parts.COUNT) : null,
  };
}

// ---------------------------------------------------------------------------
// Natural-language quick add ("Swim tomorrow 6pm-7pm")
// ---------------------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export interface QuickParse {
  title: string;
  all_day: boolean;
  has_when: boolean;
  start_at: string | null;
  end_at: string | null;
  preview: string | null;
}

export function parseQuickAdd(text: string, tz: string, now = new Date()): QuickParse {
  let rest = ` ${text.trim()} `;
  let matched = false;
  let dateStr = '';
  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  let timed = false;
  let allDay = false;

  const today = todayStr(tz);
  const consume = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(rest);
    if (m) {
      rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
      fn(m);
    }
  };

  // "all day"
  consume(/\s+\ball[\s-]?day\b/i, () => {
    allDay = true;
    matched = true;
  });

  // ISO date
  if (!dateStr) {
    consume(/\s+(20\d{2})-(\d{1,2})-(\d{1,2})\b/i, (m) => {
      dateStr = `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
      matched = true;
    });
  }
  // "24 Dec" / "24th December"
  if (!dateStr) {
    consume(/\s+(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i, (m) => {
      dateStr = `${now.getUTCFullYear()}-${pad2(MONTHS.indexOf(m[2]!.toLowerCase()) + 1)}-${pad2(Number(m[1]))}`;
      matched = true;
    });
  }
  // "Dec 24"
  if (!dateStr) {
    consume(/\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/i, (m) => {
      dateStr = `${now.getUTCFullYear()}-${pad2(MONTHS.indexOf(m[1]!.toLowerCase()) + 1)}-${pad2(Number(m[2]))}`;
      matched = true;
    });
  }
  // DD/MM[/YYYY] or DD.MM
  if (!dateStr) {
    consume(/\s+(\d{1,2})[\/.](\d{1,2})(?:[\/.](\d{2,4}))?\b/, (m) => {
      let y = m[3] ? Number(m[3]) : now.getUTCFullYear();
      if (y < 100) y += 2000;
      dateStr = `${y}-${pad2(Number(m[2]))}-${pad2(Number(m[1]))}`;
      matched = true;
    });
  }
  // relative words
  if (!dateStr) {
    consume(/\s+\b(today|tonight|tomorrow)\b/i, (m) => {
      const w = m[1]!.toLowerCase();
      dateStr = w === 'tomorrow' ? addDaysStr(today, 1) : today;
      if (w === 'tonight' && !timed) {
        hours = 19;
        timed = true;
      }
      matched = true;
    });
  }
  // weekdays
  if (!dateStr) {
    consume(/\s+\b(?:(next)\s+)?(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/i, (m) => {
      const target = WEEKDAYS.indexOf(m[2]!.toLowerCase());
      const todayDow = dateStrToDate(today).getUTCDay();
      let diff = (target - todayDow + 7) % 7;
      if (m[1] || diff === 0) diff += m[1] ? (diff === 0 ? 7 : 7) : 0;
      // plain weekday always means the upcoming one (today allowed if no time given)
      dateStr = addDaysStr(today, diff);
      matched = true;
    });
  }

  // Times: "10am-11am", "10:30–12", "at 6pm", "18:00-19:30"
  const timeRe = /\s+(?:at\s+|from\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\b(?:\s*(?:-|–|—|to)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\b)?/i;
  const timeMatch = timeRe.exec(rest);
  if (timeMatch) {
    const raw = timeMatch[0];
    const hasMeridiem = !!(timeMatch[3] || timeMatch[6]);
    const looksLikeTime = hasMeridiem || timeMatch[2] !== undefined || /^\s*(?:at|from)\s/.test(raw) || (!timeMatch[4] && dateStr && !/\d{1,2}[\/.]/.test(raw));
    // Avoid eating a bare day-of-month that wasn't a time (e.g. "24 Dec" already consumed).
    if (looksLikeTime) {
      const parseClock = (hStr: string, mStr: string | undefined, mer: string | undefined, fallbackMer?: string) => {
        let h = Number(hStr);
        const mm = Number(mStr || 0);
        const ap = (mer || fallbackMer || '').toLowerCase();
        if (ap === 'pm' && h < 12) h += 12;
        if (ap === 'am' && h === 12) h = 0;
        if (!ap && h === 12 && fallbackMer === 'pm') h = 12;
        return { h, m: mm };
      };
      const a = parseClock(timeMatch[1]!, timeMatch[2], timeMatch[3]);
      let endH: number | null = null;
      let endM = 0;
      if (timeMatch[4]) {
        const b = parseClock(timeMatch[4], timeMatch[5], timeMatch[6], timeMatch[3]);
        endH = b.h;
        endM = b.m;
        if (endH < a.h || (endH === a.h && endM <= a.m)) {
          if (!timeMatch[6] && a.h >= 12 && endH < 12) endH += 12;
          if (endH <= a.h) endH += 12;
        }
      }
      hours = a.h;
      minutes = a.m;
      seconds = 0;
      timed = true;
      matched = true;
      rest = rest.slice(0, timeMatch.index) + ' ' + rest.slice(timeMatch.index + raw.length);
      if (endH !== null) {
        (parseQuickAdd as any)._pendingEnd = `${pad2(endH)}:${pad2(endM)}`;
      }
    }
  }

  // Title cleanup
  let title = rest.replace(/\s+/g, ' ').trim();
  title = title.replace(/^[,;:\-–—\s]+|[,;:\-–—\s]+$/g, '').trim();
  if (!title) title = text.trim();

  let start_at: string | null = null;
  let end_at: string | null = null;
  if (matched) {
    let d = dateStr;
    if (!d) d = today;
    if (timed) {
      const startIso = dateTimeInTz(d!, `${pad2(hours)}:${pad2(minutes)}`, tz);
      // If only a time was given and it's already past, move to tomorrow.
      if (!dateStr && new Date(startIso).getTime() < now.getTime() - 60_000) {
        d = addDaysStr(d!, 1);
      }
      start_at = dateTimeInTz(d!, `${pad2(hours)}:${pad2(minutes)}`, tz);
      const pendingEnd = (parseQuickAdd as any)._pendingEnd as string | undefined;
      (parseQuickAdd as any)._pendingEnd = undefined;
      if (pendingEnd) {
        end_at = dateTimeInTz(d!, pendingEnd, tz);
        if (new Date(end_at).getTime() <= new Date(start_at).getTime()) {
          end_at = new Date(new Date(start_at).getTime() + 3_600_000).toISOString();
        }
      } else {
        end_at = new Date(new Date(start_at).getTime() + 3_600_000).toISOString();
      }
      allDay = false;
    } else {
      allDay = true;
      start_at = `${d}T00:00:00.000Z`;
      end_at = new Date(new Date(start_at).getTime() + 86_400_000).toISOString();
    }
  }

  let preview: string | null = null;
  if (start_at && end_at) {
    preview = allDay ? dateLabel(start_at.slice(0, 10), { weekday: true, day: 'numeric', month: 'long' }) : `${fmtDateShort(start_at, tz)} · ${fmtTime(start_at, tz)}–${fmtTime(end_at, tz)}`;
  }
  return { title, all_day: allDay, has_when: !!start_at, start_at, end_at, preview };
}
