import { useSyncExternalStore } from 'react';
import { newId, type PullResponse, type PushRequest, type PushResponse } from '@oppidum/shared';
import { db, PULL_KEY_TO_ENTITY, tableForEntity, type OutboxOp } from './db';
import { toast } from './toast';

const TOKEN_KEY = 'oppidum_device_token';

function readStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export interface SyncState {
  token: string | null;
  online: boolean;
  syncing: boolean;
  lastSyncAt: string | null;
  error: string | null;
  pending: number;
  sseConnected: boolean;
}

let state: SyncState = {
  token: readStoredToken(),
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  syncing: false,
  lastSyncAt: null,
  error: null,
  pending: 0,
  sseConnected: false,
};

const listeners = new Set<() => void>();
function setState(partial: Partial<SyncState>): void {
  state = { ...state, ...partial };
  for (const l of listeners) l();
}

export function getSyncState(): SyncState {
  return state;
}

export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => state,
  );
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

function handleUnauthorized(): void {
  if (!state.token) return;
  storeToken(null);
  setState({ token: null, sseConnected: false, error: 'This device was signed out.' });
  stopSyncInternal(true);
  onUnauthorized?.();
}

export interface ApiResult<T = any> {
  status: number;
  ok: boolean;
  data: T;
}

export async function deviceApi<T = any>(
  path: string,
  opts: { method?: string; body?: any; headers?: Record<string, string>; raw?: BodyInit | null; timeoutMs?: number } = {},
): Promise<ApiResult<T>> {
  const { method = 'GET', body, headers = {}, raw, timeoutMs = 30_000 } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const finalHeaders: Record<string, string> = { ...headers };
    if (state.token) finalHeaders['x-device-token'] = state.token;
    let payload: BodyInit | undefined;
    if (raw !== undefined) payload = raw ?? undefined;
    else if (body !== undefined) {
      finalHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(path, { method, headers: finalHeaders, body: payload, signal: controller.signal });
    let data: any = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (res.status === 401 && state.token) handleUnauthorized();
    return { status: res.status, ok: res.ok, data };
  } catch {
    return { status: 0, ok: false, data: { error: 'offline' } as T };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Outbox coalescing + optimistic local updates
// ---------------------------------------------------------------------------

let lastOpTime = 0;
function opTimestamp(): string {
  const t = Math.max(Date.now(), lastOpTime + 1);
  lastOpTime = t;
  return new Date(t).toISOString();
}

export async function refreshPendingCount(): Promise<number> {
  const count = await db.outbox.count();
  setState({ pending: count });
  return count;
}

export async function queueCreate(
  entity: string,
  entityId: string,
  data: Record<string, any>,
  localRecord: Record<string, any>,
): Promise<void> {
  const table = tableForEntity(entity);
  if (!table) throw new Error(`Unknown entity ${entity}`);
  const clean = { ...localRecord };
  delete clean._pending;
  await db.transaction('rw', db.outbox, table, async () => {
    await table.put({ ...clean, _pending: 1 });
    await db.outbox.add({
      op_id: newId(),
      entity,
      action: 'create',
      entity_id: entityId,
      data,
      base_version: null,
      created_at: opTimestamp(),
    });
  });
  await refreshPendingCount();
  scheduleFlush(120);
}

export async function queueUpdate(entity: string, entityId: string, patch: Record<string, any>): Promise<void> {
  const table = tableForEntity(entity);
  if (!table) throw new Error(`Unknown entity ${entity}`);
  let changed = false;
  await db.transaction('rw', db.outbox, table, async () => {
    const all = await db.outbox.toArray();
    const ops = all.filter((o) => o.entity === entity && o.entity_id === entityId).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.op_id.localeCompare(b.op_id));
    if (ops.some((o) => o.action === 'delete')) return;
    const createOp = ops.find((o) => o.action === 'create');
    const updateOp = [...ops].reverse().find((o) => o.action === 'update');
    if (createOp) {
      createOp.data = { ...(createOp.data || {}), ...patch };
      await db.outbox.put(createOp);
    } else if (updateOp) {
      updateOp.data = { ...(updateOp.data || {}), ...patch };
      await db.outbox.put(updateOp);
    } else {
      const local = await table.get(entityId);
      await db.outbox.add({
        op_id: newId(),
        entity,
        action: 'update',
        entity_id: entityId,
        data: patch,
        base_version: local?.version ?? null,
        created_at: opTimestamp(),
      });
    }
    const local = await table.get(entityId);
    if (local) {
      await table.update(entityId, { ...patch, _pending: 1, updated_at: new Date().toISOString() });
      changed = true;
    }
  });
  if (changed) {
    await refreshPendingCount();
    scheduleFlush(120);
  }
}

export async function queueDelete(entity: string, entityId: string): Promise<void> {
  const table = tableForEntity(entity);
  if (!table) throw new Error(`Unknown entity ${entity}`);
  await db.transaction('rw', db.outbox, table, async () => {
    const all = await db.outbox.toArray();
    const ops = all.filter((o) => o.entity === entity && o.entity_id === entityId).sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const o of ops) {
      if (o.action === 'update') await db.outbox.delete(o.op_id);
    }
    if (!ops.some((o) => o.action === 'delete')) {
      const local = await table.get(entityId);
      await db.outbox.add({
        op_id: newId(),
        entity,
        action: 'delete',
        entity_id: entityId,
        base_version: local?.version ?? null,
        created_at: opTimestamp(),
      });
    }
    const local = await table.get(entityId);
    if (local) await table.update(entityId, { deleted_at: new Date().toISOString(), _pending: 1, updated_at: new Date().toISOString() });
  });
  await refreshPendingCount();
  scheduleFlush(120);
}

