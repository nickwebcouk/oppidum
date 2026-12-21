import { XMLParser } from 'fast-xml-parser';
import { getValidAccessToken, isOAuthProvider } from './calendarOAuth.ts';
import { HttpError } from './errors.ts';
import * as Ics from './ics.ts';
import { decryptSecret } from './util.ts';

export type CalendarProviderKind = 'caldav' | 'google' | 'microsoft';

export interface CalendarConnectionRow {
  id: string;
  name: string;
  url: string;
  username: string;
  password_enc: string;
  provider?: string | null;
  account_email?: string | null;
  external_account_id?: string | null;
  access_token_enc?: string | null;
  refresh_token_enc?: string | null;
  token_expires_at?: string | null;
  scope?: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export function connectionProvider(conn: { provider?: string | null } | null | undefined): CalendarProviderKind {
  const p = conn?.provider;
  return p === 'google' || p === 'microsoft' ? p : 'caldav';
}

export function providerDisplayName(provider: string | null | undefined): string {
  if (provider === 'google') return 'Google Calendar';
  if (provider === 'microsoft') return 'Microsoft 365';
  return 'CalDAV';
}

export interface RemoteEventPutInput {
  calendar: any;
  conn: CalendarConnectionRow;
  href: string | null;
  raw: string;
  record?: any;
  ifMatch?: string | null;
  ifNoneMatch?: string | null;
}

export interface RemoteEventPutResult {
  ok: boolean;
  status: number;
  href: string | null;
  etag: string;
  raw?: string;
}

export interface CalendarProviderAdapter {
  kind: CalendarProviderKind;
  newResourceHref(conn: CalendarConnectionRow, calendar: any, uid: string): string | null;
  listRemoteEvents(conn: CalendarConnectionRow, calendar: any): Promise<Map<string, string>>;
  fetchRemoteEvent(conn: CalendarConnectionRow, calendar: any, href: string): Promise<{ raw: string; etag: string } | null>;
  putRemoteEvent(input: RemoteEventPutInput): Promise<RemoteEventPutResult>;
  deleteRemoteEvent(conn: CalendarConnectionRow, calendar: any, href: string, etag?: string | null): Promise<{ ok: boolean; status: number }>;
}

function icsStamp(value: string): string {
  const iso = new Date(value).toISOString();
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function rawDescriptionFromIcs(raw: string): string {
  const lines = Ics.unfoldLines(raw);
  let inEvent = false;
  let depth = 0;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (!inEvent) {
      if (upper === 'BEGIN:VEVENT') {
        inEvent = true;
        depth = 1;
      }
      continue;
    }
    if (upper.startsWith('BEGIN:')) {
      depth++;
      continue;
    }
    if (upper.startsWith('END:')) {
      depth--;
      if (depth === 0) break;
      continue;
    }
    if (depth === 1 && upper.startsWith('DESCRIPTION')) {
      const prop = Ics.parsePropLine(line);
      if (prop && prop.name === 'DESCRIPTION') return Ics.unescapeText(prop.value);
    }
  }
  return '';
}

function masterEventFromIcs(raw: string, tz: string): Ics.ParsedIcsEvent | null {
  const list = Ics.parseVcalendar(raw, tz);
  return list.find((e) => e.recurrence_id === null) ?? list[0] ?? null;
}

// ---------------------------------------------------------------------------
// CalDAV (Radicale, Nextcloud, Fastmail, iCloud app password, ...)
// ---------------------------------------------------------------------------

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ['response', 'propstat', 'prop'].includes(name),
});

function xmlTextOf(v: any): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return String(v['#text'] ?? v.__text ?? '');
  return String(v);
}

