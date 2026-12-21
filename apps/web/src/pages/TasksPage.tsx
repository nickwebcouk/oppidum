import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { LayoutGrid, List as ListIcon, Plus, X } from 'lucide-react';
import type { CategoryRecord, LabelRecord, StatusRecord, TaskRecord } from '@oppidum/shared';
import { useApp } from '../app/context';
import { db } from '../app/db';
import { TaskRow } from '../components/TaskRow';
import { TaskSheet } from '../components/TaskSheet';
import { MemberAvatar, memberName } from '../components/Avatar';

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

function sortTasks(a: TaskRecord, b: TaskRecord): number {
  const ad = a.due_at ? new Date(a.due_at).getTime() : Infinity;
  const bd = b.due_at ? new Date(b.due_at).getTime() : Infinity;
  if (ad !== bd) return ad - bd;
  const ap = PRIORITY_RANK[a.priority] ?? 4;
  const bp = PRIORITY_RANK[b.priority] ?? 4;
  if (ap !== bp) return ap - bp;
  return (a.sort_order || 0) - (b.sort_order || 0);
}

export function TasksPage() {
  const { member, members } = useApp();
  const [params, setParams] = useSearchParams();
  const tasksRaw = (useLiveQuery(() => db.tasks.toArray(), []) ?? []) as TaskRecord[];
  const statusesRaw = (useLiveQuery(() => db.statuses.toArray(), []) ?? []) as StatusRecord[];
  const labelsRaw = (useLiveQuery(() => db.labels.toArray(), []) ?? []) as LabelRecord[];
  const categoriesRaw = (useLiveQuery(() => db.categories.toArray(), []) ?? []) as CategoryRecord[];
  const statuses = useMemo(() => statusesRaw.filter((s) => !s.deleted_at).sort((a, b) => a.sort - b.sort), [statusesRaw]);
  const labels = useMemo(() => labelsRaw.filter((l) => !l.deleted_at).sort((a, b) => a.name.localeCompare(b.name)), [labelsRaw]);
  const categories = useMemo(
    () => categoriesRaw.filter((c) => !c.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.name.localeCompare(b.name)),
    [categoriesRaw],
  );
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const view = params.get('view') === 'list' ? 'list' : 'board';
  const group = params.get('group') === 'category' ? 'category' : 'status';
  const openTaskId = params.get('task');
  const creating = params.get('new') === '1';
  const newStatus = params.get('newStatus');
  const newCategory = params.get('newCategory');
  const memberFilter = (params.get('member') || '').split(',').filter(Boolean);
  const labelFilter = params.get('label') || '';
  const categoryFilter = params.get('category') || '';
  const priorityFilter = params.get('priority') || '';
  const statusFilter = params.get('status') || '';

  const update = (fn: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params);
    fn(p);
    setParams(p);
  };
  const toggleMember = (id: string) => {
    update((p) => {
      const cur = new Set(memberFilter);
      if (cur.has(id)) cur.delete(id);
      else cur.add(id);
      if (cur.size) p.set('member', [...cur].join(','));
      else p.delete('member');
    });
  };
  const clearFilters = () => update((p) => ['member', 'label', 'category', 'priority', 'status'].forEach((k) => p.delete(k)));
  const openSheet = (id: string) =>
    update((p) => {
      p.delete('new');
      p.delete('newStatus');
      p.delete('newCategory');
      p.set('task', id);
    });
  const openNew = (statusId?: string, categoryId?: string | null) =>
    update((p) => {
      p.delete('task');
      p.set('new', '1');
      if (statusId) p.set('newStatus', statusId);
      else p.delete('newStatus');
      if (categoryId) p.set('newCategory', categoryId);
      else p.delete('newCategory');
    });
  const closeSheet = () =>
    update((p) => {
      p.delete('task');
      p.delete('new');
      p.delete('newStatus');
      p.delete('newCategory');
    });

  const topTasks = tasksRaw.filter((t) => !t.deleted_at && !t.archived && !t.parent_id);
  const effectiveCategoryId = (t: TaskRecord) => (t.category_id && categoryMap.has(t.category_id) ? t.category_id : null);
  const filtered = topTasks.filter((t) => {
    if (memberFilter.length && !memberFilter.some((id) => (t.assignees || []).includes(id) || t.owner_id === id)) return false;
    if (labelFilter && !(t.labels || []).includes(labelFilter)) return false;
    if (categoryFilter) {
      const cat = effectiveCategoryId(t);
      if (categoryFilter === '__none__') {
        if (cat) return false;
      } else if (cat !== categoryFilter) return false;
    }
    if (priorityFilter && t.priority !== priorityFilter) return false;
    if (statusFilter && t.status_id !== statusFilter) return false;
    return true;
  });

  const hasFilters = !!(memberFilter.length || labelFilter || categoryFilter || priorityFilter || statusFilter);
  const doneIds = new Set(statuses.filter((s) => s.category === 'done').map((s) => s.id));
  const openCount = topTasks.filter((t) => !doneIds.has(t.status_id)).length;
  const doneCount = topTasks.length - openCount;
  const shownStatuses = statuses.filter((s) => !statusFilter || s.id === statusFilter);

  const categoryGroups = [
    ...categories.map((c) => ({
      key: c.id,
      name: c.name,
      color: c.color,
      icon: c.icon || '📁',
      tasks: filtered.filter((t) => effectiveCategoryId(t) === c.id).sort(sortTasks),
    })),
    ...(filtered.some((t) => !effectiveCategoryId(t))
      ? [
          {
            key: '__none__',
            name: 'No category',
            color: 'var(--ink-soft)',
            icon: '📁',
            tasks: filtered.filter((t) => !effectiveCategoryId(t)).sort(sortTasks),
          },
        ]
      : []),
  ];

  const newDefaults = useMemo(() => {
    const d: Record<string, any> = {};
    if (newStatus) d.status_id = newStatus;
    if (newCategory) d.category_id = newCategory;
    return Object.keys(d).length ? d : undefined;
  }, [newStatus, newCategory]);
  const sheetOpen = !!openTaskId || creating;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Tasks</h1>
          <p className="page-sub">
            {openCount} open · {doneCount} done{hasFilters ? ` · ${filtered.length} matching` : ''}
          </p>
        </div>
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Task view">
            <button
              type="button"
              className={view === 'board' ? 'active' : ''}
              aria-pressed={view === 'board'}
              onClick={() =>
                update((p) => {
                  p.set('view', 'board');
                })
              }
            >
              <LayoutGrid size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} /> Board
            </button>
            <button
              type="button"
              className={view === 'list' ? 'active' : ''}
              aria-pressed={view === 'list'}
              onClick={() =>
                update((p) => {
                  p.set('view', 'list');
                })
              }
            >
              <ListIcon size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} /> List
            </button>
          </div>
          <label htmlFor="task-group" className="small" style={{ fontWeight: 800, color: 'var(--ink-soft)' }}>
            Group
          </label>
          <select
            id="task-group"
            className="input input-sm"
            style={{ width: 'auto' }}
            value={group}
            onChange={(e) =>
              update((p) => {
                if (e.target.value === 'category') p.set('group', 'category');
                else p.delete('group');
              })
            }
          >
            <option value="status">Status</option>
            <option value="category">Category / work stream</option>
          </select>
          <button type="button" className="btn btn-primary" onClick={() => openNew()}>
            <Plus size={16} /> New task
          </button>
        </div>
      </div>

      <div className="chips" style={{ marginBottom: 10 }} role="group" aria-label="Filter tasks by member">
        <span className="label" style={{ marginRight: 2 }}>
          Member
        </span>
        {members
          .filter((m) => m.active)
          .map((m) => {
            const active = memberFilter.includes(m.id);
            return (
              <button key={m.id} type="button" className={`chip ${active ? 'active' : ''}`} aria-pressed={active} onClick={() => toggleMember(m.id)}>
                <span>{m.emoji}</span> {m.name}
                {m.kind === 'child' ? ' · child' : ''}
              </button>
            );
          })}
        <span className="toolbar-spacer" />
        <select
          className="input input-sm"
          style={{ width: 'auto', minHeight: 34 }}
          aria-label="Filter by label"
          value={labelFilter}
          onChange={(e) =>
            update((p) => {
              if (e.target.value) p.set('label', e.target.value);
              else p.delete('label');
            })
          }
        >
          <option value="">Any label</option>
          {labels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <select
          className="input input-sm"
          style={{ width: 'auto', minHeight: 34 }}
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) =>
            update((p) => {
              if (e.target.value) p.set('category', e.target.value);
              else p.delete('category');
            })
          }
        >
          <option value="">Any category</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.icon || '📁'} {c.name}
            </option>
          ))}
          <option value="__none__">No category</option>
        </select>
        <select
          className="input input-sm"
          style={{ width: 'auto', minHeight: 34 }}
          aria-label="Filter by priority"
          value={priorityFilter}
          onChange={(e) =>
            update((p) => {
              if (e.target.value) p.set('priority', e.target.value);
              else p.delete('priority');
            })
          }
        >
          <option value="">Any priority</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
          <option value="none">None</option>
        </select>
        <select
          className="input input-sm"
          style={{ width: 'auto', minHeight: 34 }}
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) =>
            update((p) => {
              if (e.target.value) p.set('status', e.target.value);
              else p.delete('status');
            })
          }
        >
          <option value="">Any status</option>
          {statuses.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>

      {hasFilters ? (
        <div className="filter-bar" aria-label="Active filters">
          <span className="filter-bar-label">Filters:</span>
          {memberFilter.map((id) => {
            const m = members.find((x) => x.id === id);
            return (
              <button key={id} type="button" className="chip active" onClick={() => toggleMember(id)} aria-label={`Remove ${m?.name || 'member'} filter`}>
                {m ? <MemberAvatar member={m} /> : null} {m?.name || memberName(new Map(members.map((x) => [x.id, x])), id)} <X size={12} />
              </button>
            );
          })}
          {labelFilter ? (
            <button
              type="button"
              className="chip active"
              onClick={() =>
                update((p) => {
                  p.delete('label');
                })
              }
            >
              Label: {labels.find((l) => l.id === labelFilter)?.name || 'Label'} <X size={12} />
            </button>
          ) : null}
          {categoryFilter ? (
            <button
              type="button"
              className="chip active"
              onClick={() =>
                update((p) => {
                  p.delete('category');
                })
              }
            >
              Category:{' '}
              {categoryFilter === '__none__'
                ? 'No category'
                : (() => {
                    const c = categories.find((x) => x.id === categoryFilter);
                    return c ? `${c.icon || '📁'} ${c.name}` : 'Category';
                  })()}{' '}
              <X size={12} />
            </button>
          ) : null}
          {priorityFilter ? (
            <button
              type="button"
              className="chip active"
              onClick={() =>
                update((p) => {
                  p.delete('priority');
                })
              }
            >
              Priority: {priorityFilter} <X size={12} />
            </button>
          ) : null}
          {statusFilter ? (
            <button
              type="button"
              className="chip active"
              onClick={() =>
                update((p) => {
                  p.delete('status');
                })
              }
            >
              Status: {statuses.find((s) => s.id === statusFilter)?.name || 'Status'} <X size={12} />
            </button>
          ) : null}
          <button type="button" className="chip chip-clear" onClick={clearFilters}>
            Clear all
          </button>
        </div>
      ) : null}

      {group === 'category' && categories.length === 0 ? (
        <p className="help" style={{ marginBottom: 10 }}>
          No categories yet. An admin can add work streams like Kitchen, DIY or Christmas presents in Admin → Categories.
        </p>
      ) : null}

      {topTasks.length === 0 ? (
        <div className="empty">
          <strong>Nothing on the board yet</strong>
          <span>Add the first thing that needs doing — it works offline too.</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openNew()}>
            <Plus size={15} /> New task
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty">
          <strong>No tasks match those filters</strong>
          <span>Try another member or clear the filters to see everything.</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
            Clear filters
          </button>
        </div>
      ) : view === 'board' ? (
        <div className="board" aria-label="Task board">
          {group === 'category'
            ? categoryGroups.map((g) => (
                <section key={g.key} className="board-col" aria-label={`${g.name} tasks`}>
                  <div className="board-col-head">
                    {g.key === '__none__' ? (
                      <span className="status-dot" style={{ background: g.color }} />
                    ) : (
                      <span aria-hidden="true">{g.icon}</span>
                    )}
                    {g.name}
                    <span className="status-count">{g.tasks.length}</span>
                  </div>
                  {g.tasks.map((t) => (
                    <TaskRow key={t.id} task={t} statuses={statuses} onOpen={openSheet} showCategory={false} showStatus />
                  ))}
                  <button type="button" className="board-add" onClick={() => openNew(undefined, g.key === '__none__' ? null : g.key)}>
                    <Plus size={14} /> Add task
                  </button>
                </section>
              ))
            : shownStatuses.map((s) => {
                const colTasks = filtered.filter((t) => t.status_id === s.id).sort(sortTasks);
                return (
                  <section key={s.id} className="board-col" aria-label={`${s.name} tasks`}>
                    <div className="board-col-head">
                      <span className="status-dot" style={{ background: s.color }} />
                      {s.name}
                      <span className="status-count">{colTasks.length}</span>
                    </div>
                    {colTasks.map((t) => (
                      <TaskRow key={t.id} task={t} statuses={statuses} onOpen={openSheet} />
                    ))}
                    <button type="button" className="board-add" onClick={() => openNew(s.id)}>
                      <Plus size={14} /> Add task
                    </button>
                  </section>
                );
              })}
        </div>
      ) : (
        <div className="stack">
          {group === 'category'
            ? categoryGroups.map((g) => {
                if (g.tasks.length === 0) return null;
                return (
                  <section key={g.key}>
                    <div className="section-head">
                      <h2 className="section-title">
                        {g.key === '__none__' ? (
                          <span className="status-dot" style={{ background: g.color }} />
                        ) : (
                          <span aria-hidden="true">{g.icon}</span>
                        )}{' '}
                        {g.name} <span className="badge">{g.tasks.length}</span>
                      </h2>
                    </div>
                    <div className="task-list">
                      {g.tasks.map((t) => (
                        <TaskRow key={t.id} task={t} statuses={statuses} onOpen={openSheet} showCategory={false} showStatus />
                      ))}
                    </div>
                  </section>
                );
              })
            : shownStatuses.map((s) => {
                const colTasks = filtered.filter((t) => t.status_id === s.id).sort(sortTasks);
                if (colTasks.length === 0) return null;
                return (
                  <section key={s.id}>
                    <div className="section-head">
                      <h2 className="section-title">
                        <span className="status-dot" style={{ background: s.color }} /> {s.name} <span className="badge">{colTasks.length}</span>
                      </h2>
                    </div>
                    <div className="task-list">
                      {colTasks.map((t) => (
                        <TaskRow key={t.id} task={t} statuses={statuses} onOpen={openSheet} />
                      ))}
                    </div>
                  </section>
                );
              })}
        </div>
      )}

      {sheetOpen ? (
        openTaskId ? (
          <TaskSheet taskId={openTaskId} onClose={closeSheet} onOpenTask={openSheet} />
        ) : (
          <TaskSheet taskId={null} creating onClose={closeSheet} onOpenTask={openSheet} defaults={newDefaults} />
        )
      ) : null}
      {member ? null : null}
    </>
  );
}
