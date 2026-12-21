import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-categories-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');

const app = Fastify({ logger: false, trustProxy: '127.0.0.1' });
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code, ...(err.extra || {}) });
  if (err instanceof ZodError) return reply.code(422).send({ error: 'Some fields need attention.', code: 'VALIDATION_FAILED' });
  return reply.code(500).send({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' });
});
await app.register(cookie);
await registerRoutes(app);
registerSecurityHeaders(app);
await app.ready();

test.after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let cookies: Record<string, string> = {};
function absorb(res: any) {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const c of arr) {
    const kv = String(c).split(';')[0]!;
    const i = kv.indexOf('=');
    if (i > 0) cookies[kv.slice(0, i)] = kv.slice(i + 1);
  }
}
async function admin(method: string, url: string, payload?: any) {
  const res = await app.inject({
    method: method as any,
    url,
    payload,
    headers: {
      cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
      'x-csrf-token': cookies.oppidum_csrf || '',
    },
  });
  absorb(res);
  return res;
}
async function device(method: string, url: string, token: string, payload?: any) {
  return app.inject({ method: method as any, url, payload, headers: { 'x-device-token': token } });
}
async function push(token: string, ops: any[]) {
  const res = await device('POST', '/api/sync/push', token, { ops });
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

test('categories CRUD, task/list-item assignment and sync exposure', async () => {
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'Category Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password: 'adminpassword123' } });
  assert.equal(login.statusCode, 200, login.body);
  const token = login.json().token as string;

  // Admin CRUD
  const kitchenRes = await admin('POST', '/api/admin/categories', { name: 'Kitchen', color: '#E5523A', icon: '🍳' });
  assert.equal(kitchenRes.statusCode, 200, kitchenRes.body);
  const kitchen = kitchenRes.json().category;
  assert.equal(kitchen.name, 'Kitchen');
  assert.equal(kitchen.icon, '🍳');
  assert.ok(kitchen.sort > 0);
  const diyRes = await admin('POST', '/api/admin/categories', { name: 'DIY', color: '#234A78', icon: '🔨' });
  assert.equal(diyRes.statusCode, 200, diyRes.body);
  const diy = diyRes.json().category;

  const adminList = await admin('GET', '/api/admin/categories');
  assert.equal(adminList.statusCode, 200);
  assert.deepEqual(adminList.json().categories.map((c: any) => c.name), ['Kitchen', 'DIY']);

  // Member/API accessible read endpoint
  const readRes = await device('GET', '/api/categories', token);
  assert.equal(readRes.statusCode, 200, readRes.body);
  assert.deepEqual(readRes.json().categories.map((c: any) => c.id), [kitchen.id, diy.id]);

  // First full sync pull exposes categories
  const pull0 = await device('GET', '/api/sync/pull?since=0', token);
  assert.equal(pull0.statusCode, 200, pull0.body);
  const statusId = pull0.json().entities.statuses[0].id as string;
  const listId = pull0.json().entities.lists[0].id as string;
  assert.deepEqual(pull0.json().entities.categories.map((c: any) => c.name), ['Kitchen', 'DIY']);

  // Create task and list item with categories; invalid category ids normalize to null.
  const taskId = 'categorytask000000000001';
  const itemId = 'categoryitem000000000001';
  const taskRes = await push(token, [
    { op_id: 'c1', entity: 'task', action: 'create', entity_id: taskId, data: { title: 'Fix sink', status_id: statusId, category_id: kitchen.id } },
    { op_id: 'c2', entity: 'list_item', action: 'create', entity_id: itemId, data: { list_id: listId, text: 'Turkey', category_id: kitchen.id, sort: 1 } },
    { op_id: 'c3', entity: 'task', action: 'create', entity_id: 'categorytask000000000002', data: { title: 'Bad ref', status_id: statusId, category_id: 'does-not-exist' } },
  ]);
  for (const r of taskRes.results) assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(taskRes.results[0].entity.record.category_id, kitchen.id);
  assert.equal(taskRes.results[1].entity.record.category_id, kitchen.id);
  assert.equal(taskRes.results[2].entity.record.category_id, null);

  // Update assignments: task clears, list item moves
  const updRes = await push(token, [
    { op_id: 'c4', entity: 'task', action: 'update', entity_id: taskId, data: { category_id: null } },
    { op_id: 'c5', entity: 'list_item', action: 'update', entity_id: itemId, data: { category_id: diy.id } },
  ]);
  for (const r of updRes.results) assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(updRes.results[0].entity.record.category_id, null);
  assert.equal(updRes.results[1].entity.record.category_id, diy.id);

  // Reassign before delete, then delete category clears references.
  await push(token, [
    { op_id: 'c6', entity: 'task', action: 'update', entity_id: taskId, data: { category_id: kitchen.id } },
    { op_id: 'c7', entity: 'list_item', action: 'update', entity_id: itemId, data: { category_id: kitchen.id } },
  ]);
  const patchRes = await admin('PATCH', `/api/admin/categories/${kitchen.id}`, { name: 'Kitchen & dining', color: '#FF8A3D', icon: '🍽️' });
  assert.equal(patchRes.statusCode, 200, patchRes.body);
  assert.equal(patchRes.json().category.name, 'Kitchen & dining');
  assert.equal(patchRes.json().category.icon, '🍽️');

  const delRes = await admin('DELETE', `/api/admin/categories/${kitchen.id}`);
  assert.equal(delRes.statusCode, 200, delRes.body);
  const afterDelete = await admin('GET', '/api/admin/categories');
  assert.deepEqual(afterDelete.json().categories.map((c: any) => c.id), [diy.id]);

  const pullAfter = await device('GET', '/api/sync/pull?since=0', token);
  assert.equal(pullAfter.statusCode, 200);
  const tAfter = pullAfter.json().entities.tasks.find((t: any) => t.id === taskId);
  const iAfter = pullAfter.json().entities.list_items.find((i: any) => i.id === itemId);
  assert.equal(tAfter.category_id, null);
  assert.equal(iAfter.category_id, null);
  const catAfter = pullAfter.json().entities.categories.find((c: any) => c.id === kitchen.id);
  assert.ok(catAfter.deleted_at, 'deleted category is synced as tombstone');
  assert.equal(catAfter.name, 'Kitchen & dining');

  const missing = await admin('PATCH', '/api/admin/categories/nope', { name: 'Nope' });
  assert.equal(missing.statusCode, 404);

  // ---- Members can add categories and labels; admins are notified and can merge ----
  const addBob = await admin('POST', '/api/admin/members', {
    name: 'Bob',
    kind: 'adult',
    role: 'member',
    email: 'bob@example.com',
    password: 'bobpassword123',
  });
  assert.equal(addBob.statusCode, 200, addBob.body);
  const bobId = addBob.json().member.id as string;
  const bobLogin = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'bob@example.com', password: 'bobpassword123' } });
  assert.equal(bobLogin.statusCode, 200, bobLogin.body);
  const bobToken = bobLogin.json().token as string;

  const beforeNotes = await device('GET', '/api/notifications?limit=100', token);
  assert.equal(beforeNotes.statusCode, 200);
  const beforeCount = beforeNotes.json().items.length;

  const bobCatId = 'bobcategory000000000001';
  const bobLabelId = 'boblabel000000000000001';
  const bobCreate = await push(bobToken, [
    { op_id: 'b1', entity: 'category', action: 'create', entity_id: bobCatId, data: { name: 'Garden', color: '#3C8C5A', icon: '🌱', sort: 10 } },
    { op_id: 'b2', entity: 'label', action: 'create', entity_id: bobLabelId, data: { name: 'Weekend', color: '#FF8A3D' } },
  ]);
  for (const r of bobCreate.results) assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(bobCreate.results[0].entity.record.created_by, bobId);
  assert.equal(bobCreate.results[1].entity.record.created_by, bobId);

  // Admin notified about both member-added items, with member-created provenance.
  const notesAfter = await device('GET', '/api/notifications?limit=100', token);
  const newNotes = notesAfter.json().items.slice(0, notesAfter.json().items.length - beforeCount);
  assert.ok(newNotes.some((n: any) => n.kind === 'category_added' && n.title.includes('Garden') && n.url === '/admin?tab=categories'));
  assert.ok(newNotes.some((n: any) => n.kind === 'label_added' && n.title.includes('Weekend') && n.url === '/admin?tab=statuses'));

  const adminCatsWithCreator = await admin('GET', '/api/admin/categories');
  const gardenRow = adminCatsWithCreator.json().categories.find((c: any) => c.id === bobCatId);
  assert.equal(gardenRow.created_by_name, 'Bob');
  assert.equal(gardenRow.created_by_role, 'member');
  const adminLabelsWithCreator = await admin('GET', '/api/admin/labels');
  const weekendRow = adminLabelsWithCreator.json().labels.find((l: any) => l.id === bobLabelId);
  assert.equal(weekendRow.created_by_name, 'Bob');
  assert.equal(weekendRow.created_by_role, 'member');

  // Bob can use the new category and label on a task, but cannot rename/delete shared taxonomy.
  await push(bobToken, [
    { op_id: 'b3', entity: 'task', action: 'create', entity_id: 'bobtask000000000000001', data: { title: 'Mow lawn', status_id: statusId, category_id: bobCatId, labels: [bobLabelId] } },
  ]);
  const bobEditCat = await push(bobToken, [{ op_id: 'b4', entity: 'category', action: 'update', entity_id: bobCatId, data: { name: 'Hacked' } }]);
  assert.equal(bobEditCat.results[0].ok, false);
  assert.equal(bobEditCat.results[0].code, 'ADMIN_REQUIRED');
  const bobEditLabel = await push(bobToken, [{ op_id: 'b5', entity: 'label', action: 'update', entity_id: bobLabelId, data: { name: 'Hacked' } }]);
  assert.equal(bobEditLabel.results[0].ok, false);
  assert.equal(bobEditLabel.results[0].code, 'ADMIN_REQUIRED');

  // Admin merges member-created category and label into curated ones.
  const targetCatRes = await admin('POST', '/api/admin/categories', { name: 'Outdoors', color: '#3C8C5A', icon: '🌳' });
  assert.equal(targetCatRes.statusCode, 200, targetCatRes.body);
  const targetCatId = targetCatRes.json().category.id as string;
  const catMerge = await admin('POST', `/api/admin/categories/${bobCatId}/merge`, { into_id: targetCatId });
  assert.equal(catMerge.statusCode, 200, catMerge.body);
  assert.equal(catMerge.json().into_category_id, targetCatId);
  assert.equal(catMerge.json().tasks_moved, 1);

  const targetLabelRes = await admin('POST', '/api/admin/labels', { name: 'Home', color: '#3C8C5A' });
  assert.equal(targetLabelRes.statusCode, 200, targetLabelRes.body);
  const targetLabelId = targetLabelRes.json().label.id as string;
  const labelMerge = await admin('POST', `/api/admin/labels/${bobLabelId}/merge`, { into_id: targetLabelId });
  assert.equal(labelMerge.statusCode, 200, labelMerge.body);
  assert.equal(labelMerge.json().into_label_id, targetLabelId);
  assert.equal(labelMerge.json().tasks_moved, 1);

  const pullMerged = await device('GET', '/api/sync/pull?since=0', token);
  const bobTask = pullMerged.json().entities.tasks.find((t: any) => t.id === 'bobtask000000000000001');
  assert.equal(bobTask.category_id, targetCatId);
  assert.deepEqual(bobTask.labels, [targetLabelId]);
  assert.ok(pullMerged.json().entities.categories.find((c: any) => c.id === bobCatId).deleted_at);
  assert.ok(pullMerged.json().entities.labels.find((l: any) => l.id === bobLabelId).deleted_at);
  const memberLabels = await device('GET', '/api/labels', token);
  assert.equal(memberLabels.statusCode, 200);
  assert.ok(memberLabels.json().labels.some((l: any) => l.id === targetLabelId));
  assert.ok(!memberLabels.json().labels.some((l: any) => l.id === bobLabelId));

  // Member REST creation also works and notifies admins.
  const restLabel = await device('POST', '/api/labels', bobToken, { name: 'Garden club' });
  assert.equal(restLabel.statusCode, 200, restLabel.body);
  assert.equal(restLabel.json().label.created_by, bobId);
  const restCat = await device('POST', '/api/categories', bobToken, { name: 'Garage' });
  assert.equal(restCat.statusCode, 200, restCat.body);
  assert.equal(restCat.json().category.created_by, bobId);
  const notesAfterRest = await device('GET', '/api/notifications?limit=100', token);
  assert.ok(notesAfterRest.json().items.some((n: any) => n.kind === 'label_added' && n.title.includes('Garden club')));
  assert.ok(notesAfterRest.json().items.some((n: any) => n.kind === 'category_added' && n.title.includes('Garage')));
});