const ETAG_REPORT_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter>
</c:calendar-query>`;

function caldavAuthHeader(conn: CalendarConnectionRow): string {
  return 'Basic ' + Buffer.from(`${conn.username}:${decryptSecret(conn.password_enc)}`).toString('base64');
}

function caldavCollectionUrl(conn: CalendarConnectionRow): URL {
  const url = conn.url.endsWith('/') ? conn.url : `${conn.url}/`;
  return new URL(url);
}

function caldavResolveUrl(conn: CalendarConnectionRow, href: string): string {
  const collUrl = caldavCollectionUrl(conn);
  const base = new URL(conn.url);
  let target: URL;
  try {
    target = new URL(String(href || ''), collUrl);
  } catch {
    throw new HttpError(502, 'CALDAV_ERROR', 'Invalid calendar resource URL.');
  }
  const collPath = collUrl.pathname.endsWith('/') ? collUrl.pathname : `${collUrl.pathname}/`;
  if (target.origin !== base.origin || !target.pathname.startsWith(collPath)) {
    throw new HttpError(502, 'CALDAV_ERROR', 'Calendar resource is outside the configured calendar.');
  }
  return target.toString();
}

function caldavMakeResourceHref(conn: CalendarConnectionRow, filename: string): string {
  const coll = conn.url.endsWith('/') ? conn.url : `${conn.url}/`;
  return new URL(filename, coll).pathname;
}

export async function testCaldav(url: string, username: string, password: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await fetch(url, {
      method: 'PROPFIND',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64'),
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body: '<?xml version="1.0" encoding="utf-8" ?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:displayname/></d:prop></d:propfind>',
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 207 || res.status === 200) return { ok: true };
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'The server rejected those credentials.' };
    return { ok: false, message: `Calendar server returned HTTP ${res.status}.` };
  } catch (err: any) {
    console.warn('[caldav] connection test failed:', err instanceof Error ? err.message : err);
    return { ok: false, message: 'Could not reach the calendar server. Check the address and your connection.' };
  }
}

async function caldavListRemoteEvents(conn: CalendarConnectionRow, calendar: any): Promise<Map<string, string>> {
  const baseHref = calendar.href || new URL(conn.url).pathname;
  const res = await fetch(caldavResolveUrl(conn, baseHref), {
    method: 'REPORT',
    headers: {
      Authorization: caldavAuthHeader(conn),
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: ETAG_REPORT_BODY,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new HttpError(502, 'CALDAV_ERROR', `Calendar server REPORT failed (HTTP ${res.status}).`);
  }
  const doc: any = xmlParser.parse(await res.text());
  const responses: any[] = doc?.multistatus?.response || [];
  const out = new Map<string, string>();
  const collPath = baseHref.endsWith('/') ? baseHref : `${baseHref}/`;
  for (const resp of responses) {
    const href = xmlTextOf(resp?.href).trim();
    if (!href || href === collPath || href.endsWith('/')) continue;
    let etag = '';
    for (const ps of resp?.propstat || []) {
      const status = xmlTextOf(ps?.status);
      if (status && !status.includes('200')) continue;
      const props = ps?.prop || [];
      const prop = Array.isArray(props) ? props[0] : props;
      etag = xmlTextOf(prop?.getetag).trim();
      if (etag) break;
    }
    if (etag) out.set(href, etag);
  }
  return out;
}

async function caldavFetchRemote(conn: CalendarConnectionRow, _calendar: any, href: string): Promise<{ raw: string; etag: string } | null> {
  const res = await fetch(caldavResolveUrl(conn, href), {
    method: 'GET',
    headers: { Authorization: caldavAuthHeader(conn) },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok) throw new HttpError(502, 'CALDAV_ERROR', `Calendar server GET failed (HTTP ${res.status}).`);
  return { raw: await res.text(), etag: res.headers.get('etag') || '' };
}

async function caldavPutRemote(input: RemoteEventPutInput): Promise<RemoteEventPutResult> {
  const { conn, href, raw, ifMatch, ifNoneMatch } = input;
  if (!href) throw new HttpError(502, 'CALDAV_ERROR', 'A calendar resource address is needed.');
  const headers: Record<string, string> = {
    Authorization: caldavAuthHeader(conn),
    'Content-Type': 'text/calendar; charset=utf-8',
  };
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
  else if (ifMatch) headers['If-Match'] = ifMatch;
  const res = await fetch(caldavResolveUrl(conn, href), {
    method: 'PUT',
    headers,
    body: raw,
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, href, etag: res.headers.get('etag') || '', raw, ...(res.ok ? {} : { body }) } as RemoteEventPutResult;
}

async function caldavDeleteRemote(conn: CalendarConnectionRow, _calendar: any, href: string, etag?: string | null): Promise<{ ok: boolean; status: number }> {
  const headers: Record<string, string> = { Authorization: caldavAuthHeader(conn) };
  if (etag) headers['If-Match'] = etag;
  const res = await fetch(caldavResolveUrl(conn, href), {
    method: 'DELETE',
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  return { ok: res.ok, status: res.status };
}

const caldavAdapter: CalendarProviderAdapter = {
  kind: 'caldav',
  newResourceHref(conn, _calendar, uid) {
    return caldavMakeResourceHref(conn, `${uid.split('@')[0]}.ics`);
  },
  listRemoteEvents: caldavListRemoteEvents,
  fetchRemoteEvent: caldavFetchRemote,
  putRemoteEvent: caldavPutRemote,
  deleteRemoteEvent: caldavDeleteRemote,
};

// ---------------------------------------------------------------------------
// Google Calendar API v3
// ---------------------------------------------------------------------------

const GOOGLE_API = 'https://www.googleapis.com/calendar/v3';

function googleEventEtag(ev: any): string {
  return String(ev?.etag || ev?.updated || '');
}

function googleRecurrenceToIcs(ev: any, tz: string): { rrule: string | null; exdates: string[] } {
  let rrule: string | null = null;
  const exdates: string[] = [];
  for (const line of Array.isArray(ev?.recurrence) ? ev.recurrence : []) {
    const text = String(line || '').trim();
    if (/^RRULE:/i.test(text)) {
      rrule = text.replace(/^RRULE:/i, '').trim() || null;
    } else if (/^EXDATE/i.test(text)) {
      const prop = Ics.parsePropLine(text);
      if (!prop) continue;
      for (const part of prop.value.split(',')) {
        const parsed = Ics.parseIcsDate(part.trim(), prop.params, tz);
        if (parsed) exdates.push(parsed.iso);
      }
    }
  }
  return { rrule, exdates };
}

function googleEventToIcs(ev: any, fallbackTz: string): { raw: string; href: string; etag: string } | null {
  if (!ev || typeof ev !== 'object') return null;
  if (ev.status === 'cancelled') return null;
  if (ev.recurringEventId) return null; // per-instance override; Oppidum tracks the master series
  const id = typeof ev.id === 'string' ? ev.id : '';
  if (!id) return null;
  const allDay = !!(ev.start && typeof ev.start.date === 'string' && !ev.start.dateTime);
  let startIso: string;
  let endIso: string;
  let timezone: string | null = null;
  if (allDay) {
    const startDate = String(ev.start.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return null;
    startIso = `${startDate}T00:00:00.000Z`;
    const rawEnd = ev.end && typeof ev.end.date === 'string' ? ev.end.date : '';
    const endDate = /^\d{4}-\d{2}-\d{2}$/.test(rawEnd) && rawEnd > startDate ? rawEnd : new Date(new Date(startIso).getTime() + 86_400_000).toISOString().slice(0, 10);
    endIso = `${endDate}T00:00:00.000Z`;
  } else {
    const s = ev.start?.dateTime ? new Date(ev.start.dateTime) : null;
    if (!s || Number.isNaN(s.getTime())) return null;
    startIso = s.toISOString();
    const e = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
    endIso = e && !Number.isNaN(e.getTime()) && e.getTime() > s.getTime() ? e.toISOString() : new Date(s.getTime() + 3_600_000).toISOString();
    timezone = typeof ev.start?.timeZone === 'string' ? ev.start.timeZone : null;
  }
  const tz = timezone || fallbackTz;
  const { rrule, exdates } = googleRecurrenceToIcs(ev, tz);
  const uid = String(ev.iCalUID || `google-${id}@oppidum`);
  const raw = Ics.buildNewEventIcs({
    uid,
    title: String(ev.summary || '(untitled)').slice(0, 500),
    description: String(ev.description || ''),
    location: String(ev.location || '').slice(0, 500),
    start_at: startIso,
    end_at: endIso,
    all_day: allDay,
    rrule,
    exdates,
    sequence: Number.isFinite(Number(ev.sequence)) ? Number(ev.sequence) + 1 : 1,
  });
  return { raw, href: id, etag: googleEventEtag(ev) };
}

function googlePayloadFromRaw(raw: string, tz: string): Record<string, any> | null {
  const master = masterEventFromIcs(raw, tz);
  if (!master) return null;
  const allDay = master.all_day;
  const startDate = master.start_at.slice(0, 10);
  let endDate = master.end_at.slice(0, 10);
  if (!allDay || endDate <= startDate) endDate = new Date(new Date(`${startDate}T00:00:00.000Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  const timezone = master.timezone || tz;
  const payload: Record<string, any> = {
    summary: master.title,
    description: rawDescriptionFromIcs(raw),
    location: master.location || '',
  };
  if (allDay) {
    payload.start = { date: startDate };
    payload.end = { date: endDate };
  } else {
    payload.start = { dateTime: master.start_at, timeZone: timezone };
    payload.end = { dateTime: master.end_at, timeZone: timezone };
  }
  const recurrence: string[] = [];
  if (master.rrule) recurrence.push(`RRULE:${master.rrule}`);
  if (master.exdates.length) {
    if (allDay) {
      recurrence.push(`EXDATE;VALUE=DATE:${master.exdates.map((d) => d.slice(0, 10).replace(/-/g, '')).join(',')}`);
    } else {
      recurrence.push(`EXDATE:${master.exdates.map((d) => icsStamp(d)).join(',')}`);
    }
  }
  if (recurrence.length) payload.recurrence = recurrence;
  return payload;
}

