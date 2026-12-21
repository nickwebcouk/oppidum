import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUpRight, Check, ListChecks, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { CategoryRecord, ListItemRecord, ListRecord } from '@oppidum/shared';
import { SWATCHES, newId } from '@oppidum/shared';
import { useApp } from '../app/context';
import { db } from '../app/db';
import {
  createList,
  createListItem,
  createTask,
  deleteListItem,
  deleteList,
  updateList,
  updateListItem,
} from '../app/actions';
import { Sheet } from '../components/Sheet';
import { QuickAddForm } from '../components/QuickAddForm';
import { toast } from '../app/toast';

const ICONS = ['🛒', '🧺', '🧳', '🎒', '🏠', '🎁', '📚', '🍽️', '🧹', '📝', '🚗', '🌱'];

export function ListsPage() {
  const { member } = useApp();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const listsRaw = (useLiveQuery(() => db.lists.toArray(), []) ?? []) as ListRecord[];
  const itemsRaw = (useLiveQuery(() => db.list_items.toArray(), []) ?? []) as ListItemRecord[];
  const categoriesRaw = (useLiveQuery(() => db.categories.toArray(), []) ?? []) as CategoryRecord[];
  const lists = useMemo(() => listsRaw.filter((l) => !l.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0)), [listsRaw]);
  const categories = useMemo(
    () => categoriesRaw.filter((c) => !c.deleted_at).sort((a, b) => (a.sort || 0) - (b.sort || 0) || a.name.localeCompare(b.name)),
    [categoriesRaw],
  );
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const paramId = params.get('list');
  const selected = lists.find((l) => l.id === paramId) || lists[0] || null;
  const selectedId = selected?.id || null;

  const [newText, setNewText] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editQty, setEditQty] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [listEditor, setListEditor] = useState<{ mode: 'new' | 'edit'; id?: string } | null>(null);
  const [listName, setListName] = useState('');
  const [listIcon, setListIcon] = useState('📝');
  const [listColor, setListColor] = useState<string>(SWATCHES[4].value);
  const [confirmListDelete, setConfirmListDelete] = useState(false);

  useEffect(() => {
    setEditingItemId(null);
    setNewText('');
    setNewCategory('');
    setAddingCategory(false);
  }, [selectedId]);

  const items = useMemo(() => {
    if (!selectedId) return [];
    const own = itemsRaw.filter((i) => i.list_id === selectedId && !i.deleted_at);
    const unchecked = own.filter((i) => !i.checked).sort((a, b) => (a.sort || 0) - (b.sort || 0));
    const checked = own.filter((i) => i.checked).sort((a, b) => (b.checked_at || '').localeCompare(a.checked_at || ''));
    return [...unchecked, ...checked];
  }, [itemsRaw, selectedId]);

  const categoryForItem = (it: ListItemRecord): CategoryRecord | null => {
    if (!it.category_id) return null;
    return categoryMap.get(it.category_id) || null;
  };
  const useCategoryGroups = items.some((it) => !!categoryForItem(it));
  const itemGroups = (() => {
    if (!useCategoryGroups) return [];
    const groups = categories
      .map((c) => ({
        key: c.id,
        name: c.name,
        color: c.color,
        icon: c.icon || '📁',
        items: items.filter((it) => it.category_id === c.id),
      }))
      .filter((g) => g.items.length > 0);
    const uncategorised = items.filter((it) => !categoryForItem(it));
    if (uncategorised.length > 0) {
      groups.push({ key: '__none__', name: 'No category', color: 'var(--ink-soft)', icon: '📁', items: uncategorised });
    }
    return groups;
  })();

  const selectList = (id: string) => {
    const p = new URLSearchParams(params);
    p.set('list', id);
    setParams(p);
  };

  const openNewList = () => {
    setListName('');
    setListIcon('📝');
    setListColor(SWATCHES[4].value);
    setConfirmListDelete(false);
    setListEditor({ mode: 'new' });
  };
  const openEditList = (l: ListRecord) => {
    setListName(l.name);
    setListIcon(l.icon || '📝');
    setListColor(l.color || SWATCHES[4].value);
    setConfirmListDelete(false);
    setListEditor({ mode: 'edit', id: l.id });
  };
  const saveList = async () => {
    if (!listName.trim() || !member || !listEditor) return;
    if (listEditor.mode === 'new') {
      const rec = await createList({ name: listName.trim(), color: listColor, icon: listIcon }, member);
      setListEditor(null);
      selectList(rec.id);
      toast(`List created: ${rec.name}`, 'success');
    } else if (listEditor.id) {
      await updateList(listEditor.id, { name: listName.trim(), color: listColor, icon: listIcon });
      setListEditor(null);
      toast('List updated', 'success');
    }
  };
  const removeList = async () => {
    if (!listEditor?.id) return;
    await deleteList(listEditor.id);
    setListEditor(null);
    const p = new URLSearchParams(params);
    p.delete('list');
    setParams(p);
    toast('List deleted', 'success');
  };

  const addItem = async () => {
    if (!selectedId || !newText.trim()) return;
    const text = newText.trim();
    setNewText('');
    await createListItem(selectedId, text, { category_id: newCategory || null });
  };

  const startEditItem = (it: ListItemRecord) => {
    setEditingItemId(it.id);
    setEditText(it.text);
    setEditQty(it.qty || '');
    setEditNote(it.note || '');
    setEditCategory(it.category_id || '');
  };
  const saveItem = async () => {
    if (!editingItemId || !editText.trim()) return;
    await updateListItem(editingItemId, {
      text: editText.trim(),
      qty: editQty.trim(),
      note: editNote.trim(),
      category_id: editCategory || null,
    });
    setEditingItemId(null);
  };
  const promote = async (it: ListItemRecord) => {
    if (!member || !selected) return;
    const task = await createTask(
      {
        title: it.text,
        notes: [it.qty ? `Quantity: ${it.qty}` : '', it.note, `Promoted from “${selected.name}”.`].filter(Boolean).join('\n'),
        assignees: [],
        category_id: it.category_id || null,
      },
      member,
    );
    if (it.checked) await updateListItem(it.id, { checked: false });
    await deleteListItem(it.id);
    setEditingItemId(null);
    toast(`Task created: ${task.title}`, 'success');
  };

  const checkedItems = items.filter((i) => i.checked);
  const renderItem = (it: ListItemRecord) => {
    const editing = editingItemId === it.id;
    return (
      <div key={it.id} className={`check-item ${it.checked ? 'done' : ''}`} style={{ flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, width: '100%' }}>
          <button
            type="button"
            className={`check-box ${it.checked ? 'checked' : ''}`}
            aria-label={it.checked ? `Uncheck ${it.text}` : `Check ${it.text}`}
            aria-pressed={it.checked}
            onClick={() => void updateListItem(it.id, { checked: !it.checked })}
          >
            <Check size={16} strokeWidth={3} />
          </button>
          <button type="button" className="check-main" onClick={() => (editing ? setEditingItemId(null) : startEditItem(it))} aria-expanded={editing}>
            <span className="check-text">
              {it.text}
              {it.qty ? <span className="check-qty">{it.qty}</span> : null}
            </span>
            {it.note ? <span className="check-note" style={{ display: 'block' }}>{it.note}</span> : null}
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 36, height: 36, borderRadius: 12 }}
            aria-label={`Turn ${it.text} into a task`}
            title="Promote to task"
            onClick={() => void promote(it)}
          >
            <ArrowUpRight size={16} />
          </button>
        </div>
        {editing ? (
          <div className="stack-sm" style={{ width: '100%', paddingLeft: 40 }}>
            <input className="input input-sm" value={editText} onChange={(e) => setEditText(e.target.value)} aria-label="Item text" autoFocus />
            <div className="row">
              {categories.length > 0 ? (
                <div className="field" style={{ flex: '0 1 180px' }}>
                  <label htmlFor={`cat-${it.id}`}>Category</label>
                  <select id={`cat-${it.id}`} className="input input-sm" value={editCategory} onChange={(e) => setEditCategory(e.target.value)}>
                    <option value="">No category</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.icon || '📁'} {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="field" style={{ flex: '0 1 110px' }}>
                <label htmlFor={`qty-${it.id}`}>Qty</label>
                <input id={`qty-${it.id}`} className="input input-sm" value={editQty} onChange={(e) => setEditQty(e.target.value)} placeholder="e.g. 2" />
              </div>
              <div className="field">
                <label htmlFor={`note-${it.id}`}>Note</label>
                <input id={`note-${it.id}`} className="input input-sm" value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder="Optional note" />
              </div>
            </div>
            <div className="chips">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveItem()} disabled={!editText.trim()}>
                Save item
              </button>
              <button
                type="button"
                className="btn btn-quiet-danger btn-sm"
                onClick={() => {
                  void deleteListItem(it.id);
                  setEditingItemId(null);
                }}
              >
                <Trash2 size={14} /> Remove
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingItemId(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const clearChecked = async () => {
    for (const it of checkedItems) await deleteListItem(it.id);
    toast(`${checkedItems.length} checked ${checkedItems.length === 1 ? 'item' : 'items'} cleared`, 'success');
  };
  const resetList = async () => {
    for (const it of checkedItems) await updateListItem(it.id, { checked: false });
    toast('List reset', 'success');
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Lists</h1>
          <p className="page-sub">Shared checklists for the whole household.</p>
        </div>
        <div className="toolbar">
          <button type="button" className="btn btn-primary" onClick={openNewList}>
            <Plus size={16} /> New list
          </button>
        </div>
      </div>

      {lists.length === 0 ? (
        <div className="empty">
          <strong>No lists yet</strong>
          <span>Shopping, packing, weekend jobs — start the first one.</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={openNewList}>
            <Plus size={15} /> New list
          </button>
        </div>
      ) : (
        <div className="lists-layout">
          <nav className="list-tabs" aria-label="Lists">
            {lists.map((l) => {
              const own = itemsRaw.filter((i) => i.list_id === l.id && !i.deleted_at);
              const open = own.filter((i) => !i.checked).length;
              const active = l.id === selectedId;
              return (
                <button key={l.id} type="button" className={`list-tab ${active ? 'active' : ''}`} aria-current={active ? 'true' : undefined} onClick={() => selectList(l.id)}>
                  <span className="list-tile" style={{ ['--tile-color' as any]: l.color }}>
                    {l.icon || '📝'}
                  </span>
                  <span style={{ minWidth: 0, flex: 1 }}>
                    {l.name}
                    <small>
                      {open} left{own.length ? ` · ${own.length} total` : ''}
                    </small>
                  </span>
                </button>
              );
            })}
          </nav>

          <section className="panel">
            {!selected ? (
              <div className="empty">
                <strong>Pick a list</strong>
              </div>
            ) : (
              <>
                <div className="section-head" style={{ alignItems: 'flex-start' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span className="list-tile" style={{ ['--tile-color' as any]: selected.color }}>
                      {selected.icon || '📝'}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <h2 className="section-title" style={{ fontSize: '1.35rem' }}>
                        {selected.name}
                      </h2>
                      <p className="help">
                        {checkedItems.length} checked of {items.length}
                      </p>
                    </div>
                  </div>
                  <button type="button" className="icon-btn" aria-label={`Edit list ${selected.name}`} onClick={() => openEditList(selected)}>
                    <Pencil size={17} />
                  </button>
                </div>

                <div className="stack-sm" style={{ marginBottom: 12 }}>
                  <form
                    className="add-item-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void addItem();
                    }}
                  >
                    <input
                      className="input"
                      placeholder={`Add to ${selected.name}…`}
                      aria-label={`Add item to ${selected.name}`}
                      value={newText}
                      onChange={(e) => setNewText(e.target.value)}
                      maxLength={500}
                    />
                    <button type="submit" className="btn btn-primary" disabled={!newText.trim()} aria-label="Add item">
                      <Plus size={17} />
                    </button>
                  </form>
                  <div className="row-center" style={{ gap: 8 }}>
                    {categories.length > 0 ? (
                      <select
                        className="input input-sm"
                        aria-label="Category for new item"
                        title="Category for new item"
                        value={newCategory}
                        onChange={(e) => setNewCategory(e.target.value)}
                        style={{ flex: '1 1 180px', minWidth: 120 }}
                      >
                        <option value="">No category</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.icon || '📁'} {c.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="help" style={{ margin: 0, flex: '1 1 160px' }}>
                        Group items by category if you like.
                      </span>
                    )}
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
                        setNewCategory(cat.id);
                      }}
                    />
                  ) : null}
                </div>

                {items.length === 0 ? (
                  <div className="empty">
                    <strong>Nothing here yet</strong>
                    <span>Type above and press Enter to add the first item.</span>
                  </div>
                ) : useCategoryGroups ? (
                  <div className="stack-sm">
                    {itemGroups.map((g) => (
                      <div key={g.key} className="list-category-group">
                        <div className="list-category-head">
                          {g.key === '__none__' ? (
                            <span className="chip-dot" style={{ background: g.color }} />
                          ) : (
                            <span aria-hidden="true">{g.icon}</span>
                          )}
                          <span>{g.name}</span>
                          <span className="badge">{g.items.length}</span>
                        </div>
                        <div className="checklist">{g.items.map(renderItem)}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="checklist">{items.map(renderItem)}</div>
                )}

                <div className="toolbar" style={{ marginTop: 14 }}>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={checkedItems.length === 0} onClick={() => void clearChecked()}>
                    <Trash2 size={14} /> Clear checked ({checkedItems.length})
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={checkedItems.length === 0} onClick={() => void resetList()}>
                    <RotateCcw size={14} /> Reset list
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      <Sheet
        open={!!listEditor}
        onClose={() => setListEditor(null)}
        title={listEditor?.mode === 'new' ? 'New list' : 'Edit list'}
        icon={<ListChecks size={19} />}
        footer={
          <>
            {listEditor?.mode === 'edit' ? (
              confirmListDelete ? (
                <>
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeList()}>
                    <Trash2 size={15} /> Really delete list?
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmListDelete(false)}>
                    Keep it
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmListDelete(true)}>
                  <Trash2 size={15} /> Delete list
                </button>
              )
            ) : null}
            <div className="toolbar-spacer" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setListEditor(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={!listName.trim()} onClick={() => void saveList()}>
              {listEditor?.mode === 'new' ? 'Create list' : 'Save list'}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="list-name">Name</label>
          <input id="list-name" className="input" value={listName} onChange={(e) => setListName(e.target.value)} placeholder="e.g. Shopping" maxLength={80} autoFocus />
        </div>
        <div className="field">
          <span className="label">Icon</span>
          <div className="chips" role="group" aria-label="List icon">
            {ICONS.map((ic) => (
              <button key={ic} type="button" className={`chip ${listIcon === ic ? 'active' : ''}`} aria-pressed={listIcon === ic} onClick={() => setListIcon(ic)} style={{ fontSize: '1rem', padding: '4px 9px' }}>
                {ic}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="label">Colour</span>
          <div className="chips" role="group" aria-label="List colour">
            {SWATCHES.map((s) => (
              <button
                key={s.value}
                type="button"
                className="chip"
                aria-label={s.name}
                aria-pressed={listColor === s.value}
                onClick={() => setListColor(s.value)}
                style={{
                  width: 32,
                  height: 32,
                  padding: 0,
                  background: s.value,
                  borderColor: listColor === s.value ? 'var(--ink)' : 'transparent',
                  boxShadow: listColor === s.value ? '0 0 0 2px var(--surface), 0 0 0 4px var(--ink)' : undefined,
                }}
              />
            ))}
          </div>
        </div>
        <p className="help">Lists are shared with every adult in the household. Promote any item to a task with the ↗ button.</p>
      </Sheet>
    </>
  );
}
