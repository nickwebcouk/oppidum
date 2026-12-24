import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useNavigate } from 'react-router-dom';
import { Bell, CalendarDays, Check, Copy, ExternalLink, MapPin, Repeat, Share2, Trash2, Users } from 'lucide-react';
import type { CalendarRecord, EventRecord, RsvpRecord, RsvpResponse } from '@oppidum/shared';
import { db } from '../app/db';
import { useApp } from '../app/context';
import { deviceApi } from '../app/sync';
import { Sheet } from './Sheet';
import { MemberAvatar } from './Avatar';
import { VisibilityPicker } from './VisibilityPicker';
import { createEvent, deleteEvent, saveRsvp, updateEvent } from '../app/actions';
import {
  buildRRule,
  dateLabel,
  dateStrToDate,
  dateTimeInTz,
  describeRRule,
  formatEventWhen,
  fromDatetimeLocalInput,
  localDateStr,
  parseRRule,
  toDatetimeLocalInput,
  todayStr,
} from '../app/time';
import { toast } from '../app/toast';

interface Draft {
  title: string;
  description: string;
  location: string;
  calendar_id: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  rrule: string | null;
  owner_id: string | null;
  visibility: 'all' | 'selected';
  visible_member_ids: string[];
  tags: string[];
  reminder_minutes: number | null;
}

const FIELDS: (keyof Draft)[] = ['title', 'description', 'location', 'start_at', 'end_at', 'all_day', 'rrule', 'owner_id', 'visibility', 'visible_member_ids', 'tags', 'reminder_minutes'];
const REMINDER_OPTIONS = [
  { value: '', label: 'Household default' },
  { value: '0', label: 'At start time' },
  { value: '10', label: '10 minutes before' },
  { value: '30', label: '30 minutes before' },
  { value: '60', label: '1 hour before' },
  { value: '120', label: '2 hours before' },
  { value: '1440', label: '1 day before' },
];

function draftFromEvent(ev: EventRecord): Draft {
  return {
    title: ev.title,
    description: ev.description || '',
    location: ev.location || '',
    calendar_id: ev.calendar_id,
    start_at: ev.start_at,
    end_at: ev.end_at,
    all_day: !!ev.all_day,
    rrule: ev.rrule ?? null,
    owner_id: ev.owner_id ?? null,
    visibility: ev.visibility || 'all',
    visible_member_ids: ev.visible_member_ids || [],
    tags: ev.tags || [],
    reminder_minutes: ev.reminder_minutes ?? null,
  };
}

function defaultTimes(tz: string): { start_at: string; end_at: string } {
  const ms = Math.ceil(Date.now() / 1_800_000) * 1_800_000;
  const start = new Date(ms);
  return { start_at: start.toISOString(), end_at: new Date(ms + 3_600_000).toISOString() };
  void tz;
}

function weekdayCodeFromIso(iso: string, tz: string, allDay: boolean): string {
  const dateStr = allDay ? iso.slice(0, 10) : localDateStr(iso, tz);
  const [y, m, d] = dateStr.split('-').map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!, 12)).getUTCDay();
  return ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][day] || 'MO';
}

