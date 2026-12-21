import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, Plus, Repeat, X } from 'lucide-react';
import type { CalendarRecord, MemberRecord, StatusRecord, TaskRecord } from '@oppidum/shared';
import { useApp } from '../app/context';
import { db } from '../app/db';
import { updateEvent } from '../app/actions';
import { EventSheet } from '../components/EventSheet';
import { MemberAvatar } from '../components/Avatar';
import { isTaskDone } from '../components/TaskRow';
import {
  addDaysStr,
  addMonthsStr,
  dateLabel,
  dateStrToDate,
  dateTimeInTz,
  describeRRule,
  expandEvent,
  fmtTime,
  localDateStr,
  monthDays,
  monthLabel,
  pad2,
  todayStr,
  weekDays,
  weekdayShort,
} from '../app/time';

type View = 'agenda' | 'month' | 'week' | 'day';
const VIEWS: View[] = ['agenda', 'month', 'week', 'day'];
const HOUR_H = 56;
const HOURS = 24;
const DAY_MS = 86_400_000;

interface Item {
  key: string;
  kind: 'event' | 'task';
  id: string;
  startIso: string;
  endIso: string;
  allDay: boolean;
  ev?: any;
  task?: TaskRecord;
}

interface DragInfo {
  eventId: string;
  startIso: string;
  endIso: string;
  allDay: boolean;
  durationMs: number;
  sourceDay: string;
}

