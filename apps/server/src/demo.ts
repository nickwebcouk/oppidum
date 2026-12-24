import { DEMO_MODE } from './config.ts';
import { qGet } from './db.ts';
import { HttpError } from './errors.ts';

export const DEMO_MODE_ERROR = 'DEMO_DISABLED';

const DEMO_GENERIC_MESSAGE = 'This feature is disabled in the demo.';

/**
 * Central server-side demo-mode guard. The UI hides/disables these controls,
 * but the server is the source of truth and refuses anything risky even if a
 * client calls the API directly.
 */
export function demoBlockMessage(method: string, url: string): string | null {
  if (!DEMO_MODE) return null;
  const path = (url.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  if (method === 'OPTIONS' || method === 'HEAD') return null;

  // Safe reads stay available; sensitive/external reads are refused too.
  if (method === 'GET') {
    if (path.startsWith('/feeds/') || path.startsWith('/api/public/share/')) {
      return 'Calendar feeds and external sharing are disabled in the demo.';
    }
    if (path === '/api/me/api-keys' || path === '/api/me/security') {
      return 'Account settings and security are disabled in the demo.';
    }
    if (path.startsWith('/api/admin/backups')) return 'Backups are disabled in the demo.';
    // The demo offers one pretend built-in photo album so the Photos widget
    // can be previewed and edited without connecting a real Immich server.
    if (path.startsWith('/api/admin/photo-sources')) {
      if (/^\/api\/admin\/photo-sources(?:\/[^/]+\/albums)?$/.test(path)) return null;
      return 'Calendar and photo integrations are disabled in the demo.';
    }
    if (path.startsWith('/api/admin/calendar-oauth') || path.startsWith('/api/admin/caldav')) {
      return 'Calendar and photo integrations are disabled in the demo.';
    }
    if (path.startsWith('/api/oauth/')) return 'External integrations are disabled in the demo.';
    if (path === '/api/admin/feeds') return 'Calendar feeds are disabled in the demo.';
    return null;
  }

  // Allowed state-changing endpoints for normal app use.
  const allowed: Array<[string, RegExp]> = [
    ['POST', /^\/api\/demo\/login$/],
    ['POST', /^\/api\/auth\/logout$/],
    ['POST', /^\/api\/sync\/push$/],
    ['POST', /^\/api\/events\/ticket$/],
    ['POST', /^\/api\/notifications\/(?:[^/]+\/read|read-all)$/],
    ['PUT', /^\/api\/me\/(?:colour-theme|profile)$/],
    ['POST', /^\/api\/categories$/],
    ['POST', /^\/api\/labels$/],
    ['POST', /^\/api\/admin\/logout$/],
    // Demo visitors may edit the pre-paired demo Big Screen's boards and use
    // the live preview; route handlers restrict this to the `demo` display.
    ['PUT', /^\/api\/admin\/displays\/[^/]+\/(?:board|boards)$/],
    ['POST', /^\/api\/admin\/displays\/[^/]+\/preview$/],
  ];
  if (allowed.some(([m, re]) => method === m && re.test(path))) return null;

  if (path === '/api/attachments') return 'File uploads are disabled in the demo.';
  if (/^\/api\/events\/[^/]+\/share-links$/.test(path) || /^\/api\/share-links\//.test(path)) {
    return 'External event sharing is disabled in the demo.';
  }
  if (path.startsWith('/api/push/')) return 'Push notifications are disabled in the demo.';
  if (path.startsWith('/api/me/api-keys') || path.startsWith('/api/me/passkeys') || path.startsWith('/api/me/totp') || /^\/api\/me\/(?:password|location|security)$/.test(path)) {
    return 'Account settings and security changes are disabled in the demo.';
  }
  if (path === '/api/setup' || path === '/api/join/preview' || path === '/api/auth/register' || /^\/api\/auth\/login/.test(path) || /^\/api\/auth\/passkey/.test(path) || /^\/api\/admin\/login/.test(path)) {
    return 'Use the demo login dropdown instead.';
  }
  if (path.startsWith('/api/display/pair/') || path.startsWith('/api/display/photo/')) {
    return 'Display pairing is disabled in the demo.';
  }
  if (path.startsWith('/api/admin/feeds')) {
    return 'Calendar feeds are disabled in the demo.';
  }
  if (path.startsWith('/api/admin/')) return 'Admin changes are disabled in the demo — the demo admin console is read-only.';
  return DEMO_GENERIC_MESSAGE;
}

const DEMO_ENTITY_LIMITS: Record<string, number> = {
  task: 30,
  comment: 80,
  list: 8,
  list_item: 80,
  event: 40,
  rsvp: 80,
  category: 16,
  label: 16,
};

const DEMO_TABLE_BY_ENTITY: Record<string, string> = {
  task: 'tasks',
  comment: 'task_comments',
  list: 'lists',
  list_item: 'list_items',
  event: 'events',
  rsvp: 'event_rsvps',
  category: 'categories',
  label: 'labels',
};

export function enforceDemoEntityLimit(entity: string, added = 1): void {
  if (!DEMO_MODE) return;
  const limit = DEMO_ENTITY_LIMITS[entity];
  const table = DEMO_TABLE_BY_ENTITY[entity];
  if (!limit || !table) return;
  const current = Number(qGet<any>(`SELECT COUNT(*) AS c FROM ${table} WHERE deleted_at IS NULL`)?.c || 0);
  if (current + added > limit) {
    throw new HttpError(400, 'DEMO_LIMIT', `Demo limit: at most ${limit} ${entity.replace('_', ' ')}${limit === 1 ? '' : 's'} are allowed.`);
  }
}

const DEMO_FIELD_LIMITS: Record<string, number> = {
  title: 120,
  name: 80,
  text: 160,
  qty: 40,
  note: 300,
  notes: 1000,
  description: 1000,
  location: 120,
  body: 500,
  message: 300,
  label: 80,
  rrule: 200,
  recurrence_rule: 200,
};

function checkDemoStrings(value: unknown, field = ''): void {
  if (typeof value === 'string') {
    const max = DEMO_FIELD_LIMITS[field] ?? 500;
    if (value.length > max) {
      throw new HttpError(400, 'DEMO_LIMIT', `Demo limit: ${field || 'text'} must be ${max} characters or fewer.`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) checkDemoStrings(item, field);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) checkDemoStrings(item, key);
  }
}

/** Enforce small content/row caps so a public demo can't be flooded with junk. */
export function validateDemoSyncOps(ops: Array<Record<string, any>>): void {
  if (!DEMO_MODE) return;
  if (ops.length > 40) throw new HttpError(400, 'DEMO_LIMIT', 'Demo limit: too many changes in one request.');
  for (const op of ops) {
    checkDemoStrings(op.data || {});
  }
  const createdByEntity: Record<string, number> = {};
  for (const op of ops) {
    if (op.action !== 'create') continue;
    const entity = String(op.entity || '');
    if (entity in DEMO_ENTITY_LIMITS) createdByEntity[entity] = (createdByEntity[entity] || 0) + 1;
  }
  for (const [entity, added] of Object.entries(createdByEntity)) {
    enforceDemoEntityLimit(entity, added);
  }
}