function parseTags(text: string): string[] {
  return [...new Set(text.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 30);
}

export function EventSheet({
  eventId,
  creating,
  defaults,
  onClose,
}: {
  eventId?: string | null;
  creating?: boolean;
  defaults?: Partial<Draft>;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { member, members, tz, me, defaultCalendarId, bootstrap } = useApp();
  const demo = !!bootstrap?.demo?.enabled;
  const eventRaw = useLiveQuery(async () => (eventId ? (await db.events.get(eventId)) ?? null : null), [eventId]);
  const event = (eventRaw ?? null) as (EventRecord & { _pending?: number }) | null;
  const loadingEvent = !!eventId && eventRaw === undefined;
  const calendarsRaw = (useLiveQuery(() => db.calendars.toArray(), []) ?? []) as CalendarRecord[];
  const calendars = calendarsRaw.filter((c) => !c.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0));
  const calendar = calendars.find((c) => c.id === (event?.calendar_id || ''));
  const rsvpsRaw = (useLiveQuery(async () => (eventId ? db.rsvps.where('event_id').equals(eventId).toArray() : []), [eventId]) ?? []) as RsvpRecord[];
  const rsvps = rsvpsRaw.filter((r) => !r.deleted_at);

  const [draft, setDraft] = useState<Draft | null>(null);
  const initKey = useRef<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tagsText, setTagsText] = useState('');
  const [links, setLinks] = useState<any[]>([]);
  const [linksEnabled, setLinksEnabled] = useState(false);
  const [newLinkUrl, setNewLinkUrl] = useState<string | null>(null);
  const [newLinkDays, setNewLinkDays] = useState('30');
  const [linkBusy, setLinkBusy] = useState(false);

  const open = !!creating || !!eventId;

  useEffect(() => {
    if (!open) {
      initKey.current = null;
      return;
    }
    if (creating && !eventId) {
      if (initKey.current === 'new') return;
      initKey.current = 'new';
      const t = defaults?.start_at && defaults?.end_at ? { start_at: defaults.start_at, end_at: defaults.end_at } : defaultTimes(tz);
      const native = calendars.find((c) => c.kind === 'native') || calendars[0];
      const initial: Draft = {
        title: '',
        description: '',
        location: '',
        calendar_id: defaults?.calendar_id || defaultCalendarId || native?.id || calendars[0]?.id || '',
        start_at: t.start_at,
        end_at: t.end_at,
        all_day: false,
        rrule: null,
        owner_id: member?.id ?? null,
        visibility: 'all',
        visible_member_ids: [],
        tags: [],
        reminder_minutes: null,
        ...(defaults || {}),
      };
      setDraft(initial);
      setTagsText((initial.tags || []).join(', '));
      setConfirmDelete(false);
      setNewLinkUrl(null);
      return;
    }
    if (event) {
      const key = `${event.id}:${event.updated_at}:${event._pending ? 'p' : 's'}`;
      if (initKey.current === key) return;
      if (initKey.current?.startsWith(`${event.id}:`) && event._pending) return;
      initKey.current = key;
      const next = draftFromEvent(event);
      setDraft(next);
      setTagsText((next.tags || []).join(', '));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, creating, eventId, event?.id, event?.updated_at, event?._pending, calendarsRaw.length]);

  // If calendars were still loading when a new event sheet opened, pick a default as soon as they arrive.
  useEffect(() => {
    if (!creating || eventId) return;
    if (!draft || draft.calendar_id) return;
    const fallback = calendars.find((c) => c.id === defaultCalendarId) || calendars.find((c) => c.kind === 'native') || calendars[0];
    if (fallback) setDraft((d) => (d && !d.calendar_id ? { ...d, calendar_id: fallback.id } : d));
  }, [creating, eventId, draft, calendars, defaultCalendarId]);

  useEffect(() => {
    if (!eventId) {
      setLinks([]);
      setLinksEnabled(!!me?.settings.external_sharing_enabled);
      return;
    }
    if (demo) {
      setLinks([]);
      setLinksEnabled(false);
      return;
    }
    let cancelled = false;
    void deviceApi<{ enabled: boolean; links: any[] }>(`/api/events/${eventId}/share-links`).then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      setLinks(res.data.links || []);
      setLinksEnabled(!!res.data.enabled);
    });
    return () => {
      cancelled = true;
    };
  }, [eventId, me?.settings.external_sharing_enabled, demo]);

  if (!open) return null;
  if (loadingEvent) {
    return (
      <Sheet open onClose={onClose} title="Event" icon={<CalendarDays size={19} />}>
        <div className="empty">
          <strong>Loading event…</strong>
        </div>
      </Sheet>
    );
  }
  if (!creating && eventId && !event) {
    return (
      <Sheet open onClose={onClose} title="Event" icon={<CalendarDays size={19} />} footer={<button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>}>
        <div className="empty">
          <strong>Event not found</strong>
          <span>It may have been deleted, or isn’t shared with you.</span>
        </div>
      </Sheet>
    );
  }
  if (!draft) {
    return (
      <Sheet open onClose={onClose} title="Event" icon={<CalendarDays size={19} />}>
        <div className="empty">
          <strong>Preparing…</strong>
        </div>
      </Sheet>
    );
  }

  const isCalDav = !!calendar && calendar.kind !== 'native';
  const externalOrigin = event?.origin === 'external';
  const commit = (patch: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    if (!creating && eventId) void updateEvent(eventId, patch as Partial<EventRecord>);
  };

  const saveAndClose = async () => {
    if (!draft.title.trim()) {
      toast('Give the event a title first.', 'error');
      return;
    }
    if (creating) {
      if (!member) return;
      if (!draft.calendar_id) {
        toast('Choose a calendar for this event.', 'error');
        return;
      }
      if (new Date(draft.end_at).getTime() <= new Date(draft.start_at).getTime()) {
        toast('The end time needs to be after the start.', 'error');
        return;
      }
      await createEvent({ ...draft, title: draft.title.trim() }, member, { tz });
      toast(`Event added: ${draft.title.trim()}`, 'success');
      onClose();
      return;
    }
    if (!event || !eventId) return;
    const base = draftFromEvent(event);
    const title = draft.title.trim() || event.title;
    const endFixed = new Date(draft.end_at).getTime() <= new Date(draft.start_at).getTime() ? new Date(new Date(draft.start_at).getTime() + (draft.all_day ? 86_400_000 : 3_600_000)).toISOString() : draft.end_at;
    const patches: Record<string, any> = {};
    for (const key of FIELDS) {
      const nextVal = key === 'title' ? title : key === 'end_at' ? endFixed : (draft as any)[key];
      if (JSON.stringify(nextVal ?? null) !== JSON.stringify((base as any)[key] ?? null)) patches[key] = nextVal;
    }
    if (Object.keys(patches).length > 0) await updateEvent(eventId, patches as Partial<EventRecord>);
    onClose();
  };

  const removeEvent = async () => {
    if (!eventId) return;
    await deleteEvent(eventId);
    toast(isCalDav && externalOrigin ? 'Event tombstoned in the external calendar' : isCalDav ? 'Event removed from the external calendar' : 'Event deleted', 'success');
    onClose();
  };

  const handleAllDay = (checked: boolean) => {
    const startDate = draft.all_day ? draft.start_at.slice(0, 10) : localDateStr(draft.start_at, tz);
    const start = checked ? `${startDate}T00:00:00.000Z` : dateTimeInTz(startDate, '09:00', tz);
    const end = checked ? new Date(new Date(start).getTime() + 86_400_000).toISOString() : new Date(new Date(start).getTime() + 3_600_000).toISOString();
    commit({ all_day: checked, start_at: start, end_at: end });
  };

  const handleStart = (value: string) => {
    if (!value) return;
    const newStart = draft.all_day ? `${value}T00:00:00.000Z` : fromDatetimeLocalInput(value, tz);
    if (!newStart) return;
    const oldStart = new Date(draft.start_at).getTime();
    const oldEnd = new Date(draft.end_at).getTime();
    const duration = Math.max(draft.all_day ? 86_400_000 : 15 * 60_000, oldEnd - oldStart);
    commit({ start_at: newStart, end_at: new Date(new Date(newStart).getTime() + duration).toISOString() });
  };

  const handleEnd = (value: string) => {
    if (!value) return;
    const newEnd = fromDatetimeLocalInput(value, tz);
    if (!newEnd) return;
    const startMs = new Date(draft.start_at).getTime();
    const endMs = Math.max(new Date(newEnd).getTime(), startMs + 15 * 60_000);
    commit({ end_at: new Date(endMs).toISOString() });
  };

  const rec = parseRRule(draft.rrule);
  const updateRec = (patch: Partial<ReturnType<typeof parseRRule>>) => {
    const next = { ...parseRRule(draft.rrule), ...patch };
    if (next.freq === 'NONE') {
      commit({ rrule: null });
      return;
    }
    const byday = next.freq === 'WEEKLY' ? (next.byday.length ? next.byday : [weekdayCodeFromIso(draft.start_at, tz, draft.all_day)]) : [];
    commit({ rrule: buildRRule({ freq: next.freq, interval: next.interval || 1, byday, until: next.until, count: next.count }) });
  };

  const commitTags = (value?: string) => {
    const normalized = parseTags(value ?? tagsText);
    setTagsText(normalized.join(', '));
    if (JSON.stringify(normalized) !== JSON.stringify(draft.tags || [])) commit({ tags: normalized });
  };

  const myRsvp = rsvps.find((r) => r.member_id === member?.id);
  const guestRsvps = rsvps.filter((r) => !r.member_id);
  const memberRsvps = rsvps.filter((r) => r.member_id);
  const rsvpLabel: Record<RsvpResponse, string> = { yes: 'Going', maybe: 'Maybe', no: 'Can’t' };

  const createShareLink = async () => {
    if (!eventId || linkBusy) return;
    setLinkBusy(true);
    try {
      const days = newLinkDays === '' ? null : Number(newLinkDays);
      const res = await deviceApi(`/api/events/${eventId}/share-links`, { method: 'POST', body: { expires_in_days: days } });
      if (!res.ok || !res.data?.link) {
        toast(res.data?.error || 'Could not create the invite link.', 'error');
        return;
      }
      const link = res.data.link;
      setNewLinkUrl(link.url);
      setLinks((prev) => [
        { id: link.id, event_id: eventId, expires_at: link.expires_at, revoked_at: null, created_at: link.created_at, rsvp_count: 0 },
        ...prev,
      ]);
      try {
        await navigator.clipboard.writeText(link.url);
        toast('Invite link copied to clipboard', 'success');
      } catch {
        toast('Invite link created — copy it below', 'success');
      }
    } finally {
      setLinkBusy(false);
    }
  };

  const revokeShareLink = async (id: string) => {
    const res = await deviceApi(`/api/share-links/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      toast(res.data?.error || 'Could not revoke the link.', 'error');
      return;
    }
    setLinks((prev) => prev.filter((l) => l.id !== id));
    toast('Invite link revoked', 'success');
  };

  const startIsAllDayValue = draft.all_day ? draft.start_at.slice(0, 10) : toDatetimeLocalInput(draft.start_at, tz);
  const endIsAllDayValue = draft.all_day ? new Date(new Date(draft.end_at).getTime() - (new Date(draft.end_at).getTime() - new Date(draft.end_at).getTime())).toISOString().slice(0, 10) : toDatetimeLocalInput(draft.end_at, tz);
  // For all-day events, the stored end is exclusive (midnight next day); the picker shows the last included day.
  const endAllDayDisplay = (() => {
    if (!draft.all_day) return '';
    const endDate = draft.end_at.slice(0, 10);
    const startDate = draft.start_at.slice(0, 10);
    if (endDate <= startDate) return startDate;
    const d = dateStrToDate(endDate);
    d.setUTCDate(d.getUTCDate() - 1);
    const inclusive = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    return inclusive;
  })();
  void endIsAllDayValue;

  const handleAllDayEnd = (value: string) => {
    if (!value) return;
    // End date picker is inclusive; store the exclusive midnight after it.
    const exclusive = new Date(new Date(`${value}T00:00:00.000Z`).getTime() + 86_400_000).toISOString();
    const startMs = new Date(draft.start_at).getTime();
    commit({ end_at: new Date(Math.max(new Date(exclusive).getTime(), startMs + 86_400_000)).toISOString() });
  };

  const deleteMessage = isCalDav
    ? externalOrigin
      ? 'This event was created outside Oppidum. Deleting it here rewrites it in the external calendar as a tombstone (SUMMARY: DELETED: …, plus deleted: date under the --- block); it will be hidden here.'
      : 'This event was created in Oppidum. Deleting it here removes it from the external calendar too.'
    : 'This deletes the event from this calendar.';

  return (
    <Sheet
      open
      onClose={onClose}
      title={creating ? 'New event' : 'Event'}
      icon={<CalendarDays size={19} />}
      footer={
        creating ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <div className="toolbar-spacer" />
            <button type="button" className="btn btn-primary" onClick={() => void saveAndClose()}>
              <CalendarDays size={16} /> Add event
            </button>
          </>
        ) : (
          <>
            {confirmDelete ? (
              <>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeEvent()}>
                  <Trash2 size={15} /> {isCalDav && externalOrigin ? 'Tombstone event' : 'Really delete?'}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={15} /> Delete
              </button>
            )}
            <div className="toolbar-spacer" />
            <button type="button" className="btn btn-primary" onClick={() => void saveAndClose()}>
              Save &amp; close
            </button>
          </>
        )
      }
    >
      {confirmDelete ? <p className="help">{deleteMessage}</p> : null}

      <input
        className="title-input"
        value={draft.title}
        placeholder="What’s happening?"
        aria-label="Event title"
        maxLength={500}
        onChange={(e) => setDraft((d) => (d ? { ...d, title: e.target.value } : d))}
        onBlur={() => {
          const t = draft.title.trim();
          if (!t) {
            if (creating) return;
            setDraft((d) => (d ? { ...d, title: event?.title || '' } : d));
            toast('An event needs a title.', 'error');
            return;
          }
          if (t !== draft.title) setDraft((d) => (d ? { ...d, title: t } : d));
          if (!creating && eventId && t !== event?.title) void updateEvent(eventId, { title: t });
        }}
      />

      {creating ? (
        <div className="field">
          <label htmlFor="ev-calendar">Calendar</label>
          <select id="ev-calendar" className="input" value={draft.calendar_id} onChange={(e) => setDraft((d) => (d ? { ...d, calendar_id: e.target.value } : d))}>
            {calendars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.kind !== 'native' ? ' · linked calendar' : ''}
              </option>
            ))}
          </select>
          {calendars.find((c) => c.id === draft.calendar_id && c.kind !== 'native') ? (
            <p className="help">This event will be created in the linked external calendar.</p>
          ) : null}
        </div>
      ) : calendar ? (
        <div className="chips">
          <span className="badge">
            <span className="chip-dot" style={{ background: calendar.color }} /> {calendar.name}
          </span>
          {isCalDav ? <span className="badge teal">Linked external calendar</span> : <span className="badge">Native calendar</span>}
          {event?.task_id ? (
            <button type="button" className="link-btn" style={{ fontSize: '0.78rem' }} onClick={() => navigate(`/tasks?task=${encodeURIComponent(event.task_id!)}`)}>
              Linked task <ExternalLink size={12} style={{ verticalAlign: '-2px' }} />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="panel-soft stack-sm">
        <div className="row" style={{ alignItems: 'end' }}>
          <div className="field" style={{ flex: '2 1 170px' }}>
            <label htmlFor="ev-start">{draft.all_day ? 'Starts (date)' : 'Starts'}</label>
            <input
              id="ev-start"
              className="input"
              type={draft.all_day ? 'date' : 'datetime-local'}
              value={startIsAllDayValue}
              onChange={(e) => (draft.all_day ? handleStart(e.target.value) : handleStart(e.target.value))}
            />
          </div>
          <label className="check-row" style={{ paddingBottom: 8 }}>
            <input type="checkbox" checked={draft.all_day} onChange={(e) => handleAllDay(e.target.checked)} /> All day
          </label>
        </div>
        <div className="field">
          <label htmlFor="ev-end">{draft.all_day ? 'Ends (inclusive)' : 'Ends'}</label>
          <input
            id="ev-end"
            className="input"
            type={draft.all_day ? 'date' : 'datetime-local'}
            value={draft.all_day ? endAllDayDisplay : toDatetimeLocalInput(draft.end_at, tz)}
            min={draft.all_day ? draft.start_at.slice(0, 10) : undefined}
            onChange={(e) => (draft.all_day ? handleAllDayEnd(e.target.value) : handleEnd(e.target.value))}
          />
        </div>
        <p className="help">{formatEventWhen(draft, tz)}</p>
      </div>

      <div className="field">
        <label htmlFor="ev-location" className="label">
          <MapPin size={13} style={{ verticalAlign: '-2px' }} /> Location
        </label>
        <input
          id="ev-location"
          className="input"
          value={draft.location}
          placeholder="Optional"
          onChange={(e) => setDraft((d) => (d ? { ...d, location: e.target.value } : d))}
          onBlur={() => {
            if (!creating && eventId && draft.location !== (event?.location || '')) void updateEvent(eventId, { location: draft.location });
          }}
        />
      </div>

      <div className="field">
        <label htmlFor="ev-notes">Notes</label>
        <textarea
          id="ev-notes"
          className="input"
          placeholder="Anything the family should know…"
          value={draft.description}
          onChange={(e) => setDraft((d) => (d ? { ...d, description: e.target.value } : d))}
          onBlur={() => {
            if (!creating && eventId && draft.description !== (event?.description || '')) void updateEvent(eventId, { description: draft.description });
          }}
        />
        <p className="help">
          {isCalDav ? 'Visibility lives in a small --- block at the end of these notes in the external calendar; Oppidum keeps it in sync.' : 'Shown with the event wherever it appears.'}
        </p>
      </div>

      <div className="field">
        <span className="label">
          <Repeat size={13} style={{ verticalAlign: '-2px' }} /> Repeat
        </span>
        <div className="row">
          <div className="field">
            <label htmlFor="ev-repeat" className="sr-only">
              Repeat frequency
            </label>
            <select id="ev-repeat" className="input" value={rec.freq} onChange={(e) => updateRec({ freq: e.target.value })}>
              <option value="NONE">Does not repeat</option>
              <option value="DAILY">Daily</option>
              <option value="WEEKLY">Weekly</option>
              <option value="MONTHLY">Monthly</option>
              <option value="YEARLY">Yearly</option>
              {!['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rec.freq) ? <option value={rec.freq}>Custom ({rec.freq})</option> : null}
            </select>
          </div>
          {rec.freq !== 'NONE' ? (
            <div className="field" style={{ maxWidth: 110 }}>
              <label htmlFor="ev-repeat-interval">Every</label>
              <input
                id="ev-repeat-interval"
                className="input"
                type="number"
                min={1}
                max={99}
                value={rec.interval}
                onChange={(e) => updateRec({ interval: Math.max(1, Number(e.target.value) || 1) })}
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
              const active = rec.byday.length ? rec.byday.includes(code) : weekdayCodeFromIso(draft.start_at, tz, draft.all_day) === code;
              return (
                <button
                  key={code}
                  type="button"
                  className={`chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    const base = rec.byday.length ? rec.byday : [weekdayCodeFromIso(draft.start_at, tz, draft.all_day)];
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
          <div className="field" style={{ maxWidth: 210 }}>
            <label htmlFor="ev-repeat-until">Ends (optional)</label>
            <input id="ev-repeat-until" className="input" type="date" value={rec.until || ''} onChange={(e) => updateRec({ until: e.target.value || null })} />
          </div>
        ) : null}
        <p className="help">
          {describeRRule(draft.rrule)}. Changing or deleting applies to the whole series; visibility and tags apply to the series too.
        </p>
      </div>

      <div className="field">
        <label htmlFor="ev-reminder" className="label">
          <Bell size={13} style={{ verticalAlign: '-2px' }} /> Reminder
        </label>
        <select
          id="ev-reminder"
          className="input"
          value={draft.reminder_minutes === null || draft.reminder_minutes === undefined ? '' : String(draft.reminder_minutes)}
          onChange={(e) => commit({ reminder_minutes: e.target.value === '' ? null : Number(e.target.value) })}
        >
          {REMINDER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
              {o.value === '' && me ? ` (${me.settings.default_event_reminder} min)` : ''}
            </option>
          ))}
        </select>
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
        hint={
          isCalDav
            ? 'Stored in the --- block at the end of the event description: owner, visible and tags. Anyone who can see an event can edit it; admins see everything. Events without owner: or visible: in the description stay hidden.'
            : 'The owner and admins always see an event. Anyone who can see an event can edit it.'
        }
      />

      <div className="field">
        <label htmlFor="ev-tags" className="label">
          Tags
        </label>
        <input
          id="ev-tags"
          className="input"
          placeholder="e.g. school, medical"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          onBlur={() => commitTags()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitTags();
            }
          }}
        />
        <p className="help">Comma-separated. Tags help filter the calendar; they don’t change who can see the event.</p>
      </div>

      {!creating && eventId ? (
        <>
          <hr className="divider" />
          <div className="field">
            <span className="label">
              <Users size={13} style={{ verticalAlign: '-2px' }} /> Who’s coming?
            </span>
            <div className="rsvp-options" role="group" aria-label="Your RSVP">
              {(['yes', 'maybe', 'no'] as RsvpResponse[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`chip ${myRsvp?.response === r ? 'active' : ''}`}
                  aria-pressed={myRsvp?.response === r}
                  onClick={() => member && eventId && void saveRsvp(eventId, r, myRsvp?.message || '', member)}
                  style={{ justifyContent: 'center', minHeight: 40 }}
                >
                  {rsvpLabel[r]}
                </button>
              ))}
            </div>
            {rsvps.length > 0 ? (
              <div className="stack-sm" style={{ marginTop: 4 }}>
                {memberRsvps.map((r) => {
                  const m = members.find((x) => x.id === r.member_id);
                  return (
                    <div key={r.id} className="row-center" style={{ fontSize: '0.84rem' }}>
                      <MemberAvatar member={m} />
                      <strong style={{ fontWeight: 800 }}>{m?.name || 'Member'}</strong>
                      <span className={`badge ${r.response === 'yes' ? 'done' : r.response === 'no' ? 'overdue' : 'lemon'}`}>{rsvpLabel[r.response]}</span>
                      {r.message ? <span className="muted small">{r.message}</span> : null}
                    </div>
                  );
                })}
                {guestRsvps.map((r) => (
                  <div key={r.id} className="row-center" style={{ fontSize: '0.84rem' }}>
                    <span className="badge">Guest</span>
                    <strong style={{ fontWeight: 800 }}>{r.guest_name}</strong>
                    <span className={`badge ${r.response === 'yes' ? 'done' : r.response === 'no' ? 'overdue' : 'lemon'}`}>{rsvpLabel[r.response]}</span>
                    {r.message ? <span className="muted small">{r.message}</span> : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="help">No replies yet.</p>
            )}
          </div>

          <div className="field">
            <span className="label">
              <Share2 size={13} style={{ verticalAlign: '-2px' }} /> Invite people outside the household
            </span>
            {!linksEnabled ? (
              <p className="help">
                {demo
                  ? 'External invite links and guest RSVPs are disabled in the demo.'
                  : 'External invite links are turned off. An admin can enable them in Admin → Sharing, where the effect is explained before switching on.'}
              </p>
            ) : (
              <>
                <div className="row" style={{ alignItems: 'end' }}>
                  <div className="field" style={{ flex: '0 1 160px' }}>
                    <label htmlFor="ev-link-expiry">Link expires</label>
                    <select id="ev-link-expiry" className="input" value={newLinkDays} onChange={(e) => setNewLinkDays(e.target.value)}>
                      <option value="7">In 7 days</option>
                      <option value="30">In 30 days</option>
                      <option value="90">In 90 days</option>
                      <option value="">Never expires</option>
                    </select>
                  </div>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={linkBusy} onClick={() => void createShareLink()}>
                    <Share2 size={14} /> {linkBusy ? 'Creating…' : 'Create invite link'}
                  </button>
                </div>
                {newLinkUrl ? (
                  <div className="panel-warn stack-sm">
                    <strong className="small">New invite link — copy it now, it won’t be shown again</strong>
                    <div className="row-center">
                      <input className="input input-sm" readOnly value={newLinkUrl} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link URL" />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(newLinkUrl).then(
                            () => toast('Copied', 'success'),
                            () => toast('Select the link and copy it manually.', 'info'),
                          );
                        }}
                      >
                        <Copy size={14} /> Copy
                      </button>
                    </div>
                    <p className="help">Anyone with this link can view this event, download an .ics and RSVP. Revoke it any time.</p>
                  </div>
                ) : null}
                {links.length > 0 ? (
                  <div className="stack-sm">
                    {links.map((l) => (
                      <div key={l.id} className="row-center" style={{ fontSize: '0.82rem' }}>
                        <span className="badge teal">{l.rsvp_count || 0} replies</span>
                        <span className="muted">
                          Created {dateLabel(l.created_at.slice(0, 10), { weekday: false, day: 'numeric', month: 'short' })}
                          {l.expires_at ? ` · expires ${dateLabel(l.expires_at.slice(0, 10), { weekday: false, day: 'numeric', month: 'short' })}` : ' · no expiry'}
                        </span>
                        <button type="button" className="link-btn" style={{ marginLeft: 'auto', fontSize: '0.78rem' }} onClick={() => void revokeShareLink(l.id)}>
                          Revoke
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </>
      ) : null}

      {isCalDav && !creating ? (
        <p className="help" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
          Synced with <strong>{calendar?.name}</strong>. Changes save here immediately and are written to the external calendar when online. If the event changed elsewhere, the external calendar’s version wins and loads here.
        </p>
      ) : null}
    </Sheet>
  );
}