async function googleFetchApi(conn: CalendarConnectionRow, urlOrPath: string, init: RequestInit = {}): Promise<Response> {
  const token = await getValidAccessToken(conn as any);
  const url = urlOrPath.startsWith('https://') ? urlOrPath : `${GOOGLE_API}${urlOrPath}`;
  return fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
    },
    signal: init.signal || AbortSignal.timeout(30_000),
  });
}

const googleAdapter: CalendarProviderAdapter = {
  kind: 'google',
  newResourceHref() {
    return null;
  },
  async listRemoteEvents(conn, calendar) {
    const calendarId = String(calendar.href || '').trim();
    if (!calendarId) throw new HttpError(502, 'CALENDAR_ERROR', 'This Google calendar is missing its calendar ID.');
    const out = new Map<string, string>();
    let pageToken = '';
    for (let page = 0; page < 40; page++) {
      const params = new URLSearchParams({
        singleEvents: 'false',
        showDeleted: 'false',
        maxResults: '2500',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await googleFetchApi(conn, `/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`);
      if (!res.ok) {
        throw new HttpError(502, 'CALENDAR_ERROR', `Google Calendar list failed (HTTP ${res.status}).`);
      }
      const json: any = await res.json().catch(() => ({}));
      for (const ev of json.items || []) {
        if (!ev || typeof ev.id !== 'string') continue;
        if (ev.status === 'cancelled' || ev.recurringEventId) continue;
        out.set(ev.id, googleEventEtag(ev));
      }
      pageToken = typeof json.nextPageToken === 'string' ? json.nextPageToken : '';
      if (!pageToken) break;
    }
    return out;
  },
  async fetchRemoteEvent(conn, _calendar, href) {
    const calendarId = String(_calendar.href || '').trim();
    const res = await googleFetchApi(conn, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(href)}`);
    if (res.status === 404 || res.status === 410) return null;
    if (!res.ok) throw new HttpError(502, 'CALENDAR_ERROR', `Google Calendar GET failed (HTTP ${res.status}).`);
    const json: any = await res.json().catch(() => null);
    const converted = json ? googleEventToIcs(json, 'UTC') : null;
    if (!converted) return null;
    return { raw: converted.raw, etag: converted.etag };
  },
  async putRemoteEvent(input) {
    const { conn, calendar, raw, href, ifMatch } = input;
    const calendarId = String(calendar.href || '').trim();
    const payload = googlePayloadFromRaw(raw, calendar.timezone || 'UTC');
    if (!payload) return { ok: false, status: 400, href: href || null, etag: '' };
    const isUpdate = !!href;
    const path = isUpdate
      ? `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(href!)}?sendUpdates=none`
      : `/calendars/${encodeURIComponent(calendarId)}/events?sendUpdates=none`;
    const headers: Record<string, string> = {};
    if (isUpdate && ifMatch) headers['If-Match'] = ifMatch;
    const res = await googleFetchApi(conn, path, {
      method: isUpdate ? 'PUT' : 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, status: res.status, href: href || null, etag: '' };
    const json: any = await res.json().catch(() => null);
    const converted = json ? googleEventToIcs(json, calendar.timezone || 'UTC') : null;
    return {
      ok: true,
      status: res.status,
      href: (json && typeof json.id === 'string' && json.id) || href || null,
      etag: (converted?.etag || googleEventEtag(json) || ''),
      raw: converted?.raw || raw,
    };
  },
  async deleteRemoteEvent(conn, calendar, href, etag) {
    const calendarId = String(calendar.href || '').trim();
    const headers: Record<string, string> = {};
    if (etag) headers['If-Match'] = etag;
    const res = await googleFetchApi(conn, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(href)}?sendUpdates=none`, {
      method: 'DELETE',
      headers,
    });
    return { ok: res.ok, status: res.status };
  },
};

