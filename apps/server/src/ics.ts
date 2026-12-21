// Minimal, dependency-free iCalendar helpers for Oppidum's CalDAV sync and
// external feeds. Focused on VEVENT fields Oppidum understands; unknown
// properties inside a VEVENT (ATTENDEE, VALARM, X-*) are preserved on patch.

export interface EventMeta {
  owner_slug: string | null;
  visible_all: boolean;
  visible_slugs: string[];
  tags: string[];
  deleted: string | null;
  unknown: Record<string, string>;
  has_block: boolean;
  has_visibility: boolean;
  body: string;
}

export function emptyMeta(body = ''): EventMeta {
  return {
    owner_slug: null,
    visible_all: false,
    visible_slugs: [],
    tags: [],
    deleted: null,
    unknown: {},
    has_block: false,
    has_visibility: false,
    body,
  };
}

export function parseDescriptionBlock(description: string): EventMeta {
  const text = String(description ?? '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  let delim = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.trim() === '---') {
      delim = i;
      break;
    }
  }
  const meta = emptyMeta(text.replace(/\s+$/, ''));
  if (delim < 0) return meta;
  const tail = lines
    .slice(delim + 1)
    .map((l) => l.trim())
    .filter(Boolean);
  if (tail.length === 0) return meta;

  const KEY_RE = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/;
  const OPEN_RE = /^open\s+in\s+oppidum\s*:\s*(.*)$/i;

  // Two accepted shapes after the --- delimiter:
  //  1. Footer mode (written by Oppidum): banner line, prose lines, machine key lines,
  //     and an optional "Open in Oppidum: <url>" link line.
  //  2. Legacy plain mode: only key: value lines.
  const footerMode = /added by\s+oppidum/i.test(tail[0]!);
  const kv: Record<string, string> = {};
  if (footerMode) {
    for (const line of tail) {
      if (OPEN_RE.test(line)) continue;
      const m = KEY_RE.exec(line);
      if (m) kv[m[1]!.toLowerCase()] = m[2]!.trim();
    }
  } else {
    for (const line of tail) {
      if (OPEN_RE.test(line)) continue;
      const m = KEY_RE.exec(line);
      if (!m) return meta; // Not a metadata block: leave the notes untouched.
      kv[m[1]!.toLowerCase()] = m[2]!.trim();
    }
  }
  if (Object.keys(kv).length === 0) return meta;

  meta.has_block = true;
  meta.body = lines.slice(0, delim).join('\n').replace(/\s+$/, '');
  const owner = (kv.owner ?? '').trim().toLowerCase();
  meta.owner_slug = owner || null;
  const visible = kv.visible;
  if (visible !== undefined) {
    if (visible.trim().toLowerCase() === 'all') {
      meta.visible_all = true;
    } else {
      meta.visible_slugs = visible
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    }
  }
  meta.tags = (kv.tags ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  meta.deleted = kv.deleted && kv.deleted.trim() ? kv.deleted.trim() : null;
  meta.has_visibility = !!meta.owner_slug || meta.visible_all || meta.visible_slugs.length > 0;
  for (const [k, v] of Object.entries(kv)) {
    if (!['owner', 'visible', 'tags', 'deleted'].includes(k)) meta.unknown[k] = v;
  }
  return meta;
}

export interface ComposeMeta {
  owner_slug?: string | null;
  visible_all?: boolean;
  visible_slugs?: string[];
  tags?: string[];
  deleted?: string | null;
  unknown?: Record<string, string>;
  /** Public Oppidum URL, e.g. https://oppidum.example.com — enables the human footer. */
  site_url?: string;
  /** Deep link to open this event in Oppidum (shown in the footer when present). */
  open_url?: string;
}

export function buildMetadataBlock(meta: ComposeMeta): string {
  const lines: string[] = ['---'];
  if (meta.site_url) {
    lines.push(`🏛️ Added by Oppidum at ${meta.site_url}`);
    lines.push("Please don't edit or remove these lines — change owner, visibility or tags in Oppidum.");
  }
  if (meta.owner_slug) lines.push(`owner: ${meta.owner_slug.toLowerCase()}`);
  if (meta.visible_all) lines.push('visible: all');
  else if (meta.visible_slugs && meta.visible_slugs.length) {
    lines.push(`visible: ${[...new Set(meta.visible_slugs.map((s) => s.toLowerCase()))].join(', ')}`);
  }
  if (meta.tags && meta.tags.length) {
    lines.push(`tags: ${[...new Set(meta.tags.map((s) => s.toLowerCase()))].join(', ')}`);
  }
  if (meta.deleted) lines.push(`deleted: ${meta.deleted}`);
  for (const [k, v] of Object.entries(meta.unknown || {})) {
    if (k && !['owner', 'visible', 'tags', 'deleted', 'open in oppidum', 'open'].includes(k.toLowerCase())) lines.push(`${k}: ${v}`);
  }
  if (meta.open_url) lines.push(`Open in Oppidum: ${meta.open_url}`);
  return lines.join('\n');
}

