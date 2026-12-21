import { newId } from '@oppidum/shared';
import {
  createEntity,
  getEntity,
  qAll,
  softDeleteEntity,
  updateEntity,
} from './db.ts';
import { badRequest, conflict, forbidden, notFound } from './errors.ts';
import { notifyMany } from './notifications.ts';

export interface TaxonomyActor {
  id: string;
  name: string;
  role: string;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function cleanName(value: unknown, max: number, what: string): string {
  const name = String(value ?? '').trim().slice(0, max);
  if (!name) throw badRequest(`A ${what} needs a name.`);
  return name;
}

function cleanColor(value: unknown, fallback = '#5A6684'): string {
  const color = String(value ?? '').trim();
  return HEX_COLOR.test(color) ? color : fallback;
}

function notifyAdmins(actor: TaxonomyActor, input: { kind: string; title: string; body: string; url: string }): void {
  if (actor.role === 'admin') return;
  const admins = qAll<{ id: string }>(
    "SELECT id FROM members WHERE role = 'admin' AND active = 1 AND kind = 'adult' AND deleted_at IS NULL AND id != ?",
    actor.id,
  ).map((row) => row.id);
  notifyMany(admins, input);
}

// ---------------------------------------------------------------------------
// Categories / work streams
// ---------------------------------------------------------------------------

export function createCategoryForActor(
  actor: TaxonomyActor,
  input: { id?: string; name: string; color?: string; icon?: string; sort?: number },
): any {
  const id = input.id || newId();
  if (getEntity('category', id)) throw conflict('That item already exists.', 'ID_IN_USE');
  const name = cleanName(input.name, 60, 'category');
  const color = cleanColor(input.color);
  const icon = String(input.icon ?? '').trim().slice(0, 8) || '📁';
  const sort = Number.isFinite(Number(input.sort)) ? Number(input.sort) : Date.now() / 1000;
  const rec = createEntity('category', {
    id,
    name,
    color,
    icon,
    sort,
    created_by: actor.id,
  });
  notifyAdmins(actor, {
    kind: 'category_added',
    title: `New category: “${name}”`,
    body: `${actor.name} added it — review, rename, recolour or merge it in Admin → Categories.`,
    url: '/admin?tab=categories',
  });
  return rec;
}

export function deleteCategoryAndRefs(id: string): any {
  const existing = getEntity('category', id);
  if (!existing || existing.deleted_at) throw notFound('Category not found.');
  for (const t of qAll<any>('SELECT id FROM tasks WHERE category_id = ? AND deleted_at IS NULL', existing.id)) {
    updateEntity('task', t.id, { category_id: null });
  }
  for (const item of qAll<any>('SELECT id FROM list_items WHERE category_id = ? AND deleted_at IS NULL', existing.id)) {
    updateEntity('list_item', item.id, { category_id: null });
  }
  return softDeleteEntity('category', existing.id);
}

export function mergeCategories(
  sourceId: string,
  targetId: string,
): { into_category_id: string; tasks_moved: number; list_items_moved: number } {
  const source = getEntity('category', sourceId);
  if (!source || source.deleted_at) throw notFound('Category not found.');
  const target = getEntity('category', targetId);
  if (!target || target.deleted_at) throw notFound('Category not found.');
  if (source.id === target.id) throw badRequest('Pick a different category to merge into.');
  let tasksMoved = 0;
  let itemsMoved = 0;
  for (const t of qAll<any>('SELECT id FROM tasks WHERE category_id = ? AND deleted_at IS NULL', source.id)) {
    updateEntity('task', t.id, { category_id: target.id });
    tasksMoved++;
  }
  for (const item of qAll<any>('SELECT id FROM list_items WHERE category_id = ? AND deleted_at IS NULL', source.id)) {
    updateEntity('list_item', item.id, { category_id: target.id });
    itemsMoved++;
  }
  softDeleteEntity('category', source.id);
  return { into_category_id: target.id, tasks_moved: tasksMoved, list_items_moved: itemsMoved };
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export function createLabelForActor(actor: TaxonomyActor, input: { id?: string; name: string; color?: string }): any {
  const id = input.id || newId();
  if (getEntity('label', id)) throw conflict('That item already exists.', 'ID_IN_USE');
  const name = cleanName(input.name, 40, 'label');
  const color = cleanColor(input.color);
  const rec = createEntity('label', {
    id,
    name,
    color,
    created_by: actor.id,
  });
  notifyAdmins(actor, {
    kind: 'label_added',
    title: `New label: “${name}”`,
    body: `${actor.name} added it — review, rename, recolour or merge it in Admin → Statuses & labels.`,
    url: '/admin?tab=statuses',
  });
  return rec;
}

export function updateLabelRecord(id: string, patch: { name?: string; color?: string }): any {
  const existing = getEntity('label', id);
  if (!existing || existing.deleted_at) throw notFound('Label not found.');
  const next: Record<string, any> = {};
  if (patch.name !== undefined) next.name = cleanName(patch.name, 40, 'label');
  if (patch.color !== undefined) next.color = cleanColor(patch.color, existing.color);
  return Object.keys(next).length > 0 ? updateEntity('label', id, next) : existing;
}

export function deleteLabelAndRefs(id: string): any {
  const existing = getEntity('label', id);
  if (!existing || existing.deleted_at) throw notFound('Label not found.');
  for (const row of qAll<{ id: string }>('SELECT id FROM tasks WHERE deleted_at IS NULL')) {
    const task = getEntity('task', row.id);
    const labels: string[] = Array.isArray(task?.labels) ? task.labels : [];
    if (labels.includes(existing.id)) {
      updateEntity('task', row.id, { labels: labels.filter((x) => x !== existing.id) });
    }
  }
  return softDeleteEntity('label', existing.id);
}

export function mergeLabels(sourceId: string, targetId: string): { into_label_id: string; tasks_moved: number } {
  const source = getEntity('label', sourceId);
  if (!source || source.deleted_at) throw notFound('Label not found.');
  const target = getEntity('label', targetId);
  if (!target || target.deleted_at) throw notFound('Label not found.');
  if (source.id === target.id) throw badRequest('Pick a different label to merge into.');
  let tasksMoved = 0;
  for (const row of qAll<{ id: string }>('SELECT id FROM tasks WHERE deleted_at IS NULL')) {
    const task = getEntity('task', row.id);
    const labels: string[] = Array.isArray(task?.labels) ? task.labels : [];
    if (!labels.includes(source.id)) continue;
    const next: string[] = [];
    for (const id of labels) {
      const mapped = id === source.id ? target.id : id;
      if (!next.includes(mapped)) next.push(mapped);
    }
    updateEntity('task', row.id, { labels: next });
    tasksMoved++;
  }
  softDeleteEntity('label', source.id);
  return { into_label_id: target.id, tasks_moved: tasksMoved };
}

export function requireAdminTaxonomy(actor: TaxonomyActor): void {
  if (actor.role !== 'admin') throw forbidden('Only admins can edit, merge or delete shared categories and labels.', 'ADMIN_REQUIRED');
}