// ---------------------------------------------------------------------------
// Microsoft 365 / Outlook (Microsoft Graph)
// ---------------------------------------------------------------------------

const GRAPH_API = 'https://graph.microsoft.com/v1.0';

const GRAPH_DAYS: Record<string, string> = {
  sunday: 'SU',
  monday: 'MO',
  tuesday: 'TU',
  wednesday: 'WE',
  thursday: 'TH',
  friday: 'FR',
  saturday: 'SA',
};
const GRAPH_DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

function graphEventEtag(ev: any): string {
  return String(ev?.['@odata.etag'] || ev?.changeKey || ev?.lastModifiedDateTime || '');
}

function graphDateTimeToIso(obj: any): string | null {
  if (!obj || typeof obj.dateTime !== 'string' || !obj.dateTime) return null;
  const raw = obj.dateTime.trim();
  if (/(?:Z|[+-]\d\d:?\d\d)$/.test(raw)) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  // We request `Prefer: outlook.timezone="UTC"`, so zone-less values are UTC.
  const normalized = raw.replace(/(\.\d{3})\d+/, '$1');
  const d = new Date(`${normalized}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function graphDateFromIso(iso: string, allDay: boolean): { dateTime: string; timeZone: string } {
  const d = new Date(iso);
  if (allDay) {
    return { dateTime: `${iso.slice(0, 10)}T00:00:00.0000000`, timeZone: 'UTC' };
  }
  const out = d.toISOString().replace(/Z$/, '0000');
  return { dateTime: out, timeZone: 'UTC' };
}

function graphRecurrenceToRRule(rec: any, fallbackTz: string): string | null {
  if (!rec || typeof rec !== 'object') return null;
  const pattern = rec.pattern || {};
  const range = rec.range || {};
  const freqRaw = String(pattern.type || '').toLowerCase();
  let freq = '';
  switch (freqRaw) {
    case 'daily':
      freq = 'DAILY';
      break;
    case 'weekly':
      freq = 'WEEKLY';
      break;
    case 'absolutemonthly':
    case 'relativemonthly':
      freq = 'MONTHLY';
      break;
    case 'absoluteyearly':
    case 'relativeyearly':
    case 'yearly':
      freq = 'YEARLY';
      break;
    default:
      return null;
  }
  const parts = [`FREQ=${freq}`];
  const interval = Number(pattern.interval);
  if (Number.isFinite(interval) && interval > 1) parts.push(`INTERVAL=${Math.floor(interval)}`);
  const days = Array.isArray(pattern.daysOfWeek) ? pattern.daysOfWeek.map((d: any) => GRAPH_DAYS[String(d).toLowerCase()]).filter(Boolean) : [];
  const ordinal = (() => {
    switch (String(pattern.index || '').toLowerCase()) {
      case 'first':
        return '1';
      case 'second':
        return '2';
      case 'third':
        return '3';
      case 'fourth':
        return '4';
      case 'last':
        return '-1';
      default:
        return '';
    }
  })();
  if ((freqRaw === 'relativemonthly' || freqRaw === 'relativeyearly') && days.length) {
    parts.push(`BYDAY=${ordinal ? days.map((d: string) => `${ordinal}${d}`).join(',') : days.join(',')}`);
  } else if (freqRaw === 'weekly' && days.length) {
    parts.push(`BYDAY=${days.join(',')}`);
  }
  if (pattern.dayOfMonth) {
    if (freqRaw === 'relativemonthly' && days.length) {
      /* dayOfMonth is not used with ordinal weekday */
    } else {
      parts.push(`BYMONTHDAY=${Math.floor(Number(pattern.dayOfMonth))}`);
    }
  }
  if (pattern.month) parts.push(`BYMONTH=${Math.floor(Number(pattern.month))}`);
  const rangeType = String(range.type || '').toLowerCase();
  if (rangeType === 'enddate' && typeof range.endDate === 'string') {
    const until = range.endDate.replace(/-/g, '');
    if (/^\d{8}$/.test(until)) parts.push(`UNTIL=${until}T235959Z`);
  } else if (rangeType === 'numbered' && Number(range.numberOfOccurrences) > 0) {
    parts.push(`COUNT=${Math.floor(Number(range.numberOfOccurrences))}`);
  }
  void fallbackTz;
  return parts.join(';');
}

function parseRRuleParts(rule: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of rule.replace(/^RRULE:/i, '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    out[part.slice(0, eq).trim().toUpperCase()] = part.slice(eq + 1).trim().toUpperCase();
  }
  return out;
}

function rruleToGraphRecurrence(rrule: string | null, startAt: string, tz: string): Record<string, any> | null {
  if (!rrule) return null;
  const parts = parseRRuleParts(rrule);
  const freq = parts.FREQ;
  const interval = Math.max(1, Number(parts.INTERVAL || 1) || 1);
  const startDate = Ics.localDateInTz(startAt, tz);
  let pattern: Record<string, any>;
  if (freq === 'DAILY') {
    pattern = { type: 'daily', interval };
  } else if (freq === 'WEEKLY') {
    const byday = (parts.BYDAY || '')
      .split(',')
      .map((s) => s.trim().replace(/^[+-]?\d+/, ''))
      .filter(Boolean);
    const rev: Record<string, string> = { SU: 'sunday', MO: 'monday', TU: 'tuesday', WE: 'wednesday', TH: 'thursday', FR: 'friday', SA: 'saturday' };
    const daysOfWeek = byday.map((d) => rev[d]).filter(Boolean);
    if (daysOfWeek.length === 0) daysOfWeek.push(GRAPH_DAY_NAMES[new Date(`${startDate}T00:00:00.000Z`).getUTCDay()]!);
    pattern = { type: 'weekly', interval, daysOfWeek, firstDayOfWeek: 'sunday' };
  } else if (freq === 'MONTHLY') {
    const bydayRaw = parts.BYDAY;
    if (bydayRaw) {
      const first = bydayRaw.split(',')[0]!.trim();
      const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(first);
      const index = m?.[1] === '-1' || m?.[1] === '5' ? 'last' : m?.[1] === '1' ? 'first' : m?.[1] === '2' ? 'second' : m?.[1] === '3' ? 'third' : m?.[1] === '4' ? 'fourth' : undefined;
      const day = m ? { SU: 'sunday', MO: 'monday', TU: 'tuesday', WE: 'wednesday', TH: 'thursday', FR: 'friday', SA: 'saturday' }[m[2]!] : undefined;
      if (!day || !index) return null;
      pattern = { type: 'relativeMonthly', interval, index, daysOfWeek: [day] };
    } else {
      const dayOfMonth = Number(parts.BYMONTHDAY || new Date(`${startDate}T00:00:00.000Z`).getUTCDate());
      pattern = { type: 'absoluteMonthly', interval, dayOfMonth: Math.min(31, Math.max(1, dayOfMonth)) };
    }
  } else if (freq === 'YEARLY') {
    const month = Number(parts.BYMONTH || new Date(`${startDate}T00:00:00.000Z`).getUTCMonth() + 1);
    const dayOfMonth = Number(parts.BYMONTHDAY || new Date(`${startDate}T00:00:00.000Z`).getUTCDate());
    pattern = { type: 'absoluteYearly', interval, month: Math.min(12, Math.max(1, month)), dayOfMonth: Math.min(31, Math.max(1, dayOfMonth)) };
  } else {
    return null;
  }
  let range: Record<string, any>;
  if (parts.COUNT && Number(parts.COUNT) > 0) {
    range = { type: 'numbered', startDate, numberOfOccurrences: Math.floor(Number(parts.COUNT)) };
  } else if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL);
    if (m) range = { type: 'endDate', startDate, endDate: `${m[1]}-${m[2]}-${m[3]}` };
    else range = { type: 'noEnd', startDate };
  } else {
    range = { type: 'noEnd', startDate };
  }
  return { pattern, range };
}

function simpleHtmlToText(html: string): string {
  return String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|tr)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n/g, '\n')
    .trim();
}

function graphEventToIcs(ev: any, fallbackTz: string): { raw: string; href: string; etag: string } | null {
  if (!ev || typeof ev !== 'object') return null;
  if (ev.isCancelled) return null;
  if (ev.seriesMasterId) return null;
  if (ev.type === 'occurrence' || ev.type === 'exception') return null;
  const id = typeof ev.id === 'string' ? ev.id : '';
  if (!id) return null;
  const allDay = !!ev.isAllDay;
  let startIso = graphDateTimeToIso(ev.start);
  if (!startIso) return null;
  let endIso = graphDateTimeToIso(ev.end);
  if (!endIso || new Date(endIso).getTime() <= new Date(startIso).getTime()) {
    endIso = new Date(new Date(startIso).getTime() + (allDay ? 86_400_000 : 3_600_000)).toISOString();
  }
  if (allDay) {
    // Normalize all-day boundaries to UTC midnight so Oppidum's day handling stays consistent.
    const startDay = startIso.slice(0, 10);
    let endDay = endIso.slice(0, 10);
    if (endDay <= startDay) endDay = new Date(new Date(`${startDay}T00:00:00.000Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    startIso = `${startDay}T00:00:00.000Z`;
    endIso = `${endDay}T00:00:00.000Z`;
  }
  const rawBody = ev.body && typeof ev.body.content === 'string' ? ev.body.content : '';
  const description = ev.body?.contentType === 'html' ? simpleHtmlToText(rawBody) : rawBody;
  const rrule = graphRecurrenceToRRule(ev.recurrence, fallbackTz);
  const uid = String(ev.iCalUId || `microsoft-${id}@oppidum`);
  const raw = Ics.buildNewEventIcs({
    uid,
    title: String(ev.subject || '(untitled)').slice(0, 500),
    description,
    location: String(ev.location?.displayName || '').slice(0, 500),
    start_at: startIso,
    end_at: endIso,
    all_day: allDay,
    rrule,
    exdates: [],
    sequence: 1,
  });
  return { raw, href: id, etag: graphEventEtag(ev) };
}

