import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { BACKUPS_DIR, DB_PATH } from './config.ts';
import { nowIso } from './util.ts';

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
// WAL + NORMAL stays crash-safe yet avoids an fsync on every small write, which
// matters on low-end hosts with slow virtual disks.
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export function qAll<T = any>(sql: string, ...params: any[]): T[] {
  return db.prepare(sql).all(...params.map(bindValue)) as T[];
}
export function qGet<T = any>(sql: string, ...params: any[]): T | undefined {
  return db.prepare(sql).get(...params.map(bindValue)) as T | undefined;
}
export function qRun(sql: string, ...params: any[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
  return db.prepare(sql).run(...params.map(bindValue));
}

function bindValue(v: any): any {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'adult',
  role TEXT NOT NULL DEFAULT 'member',
  email TEXT,
  color TEXT NOT NULL DEFAULT '#234A78',
  emoji TEXT NOT NULL DEFAULT '🙂',
  active INTEGER NOT NULL DEFAULT 1,
  colour_theme TEXT NOT NULL DEFAULT 'sunny',
  location_name TEXT,
  latitude REAL,
  longitude REAL,
  password_hash TEXT,
  totp_secret_enc TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  name TEXT NOT NULL,
  platform TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  label TEXT,
  member_id TEXT,
  expires_at TEXT,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS invite_redemptions (
  id TEXT PRIMARY KEY,
  invite_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'user',
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  expires_at TEXT,
  revoked_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS api_keys_member_idx ON api_keys(member_id);
CREATE INDEX IF NOT EXISTS api_keys_prefix_idx ON api_keys(token_prefix);

CREATE TABLE IF NOT EXISTS statuses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'open',
  sort REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS labels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#5A6684',
  icon TEXT NOT NULL DEFAULT '📁',
  sort REAL NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status_id TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'none',
  assignees TEXT NOT NULL DEFAULT '[]',
  labels TEXT NOT NULL DEFAULT '[]',
  owner_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'all',
  visible_member_ids TEXT NOT NULL DEFAULT '[]',
  due_at TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  start_at TEXT,
  parent_id TEXT,
  recurrence_rule TEXT,
  sort_order REAL NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  export_calendar_id TEXT,
  reminder_minutes INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  author_id TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  comment_id TEXT,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  author_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#0E8F8B',
  icon TEXT NOT NULL DEFAULT '🛒',
  sort REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS list_items (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL,
  text TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  qty TEXT NOT NULL DEFAULT '',
  checked INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT,
  checked_by TEXT,
  sort REAL NOT NULL DEFAULT 0,
  promoted_task_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS caldav_connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  password_enc TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'caldav',
  account_email TEXT,
  external_account_id TEXT,
  access_token_enc TEXT,
  refresh_token_enc TEXT,
  token_expires_at TEXT,
  scope TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS calendars (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#0E8F8B',
  kind TEXT NOT NULL DEFAULT 'native',
  connection_id TEXT,
  href TEXT,
  sort REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  href TEXT,
  etag TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  timezone TEXT,
  rrule TEXT,
  exdates TEXT NOT NULL DEFAULT '[]',
  recurrence_id TEXT,
  master_id TEXT,
  owner_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'all',
  visible_member_ids TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  origin TEXT NOT NULL DEFAULT 'oppidum',
  task_id TEXT,
  reminder_minutes INTEGER,
  raw_ics TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS events_calendar_idx ON events(calendar_id);
CREATE INDEX IF NOT EXISTS events_href_idx ON events(calendar_id, href);

CREATE TABLE IF NOT EXISTS event_rsvps (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  member_id TEXT,
  guest_name TEXT,
  response TEXT NOT NULL DEFAULT 'yes',
  message TEXT NOT NULL DEFAULT '',
  share_link_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS rsvps_event_idx ON event_rsvps(event_id);

CREATE TABLE IF NOT EXISTS share_links (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  url TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_member_idx ON notifications(member_id, created_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  failed_at TEXT
);

CREATE TABLE IF NOT EXISTS calendar_feeds (
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS hidden_events (
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL,
  href TEXT NOT NULL,
  uid TEXT,
  title TEXT,
  start_at TEXT,
  end_at TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  hidden_at TEXT NOT NULL,
  etag TEXT,
  UNIQUE(calendar_id, href)
);

CREATE TABLE IF NOT EXISTS pending_events (
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL,
  href TEXT NOT NULL,
  uid TEXT,
  title TEXT,
  start_at TEXT,
  end_at TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  etag TEXT,
  raw_ics TEXT,
  discovered_at TEXT NOT NULL,
  UNIQUE(calendar_id, href)
);

CREATE TABLE IF NOT EXISTS task_exports (
  task_id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  name TEXT NOT NULL DEFAULT 'Passkey',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS webauthn_member_idx ON webauthn_credentials(member_id);

CREATE TABLE IF NOT EXISTS recovery_codes (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS recovery_member_idx ON recovery_codes(member_id);

CREATE TABLE IF NOT EXISTS mfa_challenges (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'app',
  device_name TEXT,
  platform TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders_sent (
  key TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_flows (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  member_id TEXT NOT NULL,
  code_verifier_enc TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS photo_sources (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'immich',
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS display_profiles (
  id TEXT PRIMARY KEY,
  addon_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  view_member_id TEXT,
  board_config TEXT,
  board_rotation TEXT,
  orientation TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS display_pairings (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  poll_token_hash TEXT NOT NULL UNIQUE,
  addon_id TEXT NOT NULL,
  name TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  view_member_id TEXT,
  issued_token_enc TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  approved_at TEXT,
  claimed_at TEXT
);
CREATE INDEX IF NOT EXISTS display_pairings_expires_idx ON display_pairings(expires_at);

CREATE TABLE IF NOT EXISTS display_tokens (
  id TEXT PRIMARY KEY,
  addon_id TEXT NOT NULL,
  name TEXT NOT NULL,
  view_member_id TEXT,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  board_config TEXT,
  board_rotation TEXT,
  orientation TEXT,
  profile_id TEXT
);
CREATE TABLE IF NOT EXISTS display_boards (
  id TEXT PRIMARY KEY,
  display_id TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  sort REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS display_boards_display_idx ON display_boards(display_id, sort);
CREATE INDEX IF NOT EXISTS display_tokens_addon_idx ON display_tokens(addon_id);
`);

// Columns added after the first schema draft; harmless if they already exist.
try {
  db.exec("ALTER TABLE tasks ADD COLUMN reminder_minutes INTEGER");
} catch {
  /* exists */
}
for (const ddl of [
  'ALTER TABLE members ADD COLUMN location_name TEXT',
  'ALTER TABLE members ADD COLUMN latitude REAL',
  'ALTER TABLE members ADD COLUMN longitude REAL',
  'ALTER TABLE members ADD COLUMN totp_secret_enc TEXT',
  'ALTER TABLE members ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE members ADD COLUMN totp_last_step INTEGER',
  "ALTER TABLE members ADD COLUMN colour_theme TEXT NOT NULL DEFAULT 'sunny'",
  'ALTER TABLE invites ADD COLUMN label TEXT',
  'ALTER TABLE devices ADD COLUMN expires_at TEXT',
  'ALTER TABLE event_rsvps ADD COLUMN edit_token_hash TEXT',
  'ALTER TABLE tasks ADD COLUMN category_id TEXT',
  'ALTER TABLE list_items ADD COLUMN category_id TEXT',
  'ALTER TABLE labels ADD COLUMN created_by TEXT',
  'ALTER TABLE categories ADD COLUMN created_by TEXT',
  "ALTER TABLE caldav_connections ADD COLUMN provider TEXT NOT NULL DEFAULT 'caldav'",
  'ALTER TABLE caldav_connections ADD COLUMN account_email TEXT',
  'ALTER TABLE caldav_connections ADD COLUMN external_account_id TEXT',
  'ALTER TABLE caldav_connections ADD COLUMN access_token_enc TEXT',
  'ALTER TABLE caldav_connections ADD COLUMN refresh_token_enc TEXT',
  'ALTER TABLE caldav_connections ADD COLUMN token_expires_at TEXT',
  'ALTER TABLE caldav_connections ADD COLUMN scope TEXT',
  'ALTER TABLE display_tokens ADD COLUMN board_config TEXT',
  'ALTER TABLE display_tokens ADD COLUMN board_rotation TEXT',
  'ALTER TABLE display_tokens ADD COLUMN orientation TEXT',
  'ALTER TABLE display_tokens ADD COLUMN profile_id TEXT',
  'ALTER TABLE display_pairings ADD COLUMN profile_id TEXT',
]) {
  try {
    db.exec(ddl);
  } catch {
    /* exists */
  }
}

// Backfill expiry for device tokens created before expiry tracking existed
// (tokens remain valid for 90 days from their original creation date).
for (const row of qAll<any>('SELECT id, created_at FROM devices WHERE expires_at IS NULL')) {
  const created = new Date(row.created_at || '').getTime();
  const base = Number.isFinite(created) ? created : Date.now();
  qRun('UPDATE devices SET expires_at = ? WHERE id = ?', new Date(base + 90 * 86_400_000).toISOString(), row.id);
}

// ---------------------------------------------------------------------------
// Entity mapping
// ---------------------------------------------------------------------------

type EntityDef = {
  table: string;
  columns: string[];
  json: string[];
  bool: string[];
};

const tsCols = ['created_at', 'updated_at', 'version', 'deleted_at'];

export const ENTITY_DEFS = {
  member: {
    table: 'members',
    columns: ['id', 'name', 'slug', 'kind', 'role', 'email', 'color', 'emoji', 'active', 'colour_theme', 'location_name', 'latitude', 'longitude', 'password_hash', 'totp_secret_enc', 'totp_enabled', ...tsCols],
    json: [],
    bool: ['active', 'totp_enabled'],
  },
  status: {
    table: 'statuses',
    columns: ['id', 'name', 'color', 'category', 'sort', ...tsCols],
    json: [],
    bool: [],
  },
  label: {
    table: 'labels',
    columns: ['id', 'name', 'color', 'created_by', ...tsCols],
    json: [],
    bool: [],
  },
  category: {
    table: 'categories',
    columns: ['id', 'name', 'color', 'icon', 'sort', 'created_by', ...tsCols],
    json: [],
    bool: [],
  },
  task: {
    table: 'tasks',
    columns: [
      'id', 'title', 'notes', 'status_id', 'category_id', 'priority', 'assignees', 'labels', 'owner_id', 'visibility',
      'visible_member_ids', 'due_at', 'all_day', 'start_at', 'parent_id', 'recurrence_rule', 'sort_order',
      'archived', 'completed_at', 'export_calendar_id', 'reminder_minutes', 'created_by', ...tsCols,
    ],
    json: ['assignees', 'labels', 'visible_member_ids'],
    bool: ['all_day', 'archived'],
  },
  comment: {
    table: 'task_comments',
    columns: ['id', 'task_id', 'author_id', 'body', ...tsCols],
    json: [],
    bool: [],
  },
  attachment: {
    table: 'attachments',
    columns: ['id', 'task_id', 'comment_id', 'filename', 'mime', 'size', 'sha256', 'author_id', ...tsCols],
    json: [],
    bool: [],
  },
  list: {
    table: 'lists',
    columns: ['id', 'name', 'color', 'icon', 'sort', ...tsCols],
    json: [],
    bool: [],
  },
  list_item: {
    table: 'list_items',
    columns: ['id', 'list_id', 'category_id', 'text', 'note', 'qty', 'checked', 'checked_at', 'checked_by', 'sort', 'promoted_task_id', ...tsCols],
    json: [],
    bool: ['checked'],
  },
  calendar: {
    table: 'calendars',
    columns: ['id', 'name', 'color', 'kind', 'connection_id', 'href', 'sort', ...tsCols],
    json: [],
    bool: [],
  },
  event: {
    table: 'events',
    columns: [
      'id', 'calendar_id', 'uid', 'href', 'etag', 'title', 'description', 'location', 'start_at', 'end_at',
      'all_day', 'timezone', 'rrule', 'exdates', 'recurrence_id', 'master_id', 'owner_id', 'visibility',
      'visible_member_ids', 'tags', 'origin', 'task_id', 'reminder_minutes', 'raw_ics', ...tsCols,
    ],
    json: ['exdates', 'visible_member_ids', 'tags'],
    bool: ['all_day'],
  },
  rsvp: {
    table: 'event_rsvps',
    columns: ['id', 'event_id', 'member_id', 'guest_name', 'response', 'message', 'share_link_id', ...tsCols],
    json: [],
    bool: [],
  },
} as const satisfies Record<string, EntityDef>;

export type EntityName = keyof typeof ENTITY_DEFS;

function defOf(entity: EntityName): EntityDef {
  return ENTITY_DEFS[entity] as unknown as EntityDef;
}

function encodeValue(def: EntityDef, col: string, value: any): any {
  if (def.json.includes(col)) return JSON.stringify(Array.isArray(value) ? value : value ?? []);
  if (def.bool.includes(col)) return value ? 1 : 0;
  if (value === undefined) return null;
  return value;
}

export function decodeRow(entity: EntityName, row: Record<string, any>): any {
  const def = defOf(entity);
  const out: Record<string, any> = {};
  for (const col of def.columns) {
    const v = row[col];
    if (def.json.includes(col)) {
      try {
        out[col] = JSON.parse(v || '[]');
      } catch {
        out[col] = [];
      }
    } else if (def.bool.includes(col)) {
      out[col] = !!v;
    } else {
      out[col] = v === undefined ? null : v;
    }
  }
  return out;
}

export function toClientRecord(entity: EntityName, rec: any): any {
  if (!rec) return rec;
  const copy = { ...rec };
  delete copy.raw_ics;
  delete copy.password_hash;
  delete copy.totp_secret_enc;
  delete copy.totp_enabled;
  delete copy.totp_last_step;
  if (entity === 'member') {
    delete copy.email;
    // Exact coordinates and town are only exposed to the member themselves.
    delete copy.location_name;
    delete copy.latitude;
    delete copy.longitude;
  }
  return copy;
}

export function getRowRaw(entity: EntityName, id: string): Record<string, any> | undefined {
  const def = defOf(entity);
  return qGet(`SELECT * FROM ${def.table} WHERE id = ?`, id) as Record<string, any> | undefined;
}

export function getEntity(entity: EntityName, id: string): any | undefined {
  const row = getRowRaw(entity, id);
  return row ? decodeRow(entity, row) : undefined;
}

function writeRow(entity: EntityName, rec: Record<string, any>, mode: 'insert' | 'update' = 'insert'): void {
  const def = defOf(entity);
  const cols = def.columns;
  const placeholders = cols.map(() => '?').join(', ');
  const values = cols.map((c) => encodeValue(def, c, rec[c]));
  const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  qRun(
    `INSERT INTO ${def.table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`,
    ...values,
  );
  void mode;
}

export function logChange(entity: string, entityId: string, op: string): number {
  const res = qRun('INSERT INTO change_log (entity, entity_id, op, at) VALUES (?, ?, ?, ?)', entity, entityId, op, nowIso());
  return Number(res.lastInsertRowid);
}

export function currentSeq(): number {
  const row = qGet<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM change_log');
  return Number(row?.seq || 0);
}

export function createEntity(entity: EntityName, partial: Record<string, any>, log = true): any {
  const def = defOf(entity);
  const ts = nowIso();
  const rec: Record<string, any> = {
    id: partial.id || (awaitlessNewId()),
    created_at: ts,
    updated_at: ts,
    version: 1,
    deleted_at: null,
  };
  for (const col of def.columns) {
    if (col in partial && partial[col] !== undefined) rec[col] = partial[col];
  }
  if (entity === 'event') {
    // raw_ics is not in shared types but may be supplied by the server.
    if (partial.raw_ics !== undefined) rec.raw_ics = partial.raw_ics;
  }
  if (entity === 'member' && !rec.colour_theme) rec.colour_theme = 'sunny';
  writeRow(entity, rec);
  if (log) logChange(entity, rec.id, 'create');
  return decodeRow(entity, getRowRaw(entity, rec.id)!);
}

// Small indirection so createEntity stays synchronous while reusing the shared ULID generator.
import { newId } from '@oppidum/shared';
function awaitlessNewId(): string {
  return newId();
}

export function updateEntity(entity: EntityName, id: string, patch: Record<string, any>, log = true): any {
  const existingRow = getRowRaw(entity, id);
  if (!existingRow) throw new Error(`${entity} ${id} not found`);
  const existing = decodeRow(entity, existingRow);
  const next: Record<string, any> = {
    ...existing,
    ...patch,
    id,
    created_at: existing.created_at,
    updated_at: nowIso(),
    version: (existing.version || 0) + 1,
    deleted_at: patch.deleted_at !== undefined ? patch.deleted_at : existing.deleted_at,
  };
  // Internal columns not part of shared records.
  if (entity === 'event' && patch.raw_ics === undefined && existingRow.raw_ics !== undefined) {
    next.raw_ics = existingRow.raw_ics;
  }
  writeRow(entity, next);
  if (log) logChange(entity, id, 'update');
  return decodeRow(entity, getRowRaw(entity, id)!);
}

export function softDeleteEntity(entity: EntityName, id: string, log = true): any | undefined {
  const existingRow = getRowRaw(entity, id);
  if (!existingRow) return undefined;
  if (existingRow.deleted_at) return decodeRow(entity, existingRow);
  const ts = nowIso();
  const def = defOf(entity);
  const inc = def.columns.includes('updated_at') && def.columns.includes('version') ? ', updated_at = ?, version = version + 1' : '';
  if (inc) qRun(`UPDATE ${def.table} SET deleted_at = ?${inc} WHERE id = ?`, ts, ts, id);
  else qRun(`UPDATE ${def.table} SET deleted_at = ? WHERE id = ?`, ts, id);
  if (log) logChange(entity, id, 'delete');
  return decodeRow(entity, getRowRaw(entity, id)!);
}

export function setEventRaw(entity: EntityName, id: string, rawIcs: string): void {
  const def = defOf(entity);
  qRun(`UPDATE ${def.table} SET raw_ics = ? WHERE id = ?`, rawIcs, id);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function getSetting<T = any>(key: string, fallback: T): T {
  const row = qGet<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSetting(key: string, value: any): void {
  qRun(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    JSON.stringify(value),
  );
}

export function deleteSetting(key: string): void {
  qRun('DELETE FROM settings WHERE key = ?', key);
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

function dateStamp(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export function createBackup(label: 'manual' | 'daily' = 'manual'): { name: string; size: number } {
  const d = new Date();
  const stamp = `${dateStamp(d)}-${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}${String(d.getUTCSeconds()).padStart(2, '0')}`;
  const safeLabel = label.replace(/[^a-z0-9-]/gi, '');
  const name = `oppidum-${stamp}${safeLabel ? '-' + safeLabel : ''}.sqlite`;
  if (!/^[A-Za-z0-9._-]+\.sqlite$/.test(name)) throw new Error('Invalid backup name');
  const target = path.join(BACKUPS_DIR, name);
  const escaped = target.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  pruneBackups();
  return { name, size: fs.statSync(target).size };
}

export function listBackups(): Array<{ name: string; size: number; created_at: string }> {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  return fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith('.sqlite'))
    .map((f) => {
      const st = fs.statSync(path.join(BACKUPS_DIR, f));
      return { name: f, size: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

function pruneBackups(keep = 14): void {
  const files = listBackups();
  for (const f of files.slice(keep)) {
    try {
      fs.unlinkSync(path.join(BACKUPS_DIR, f.name));
    } catch {
      /* ignore */
    }
  }
}

export function maybeDailyBackup(): void {
  const tz = getSetting<string>('timezone', 'UTC');
  const now = new Date();
  let hour = now.getUTCHours();
  let date = dateStamp(now);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    hour = Number(get('hour'));
    date = `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    /* fall back to UTC */
  }
  if (hour < 2) return;
  if (getSetting<string>('last_backup_date', '') === date) return;
  try {
    createBackup('daily');
    setSetting('last_backup_date', date);
  } catch (err) {
    console.error('[backup] failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

import { DEFAULT_STATUSES } from '@oppidum/shared';

export function ensureDefaultStatuses(): void {
  const count = qGet<{ c: number }>('SELECT COUNT(*) AS c FROM statuses')!.c;
  if (count > 0) return;
  const ts = nowIso();
  DEFAULT_STATUSES.forEach((s, i) => {
    createEntity('status', { name: s.name, color: s.color, category: s.category, sort: i + 1 }, true);
  });
  void ts;
}

ensureDefaultStatuses();
