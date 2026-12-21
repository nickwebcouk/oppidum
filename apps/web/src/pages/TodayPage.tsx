import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarDays, Check, ChevronDown, ChevronRight, ListChecks, Plus, SunMedium, X } from 'lucide-react';
import type { CalendarRecord, ListItemRecord, ListRecord, StatusRecord, TaskRecord, WeatherInfo } from '@oppidum/shared';
import { useApp } from '../app/context';
import { db } from '../app/db';
import { updateListItem } from '../app/actions';
import { deviceApi } from '../app/sync';
import { SunArt } from '../components/Brand';
import { TaskRow, isTaskDone, isTaskOverdue } from '../components/TaskRow';
import { MemberAvatar, memberName } from '../components/Avatar';
import {
  addDaysStr,
  dateLabel,
  dateStrToDate,
  dateTimeInTz,
  expandEvent,
  fmtTime,
  formatEventWhen,
  localDateStr,
  localTimeStr,
  todayStr,
} from '../app/time';

export function TodayPage() {
  const navigate = useNavigate();
  const { member, tz, me } = useApp();
  const [params, setParams] = useSearchParams();
  const weatherStorageKey = member ? `oppidum_weather_${member.id}` : '';
  const [weather, setWeather] = useState<WeatherInfo | null>(() => {
    try {
      if (!member) return null;
      const raw = localStorage.getItem(`oppidum_weather_${member.id}`);
      return raw ? ((JSON.parse(raw) as { weather?: WeatherInfo }).weather ?? null) : null;
    } catch {
      return null;
    }
  });
  const householdWeather = me?.household_weather_location || null;
  const hasPersonalWeatherLocation = !!(member?.location_name && typeof member?.latitude === 'number' && typeof member?.longitude === 'number');
  const hasWeatherLocation = !!(householdWeather || hasPersonalWeatherLocation);
  useEffect(() => {
    let cancelled = false;
    if (!member || !hasWeatherLocation) {
      setWeather(null);
      try {
        if (weatherStorageKey) localStorage.removeItem(weatherStorageKey);
      } catch {
        /* ignore */
      }
      return;
    }
    try {
      const raw = localStorage.getItem(weatherStorageKey);
      if (raw) {
        const cached = (JSON.parse(raw) as { weather?: WeatherInfo }).weather ?? null;
        if (cached) setWeather(cached);
      }
    } catch {
      /* ignore */
    }
    void (async () => {
      const res = await deviceApi<{ weather: WeatherInfo | null }>('/api/weather', { timeoutMs: 10_000 });
      if (cancelled || !res.ok) return;
      if (!res.data?.weather) {
        setWeather(null);
        try {
          localStorage.removeItem(weatherStorageKey);
        } catch {
          /* ignore */
        }
        return;
      }
      const fresh = res.data.weather;
      setWeather(fresh);
      try {
        localStorage.setItem(weatherStorageKey, JSON.stringify({ weather: fresh, at: Date.now() }));
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [member?.id, member?.location_name, member?.latitude, member?.longitude, householdWeather, hasWeatherLocation, weatherStorageKey]);
  const tasksRaw = (useLiveQuery(() => db.tasks.toArray(), []) ?? []) as TaskRecord[];
  const statusesRaw = (useLiveQuery(() => db.statuses.toArray(), []) ?? []) as StatusRecord[];
  const eventsRaw = (useLiveQuery(() => db.events.toArray(), []) ?? []) as any[];
  const calendarsRaw = (useLiveQuery(() => db.calendars.toArray(), []) ?? []) as CalendarRecord[];
  const listsRaw = (useLiveQuery(() => db.lists.toArray(), []) ?? []) as ListRecord[];
  const itemsRaw = (useLiveQuery(() => db.list_items.toArray(), []) ?? []) as ListItemRecord[];
  const members = useApp().members;
  const statuses = useMemo(() => statusesRaw.filter((s) => !s.deleted_at).sort((a, b) => a.sort - b.sort), [statusesRaw]);
  const calendars = useMemo(() => new Map(calendarsRaw.filter((c) => !c.deleted_at).map((c) => [c.id, c])), [calendarsRaw]);
  const memberFilter = params.get('member') || '';
  const [expandedEventNotes, setExpandedEventNotes] = useState<Set<string>>(() => new Set());
  const toggleEventNotes = (key: string) =>
    setExpandedEventNotes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const now = new Date();
  const tzNow = new Date(now.toLocaleString('en-US', { timeZone: tz }));
  void tzNow;
  let hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (!Number.isFinite(hour)) hour = now.getHours();
  const greeting = hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening';
  const dateStr = todayStr(tz);
  const dateLine = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(dateStrToDate(dateStr));

  const todayEvents = (() => {
    const dayStart = new Date(dateTimeInTz(dateStr, '00:00', tz));
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const out: Array<{ ev: any; startIso: string; timeLabel: string }> = [];
    for (const ev of eventsRaw) {
      if (ev.deleted_at) continue;
      if (memberFilter && ev.owner_id !== memberFilter) continue;
      const candidates: Date[] = ev.rrule
        ? expandEvent(ev, new Date(dayStart.getTime() - 36 * 3600_000), new Date(dayEnd.getTime() + 36 * 3600_000))
        : [new Date(ev.start_at)];
      let matched: string | null = null;
      for (const d of candidates) {
        const iso = d.toISOString();
        if (ev.all_day) {
          if (iso.slice(0, 10) === dateStr) {
            matched = iso;
            break;
          }
          if (!ev.rrule && ev.start_at.slice(0, 10) <= dateStr && addDaysStr(ev.end_at.slice(0, 10), -1) >= dateStr) {
            matched = ev.start_at;
            break;
          }
        } else if (localDateStr(iso, tz) === dateStr) {
          matched = iso;
          break;
        }
      }
      if (!matched && !ev.rrule && !ev.all_day) {
        if (new Date(ev.start_at) < dayEnd && new Date(ev.end_at) > dayStart) matched = ev.start_at;
      }
      if (!matched) continue;
      const timeLabel = ev.all_day
        ? 'All day'
        : `${fmtTime(matched, tz)}${new Date(ev.end_at).getTime() > new Date(ev.start_at).getTime() ? `–${fmtTime(new Date(new Date(matched).getTime() + (new Date(ev.end_at).getTime() - new Date(ev.start_at).getTime())).toISOString(), tz)}` : ''}`;
      out.push({ ev, startIso: matched, timeLabel });
    }
    return out.sort((a, b) => a.startIso.localeCompare(b.startIso));
  })();

  const upcomingEvents = (() => {
    const out: Array<{ ev: any; startIso: string }> = [];
    const nowTime = now.getTime();
    const end = nowTime + 7 * 86_400_000;
    for (const ev of eventsRaw) {
      if (ev.deleted_at) continue;
      if (memberFilter && ev.owner_id !== memberFilter) continue;
      const occ = ev.rrule ? expandEvent(ev, new Date(nowTime), new Date(end)) : [new Date(ev.start_at)];
      for (const d of occ) {
        if (d.getTime() <= nowTime && !(ev.start_at && new Date(ev.end_at).getTime() > nowTime && d.getTime() === new Date(ev.start_at).getTime())) continue;
        if (d.getTime() > end) continue;
        if (d.toISOString().slice(0, 10) === dateStr && (ev.all_day ? true : localDateStr(d.toISOString(), tz) === dateStr)) continue;
        if (ev.all_day && ev.start_at.slice(0, 10) === dateStr) continue;
        out.push({ ev, startIso: d.toISOString() });
        break;
      }
    }
    return out.sort((a, b) => a.startIso.localeCompare(b.startIso)).slice(0, 5);
  })();

  const openTasks = tasksRaw.filter((t) => !t.deleted_at && !t.archived && !t.parent_id && !isTaskDone(t, statuses));
  const relevantTasks = openTasks
    .filter((t) => {
      if (memberFilter && !((t.assignees || []).includes(memberFilter) || t.owner_id === memberFilter)) return false;
      if (!t.due_at) return false;
      if (isTaskOverdue(t, statuses, tz)) return true;
      return t.all_day ? t.due_at.slice(0, 10) === dateStr : localDateStr(t.due_at, tz) === dateStr;
    })
    .sort((a, b) => {
      const ao = isTaskOverdue(a, statuses, tz) ? 0 : 1;
      const bo = isTaskOverdue(b, statuses, tz) ? 0 : 1;
      if (ao !== bo) return ao - bo;
      return (a.due_at || '').localeCompare(b.due_at || '');
    });

  const taskGroups = (() => {
    const groups = new Map<string, TaskRecord[]>();
    for (const t of relevantTasks) {
      const key = (t.assignees && t.assignees[0]) || t.owner_id || 'unassigned';
      const list = groups.get(key) || [];
      list.push(t);
      groups.set(key, list);
    }
    return [...groups.entries()];
  })();

  const memberMap = new Map(members.map((m) => [m.id, m]));
  const overdueCount = relevantTasks.filter((t) => isTaskOverdue(t, statuses, tz)).length;
  const lists = listsRaw.filter((l) => !l.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0));

  const setMemberFilter = (id: string) => {
    const p = new URLSearchParams(params);
    if (!id || p.get('member') === id) p.delete('member');
    else p.set('member', id);
    setParams(p);
  };

  return (
    <>
      <section className="today-hero" aria-label="Today summary">
        <SunArt />
        <div className="today-hero-copy">
          <div className="today-kicker">{greeting}, {member?.name || 'friend'} <SunMedium size={14} style={{ verticalAlign: '-2px' }} /></div>
          <h1 className="today-greeting">Today</h1>
          <p className="today-date">{dateLine}</p>
          <div className="today-summary">
            <span className="badge lemon">
              <CalendarDays size={12} /> {todayEvents.length} {todayEvents.length === 1 ? 'event' : 'events'} today
            </span>
            <span className={`badge ${overdueCount > 0 ? 'overdue' : 'teal'}`}>
              <Check size={12} /> {relevantTasks.length} {relevantTasks.length === 1 ? 'task' : 'tasks'} due
            </span>
            {overdueCount > 0 ? <span className="badge overdue">{overdueCount} overdue</span> : null}
            {weather ? (
              <span className="badge weather-badge" title={`${weather.location} · feels like ${weather.feels_like_c}°C`}>
                <span aria-hidden="true">{weather.emoji}</span> {weather.label} · {weather.temperature_c}°
              </span>
            ) : null}
          </div>
        </div>
      </section>

      <div className="chips" style={{ marginBottom: 12 }} role="group" aria-label="Filter Today by member">
        <span className="label" style={{ marginRight: 2 }}>
          Show
        </span>
        <button type="button" className={`chip ${!memberFilter ? 'active' : ''}`} aria-pressed={!memberFilter} onClick={() => setMemberFilter('')}>
          Everyone
        </button>
        {members
          .filter((m) => m.active)
          .map((m) => (
            <button key={m.id} type="button" className={`chip ${memberFilter === m.id ? 'active' : ''}`} aria-pressed={memberFilter === m.id} onClick={() => setMemberFilter(m.id)}>
              <span>{m.emoji}</span> {m.name}
            </button>
          ))}
      </div>

      {memberFilter ? (
        <div className="filter-bar" aria-label="Active filters">
          <span className="filter-bar-label">Filters:</span>
          <button type="button" className="chip active" onClick={() => setMemberFilter('')}>
            <MemberAvatar member={memberMap.get(memberFilter)} /> {memberName(memberMap, memberFilter)} <X size={12} />
          </button>
          <button type="button" className="chip chip-clear" onClick={() => setMemberFilter('')}>
            Clear all
          </button>
        </div>
      ) : null}

      <div className="today-grid">
        <div className="stack">
          <section className="panel">
            <div className="section-head">
              <h2 className="section-title">
                <CalendarDays size={18} /> Today’s plan
              </h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate('/calendar?new=1')}>
                <Plus size={14} /> Event
              </button>
            </div>
            {todayEvents.length === 0 ? (
              <div className="empty">
                <strong>Nothing in the calendar today</strong>
                <span>Enjoy the quiet — or add something.</span>
              </div>
            ) : (
              <div className="agenda-list">
                {todayEvents.map(({ ev, startIso, timeLabel }) => {
                  const cal = calendars.get(ev.calendar_id);
                  const owner = ev.owner_id ? memberMap.get(ev.owner_id) : null;
                  const cardKey = `today-${ev.id}-${startIso}`;
                  const hasDescription = typeof ev.description === 'string' && ev.description.trim().length > 0;
                  const notesOpen = expandedEventNotes.has(cardKey);
                  return (
                    <div key={cardKey} className={`agenda-card agenda-event${notesOpen ? ' expanded' : ''}`} style={{ ['--cal-color' as any]: cal?.color || 'var(--teal)' }}>
                      <button type="button" className="agenda-card-main" onClick={() => navigate(`/calendar?event=${encodeURIComponent(ev.id)}`)}>
                        <span className="agenda-time">{timeLabel}</span>
                        <span className="agenda-info">
                          <span className="agenda-title">{ev.title}</span>
                          <span className="agenda-meta">
                            {ev.location ? <span>{ev.location}</span> : null}
                            {owner ? <MemberAvatar member={owner} title={`Owner: ${owner.name}`} /> : null}
                            {(ev.tags || []).slice(0, 2).map((t: string) => (
                              <span key={t} className="badge">
                                #{t}
                              </span>
                            ))}
                          </span>
                        </span>
                      </button>
                      {hasDescription ? (
                        <button type="button" className="agenda-expand" aria-expanded={notesOpen} onClick={(e) => { e.stopPropagation(); toggleEventNotes(cardKey); }}>
                          <ChevronDown size={15} style={{ transform: notesOpen ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
                          {notesOpen ? 'Hide notes' : 'Show notes'}
                        </button>
                      ) : null}
                      {hasDescription && notesOpen ? <div className="agenda-description">{ev.description}</div> : null}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="section-head">
              <h2 className="section-title">
                <Check size={18} /> Due &amp; overdue
              </h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate(memberFilter ? `/tasks?member=${encodeURIComponent(memberFilter)}` : '/tasks')}>
                All tasks <ChevronRight size={14} />
              </button>
            </div>
            {taskGroups.length === 0 ? (
              <div className="empty">
                <strong>No tasks due today</strong>
                <span>{memberFilter ? `${memberName(memberMap, memberFilter)} is all clear.` : 'Nice — the day is clear.'}</span>
              </div>
            ) : (
              <div>
                {taskGroups.map(([key, group]) => {
                  const owner = key === 'unassigned' ? null : memberMap.get(key);
                  return (
                    <div key={key} className="task-group">
                      <div className="member-group-label">
                        {owner ? <MemberAvatar member={owner} /> : null}
                        {owner ? owner.name : 'Anyone'}
                        {owner?.kind === 'child' ? ' · child' : ''}
                        <span className="badge">{group.length}</span>
                      </div>
                      <div className="task-list">
                        {group.map((t) => (
                          <TaskRow key={t.id} task={t} statuses={statuses} onOpen={(id) => navigate(`/tasks?task=${encodeURIComponent(id)}`)} compact />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <div className="stack">
          <section className="panel">
            <div className="section-head">
              <h2 className="section-title">
                <ListChecks size={18} /> Lists
              </h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate('/lists')}>
                All lists <ChevronRight size={14} />
              </button>
            </div>
            {lists.length === 0 ? (
              <div className="empty">
                <strong>No checklists yet</strong>
                <span>Shopping, packing, weekend jobs — make one.</span>
              </div>
            ) : (
              <div className="stack-sm">
                {lists.slice(0, 4).map((l) => {
                  const items = itemsRaw.filter((i) => i.list_id === l.id && !i.deleted_at);
                  const open = items.filter((i) => !i.checked).sort((a, b) => (a.sort || 0) - (b.sort || 0));
                  const startIndex = items.findIndex((i) => !i.checked);
                  const peek = items.sort((a, b) => (a.sort || 0) - (b.sort || 0)).slice(0, 3);
                  return (
                    <div key={l.id} className="panel-soft" style={{ padding: 11 }}>
                      <button
                        type="button"
                        onClick={() => navigate(`/lists?list=${encodeURIComponent(l.id)}`)}
                        style={{ background: 'none', border: 'none', padding: 0, width: '100%', display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left', color: 'inherit' }}
                      >
                        <span className="list-tile" style={{ ['--tile-color' as any]: l.color, width: 30, height: 30, fontSize: '0.95rem' }}>
                          {l.icon}
                        </span>
                        <strong style={{ flex: 1, fontWeight: 800 }}>{l.name}</strong>
                        <span className="badge">{open.length} left</span>
                      </button>
                      {peek.length > 0 ? (
                        <div className="stack-sm" style={{ marginTop: 8 }}>
                          {peek.map((it) => (
                            <div key={it.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <button
                                type="button"
                                className={`check-box ${it.checked ? 'checked' : ''}`}
                                style={{ width: 24, height: 24, borderRadius: 8 }}
                                aria-label={it.checked ? `Uncheck ${it.text}` : `Check ${it.text}`}
                                aria-pressed={it.checked}
                                onClick={() => void updateListItem(it.id, { checked: !it.checked })}
                              >
                                <Check size={13} strokeWidth={3} />
                              </button>
                              <span className={`check-text ${it.checked ? 'muted' : ''}`} style={{ fontSize: '0.85rem', fontWeight: 700, textDecoration: it.checked ? 'line-through' : undefined }}>
                                {it.text}
                              </span>
                            </div>
                          ))}
                          {items.length > 3 ? <span className="help">Open the list for all {items.length} items.</span> : null}
                        </div>
                      ) : (
                        <p className="help" style={{ marginTop: 6 }}>
                          Empty — open the list to add items.
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="section-head">
              <h2 className="section-title">
                <CalendarDays size={18} /> Coming up
              </h2>
            </div>
            {upcomingEvents.length === 0 ? (
              <p className="help">No events in the next 7 days{memberFilter ? ' for this person' : ''}.</p>
            ) : (
              <div className="agenda-list">
                {upcomingEvents.map(({ ev, startIso }) => {
                  const cal = calendars.get(ev.calendar_id);
                  const cardKey = `upcoming-${ev.id}-${startIso}`;
                  const hasDescription = typeof ev.description === 'string' && ev.description.trim().length > 0;
                  const notesOpen = expandedEventNotes.has(cardKey);
                  return (
                    <div key={cardKey} className={`agenda-card agenda-event${notesOpen ? ' expanded' : ''}`} style={{ ['--cal-color' as any]: cal?.color || 'var(--teal)' }}>
                      <button type="button" className="agenda-card-main" onClick={() => navigate(`/calendar?event=${encodeURIComponent(ev.id)}`)}>
                        <span className="agenda-time">{ev.all_day ? dateLabel(startIso.slice(0, 10), { weekday: false, day: 'numeric', month: 'short' }) : fmtTime(startIso, tz)}</span>
                        <span className="agenda-info">
                          <span className="agenda-title">{ev.title}</span>
                          <span className="agenda-meta">
                            <span>{ev.all_day ? dateLabel(startIso.slice(0, 10), { weekday: true, day: 'numeric', month: 'short' }) : formatEventWhen({ ...ev, start_at: startIso }, tz).split(' · ')[0]}</span>
                            {ev.location ? <span>· {ev.location}</span> : null}
                          </span>
                        </span>
                      </button>
                      {hasDescription ? (
                        <button type="button" className="agenda-expand" aria-expanded={notesOpen} onClick={(e) => { e.stopPropagation(); toggleEventNotes(cardKey); }}>
                          <ChevronDown size={15} style={{ transform: notesOpen ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
                          {notesOpen ? 'Hide notes' : 'Show notes'}
                        </button>
                      ) : null}
                      {hasDescription && notesOpen ? <div className="agenda-description">{ev.description}</div> : null}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
      {void localTimeStr}
    </>
  );
}