// ---------------------------------------------------------------------------
// Network engine
// ---------------------------------------------------------------------------

let flushing = false;
let pulling = false;
let running = false;
let es: EventSource | null = null;
let pullTimer: ReturnType<typeof setTimeout> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let intervals: ReturnType<typeof setInterval>[] = [];
let onlineHandler: (() => void) | null = null;
let offlineHandler: (() => void) | null = null;

function schedulePull(delay = 200): void {
  if (pullTimer) clearTimeout(pullTimer);
  pullTimer = setTimeout(() => {
    pullTimer = null;
    void pull();
  }, delay);
}

function scheduleFlush(delay = 100): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushOutbox();
  }, delay);
}

function scheduleSync(delay = 60): void {
  if (pullTimer) clearTimeout(pullTimer);
  pullTimer = setTimeout(() => {
    pullTimer = null;
    void (async () => {
      await flushOutbox();
      await pull();
    })();
  }, delay);
}

async function applyPull(data: PullResponse): Promise<void> {
  const pendingRows = await db.outbox.toArray();
  const pending = new Set(pendingRows.map((o) => `${o.entity}:${o.entity_id}`));
  const entities = (data.entities || {}) as Record<string, any[]>;
  for (const [plural, records] of Object.entries(entities)) {
    const entity = PULL_KEY_TO_ENTITY[plural];
    if (!entity || !Array.isArray(records)) continue;
    const table = tableForEntity(entity);
    if (!table) continue;
    for (const rec of records) {
      if (!rec || !rec.id) continue;
      if (pending.has(`${entity}:${rec.id}`)) continue;
      const existing = await table.get(rec.id);
      await table.put({ ...rec, _pending: 0 });
      void existing;
    }
  }
  for (const rem of data.removed || []) {
    if (pending.has(`${rem.entity}:${rem.id}`)) continue;
    const table = tableForEntity(rem.entity);
    if (table) await table.delete(rem.id);
  }
}

async function putServerRecord(entity: string, record: any): Promise<void> {
  const table = tableForEntity(entity);
  if (!table || !record?.id) return;
  await table.put({ ...record, _pending: 0 });
}

async function fullResync(): Promise<void> {
  const tables = ['members', 'statuses', 'labels', 'categories', 'tasks', 'comments', 'attachments', 'lists', 'list_items', 'calendars', 'events', 'rsvps'];
  const dbAny = db as any;
  for (const t of tables) await dbAny[t].clear();
  await db.meta.put({ key: 'cursor', value: 0 });
}

