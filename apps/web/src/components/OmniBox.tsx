import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarDays, CheckSquare, CornerDownLeft, ListChecks, Plus, Search } from 'lucide-react';
import { db } from '../app/db';
import { useApp } from '../app/context';
import { parseQuickAdd } from '../app/time';
import { createEvent, createTask } from '../app/actions';
import { toast } from '../app/toast';

interface Row {
  key: string;
  kind: 'action' | 'task' | 'event' | 'list' | 'list_item';
  label: string;
  sub?: string;
  preview?: string;
  badge?: string;
  badgeClass?: string;
  run: () => void;
}

export function OmniBox() {
  const navigate = useNavigate();
  const { member, tz } = useApp();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();

  const search = useLiveQuery(async () => {
    const [tasks, events, lists, items, calendars] = await Promise.all([
      db.tasks.toArray(),
      db.events.toArray(),
      db.lists.toArray(),
      db.list_items.toArray(),
      db.calendars.toArray(),
    ]);
    return {
      tasks: tasks.filter((t) => !t.deleted_at),
      events: events.filter((e) => !e.deleted_at),
      lists: lists.filter((l) => !l.deleted_at),
      items: items.filter((i) => !i.deleted_at),
      calIds: new Set(calendars.filter((c) => !c.deleted_at).map((c) => c.id)),
    };
  }, []);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const close = () => {
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  const rows: Row[] = useMemo(() => {
    if (!trimmed) return [];
    const list: Row[] = [];
    const parsed = parseQuickAdd(trimmed, tz);

    if (member) {
      if (parsed.has_when && parsed.start_at && parsed.end_at) {
        list.push({
          key: 'act-event-parsed',
          kind: 'action',
          label: `Create event: “${parsed.title}”`,
          preview: parsed.preview || undefined,
          badge: 'Event',
          badgeClass: 'create-event',
          run: () => {
            void createEvent(
              { title: parsed.title || trimmed, start_at: parsed.start_at!, end_at: parsed.end_at!, all_day: parsed.all_day },
              member,
              { tz },
            ).then(() => toast(`Event added: ${parsed.title || trimmed}`, 'success'));
            close();
          },
        });
      } else {
        list.push({
          key: 'act-event-editor',
          kind: 'action',
          label: `New event: “${parsed.title}”`,
          preview: 'Opens the event editor — pick date & time',
          badge: 'Event',
          badgeClass: 'create-event',
          run: () => {
            close();
            navigate(`/calendar?new=1&title=${encodeURIComponent(parsed.title || trimmed)}`);
          },
        });
      }
      list.push({
        key: 'act-task',
        kind: 'action',
        label: `Create task: “${trimmed}”`,
        preview: 'Added to To do, assigned to you',
        badge: 'Task',
        badgeClass: 'create-task',
        run: () => {
          createTask({ title: trimmed }, member)
            .then(() => toast(`Task added: ${trimmed}`, 'success'))
            .catch((err) => toast((err instanceof Error && err.message) || `Couldn’t save “${trimmed}” on this device. Check browser storage and try again.`, 'error'));
          close();
        },
      });
    }

    if (lower && search) {
      const tokens = lower.split(/\s+/).filter(Boolean);
      const match = (hay: string) => tokens.every((t) => hay.toLowerCase().includes(t));
      search.tasks
        .filter((t) => match(`${t.title} ${t.notes || ''}`))
        .slice(0, 4)
        .forEach((t) =>
          list.push({
            key: `task-${t.id}`,
            kind: 'task',
            label: t.title,
            sub: 'Task',
            run: () => {
              close();
              navigate(`/tasks?task=${encodeURIComponent(t.id)}`);
            },
          }),
        );
      search.events
        .filter((ev) => match(`${ev.title} ${ev.description || ''} ${ev.location || ''} ${(ev.tags || []).join(' ')}`))
        .slice(0, 4)
        .forEach((ev) =>
          list.push({
            key: `event-${ev.id}`,
            kind: 'event',
            label: ev.title,
            sub: ev.start_at ? `Event · ${ev.start_at.slice(0, 10)}` : 'Event',
            run: () => {
              close();
              navigate(`/calendar?event=${encodeURIComponent(ev.id)}`);
            },
          }),
        );
      search.lists
        .filter((l) => match(l.name))
        .slice(0, 3)
        .forEach((l) =>
          list.push({
            key: `list-${l.id}`,
            kind: 'list',
            label: `${l.icon || '📝'} ${l.name}`,
            sub: 'List',
            run: () => {
              close();
              navigate(`/lists?list=${encodeURIComponent(l.id)}`);
            },
          }),
        );
      search.items
        .filter((i) => match(i.text))
        .slice(0, 4)
        .forEach((i) => {
          list.push({
            key: `item-${i.id}`,
            kind: 'list_item',
            label: i.text,
            sub: 'List item',
            run: () => {
              close();
              navigate(`/lists?list=${encodeURIComponent(i.list_id)}`);
            },
          });
        });
    }
    return list;
  }, [trimmed, lower, search, member, tz, navigate]);

  const parsedPreview = useMemo(() => (trimmed ? parseQuickAdd(trimmed, tz) : null), [trimmed, tz]);

  useEffect(() => {
    // Default the highlight to the most likely explicit action for what was typed.
    if (parsedPreview?.has_when) setHighlight(0);
    else setHighlight(rows.findIndex((r) => r.key === 'act-task') >= 0 ? 1 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimmed]);

  const runRow = (index: number) => {
    const row = rows[index];
    if (row) row.run();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setHighlight((h) => (rows.length ? (h + 1) % rows.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => (rows.length ? (h - 1 + rows.length) % rows.length : 0));
    } else if (e.key === 'Enter') {
      if (!trimmed) return;
      e.preventDefault();
      if (rows.length === 0) return;
      runRow(Math.min(highlight, rows.length - 1));
    } else if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  const showPanel = open && trimmed.length > 0;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

  return (
    <div className={`omnibox ${open ? 'is-focused' : ''}`} ref={wrapRef}>
      <div className="omnibox-field">
        <Search size={18} aria-hidden="true" style={{ color: 'var(--ink-soft)', flex: 'none' }} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="Search or create…"
          aria-label="Search or create"
          aria-expanded={showPanel}
          aria-controls="omnibox-results"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        <span className="omnibox-kbd" aria-hidden="true">
          {isMac ? '⌘K' : 'Ctrl K'}
        </span>
      </div>
      <div className={`omnibox-hint ${trimmed ? '' : 'idle'}`}>
        {trimmed ? (
          parsedPreview?.has_when ? (
            <>
              <CalendarDays size={13} aria-hidden="true" /> Looks like an event · {parsedPreview.preview} — press ↵ on a row to create
            </>
          ) : (
            <>
              <CornerDownLeft size={13} aria-hidden="true" /> Press ↵ on a row. Nothing is created unless you pick it.
            </>
          )
        ) : (
          <>Search tasks, events and lists — or type to create one.</>
        )}
      </div>
      {showPanel ? (
        <div className="omnibox-panel" id="omnibox-results" role="listbox" aria-label="Search and create suggestions">
          {rows.length === 0 ? (
            <div className="omni-empty">Nothing matches “{trimmed}” yet.</div>
          ) : (
            <>
              <div className="omni-group-label">Actions</div>
              {rows
                .map((r, i) => ({ r, i }))
                .filter(({ r }) => r.kind === 'action')
                .map(({ r, i }) => (
                  <button
                    key={r.key}
                    type="button"
                    role="option"
                    aria-selected={highlight === i}
                    className={`omni-row ${highlight === i ? 'highlighted' : ''}`}
                    onMouseEnter={() => setHighlight(i)}
                    onClick={() => runRow(i)}
                  >
                    <Plus size={16} aria-hidden="true" />
                    <span className="omni-label">
                      {r.label}
                      {r.preview ? <span className="help" style={{ display: 'block', fontWeight: 600 }}>{r.preview}</span> : null}
                    </span>
                    {r.badge ? <span className={`omni-kind ${r.badgeClass || ''}`}>{r.badge}</span> : null}
                  </button>
                ))}
              {rows.some((r) => r.kind !== 'action') ? <div className="omni-group-label">Search results</div> : null}
              {rows
                .map((r, i) => ({ r, i }))
                .filter(({ r }) => r.kind !== 'action')
                .map(({ r, i }) => (
                  <button
                    key={r.key}
                    type="button"
                    role="option"
                    aria-selected={highlight === i}
                    className={`omni-row ${highlight === i ? 'highlighted' : ''}`}
                    onMouseEnter={() => setHighlight(i)}
                    onClick={() => runRow(i)}
                  >
                    {r.kind === 'task' ? (
                      <CheckSquare size={16} aria-hidden="true" />
                    ) : r.kind === 'event' ? (
                      <CalendarDays size={16} aria-hidden="true" />
                    ) : (
                      <ListChecks size={16} aria-hidden="true" />
                    )}
                    <span className="omni-label">{r.label}</span>
                    <span className="omni-kind">{r.sub}</span>
                  </button>
                ))}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