export function composeDescription(body: string, meta: ComposeMeta): string {
  const clean = String(body ?? '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const block = buildMetadataBlock(meta);
  return clean ? `${clean}\n\n${block}` : block;
}

// ---------------------------------------------------------------------------
// Time zone helpers
// ---------------------------------------------------------------------------

function tzParts(date: Date, tz: string): Record<string, number> {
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
  const hour = get('hour');
  return { year: get('year'), month: get('month'), day: get('day'), hour: hour === 24 ? 0 : hour, minute: get('minute'), second: get('second') };
}

/** Convert a wall-clock date/time in an IANA timezone to a UTC Date. */
export function wallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tz: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsetAt = (ms: number): number => {
    const p = tzParts(new Date(ms), tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  let utc = guess - offsetAt(guess);
  utc = guess - offsetAt(utc);
  return new Date(utc);
}

export function zonedDateTimeToUtcIso(dateStr: string, timeStr: string, tz: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh = 0, mm = 0, ss = 0] = timeStr.split(':').map(Number);
  return wallTimeToUtc(y!, m!, d!, hh, mm, ss, tz).toISOString();
}

export function localDateInTz(iso: string, tz: string): string {
  const p = tzParts(new Date(iso), tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function localTimeInTz(iso: string, tz: string): string {
  const p = tzParts(new Date(iso), tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function localHourInTz(now: Date, tz: string): { hour: number; date: string } {
  const p = tzParts(now, tz);
  return { hour: p.hour, date: `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}` };
}

// ---------------------------------------------------------------------------
// ICS text helpers
// ---------------------------------------------------------------------------

export function unfoldLines(raw: string): string[] {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}

export function foldLine(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const chunks: string[] = [];
  let current = '';
  let bytes = 0;
  const limitFirst = 75;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, 'utf8');
    const limit = chunks.length === 0 ? limitFirst : 74;
    if (bytes + b > limit && current) {
      chunks.push(current);
      current = ch;
      bytes = b;
    } else {
      current += ch;
      bytes += b;
    }
  }
  if (current) chunks.push(current);
  return chunks.join('\r\n ').replace(/\r\n /g, '\r\n ');
}

export function foldLines(lines: string[]): string {
  // Never allow CR/LF inside a property line (protects UID/RRULE and preserved
  // properties from ICS line injection when values contain newlines).
  return lines.map((l) => foldLine(String(l).replace(/[\r\n]+/g, ' '))).join('\r\n') + '\r\n';
}

export function escapeText(value: string): string {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export function unescapeText(value: string): string {
  return String(value ?? '')
    .replace(/\\[nN]/g, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function stripQuotes(v: string): string {
  if (v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1);
  return v;
}

export interface IcsProp {
  name: string;
  params: Record<string, string>;
  value: string;
}

export function parsePropLine(line: string): IcsProp | null {
  const idx = line.indexOf(':');
  if (idx < 0) return null;
  const head = line.slice(0, idx);
  const value = line.slice(idx + 1);
  const parts = head.split(';');
  const name = (parts.shift() || '').trim().toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    params[p.slice(0, eq).trim().toUpperCase()] = stripQuotes(p.slice(eq + 1).trim());
  }
  return { name, params, value };
}

export function makeProp(name: string, value: string, params: Record<string, string> = {}): string {
  let head = name;
  for (const [k, v] of Object.entries(params)) {
    head += `;${k}=${/[:;,]/.test(v) ? `"${v}"` : v}`;
  }
  return `${head}:${value}`;
}

// ---------------------------------------------------------------------------
// Date parsing/formatting for ICS
// ---------------------------------------------------------------------------

export interface ParsedIcsDate {
  iso: string;
  allDay: boolean;
}

export function parseIcsDate(value: string, params: Record<string, string>, fallbackTz: string): ParsedIcsDate | null {
  const v = String(value || '').trim();
  const isDateValue = (params.VALUE || '').toUpperCase() === 'DATE' || /^\d{8}$/.test(v);
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/i.exec(v);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (isDateValue) {
    return { iso: new Date(Date.UTC(year, month - 1, day, 0, 0, 0)).toISOString(), allDay: true };
  }
  const hour = Number(m[4] ?? 0);
  const minute = Number(m[5] ?? 0);
  const second = Number(m[6] ?? 0);
  if (m[7]) {
    return { iso: new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString(), allDay: false };
  }
  const tz = params.TZID || fallbackTz || 'UTC';
  try {
    return { iso: wallTimeToUtc(year, month, day, hour, minute, second, tz).toISOString(), allDay: false };
  } catch {
    return { iso: new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString(), allDay: false };
  }
}

export function parseDurationMs(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(value || '').trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const w = Number(m[2] || 0);
  const d = Number(m[3] || 0);
  const h = Number(m[4] || 0);
  const mi = Number(m[5] || 0);
  const s = Number(m[6] || 0);
  return sign * ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
}

export function formatIcsDate(iso: string, allDay: boolean, params: Record<string, string> = {}): string {
  const d = new Date(iso);
  if (allDay) {
    const y = d.getUTCFullYear();
    const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
    const da = String(d.getUTCDate()).padStart(2, '0');
    return makeProp('', `${y}${mo}${da}`).slice(1); // value only
  }
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  void params;
}

// ---------------------------------------------------------------------------
// Parsing a VCALENDAR
// ---------------------------------------------------------------------------

export interface ParsedIcsEvent {
  uid: string;
  title: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  timezone: string | null;
  rrule: string | null;
  exdates: string[];
  recurrence_id: string | null;
  meta: EventMeta;
}

function extractVeventBlocks(raw: string): string[][] {
  const lines = unfoldLines(raw);
  const blocks: string[][] = [];
  let inEvent = false;
  let depth = 0;
  let current: string[] = [];
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (!inEvent) {
      if (upper === 'BEGIN:VEVENT') {
        inEvent = true;
        depth = 1;
        current = [line];
      }
      continue;
    }
    current.push(line);
    if (upper.startsWith('BEGIN:')) depth++;
    else if (upper.startsWith('END:')) {
      depth--;
      if (depth === 0) {
        blocks.push(current);
        inEvent = false;
        current = [];
      }
    }
  }
  return blocks;
}

function readProps(block: string[]): IcsProp[] {
  const props: IcsProp[] = [];
  let depth = 0;
  for (const line of block) {
    const upper = line.toUpperCase();
    if (upper.startsWith('BEGIN:')) {
      depth++;
      continue;
    }
    if (upper.startsWith('END:')) {
      depth--;
      continue;
    }
    if (depth !== 1) continue; // skip VALARM etc.
    const p = parsePropLine(line);
    if (p) props.push(p);
  }
  return props;
}

export function parseVcalendar(raw: string, fallbackTz = 'UTC'): ParsedIcsEvent[] {
  const out: ParsedIcsEvent[] = [];
  for (const block of extractVeventBlocks(raw)) {
    const props = readProps(block);
    const first = (name: string) => props.find((p) => p.name === name);
    const all = (name: string) => props.filter((p) => p.name === name);
    const uidProp = first('UID');
    const startProp = first('DTSTART');
    if (!startProp) continue;
    const start = parseIcsDate(startProp.value, startProp.params, fallbackTz);
    if (!start) continue;
    let endIso: string | null = null;
    let allDay = start.allDay;
    const endProp = first('DTEND');
    if (endProp) {
      const end = parseIcsDate(endProp.value, endProp.params, fallbackTz);
      if (end) endIso = end.iso;
    } else {
      const durProp = first('DURATION');
      if (durProp) {
        const ms = parseDurationMs(durProp.value);
        if (ms && ms > 0) endIso = new Date(new Date(start.iso).getTime() + ms).toISOString();
      }
    }
    if (!endIso) {
      endIso = new Date(new Date(start.iso).getTime() + (allDay ? 86_400_000 : 3_600_000)).toISOString();
    }
    const exdates: string[] = [];
    for (const ex of all('EXDATE')) {
      for (const part of ex.value.split(',')) {
        const d = parseIcsDate(part.trim(), ex.params, fallbackTz);
        if (d) exdates.push(d.iso);
      }
    }
    const recProp = first('RECURRENCE-ID');
    const rec = recProp ? parseIcsDate(recProp.value, recProp.params, fallbackTz) : null;
    const descRaw = first('DESCRIPTION')?.value ?? '';
    const meta = parseDescriptionBlock(unescapeText(descRaw));
    const rrule = first('RRULE')?.value?.trim() || null;
    out.push({
      uid: uidProp?.value?.trim() || '',
      title: unescapeText(first('SUMMARY')?.value ?? ''),
      description: meta.body,
      location: unescapeText(first('LOCATION')?.value ?? ''),
      start_at: start.iso,
      end_at: endIso,
      all_day: allDay,
      timezone: startProp.params.TZID || null,
      rrule,
      exdates,
      recurrence_id: rec ? rec.iso : null,
      meta,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Serializing / patching VEVENTs
// ---------------------------------------------------------------------------

export interface IcsEventFields {
  uid: string;
  title: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  rrule: string | null;
  exdates: string[];
  recurrence_id?: string | null;
  sequence?: number;
  now?: string;
}

function eventPropertyLines(fields: IcsEventFields, forPatch: boolean): string[] {
  const now = new Date(fields.now || new Date().toISOString());
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}T${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}Z`;
  const lines: string[] = [];
  const add = (l: string) => lines.push(l);
  if (!forPatch) add(`UID:${String(fields.uid).replace(/[\r\n]+/g, '').slice(0, 255)}`);
  if (!forPatch) add(`DTSTAMP:${stamp}`);
  add(`LAST-MODIFIED:${stamp}`);
  add(`SEQUENCE:${fields.sequence ?? 1}`);
  if (fields.all_day) {
    add(`DTSTART;VALUE=DATE:${formatIcsDate(fields.start_at, true)}`);
    add(`DTEND;VALUE=DATE:${formatIcsDate(fields.end_at, true)}`);
  } else {
    add(`DTSTART:${formatIcsDate(fields.start_at, false)}`);
    add(`DTEND:${formatIcsDate(fields.end_at, false)}`);
  }
  if (fields.recurrence_id) {
    add(`RECURRENCE-ID${fields.all_day ? ';VALUE=DATE' : ''}:${formatIcsDate(fields.recurrence_id, fields.all_day)}`);
  }
  if (fields.rrule) add(`RRULE:${String(fields.rrule).replace(/[\r\n]+/g, '').replace(/[^A-Za-z0-9;=,:+\-/]/g, '')}`);
  if (fields.exdates && fields.exdates.length) {
    const vals = fields.exdates.map((d) => formatIcsDate(d, fields.all_day)).join(',');
    add(`EXDATE${fields.all_day ? ';VALUE=DATE' : ''}:${vals}`);
  }
  add(`SUMMARY:${escapeText(fields.title)}`);
  if (fields.description) add(`DESCRIPTION:${escapeText(fields.description)}`);
  if (fields.location) add(`LOCATION:${escapeText(fields.location)}`);
  return lines;
}

export function buildNewEventIcs(fields: IcsEventFields): string {
  return foldLines([
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Oppidum//Family Hub//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    ...eventPropertyLines(fields, false),
    'END:VEVENT',
    'END:VCALENDAR',
  ]);
}

const PATCHABLE = new Set([
  'SUMMARY',
  'DESCRIPTION',
  'LOCATION',
  'DTSTART',
  'DTEND',
  'DURATION',
  'RRULE',
  'EXDATE',
  'RECURRENCE-ID',
  'LAST-MODIFIED',
  'SEQUENCE',
]);

/**
 * Patch known fields inside the first top-level VEVENT of an existing VCALENDAR,
 * preserving unknown properties, VTIMEZONEs and nested components (VALARM...).
 */
export function patchVeventIcs(rawIcs: string, fields: IcsEventFields): string {
  const lines = unfoldLines(rawIcs);
  let startIdx = -1;
  let endIdx = -1;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const upper = lines[i]!.toUpperCase();
    if (startIdx < 0 && upper === 'BEGIN:VEVENT') {
      startIdx = i;
      depth = 1;
      continue;
    }
    if (startIdx >= 0) {
      if (upper.startsWith('BEGIN:')) depth++;
      else if (upper.startsWith('END:')) {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
  }
  if (startIdx < 0 || endIdx < 0) return buildNewEventIcs(fields);

  const before = lines.slice(0, startIdx + 1);
  const inner = lines.slice(startIdx + 1, endIdx);
  const after = lines.slice(endIdx);

  const kept: string[] = [];
  let innerDepth = 0;
  for (const line of inner) {
    const upper = line.toUpperCase();
    if (upper.startsWith('BEGIN:')) {
      innerDepth++;
      kept.push(line);
      continue;
    }
    if (upper.startsWith('END:')) {
      innerDepth--;
      kept.push(line);
      continue;
    }
    if (innerDepth === 0) {
      const parsed = parsePropLine(line);
      if (parsed && PATCHABLE.has(parsed.name)) continue;
    }
    kept.push(line);
  }
  const newInner = [...kept, ...eventPropertyLines(fields, true)];
  const full = [...before, ...newInner, ...after];
  // Collapse any accidental blank lines.
  return foldLines(full.filter((l) => l.length > 0));
}

export function buildFeedVcalendar(events: Array<IcsEventFields>, calendarName: string): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Oppidum//Family Hub//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeText(calendarName)}`,
  ];
  for (const ev of events) {
    lines.push('BEGIN:VEVENT', ...eventPropertyLines(ev, false), 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return foldLines(lines);
}