function graphPayloadFromRaw(raw: string, tz: string): Record<string, any> | null {
  const master = masterEventFromIcs(raw, tz);
  if (!master) return null;
  const allDay = master.all_day;
  let startIso = master.start_at;
  let endIso = master.end_at;
  if (allDay) {
    const startDay = startIso.slice(0, 10);
    let endDay = endIso.slice(0, 10);
    if (endDay <= startDay) endDay = new Date(new Date(`${startDay}T00:00:00.000Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    startIso = `${startDay}T00:00:00.000Z`;
    endIso = `${endDay}T00:00:00.000Z`;
  }
  const payload: Record<string, any> = {
    subject: master.title,
    body: { contentType: 'text', content: rawDescriptionFromIcs(raw) },
    start: graphDateFromIso(startIso, allDay),
    end: graphDateFromIso(endIso, allDay),
    isAllDay: allDay,
  };
  if (master.location) payload.location = { displayName: master.location };
  const recurrence = rruleToGraphRecurrence(master.rrule, startIso, allDay ? 'UTC' : tz);
  if (recurrence) payload.recurrence = recurrence;
  return payload;
}

const GRAPH_EVENT_SELECT = 'id,iCalUId,subject,body,bodyPreview,location,start,end,isAllDay,recurrence,seriesMasterId,type,isCancelled,changeKey,lastModifiedDateTime';

async function graphFetchApi(conn: CalendarConnectionRow, urlOrPath: string, init: RequestInit = {}): Promise<Response> {
  const token = await getValidAccessToken(conn as any);
  const url = urlOrPath.startsWith('https://') ? urlOrPath : `${GRAPH_API}${urlOrPath}`;
  return fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      Prefer: 'outlook.timezone="UTC"',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
    },
    signal: init.signal || AbortSignal.timeout(30_000),
  });
}

function graphAllowedPagingUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && u.origin === 'https://graph.microsoft.com') return url;
  } catch {
    /* ignore */
  }
  return null;
}

const microsoftAdapter: CalendarProviderAdapter = {
  kind: 'microsoft',
  newResourceHref() {
    return null;
  },
  async listRemoteEvents(conn, calendar) {
    const calendarId = String(calendar.href || '').trim();
    if (!calendarId) throw new HttpError(502, 'CALENDAR_ERROR', 'This Microsoft calendar is missing its calendar ID.');
    const out = new Map<string, string>();
    let next: string | null = `${GRAPH_API}/me/calendars/${encodeURIComponent(calendarId)}/events?$top=250&$select=${encodeURIComponent(GRAPH_EVENT_SELECT)}`;
    for (let page = 0; page < 40 && next; page++) {
      const res = await graphFetchApi(conn, next);
      if (!res.ok) throw new HttpError(502, 'CALENDAR_ERROR', `Microsoft 365 list failed (HTTP ${res.status}).`);
      const json: any = await res.json().catch(() => ({}));
      for (const ev of json.value || []) {
        if (!ev || typeof ev.id !== 'string') continue;
        if (ev.isCancelled || ev.seriesMasterId || ev.type === 'occurrence' || ev.type === 'exception') continue;
        out.set(ev.id, graphEventEtag(ev));
      }
      next = typeof json['@odata.nextLink'] === 'string' ? graphAllowedPagingUrl(json['@odata.nextLink']) : null;
    }
    return out;
  },
  async fetchRemoteEvent(conn, _calendar, href) {
    const res = await graphFetchApi(conn, `/me/events/${encodeURIComponent(href)}?$select=${encodeURIComponent(GRAPH_EVENT_SELECT)}`);
    if (res.status === 404 || res.status === 410) return null;
    if (!res.ok) throw new HttpError(502, 'CALENDAR_ERROR', `Microsoft 365 GET failed (HTTP ${res.status}).`);
    const json: any = await res.json().catch(() => null);
    const converted = json ? graphEventToIcs(json, 'UTC') : null;
    if (!converted) return null;
    return { raw: converted.raw, etag: converted.etag };
  },
  async putRemoteEvent(input) {
    const { conn, calendar, raw, href, ifMatch } = input;
    const calendarId = String(calendar.href || '').trim();
    const payload = graphPayloadFromRaw(raw, 'UTC');
    if (!payload) return { ok: false, status: 400, href: href || null, etag: '' };
    const isUpdate = !!href;
    const path = isUpdate ? `/me/events/${encodeURIComponent(href!)}` : `/me/calendars/${encodeURIComponent(calendarId)}/events`;
    const headers: Record<string, string> = {};
    // Graph's If-Match expects an ETag (quoted / weak ETag); opaque changeKeys are
    // only used for change detection, not conditional headers.
    if (isUpdate && ifMatch && /^(?:W\/)?"/.test(ifMatch)) headers['If-Match'] = ifMatch;
    const res = await graphFetchApi(conn, path, {
      method: isUpdate ? 'PATCH' : 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, status: res.status, href: href || null, etag: '' };
    const json: any = await res.json().catch(() => null);
    const converted = json ? graphEventToIcs(json, 'UTC') : null;
    return {
      ok: true,
      status: res.status,
      href: (json && typeof json.id === 'string' && json.id) || href || null,
      etag: converted?.etag || graphEventEtag(json) || '',
      raw: converted?.raw || raw,
    };
  },
  async deleteRemoteEvent(conn, _calendar, href) {
    const res = await graphFetchApi(conn, `/me/events/${encodeURIComponent(href)}`, { method: 'DELETE' });
    return { ok: res.ok, status: res.status };
  },
};

export function getProviderAdapter(kind: CalendarProviderKind | string | null | undefined): CalendarProviderAdapter {
  if (kind === 'google') return googleAdapter;
  if (kind === 'microsoft') return microsoftAdapter;
  return caldavAdapter;
}

export function adapterForConnection(conn: CalendarConnectionRow | null | undefined): CalendarProviderAdapter {
  return getProviderAdapter(connectionProvider(conn));
}

/** Public helper kept for the legacy CalDAV route shape. */
export function isOAuthConnection(conn: { provider?: string | null } | null | undefined): boolean {
  return isOAuthProvider(conn?.provider);
}

export { graphEventToIcs as _graphEventToIcsForTests, googleEventToIcs as _googleEventToIcsForTests, rawDescriptionFromIcs as _rawDescriptionFromIcsForTests };