async function pull(): Promise<void> {
  if (pulling || !state.token || !navigator.onLine) return;
  pulling = true;
  setState({ syncing: true });
  try {
    const cursorRow = await db.meta.get('cursor');
    const cursor = Number(cursorRow?.value || 0);
    const res = await deviceApi<PullResponse>(`/api/sync/pull?since=${cursor}`, { method: 'GET' });
    if (res.status === 401) return;
    if (!res.ok || !res.data || typeof res.data !== 'object') {
      setState({ error: res.status === 0 ? "Can't reach Oppidum right now." : (res.data as any)?.error || 'Could not refresh from Oppidum.' });
      return;
    }
    await applyPull(res.data);
    await db.meta.put({ key: 'cursor', value: res.data.cursor });
    setState({ lastSyncAt: new Date().toISOString(), error: null });
  } catch (err) {
    console.warn('[sync] pull failed:', err);
    setState({ error: "Couldn't update local storage. Check browser storage space, then try Reset local data." });
  } finally {
    pulling = false;
    setState({ syncing: false });
  }
}

async function flushOutbox(): Promise<void> {
  if (flushing || !state.token || !navigator.onLine) return;
  flushing = true;
  setState({ syncing: true });
  let didWork = false;
  try {
    for (let round = 0; round < 20; round++) {
      if (!navigator.onLine) break;
      const all = await db.outbox.orderBy('created_at').toArray();
      const ops = all.slice(0, 50);
      if (ops.length === 0) break;
      const body: PushRequest = {
        ops: ops.map((o) => ({
          op_id: o.op_id,
          entity: o.entity as any,
          action: o.action,
          entity_id: o.entity_id,
          data: o.data,
          base_version: o.base_version ?? null,
          created_at: o.created_at,
        })),
      };
      const res = await deviceApi<PushResponse>('/api/sync/push', { method: 'POST', body, timeoutMs: 45_000 });
      if (res.status === 401) break;
      if (!res.ok || !res.data || !Array.isArray(res.data.results)) {
        if (res.status !== 0) {
          setState({ error: (res.data as any)?.error || 'Sync failed.' });
          toast((res.data as any)?.error || 'Sync failed. Your changes are still queued.', 'error');
        } else {
          setState({ error: "Can't reach Oppidum right now. Your changes are still queued." });
        }
        break;
      }
      didWork = true;
      let needFullResync = false;
      for (const result of res.data.results) {
        const op = ops.find((o) => o.op_id === result.op_id);
        if (!op) continue;
        if (result.ok) {
          await db.outbox.delete(op.op_id);
          const remaining = await db.outbox.toArray();
          const stillPending = remaining.some((o) => o.entity === op.entity && o.entity_id === op.entity_id);
          if (result.entity && !stillPending) {
            await putServerRecord(result.entity.entity, result.entity.record);
          }
          if (result.code === 'EXPORT_WARNING' && result.error) toast(result.error, 'error');
        } else if (result.entity) {
          // Conflict: adopt the server's newer version and drop pending edits for this record.
          const remaining = await db.outbox.toArray();
          for (const o of remaining.filter((o) => o.entity === op.entity && o.entity_id === op.entity_id)) {
            await db.outbox.delete(o.op_id);
          }
          await putServerRecord(result.entity.entity, result.entity.record);
          toast(result.error || 'That item changed somewhere else — the newer version was loaded.', 'error');
        } else {
          await db.outbox.delete(op.op_id);
          toast(result.error || 'Could not save a change.', 'error');
          if (result.code !== 'EXPORT_WARNING') needFullResync = true;
        }
      }
      if (needFullResync) {
        await fullResync();
        break;
      }
    }
  } catch (err) {
    console.warn('[sync] flush failed:', err);
    setState({ error: "Couldn't update local storage. Check browser storage space, then try Reset local data." });
  } finally {
    flushing = false;
    const pending = await db.outbox.count();
    setState({ syncing: false, pending });
    if (didWork) schedulePull(120);
  }
}

let sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
async function connectSSE(): Promise<void> {
  if (!state.token || !navigator.onLine) return;
  if (es) {
    es.close();
    es = null;
  }
  // Exchange the long-lived device token (sent in a header) for a 60s
  // single-use ticket so EventSource never puts the real token in a URL.
  let ticket = '';
  try {
    const res = await deviceApi<{ ticket?: string }>('/api/events/ticket', { method: 'POST', body: {} });
    if (!res.ok || !res.data?.ticket) {
      setState({ sseConnected: false });
      return;
    }
    ticket = res.data.ticket;
  } catch {
    setState({ sseConnected: false });
    return;
  }
  if (!running || !state.token) return;
  try {
    const source = new EventSource(`/api/events?ticket=${encodeURIComponent(ticket)}`);
    es = source;
    source.addEventListener('hello', () => schedulePull(50));
    source.addEventListener('change', () => schedulePull(200));
    source.onopen = () => setState({ sseConnected: true });
    source.onerror = () => {
      setState({ sseConnected: false });
      if (es !== source) return;
      source.close();
      es = null;
      if (running && navigator.onLine) {
        if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
        sseReconnectTimer = setTimeout(() => {
          sseReconnectTimer = null;
          if (running && !es) void connectSSE();
        }, 3000);
      }
    };
  } catch {
    setState({ sseConnected: false });
  }
}

export function startSync(token?: string): void {
  if (token) {
    if (token !== state.token) storeToken(token);
    if (token !== state.token) setState({ token, error: null });
  }
  if (!state.token) return;
  if (!running) {
    running = true;
    onlineHandler = () => {
      setState({ online: true, error: null });
      void connectSSE();
      scheduleSync(60);
    };
    offlineHandler = () => {
      setState({ online: false, sseConnected: false });
      es?.close();
      es = null;
    };
    window.addEventListener('online', onlineHandler);
    window.addEventListener('offline', offlineHandler);
    intervals = [
      setInterval(() => {
        if (state.pending > 0) void flushOutbox();
      }, 20_000),
      setInterval(() => {
        if (navigator.onLine) schedulePull(10);
      }, 60_000),
    ];
    setState({ online: navigator.onLine });
    void connectSSE();
  } else if (!es) {
    void connectSSE();
  }
  scheduleSync(30);
}

function stopSyncInternal(keepToken: boolean): void {
  running = false;
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (es) {
    es.close();
    es = null;
  }
  for (const t of intervals) clearInterval(t);
  intervals = [];
  if (pullTimer) clearTimeout(pullTimer);
  if (flushTimer) clearTimeout(flushTimer);
  pullTimer = null;
  flushTimer = null;
  if (onlineHandler) window.removeEventListener('online', onlineHandler);
  if (offlineHandler) window.removeEventListener('offline', offlineHandler);
  onlineHandler = null;
  offlineHandler = null;
  setState({ sseConnected: false });
  if (!keepToken) {
    storeToken(null);
    try {
      localStorage.removeItem('oppidum_me_cache');
    } catch {
      /* ignore */
    }
    setState({ token: null });
  }
}

export function stopSync(clearToken = false): void {
  stopSyncInternal(!clearToken);
  if (clearToken) storeToken(null);
}

/**
 * Repair option for a wedged/corrupt local cache or stale service-worker bundle:
 * stop sync, close and delete the IndexedDB mirror, clear cached app files and
 * unregister service workers, then reload fresh from the server. The device
 * token is kept so the member stays signed in; unsynced outbox changes on this
 * device are discarded (server data is untouched).
 */
export async function resetLocalData(): Promise<boolean> {
  stopSyncInternal(true);
  try {
    db.close();
  } catch {
    /* ignore */
  }
  let deleted = false;
  try {
    deleted = await new Promise<boolean>((resolve) => {
      const req = indexedDB.deleteDatabase('oppidum');
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      // Another Oppidum tab/window holding the database open blocks deletion.
      req.onblocked = () => resolve(false);
      setTimeout(() => resolve(false), 3000);
    });
  } catch {
    deleted = false;
  }
  if (!deleted) {
    // Resume syncing so the app is still usable; the caller tells the member
    // to close other Oppidum windows/tabs and try again.
    startSync();
    return false;
  }
  try {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch {
    /* ignore */
  }
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister()));
    }
  } catch {
    /* ignore */
  }
  window.location.reload();
  return true;
}

export function setDeviceToken(token: string): void {
  storeToken(token);
  lastOpTime = 0;
  setState({ token, error: null });
  startSync(token);
}

export function currentOutboxSnapshot(ops: OutboxOp[]): Set<string> {
  return new Set(ops.map((o) => `${o.entity}:${o.entity_id}`));
}

void refreshPendingCount();
void pendingCountOnBoot();
async function pendingCountOnBoot(): Promise<void> {
  try {
    const count = await db.outbox.count();
    setState({ pending: count });
  } catch {
    /* ignore */
  }
}