function isHexDark(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return true;
  const n = parseInt(m[1]!, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b < 150;
}

function contrastText(hex: string): string {
  return isHexDark(hex) ? '#FFFCF5' : '#1C2742';
}

function minutesToLabel(min: number): string {
  const m = ((min % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

export function CalendarPage() {
  const navigate = useNavigate();
  const { member, members, tz } = useApp();
  const [params, setParams] = useSearchParams();
  const eventsRaw = (useLiveQuery(() => db.events.toArray(), []) ?? []) as any[];
  const tasksRaw = (useLiveQuery(() => db.tasks.toArray(), []) ?? []) as TaskRecord[];
  const calendarsRaw = (useLiveQuery(() => db.calendars.toArray(), []) ?? []) as CalendarRecord[];
  const statusesRaw = (useLiveQuery(() => db.statuses.toArray(), []) ?? []) as StatusRecord[];
  const calendars = useMemo(() => calendarsRaw.filter((c) => !c.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0)), [calendarsRaw]);
  const statuses = useMemo(() => statusesRaw.filter((s) => !s.deleted_at), [statusesRaw]);
  const calMap = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const memberMap = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);

  const defaultView: View = useMemo(() => (typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches ? 'month' : 'agenda'), []);
  const viewParam = params.get('view');
  const view: View = VIEWS.includes(viewParam as View) ? (viewParam as View) : defaultView;
  const today = todayStr(tz);
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') || '') ? params.get('date')! : today;
  const openEventId = params.get('event');
  const creating = params.get('new') === '1';
  const memberFilter = (params.get('member') || '').split(',').filter(Boolean);
  const tagFilter = (params.get('tag') || '').split(',').filter(Boolean);
  const futureOnly = params.get('future') === '1';
  const repeatOnly = params.get('repeat') === '1';

  const storageKey = `oppidum.cal.hidden.${member?.id || 'anon'}`;
  const [hiddenCalIds, setHiddenCalIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      setHiddenCalIds(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      setHiddenCalIds([]);
    }
  }, [storageKey]);
  const persistHidden = (ids: string[]) => {
    setHiddenCalIds(ids);
    try {
      localStorage.setItem(storageKey, JSON.stringify(ids));
    } catch {
      /* ignore */
    }
  };
  const toggleCalendar = (id: string) => {
    persistHidden(hiddenCalIds.includes(id) ? hiddenCalIds.filter((x) => x !== id) : [...hiddenCalIds, id]);
  };

  const tasksKey = `oppidum.cal.tasks.${member?.id || 'anon'}`;
  const [showTasks, setShowTasks] = useState<boolean>(() => {
    try {
      return localStorage.getItem(tasksKey) !== '0';
    } catch {
      return true;
    }
  });
  const toggleTasks = () => {
    const next = !showTasks;
    setShowTasks(next);
    try {
      localStorage.setItem(tasksKey, next ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  const weekScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view !== 'week' && view !== 'day') return;
    const el = weekScrollRef.current;
    if (!el) return;
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    el.scrollTop = Math.max(0, (hour - 1) * HOUR_H);
  }, [view, anchor, tz]);

  const update = (fn: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params);
    fn(p);
    setParams(p);
  };
  const setView = (v: View) =>
    update((p) => {
      p.set('view', v);
    });
  const toggleMemberFilter = (id: string) =>
    update((p) => {
      const s = new Set(memberFilter);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      if (s.size) p.set('member', [...s].join(','));
      else p.delete('member');
    });
  const toggleTagFilter = (tag: string) =>
    update((p) => {
      const s = new Set(tagFilter);
      if (s.has(tag)) s.delete(tag);
      else s.add(tag);
      if (s.size) p.set('tag', [...s].join(','));
      else p.delete('tag');
    });
  const toggleFutureOnly = () =>
    update((p) => {
      if (futureOnly) p.delete('future');
      else p.set('future', '1');
    });
  const toggleRepeatOnly = () =>
    update((p) => {
      if (repeatOnly) p.delete('repeat');
      else p.set('repeat', '1');
    });
  const clearFilters = () =>
    update((p) => {
      p.delete('member');
      p.delete('tag');
      p.delete('future');
      p.delete('repeat');
    });
  const hasFilters = memberFilter.length > 0 || tagFilter.length > 0 || futureOnly || repeatOnly;

  const shiftDate = (dir: number) => {
    let next = anchor;
    if (view === 'month') next = addMonthsStr(anchor, dir);
    else if (view === 'week') next = addDaysStr(anchor, 7 * dir);
    else if (view === 'day') next = addDaysStr(anchor, dir);
    else next = addDaysStr(anchor, 14 * dir);
    update((p) => {
      p.set('date', next);
    });
  };
  const goToday = () =>
    update((p) => {
      p.delete('date');
    });

  const openEvent = (id: string) =>
    update((p) => {
      p.delete('new');
      p.delete('newStart');
      p.delete('newEnd');
      p.set('event', id);
    });
  const openNewAt = (dateStr: string, minutes = 9 * 60, durationMin = 60) => {
    const m = Math.max(0, Math.min(23 * 60 + 45, Math.round(minutes / 15) * 15));
    const start = dateTimeInTz(dateStr, `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`, tz);
    const end = new Date(new Date(start).getTime() + durationMin * 60_000).toISOString();
    update((p) => {
      p.delete('event');
      p.set('new', '1');
      p.set('newStart', start);
      p.set('newEnd', end);
      p.delete('newAllDay');
      p.delete('title');
    });
  };
  const closeSheet = () =>
    update((p) => {
      p.delete('event');
      p.delete('new');
      p.delete('newStart');
      p.delete('newEnd');
      p.delete('newAllDay');
      p.delete('title');
    });

  // Calendar month/week/day visible range
  const agendaStart = view === 'agenda' && futureOnly && anchor < today ? today : anchor;
  const days: string[] = useMemo(() => {
    if (view === 'month') return monthDays(anchor);
    if (view === 'week') return weekDays(anchor);
    if (view === 'day') return [anchor];
    return Array.from({ length: 14 }, (_, i) => addDaysStr(agendaStart, i));
  }, [view, anchor, agendaStart]);
  const daySet = useMemo(() => new Set(days), [days]);

  const visibleEvents = useMemo(() => {
    return eventsRaw.filter((ev) => {
      if (ev.deleted_at) return false;
      const cal = calMap.get(ev.calendar_id);
      if (!cal || hiddenCalIds.includes(ev.calendar_id)) return false;
      if (memberFilter.length && !memberFilter.some((id) => ev.owner_id === id || (ev.visible_member_ids || []).includes(id))) return false;
      if (tagFilter.length && !(ev.tags || []).some((t: string) => tagFilter.includes(t))) return false;
      if (repeatOnly && !ev.rrule) return false;
      return true;
    });
  }, [eventsRaw, calMap, hiddenCalIds, memberFilter.join(','), tagFilter.join(','), repeatOnly]);

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const ev of eventsRaw) {
      if (ev.deleted_at) continue;
      const cal = calMap.get(ev.calendar_id);
      if (!cal) continue;
      for (const t of ev.tags || []) tags.add(t);
    }
    return [...tags].sort();
  }, [eventsRaw, calMap]);

  const itemsByDay = useMemo(() => {
    const map = new Map<string, Item[]>();
    const push = (dateKey: string, item: Item) => {
      if (!daySet.has(dateKey)) return;
      if (futureOnly && new Date(item.endIso).getTime() < Date.now()) return;
      const list = map.get(dateKey) || [];
      list.push(item);
      map.set(dateKey, list);
    };
    const first = days[0]!;
    const last = days[days.length - 1]!;
    const rangeStart = new Date(new Date(dateTimeInTz(first, '00:00', tz)).getTime() - 36 * 3600_000);
    const rangeEnd = new Date(new Date(dateTimeInTz(addDaysStr(last, 1), '00:00', tz)).getTime() + 36 * 3600_000);

    for (const ev of visibleEvents) {
      const occs = ev.rrule ? expandEvent(ev, rangeStart, rangeEnd) : [new Date(ev.start_at)];
      for (const occ of occs) {
        if (ev.all_day) {
          const startDate = ev.rrule ? occ.toISOString().slice(0, 10) : ev.start_at.slice(0, 10);
          const durDays = Math.max(1, Math.round((new Date(ev.end_at).getTime() - new Date(ev.start_at).getTime()) / DAY_MS));
          for (let d = 0; d < durDays; d++) {
            const key = addDaysStr(startDate, d);
            push(key, {
              key: `${ev.id}-${occ.toISOString()}`,
              kind: 'event',
              id: ev.id,
              startIso: occ.toISOString(),
              endIso: ev.end_at,
              allDay: true,
              ev,
            });
          }
        } else {
          const key = localDateStr(occ.toISOString(), tz);
          const dur = Math.max(15 * 60_000, new Date(ev.end_at).getTime() - new Date(ev.start_at).getTime());
          push(key, {
            key: `${ev.id}-${occ.toISOString()}`,
            kind: 'event',
            id: ev.id,
            startIso: occ.toISOString(),
            endIso: new Date(occ.getTime() + dur).toISOString(),
            allDay: false,
            ev,
          });
        }
      }
    }
    if (showTasks) {
      for (const t of tasksRaw) {
        if (t.deleted_at || t.archived || !t.due_at || t.parent_id) continue;
        if (isTaskDone(t, statuses)) continue;
        if (memberFilter.length && !memberFilter.some((id) => (t.assignees || []).includes(id) || t.owner_id === id)) continue;
        const key = t.all_day ? t.due_at.slice(0, 10) : localDateStr(t.due_at, tz);
        push(key, {
          key: `task-${t.id}`,
          kind: 'task',
          id: t.id,
          startIso: t.due_at,
          endIso: new Date(new Date(t.due_at).getTime() + (t.all_day ? DAY_MS : 30 * 60_000)).toISOString(),
          allDay: !!t.all_day,
          task: t,
        });
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
        return a.startIso.localeCompare(b.startIso);
      });
    }
    return map;
  }, [visibleEvents, tasksRaw, statuses, days.join(','), showTasks, memberFilter.join(','), tz, futureOnly]);

  const recurringEvents = useMemo(() => {
    if (!repeatOnly) return [] as Array<{ ev: any; next: Date | null }>;
    const now = new Date();
    const horizon = new Date(now.getTime() + 5 * 366 * 86_400_000);
    return visibleEvents
      .filter((ev) => !!ev.rrule)
      .map((ev) => {
        let next: Date | null = null;
        try {
          next = expandEvent(ev, now, horizon)[0] || null;
        } catch {
          next = null;
        }
        return { ev, next };
      })
      .sort((a, b) => {
        const at = a.next ? a.next.getTime() : Number.MAX_SAFE_INTEGER;
        const bt = b.next ? b.next.getTime() : Number.MAX_SAFE_INTEGER;
        if (at !== bt) return at - bt;
        return String(a.ev.title || '').localeCompare(String(b.ev.title || ''));
      });
  }, [visibleEvents, repeatOnly]);

  const [expandedCards, setExpandedCards] = useState<Set<string>>(() => new Set());
  const toggleDescription = (key: string) =>
    setExpandedCards((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // Drag & drop (month + week/day)
  const dragRef = useRef<DragInfo | null>(null);
  const resizingRef = useRef<{ eventId: string; startIso: string; startY: number; origEnd: string; durMs: number; moved: boolean } | null>(null);
  const [dropDate, setDropDate] = useState<string | null>(null);
  const [resizePreview, setResizePreview] = useState<{ eventId: string; endIso: string } | null>(null);
  const resizePreviewRef = useRef<{ eventId: string; endIso: string } | null>(null);
  const suppressClickRef = useRef(false);

  const onEventDragStart = (e: React.DragEvent, item: Item) => {
    if (item.kind !== 'event') return;
    const info: DragInfo = {
      eventId: item.id,
      startIso: item.ev.start_at,
      endIso: item.ev.end_at,
      allDay: !!item.ev.all_day,
      durationMs: new Date(item.ev.end_at).getTime() - new Date(item.ev.start_at).getTime(),
      sourceDay: item.allDay ? item.ev.start_at.slice(0, 10) : localDateStr(item.ev.start_at, tz),
    };
    dragRef.current = info;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.id);
  };

  const moveEventByDays = async (info: DragInfo, targetDate: string) => {
    const deltaDays = Math.round((dateStrToDate(targetDate).getTime() - dateStrToDate(info.sourceDay).getTime()) / DAY_MS);
    if (deltaDays === 0) return;
    const newStart = new Date(new Date(info.startIso).getTime() + deltaDays * DAY_MS).toISOString();
    const newEnd = new Date(new Date(info.endIso).getTime() + deltaDays * DAY_MS).toISOString();
    await updateEvent(info.eventId, { start_at: newStart, end_at: newEnd });
  };

  const onDayDrop = async (e: React.DragEvent, dateStr: string) => {
    e.preventDefault();
    const info = dragRef.current;
    dragRef.current = null;
    setDropDate(null);
    if (!info) return;
    await moveEventByDays(info, dateStr);
  };

  const timeFromPointer = (e: React.MouseEvent | React.DragEvent, col: HTMLElement): number => {
    const rect = col.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const ratio = Math.max(0, Math.min(0.9999, y / rect.height));
    return Math.round((ratio * HOURS * 60) / 15) * 15;
  };

  const onTimeColDrop = async (e: React.DragEvent, dateStr: string) => {
    e.preventDefault();
    const col = e.currentTarget as HTMLElement;
    const info = dragRef.current;
    dragRef.current = null;
    setDropDate(null);
    if (!info) return;
    const mins = timeFromPointer(e, col);
    const newStart = dateTimeInTz(dateStr, `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`, tz);
    const newEnd = new Date(new Date(newStart).getTime() + Math.max(15 * 60_000, info.durationMs)).toISOString();
    await updateEvent(info.eventId, { start_at: newStart, end_at: newEnd });
  };

  const startResize = (e: React.PointerEvent, item: Item) => {
    e.preventDefault();
    e.stopPropagation();
    const durMs = Math.max(15 * 60_000, new Date(item.endIso).getTime() - new Date(item.startIso).getTime());
    resizingRef.current = { eventId: item.id, startIso: item.startIso, startY: e.clientY, origEnd: item.endIso, durMs, moved: false };
    const onMove = (ev: PointerEvent) => {
      const r = resizingRef.current;
      if (!r) return;
      const deltaY = ev.clientY - r.startY;
      const deltaMin = Math.round(((deltaY / HOUR_H) * 60) / 15) * 15;
      const newDur = Math.max(15 * 60_000, r.durMs + deltaMin * 60_000);
      r.moved = true;
      const preview = { eventId: r.eventId, endIso: new Date(new Date(r.startIso).getTime() + newDur).toISOString() };
      resizePreviewRef.current = preview;
      setResizePreview(preview);
    };
    const onUp = async () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const r = resizingRef.current;
      resizingRef.current = null;
      const preview = resizePreviewRef.current;
      resizePreviewRef.current = null;
      setResizePreview(null);
      if (!r) return;
      if (r.moved) {
        suppressClickRef.current = true;
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 80);
      }
      if (preview && r.moved && preview.eventId === r.eventId) {
        await updateEvent(r.eventId, { end_at: preview.endIso });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const periodLabel = (() => {
    if (view === 'month') return monthLabel(anchor);
    if (view === 'week') {
      const wd = weekDays(anchor);
      return `${dateLabel(wd[0]!, { weekday: false, day: 'numeric', month: 'short' })} – ${dateLabel(wd[6]!, { weekday: false, day: 'numeric', month: 'short', year: true })}`;
    }
    if (view === 'day') return dateLabel(anchor, { weekday: true, day: 'numeric', month: 'long', year: true });
    return `Next 14 days from ${dateLabel(agendaStart, { weekday: true, day: 'numeric', month: 'short' })}`;
  })();

  const renderAgendaEvent = (
    ev: any,
    itemKey: string,
    opts: { startIso?: string; endIso?: string; allDay?: boolean; metaLead?: any } = {},
  ) => {
    const cal = calMap.get(ev.calendar_id);
    const owner = ev.owner_id ? memberMap.get(ev.owner_id) : null;
    const startIso = opts.startIso || ev.start_at;
    const endIso = opts.endIso || ev.end_at;
    const allDay = opts.allDay ?? !!ev.all_day;
    const hasDescription = typeof ev.description === 'string' && ev.description.trim().length > 0;
    const isOpen = expandedCards.has(itemKey);
    return (
      <div key={itemKey} className={`agenda-card agenda-event${isOpen ? ' expanded' : ''}`} style={{ ['--cal-color' as any]: cal?.color || 'var(--teal)' }}>
        <button type="button" className="agenda-card-main" onClick={() => openEvent(ev.id)}>
          <span className="agenda-time">{allDay ? 'All day' : fmtTime(startIso, tz)}</span>
          <span className="agenda-info">
            <span className="agenda-title">{ev.title}{ev.rrule ? ' ↻' : ''}</span>
            <span className="agenda-meta">
              {opts.metaLead || (allDay ? dateLabel(String(startIso).slice(0, 10), { weekday: false, day: 'numeric', month: 'short' }) : `${fmtTime(startIso, tz)}–${fmtTime(endIso, tz)}`)}
              {ev.location ? <span>· {ev.location}</span> : null}
              {owner ? <MemberAvatar member={owner} title={`Owner: ${owner.name}`} /> : null}
              {(ev.tags || []).map((t: string) => (
                <span key={t} className="badge">
                  #{t}
                </span>
              ))}
            </span>
          </span>
        </button>
        {hasDescription ? (
          <button type="button" className="agenda-expand" aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); toggleDescription(itemKey); }}>
            <ChevronDown size={15} style={{ transform: isOpen ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
            {isOpen ? 'Hide notes' : 'Show notes'}
          </button>
        ) : null}
        {hasDescription && isOpen ? <div className="agenda-description">{ev.description}</div> : null}
      </div>
    );
  };

  const renderPill = (item: Item, opts: { compact?: boolean; draggable?: boolean } = {}) => {
    if (item.kind === 'task') {
      const t = item.task!;
      return (
        <button
          key={item.key}
          type="button"
          className="cal-event cal-task"
          title={`Task: ${t.title}`}
          onClick={(e) => {
            e.stopPropagation();
            navigate(`/tasks?task=${encodeURIComponent(t.id)}`);
          }}
        >
          {t.title}
        </button>
      );
    }
    const ev = item.ev;
    const cal = calMap.get(ev.calendar_id);
    const bg = cal?.color || '#0E8F8B';
    const title = ev.rrule ? `${ev.title} ↻` : ev.title;
    return (
      <button
        key={item.key}
        type="button"
        className="cal-event"
        style={{ background: bg, color: contrastText(bg) }}
        title={`${ev.title}${ev.location ? ' · ' + ev.location : ''}`}
        draggable={opts.draggable !== false}
        onDragStart={(e) => onEventDragStart(e, item)}
        onClick={(e) => {
          e.stopPropagation();
          if (suppressClickRef.current) return;
          openEvent(ev.id);
        }}
      >
        {title}
      </button>
    );
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Calendar</h1>
          <p className="page-sub">One shared family calendar, seen the way each person should see it.</p>
        </div>
        <div className="toolbar">
          <button type="button" className="btn btn-primary" onClick={() => openNewAt(today, Math.max(9 * 60, new Date().getHours() * 60 + 60))}>
            <Plus size={16} /> New event
          </button>
        </div>
      </div>

      <div className="cal-toolbar">
        <div className="cal-nav row-center" style={{ gap: 4 }}>
          <button type="button" className="icon-btn" onClick={() => shiftDate(-1)} aria-label="Previous">
            <ChevronLeft size={18} />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={goToday}>
            Today
          </button>
          <button type="button" className="icon-btn" onClick={() => shiftDate(1)} aria-label="Next">
            <ChevronRight size={18} />
          </button>
        </div>
        <div className="cal-period" style={{ flex: '1 1 220px' }}>
          {periodLabel}
        </div>
        <div className="segmented" role="group" aria-label="Calendar view">
          {VIEWS.map((v) => (
            <button key={v} type="button" className={view === v ? 'active' : ''} aria-pressed={view === v} onClick={() => setView(v)}>
              {v[0]!.toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="cal-layout">
        <aside className="cal-side" aria-label="Calendar controls and filters">
          <div className="cal-side-group">
            <span className="cal-side-label">Calendars</span>
            <div className="calendar-toggles" role="group" aria-label="Calendars shown">
              {calendars.map((c) => {
                const visible = !hiddenCalIds.includes(c.id);
                return (
                  <button key={c.id} type="button" className={`chip ${visible ? 'active' : ''}`} aria-pressed={visible} onClick={() => toggleCalendar(c.id)} title={visible ? `Hide ${c.name}` : `Show ${c.name}`}>
                    {visible ? <span className="chip-dot" style={{ background: c.color }} /> : <EyeOff size={12} />}
                    {c.name}
                  </button>
                );
              })}
              <button type="button" className={`chip ${showTasks ? 'active' : ''}`} aria-pressed={showTasks} onClick={toggleTasks} title="Show dated tasks on the calendar">
                <Eye size={12} /> Tasks
              </button>
              {calendars.length === 0 ? <span className="help">No calendars yet — an admin can add one or connect an external calendar in the admin console.</span> : null}
            </div>
          </div>

          <div className="cal-side-group">
            <span className="cal-side-label">Member</span>
            <div className="chips" role="group" aria-label="Filter calendar by member">
              {members
                .filter((m) => m.active)
                .map((m) => {
                  const active = memberFilter.includes(m.id);
                  return (
                    <button key={m.id} type="button" className={`chip ${active ? 'active' : ''}`} aria-pressed={active} onClick={() => toggleMemberFilter(m.id)}>
                      <span>{m.emoji}</span> {m.name}
                      {m.kind === 'child' ? ' · child' : ''}
                    </button>
                  );
                })}
            </div>
          </div>

          {allTags.length > 0 ? (
            <div className="cal-side-group">
              <span className="cal-side-label">Tags</span>
              <div className="chips" role="group" aria-label="Filter calendar by tag">
                {allTags.map((tag) => (
                  <button key={tag} type="button" className={`chip ${tagFilter.includes(tag) ? 'active' : ''}`} aria-pressed={tagFilter.includes(tag)} onClick={() => toggleTagFilter(tag)}>
                    #{tag}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="cal-side-group">
            <span className="cal-side-label">Filters</span>
            <div className="chips" role="group" aria-label="Event filters">
              <button type="button" className={`chip ${futureOnly ? 'active' : ''}`} aria-pressed={futureOnly} onClick={toggleFutureOnly} title="Hide past events and tasks">
                <Eye size={12} /> Future only
              </button>
              <button type="button" className={`chip ${repeatOnly ? 'active' : ''}`} aria-pressed={repeatOnly} onClick={toggleRepeatOnly} title="Only repeating events — list every series from any time in Agenda">
                <Repeat size={12} /> Repeating only
              </button>
            </div>
          </div>

          {hasFilters ? (
            <div className="filter-bar" aria-label="Active filters">
              <span className="filter-bar-label">Active:</span>
              {memberFilter.map((id) => (
                <button key={id} type="button" className="chip active" onClick={() => toggleMemberFilter(id)}>
                  <MemberAvatar member={memberMap.get(id)} /> {memberMap.get(id)?.name || 'Member'} <X size={12} />
                </button>
              ))}
              {tagFilter.map((tag) => (
                <button key={tag} type="button" className="chip active" onClick={() => toggleTagFilter(tag)}>
                  #{tag} <X size={12} />
                </button>
              ))}
              {futureOnly ? (
                <button type="button" className="chip active" onClick={toggleFutureOnly}>
                  Future only <X size={12} />
                </button>
              ) : null}
              {repeatOnly ? (
                <button type="button" className="chip active" onClick={toggleRepeatOnly}>
                  Repeating only <X size={12} />
                </button>
              ) : null}
              <button type="button" className="chip chip-clear" onClick={clearFilters}>
                Clear all
              </button>
            </div>
          ) : null}
        </aside>

        <div className="cal-main">

      {/* ---------------- Agenda ---------------- */}
      {view === 'agenda' ? (
        <div className="agenda">
          {repeatOnly ? (
            recurringEvents.length === 0 ? (
              <div className="empty">
                <strong>No repeating events</strong>
                <span>No repeating events match these filters. Try clearing member, tag or calendar filters.</span>
              </div>
            ) : (
              <section>
                <div className="agenda-day-label">Repeating events — all time</div>
                <div className="agenda-list">
                  {recurringEvents.map(({ ev, next }) => {
                    const started = dateLabel(String(ev.start_at).slice(0, 10), { weekday: false, day: 'numeric', month: 'short', year: true });
                    const nextLabel = next
                      ? `next ${dateLabel(localDateStr(next.toISOString(), tz), { weekday: true, day: 'numeric', month: 'short', year: true })}`
                      : 'no upcoming occurrence';
                    const metaLead = (
                      <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                        <Repeat size={13} /> {describeRRule(ev.rrule)} · started {started} · {nextLabel}
                      </span>
                    );
                    return renderAgendaEvent(ev, `repeat-${ev.id}`, {
                      startIso: next ? next.toISOString() : ev.start_at,
                      endIso: next ? new Date(next.getTime() + Math.max(60_000, new Date(ev.end_at).getTime() - new Date(ev.start_at).getTime())).toISOString() : ev.end_at,
                      allDay: !!ev.all_day,
                      metaLead,
                    });
                  })}
                </div>
              </section>
            )
          ) : (
            (() => {
              const withItems = days.filter((d) => (itemsByDay.get(d) || []).length > 0);
              if (withItems.length === 0) {
                return (
                  <div className="empty">
                    <strong>Nothing scheduled in these two weeks</strong>
                    <span>Try another date range, clear a filter, or add an event.</span>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => openNewAt(anchor)}>
                      <Plus size={15} /> Add an event
                    </button>
                  </div>
                );
              }
              return withItems.map((d) => (
                <section key={d}>
                  <div className="agenda-day-label">
                    {dateLabel(d, { weekday: true, day: 'numeric', month: 'long' })}
                    {d === today ? <span className="today-tag">Today</span> : null}
                  </div>
                  <div className="agenda-list">
                    {(itemsByDay.get(d) || []).map((item) => {
                      if (item.kind === 'task') {
                        const t = item.task!;
                        return (
                          <button key={item.key} type="button" className="agenda-card agenda-task" onClick={() => navigate(`/tasks?task=${encodeURIComponent(t.id)}`)}>
                            <span className="agenda-time">{item.allDay ? 'All day' : fmtTime(item.startIso, tz)}</span>
                            <span className="agenda-info">
                              <span className="agenda-title">☑ {t.title}</span>
                              <span className="agenda-meta">Task</span>
                            </span>
                          </button>
                        );
                      }
                      return renderAgendaEvent(item.ev, item.key, {
                        startIso: item.startIso,
                        endIso: item.endIso,
                        allDay: item.allDay,
                      });
                    })}
                  </div>
                </section>
              ));
            })()
          )}
        </div>
      ) : null}

      {/* ---------------- Month ---------------- */}
      {view === 'month' ? (
        <div className="cal-month">
          <div className="cal-month-head">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <div key={d}>{d}</div>
            ))}
          </div>
          <div className="cal-month-grid">
            {days.map((d) => {
              const inMonth = d.slice(0, 7) === anchor.slice(0, 7);
              const items = itemsByDay.get(d) || [];
              const shown = items.slice(0, 3);
              return (
                <div
                  key={d}
                  className={`cal-day ${inMonth ? '' : 'out'} ${d === today ? 'today' : ''} ${dropDate === d ? 'drop-target' : ''}`}
                  role="gridcell"
                  aria-label={dateLabel(d, { weekday: true, day: 'numeric', month: 'long' })}
                  onClick={() => openNewAt(d, 9 * 60)}
                  onDragOver={(e) => {
                    if (dragRef.current) {
                      e.preventDefault();
                      if (dropDate !== d) setDropDate(d);
                    }
                  }}
                  onDragLeave={() => {
                    if (dropDate === d) setDropDate(null);
                  }}
                  onDrop={(e) => void onDayDrop(e, d)}
                >
                  <span className="cal-day-num">{Number(d.slice(8, 10))}</span>
                  {shown.map((item) => renderPill(item))}
                  {items.length > 3 ? (
                    <button
                      type="button"
                      className="cal-more"
                      onClick={(e) => {
                        e.stopPropagation();
                        update((p) => {
                          p.set('view', 'day');
                          p.set('date', d);
                        });
                      }}
                    >
                      +{items.length - 3} more
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* ---------------- Week / Day ---------------- */}
      {view === 'week' || view === 'day' ? (
        <div className="cal-week-wrap" ref={weekScrollRef}>
          <div className="cal-week-grid" style={{ ['--cols' as any]: String(days.length) }}>
            <div className="cal-week-corner" />
            {days.map((d) => (
              <div key={`h-${d}`} className={`cal-week-dayhead ${d === today ? 'today' : ''}`}>
                {weekdayShort(d)} <small>{dateLabel(d, { weekday: false, day: 'numeric', month: 'short' })}</small>
              </div>
            ))}
            <div className="cal-week-corner" style={{ top: 35, zIndex: 7, fontSize: '0.58rem', padding: '4px 2px', background: 'var(--surface-2)' }}>
              all day
            </div>
            {days.map((d) => {
              const allDayItems = (itemsByDay.get(d) || []).filter((it) => it.allDay);
              return (
                <div
                  key={`ad-${d}`}
                  className="cal-week-allday-cell"
                  onDragOver={(e) => {
                    if (dragRef.current) e.preventDefault();
                  }}
                  onDrop={(e) => void onDayDrop(e, d)}
                >
                  {allDayItems.map((item) => renderPill(item, { draggable: true }))}
                </div>
              );
            })}
            <div className="cal-week-gutter" style={{ height: HOURS * HOUR_H }}>
              {Array.from({ length: HOURS }, (_, h) =>
                h >= 1 ? (
                  <span key={h} className="cal-hour-label" style={{ top: h * HOUR_H }}>
                    {pad2(h)}:00
                  </span>
                ) : null,
              )}
            </div>
            {days.map((d) => {
              const timed = (itemsByDay.get(d) || []).filter((it) => !it.allDay);
              const now = new Date();
              const nowMin = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now)) * 60 + Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, minute: '2-digit' }).format(now));
              return (
                <div
                  key={`col-${d}`}
                  className={`cal-week-col ${dropDate === d ? 'drop-target' : ''}`}
                  style={{ height: HOURS * HOUR_H }}
                  onClick={(e) => {
                    if (e.target !== e.currentTarget) return;
                    const mins = timeFromPointer(e, e.currentTarget);
                    openNewAt(d, mins, 60);
                  }}
                  onDragOver={(e) => {
                    if (dragRef.current) {
                      e.preventDefault();
                      if (dropDate !== d) setDropDate(d);
                    }
                  }}
                  onDragLeave={() => {
                    if (dropDate === d) setDropDate(null);
                  }}
                  onDrop={(e) => void onTimeColDrop(e, d)}
                >
                  {d === today ? (
                    <div className="cal-now-line" style={{ top: (nowMin / 60) * HOUR_H }}>
                      <span className="cal-now-dot" />
                    </div>
                  ) : null}
                  {timed.map((item) => {
                    const startMs = new Date(item.startIso).getTime();
                    const endMs = new Date(resizePreview?.eventId === item.id && item.kind === 'event' ? resizePreview.endIso : item.endIso).getTime();
                    const startMin = item.allDay
                      ? 0
                      : Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(item.startIso))) * 60 +
                        Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, minute: '2-digit' }).format(new Date(item.startIso)));
                    const startOfDay = new Date(dateTimeInTz(d, '00:00', tz)).getTime();
                    const offsetMin = Math.max(0, (startMs - startOfDay) / 60_000);
                    const durMin = Math.max(15, (endMs - startMs) / 60_000);
                    const top = (offsetMin / 60) * HOUR_H;
                    const height = Math.max(22, (durMin / 60) * HOUR_H);
                    if (item.kind === 'task') {
                      const t = item.task!;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          className="cal-week-event cal-task"
                          style={{ top, height }}
                          title={`Task: ${t.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/tasks?task=${encodeURIComponent(t.id)}`);
                          }}
                        >
                          {fmtTime(item.startIso, tz)} {t.title}
                        </button>
                      );
                    }
                    const ev = item.ev;
                    const cal = calMap.get(ev.calendar_id);
                    const bg = cal?.color || '#0E8F8B';
                    return (
                      <div
                        key={item.key}
                        role="button"
                        tabIndex={0}
                        className="cal-week-event"
                        style={{ top, height, background: bg, color: contrastText(bg) }}
                        draggable
                        onDragStart={(e) => onEventDragStart(e, item)}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (suppressClickRef.current) return;
                          openEvent(ev.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openEvent(ev.id);
                          }
                        }}
                        title={`${ev.title} · ${fmtTime(item.startIso, tz)}–${fmtTime(new Date(startMs + durMin * 60_000).toISOString(), tz)}`}
                      >
                        {ev.title}
                        <span style={{ opacity: 0.85, fontWeight: 700, display: 'block', fontSize: '0.62rem' }}>
                          {fmtTime(item.startIso, tz)}–{fmtTime(new Date(startMs + durMin * 60_000).toISOString(), tz)}
                        </span>
                        <span
                          className="cal-week-resize"
                          aria-hidden="true"
                          onPointerDown={(e) => startResize(e, item)}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {view !== 'agenda' ? (
        <p className="help" style={{ marginTop: 8 }}>
          Tap an empty day or time slot to add an event. On desktop, drag events to move them and drag the bottom edge in Week or Day to resize.{' '}
          {view === 'week' ? 'Week starts Monday.' : ''}
        </p>
      ) : null}

        </div>
      </div>

      {openEventId ? <EventSheet eventId={openEventId} onClose={closeSheet} /> : null}
      {creating ? (
        <EventSheet
          creating
          defaults={{
            ...(params.get('title') ? { title: params.get('title')! } : {}),
            ...(params.get('newStart') ? { start_at: params.get('newStart')! } : {}),
            ...(params.get('newEnd') ? { end_at: params.get('newEnd')! } : {}),
            ...(params.get('newAllDay') === '1' ? { all_day: true } : {}),
          }}
          onClose={closeSheet}
        />
      ) : null}
      {member ? null : null}
    </>
  );
}
