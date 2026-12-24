import crypto from 'node:crypto';
import * as rruleNs from 'rrule';
const { rrulestr } = ((rruleNs as any).default ?? rruleNs) as typeof import('rrule');
import {
  BOARD_ROTATION_DEFAULT_SECONDS,
  BOARD_ROTATION_MAX_SECONDS,
  BOARD_ROTATION_MIN_SECONDS,
  canSee,
  computeDaylight,
  defaultBoardConfig,
  defaultDisplayRotation,
  newId,
  normalizeBoardConfig,
  normalizeBoardFontScale,
  normalizeBoardOrientation,
  type BoardConfig,
  type BoardOrientation,
  type DaylightInfo,
  type DisplayRotation,
  type DisplayTokenRecord,
  type SolarDay,
  type WeatherInfo,
} from '@oppidum/shared';
import { CORE_DISPLAY_ID, CORE_DISPLAY_NAME } from './displayApp.ts';
import { currentSeq, decodeRow, getEntity, getSetting, qAll, qGet, qRun, setSetting, toClientRecord, transaction } from './db.ts';
import { HttpError, badRequest, conflict, notFound } from './errors.ts';
import { publicMember } from './auth.ts';
import { fetchSolarTimes, fetchWeather } from './weather.ts';
import { buildDisplayPhotoAlbums } from './photoService.ts';
import { buildDisplayRssFeeds, type DisplayRssFeed } from './rssService.ts';
import { resolveWeatherLocation } from './locationService.ts';
import { normalizeDisplaySlugInput, uniqueDisplaySlug } from './displaySlugs.ts';
import { decryptSecret, encryptSecret, hashToken, nowIso, randomToken } from './util.ts';

const PAIR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_TTL_MS = 10 * 60_000;

function pairingCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i++) raw += PAIR_CODE_ALPHABET[crypto.randomInt(0, PAIR_CODE_ALPHABET.length)];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function cleanExpiredPairings(): void {
  qRun("DELETE FROM display_pairings WHERE expires_at <= ? OR status = 'claimed'", nowIso());
}

let displayProfilesEnsured = false;

/** Create display profiles for pre-profile installs (one profile per existing display token). */
export function ensureDisplayProfiles(): void {
  if (displayProfilesEnsured && !qGet<any>('SELECT id FROM display_tokens WHERE profile_id IS NULL LIMIT 1')) return;
  displayProfilesEnsured = true;
  const profiles = qAll<any>('SELECT * FROM display_profiles');
  const byId = new Map<string, any>(profiles.map((p) => [p.id, p]));
  const usedSlugs = new Set<string>(profiles.map((p) => String(p.slug || '').toLowerCase()).filter(Boolean));
  const tokens = qAll<any>('SELECT * FROM display_tokens WHERE addon_id = ?', CORE_DISPLAY_ID);
  if (!tokens.length) return;
  transaction(() => {
    for (const row of tokens) {
      let profileId = typeof row.profile_id === 'string' && row.profile_id ? row.profile_id : row.id;
      if (byId.has(profileId)) {
        if (row.profile_id !== profileId) qRun('UPDATE display_tokens SET profile_id = ? WHERE id = ?', profileId, row.id);
        continue;
      }
      const slug = uniqueDisplaySlug(row.name || CORE_DISPLAY_NAME, usedSlugs);
      usedSlugs.add(slug);
      const ts = row.created_at || nowIso();
      qRun(
        `INSERT INTO display_profiles (id, addon_id, name, slug, view_member_id, board_config, board_rotation, orientation, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        profileId,
        row.addon_id || CORE_DISPLAY_ID,
        row.name || CORE_DISPLAY_NAME,
        slug,
        row.view_member_id || null,
        row.board_config || null,
        row.board_rotation || null,
        row.orientation || null,
        ts,
        row.updated_at || ts,
      );
      qRun('UPDATE display_tokens SET profile_id = ? WHERE id = ?', profileId, row.id);
      byId.set(profileId, { id: profileId, name: row.name || CORE_DISPLAY_NAME, slug });
    }
  });
}

export function startDisplayPairing(deviceName?: string, slug?: string) {
  ensureDisplayProfiles();
  cleanExpiredPairings();
  let target: any = null;
  if (slug !== undefined && slug !== null && String(slug).trim()) {
    const normalized = String(slug).trim().toLowerCase();
    target = qGet<any>('SELECT * FROM display_profiles WHERE lower(slug) = ?', normalized);
    if (!target) {
      throw new HttpError(404, 'DISPLAY_NOT_FOUND', `No display called “${normalized}” exists. Check the link or open /display to pair a new display.`);
    }
  }
  const id = newId();
  const code = pairingCode();
  const pollToken = randomToken(32);
  const ts = nowIso();
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
  qRun(
    `INSERT INTO display_pairings (id, code, poll_token_hash, addon_id, name, status, view_member_id, issued_token_enc, expires_at, created_at, profile_id)
     VALUES (?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?, ?)`,
    id,
    code,
    hashToken(pollToken),
    CORE_DISPLAY_ID,
    (deviceName || '').trim().slice(0, 80) || null,
    expiresAt,
    ts,
    target ? target.id : null,
  );
  return {
    pairing_id: id,
    code,
    poll_token: pollToken,
    expires_at: expiresAt,
    ...(target ? { target: { id: target.id, name: target.name, slug: target.slug } } : {}),
  };
}

export function pollDisplayPairing(pairingId: string, pollToken: string) {
  const row = qGet<any>('SELECT * FROM display_pairings WHERE id = ?', pairingId);
  if (!row || !pollToken || hashToken(pollToken) !== row.poll_token_hash) {
    throw new HttpError(404, 'PAIRING_NOT_FOUND', 'This pairing request is no longer valid. Reload the display to get a new code.');
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    qRun('DELETE FROM display_pairings WHERE id = ?', row.id);
    throw new HttpError(410, 'PAIRING_EXPIRED', 'The pairing code expired. Reload the display to get a new code.');
  }
  if (row.status === 'pending') {
    return { status: 'pending' as const, expires_at: row.expires_at };
  }
  if (row.status === 'approved' && row.issued_token_enc) {
    const token = decryptSecret(row.issued_token_enc);
    qRun("UPDATE display_pairings SET status = 'claimed', issued_token_enc = NULL, claimed_at = ? WHERE id = ?", nowIso(), row.id);
    const profile = row.profile_id ? qGet<any>('SELECT * FROM display_profiles WHERE id = ?', row.profile_id) : null;
    return {
      status: 'approved' as const,
      token,
      display: profile
        ? { id: profile.id, name: profile.name, slug: profile.slug, view_member_id: profile.view_member_id || null }
        : { id: row.id, name: row.name, view_member_id: row.view_member_id || null },
    };
  }
  throw new HttpError(410, 'PAIRING_CLAIMED', 'This display was already paired. Reload to start again.');
}

export function listDisplayPairings() {
  ensureDisplayProfiles();
  cleanExpiredPairings();
  const rows = qAll<any>(
    `SELECT p.id, p.code, p.name, p.status, p.view_member_id, p.expires_at, p.created_at, p.approved_at,
            p.profile_id, m.name AS view_member_name, pr.name AS target_name, pr.slug AS target_slug,
            pr.view_member_id AS target_view_member_id
     FROM display_pairings p
     LEFT JOIN members m ON m.id = p.view_member_id
     LEFT JOIN display_profiles pr ON pr.id = p.profile_id
     WHERE p.addon_id = ? AND p.status IN ('pending', 'approved')
     ORDER BY p.created_at DESC LIMIT 100`,
    CORE_DISPLAY_ID,
  );
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name || null,
    status: r.status,
    view_member_id: r.view_member_id || null,
    view_member_name: r.view_member_name || null,
    target_profile_id: r.profile_id || null,
    target_name: r.target_name || null,
    target_slug: r.target_slug || null,
    target_view_member_id: r.target_view_member_id || null,
    expires_at: r.expires_at,
    created_at: r.created_at,
    approved_at: r.approved_at || null,
  }));
}

export function approveDisplayPairing(pairingId: string, input: { name?: string; view_member_id?: string | null; profile_id?: string | null }) {
  ensureDisplayProfiles();
  const row = qGet<any>('SELECT * FROM display_pairings WHERE id = ?', pairingId);
  if (!row) throw notFound('Pairing request not found.');
  if (row.status !== 'pending') throw badRequest('That pairing request was already handled.');
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    qRun('DELETE FROM display_pairings WHERE id = ?', row.id);
    throw new HttpError(410, 'PAIRING_EXPIRED', 'That pairing code expired. Ask the display for a new code.');
  }
  let targetProfile: any = null;
  const requestedProfileId = row.profile_id || input.profile_id || null;
  if (requestedProfileId) {
    targetProfile = qGet<any>('SELECT * FROM display_profiles WHERE id = ?', requestedProfileId);
    if (!targetProfile) throw badRequest('That display no longer exists.');
  }
  let viewMember: any = null;
  if (targetProfile) {
    if (targetProfile.view_member_id) {
      viewMember = getEntity('member', targetProfile.view_member_id);
      if (!viewMember || viewMember.deleted_at || !viewMember.active || viewMember.kind !== 'adult') {
        throw badRequest('That display’s view member is no longer active. Choose another display or update its view.');
      }
    }
  } else if (input.view_member_id) {
    viewMember = getEntity('member', input.view_member_id);
    if (!viewMember || viewMember.deleted_at || !viewMember.active || viewMember.kind !== 'adult') {
      throw badRequest('Choose an active adult member for this display’s view.');
    }
  }
  const ts = nowIso();
  let profileId: string;
  let deviceName: string;
  if (targetProfile) {
    profileId = targetProfile.id;
    deviceName = (input.name || row.name || `${targetProfile.name} screen`).trim().slice(0, 80) || `${targetProfile.name} screen`;
  } else {
    profileId = newId();
    const displayName = (input.name || row.name || CORE_DISPLAY_NAME).trim().slice(0, 80) || `${CORE_DISPLAY_NAME} display`;
    deviceName = displayName;
    const usedSlugs = qAll<any>('SELECT slug FROM display_profiles').map((p) => p.slug);
    const slug = uniqueDisplaySlug(displayName, usedSlugs);
    qRun(
      `INSERT INTO display_profiles (id, addon_id, name, slug, view_member_id, board_config, board_rotation, orientation, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      profileId,
      CORE_DISPLAY_ID,
      displayName,
      slug,
      viewMember?.id || null,
      ts,
      ts,
    );
    targetProfile = qGet<any>('SELECT * FROM display_profiles WHERE id = ?', profileId);
  }
  const token = `opp_disp_${randomToken(32)}`;
  const tokenId = newId();
  qRun(
    `INSERT INTO display_tokens (id, addon_id, name, view_member_id, token_prefix, token_hash, created_at, last_seen_at, revoked_at, profile_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    tokenId,
    CORE_DISPLAY_ID,
    deviceName,
    targetProfile.view_member_id || null,
    token.slice(0, 12),
    hashToken(token),
    ts,
    profileId,
  );
  qRun(
    "UPDATE display_pairings SET status = 'approved', name = ?, view_member_id = ?, profile_id = ?, issued_token_enc = ?, approved_at = ? WHERE id = ?",
    deviceName,
    targetProfile.view_member_id || null,
    profileId,
    encryptSecret(token),
    ts,
    row.id,
  );
  return {
    display: displayProfileSummary(profileId),
    device: {
      id: tokenId,
      profile_id: profileId,
      name: deviceName,
      token_prefix: token.slice(0, 12),
      created_at: ts,
      last_seen_at: null,
      revoked_at: null,
    },
  };
}

export function denyDisplayPairing(pairingId: string): { ok: true } {
  const row = qGet<any>('SELECT id FROM display_pairings WHERE id = ?', pairingId);
  if (!row) throw notFound('Pairing request not found.');
  qRun('DELETE FROM display_pairings WHERE id = ?', row.id);
  return { ok: true };
}

export function getDisplayProfile(profileId: string): any | null {
  ensureDisplayProfiles();
  return qGet<any>('SELECT * FROM display_profiles WHERE id = ? AND addon_id = ?', profileId, CORE_DISPLAY_ID) || null;
}

export function findDisplayProfileBySlug(slug: string): any | null {
  ensureDisplayProfiles();
  const normalized = String(slug || '').trim().toLowerCase();
  if (!normalized) return null;
  return qGet<any>('SELECT * FROM display_profiles WHERE lower(slug) = ? AND addon_id = ?', normalized, CORE_DISPLAY_ID) || null;
}

/** Accept either a profile id or a screen/device id for admin endpoints. */
export function resolveAdminDisplayProfile(id: string): any {
  ensureDisplayProfiles();
  const direct = getDisplayProfile(id);
  if (direct) return direct;
  const device = qGet<any>('SELECT profile_id FROM display_tokens WHERE id = ?', id);
  if (device?.profile_id) {
    const profile = getDisplayProfile(device.profile_id);
    if (profile) return profile;
  }
  throw notFound('Display not found.');
}

function displayProfileSummary(profileId: string): any | null {
  const profile = qGet<any>(
    `SELECT p.*, m.name AS view_member_name
     FROM display_profiles p
     LEFT JOIN members m ON m.id = p.view_member_id
     WHERE p.id = ? AND p.addon_id = ?`,
    profileId,
    CORE_DISPLAY_ID,
  );
  if (!profile) return null;
  const devices = qAll<any>(
    'SELECT id, profile_id, name, token_prefix, created_at, last_seen_at, revoked_at FROM display_tokens WHERE profile_id = ? ORDER BY created_at ASC',
    profileId,
  ).map((d) => ({
    id: d.id,
    profile_id: d.profile_id,
    name: d.name,
    token_prefix: d.token_prefix,
    created_at: d.created_at,
    last_seen_at: d.last_seen_at || null,
    revoked_at: d.revoked_at || null,
  }));
  const active = devices.filter((d) => !d.revoked_at);
  const lastSeen = devices.map((d) => d.last_seen_at).filter((v): v is string => !!v).sort().pop() || null;
  return {
    id: profile.id,
    name: profile.name,
    slug: profile.slug,
    url: `/display/${profile.slug}`,
    view_member_id: profile.view_member_id || null,
    view_member_name: profile.view_member_name || null,
    board_customized: !!profile.board_config,
    board_name: getDisplayBoard(profile).name || null,
    created_at: profile.created_at,
    updated_at: profile.updated_at || profile.created_at,
    devices,
    active_devices: active.length,
    last_seen_at: lastSeen,
    token_prefix: active[0]?.token_prefix || devices[0]?.token_prefix || null,
    revoked_at: active.length === 0 && devices.length > 0 ? devices.map((d) => d.revoked_at).filter(Boolean).sort().pop() || null : null,
  };
}

export function listDisplayTokens(): DisplayTokenRecord[] {
  ensureDisplayProfiles();
  const rows = qAll<any>('SELECT id FROM display_profiles WHERE addon_id = ? ORDER BY created_at DESC LIMIT 100', CORE_DISPLAY_ID);
  return rows.map((r) => displayProfileSummary(r.id)).filter(Boolean);
}

export function getDisplayProfileSummary(profileId: string): any {
  ensureDisplayProfiles();
  const summary = displayProfileSummary(profileId);
  if (!summary) throw notFound('Display not found.');
  return summary;
}

export function renameDisplayProfile(profileId: string, input: { name?: string; slug?: string }): any {
  ensureDisplayProfiles();
  const profile = resolveAdminDisplayProfile(profileId);
  const updates: string[] = [];
  const params: any[] = [];
  if (input.name !== undefined) {
    const name = String(input.name || '').trim().slice(0, 80);
    if (!name) throw badRequest('A display needs a name.');
    updates.push('name = ?');
    params.push(name);
  }
  if (input.slug !== undefined) {
    const slug = normalizeDisplaySlugInput(input.slug);
    if (!slug) throw badRequest('Choose a display slug using letters, numbers and hyphens (not a reserved app path).', 'DISPLAY_SLUG_INVALID');
    const existing = qGet<any>('SELECT id FROM display_profiles WHERE lower(slug) = ? AND id != ?', slug, profile.id);
    if (existing) throw conflict('Another display already uses that slug.', 'DISPLAY_SLUG_TAKEN');
    updates.push('slug = ?');
    params.push(slug);
  }
  if (updates.length) {
    updates.push('updated_at = ?');
    params.push(nowIso(), profile.id);
    qRun(`UPDATE display_profiles SET ${updates.join(', ')} WHERE id = ?`, ...params);
  }
  return getDisplayProfileSummary(profile.id);
}

export function moveDisplayDevice(profileId: string, deviceId: string, targetProfileId: string): any {
  ensureDisplayProfiles();
  const source = resolveAdminDisplayProfile(profileId);
  const target = resolveAdminDisplayProfile(targetProfileId);
  const device = qGet<any>('SELECT * FROM display_tokens WHERE id = ? AND profile_id = ?', deviceId, source.id);
  if (!device) throw notFound('Screen not found.');
  if (target.id === source.id) return getDisplayProfileSummary(source.id);
  qRun('UPDATE display_tokens SET profile_id = ?, view_member_id = ? WHERE id = ?', target.id, target.view_member_id || null, device.id);
  return getDisplayProfileSummary(target.id);
}

export interface DisplayBoardEntry {
  id: string;
  name: string;
  config: BoardConfig;
  updated_at: string;
}

export interface DisplayBoardLibrary {
  boards: DisplayBoardEntry[];
  rotation: DisplayRotation;
  orientation: BoardOrientation;
}

export function normalizeDisplayBoard(input: unknown, orientation: unknown = 'landscape'): BoardConfig {
  try {
    return normalizeBoardConfig(input, orientation);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : 'That board configuration is invalid.', 'BOARD_INVALID');
  }
}

function legacyOrientationFromConfig(configText: string | null | undefined): BoardOrientation | null {
  if (!configText) return null;
  try {
    const raw = JSON.parse(configText);
    if (raw && (raw.orientation === 'portrait' || raw.orientation === 'landscape')) return raw.orientation;
  } catch {
    /* ignore */
  }
  return null;
}

/** Orientation is per display; fall back to legacy board configs for migrated data. */
export function displayOrientationForRow(row: any): BoardOrientation {
  if (row && (row.orientation === 'portrait' || row.orientation === 'landscape')) return row.orientation;
  if (row && typeof row.id === 'string') {
    const boardRow = qGet<any>('SELECT config FROM display_boards WHERE display_id = ? ORDER BY sort ASC, created_at ASC LIMIT 1', row.id);
    const fromBoard = legacyOrientationFromConfig(boardRow?.config);
    if (fromBoard) return fromBoard;
  }
  return legacyOrientationFromConfig(row?.board_config) || 'landscape';
}

function parseOrientationInput(value: unknown, fallback: BoardOrientation): BoardOrientation {
  if (value === undefined || value === null) return fallback;
  if (value === 'landscape' || value === 'portrait') return value;
  throw badRequest('Orientation must be landscape or portrait.', 'BOARD_INVALID');
}

function legacyBoardFromRow(row: { board_config?: string | null } | null | undefined, orientation: BoardOrientation): BoardConfig {
  if (row?.board_config) {
    try {
      return normalizeDisplayBoard(JSON.parse(row.board_config), orientation);
    } catch {
      /* fall through to default */
    }
  }
  return defaultBoardConfig(orientation);
}

function withName(config: BoardConfig, nameInput: unknown, fallback: string, orientation: BoardOrientation): { name: string; config: BoardConfig } {
  const raw = typeof nameInput === 'string' ? nameInput.trim().slice(0, 60) : '';
  const name = raw || (config.name || '').trim().slice(0, 60) || fallback;
  return { name, config: normalizeDisplayBoard({ ...config, name }, orientation) };
}

function queryDisplayBoards(displayId: string, orientation: BoardOrientation): DisplayBoardEntry[] {
  const rows = qAll<any>('SELECT id, name, config, updated_at FROM display_boards WHERE display_id = ? ORDER BY sort ASC, created_at ASC', displayId);
  return rows.map((r) => {
    let config = defaultBoardConfig(orientation);
    try {
      config = normalizeDisplayBoard(JSON.parse(r.config), orientation);
    } catch {
      /* default */
    }
    const named = withName(config, r.name, 'Board', orientation);
    return { id: r.id, name: named.name, config: named.config, updated_at: r.updated_at };
  });
}

function ensureDisplayBoards(row: any, orientation: BoardOrientation): DisplayBoardEntry[] {
  const existing = queryDisplayBoards(row.id, orientation);
  if (existing.length > 0) return existing;
  const legacy = legacyBoardFromRow(row, orientation);
  const named = withName(legacy, legacy.name, 'Family board', orientation);
  const id = newId();
  const ts = nowIso();
  qRun(
    'INSERT INTO display_boards (id, display_id, name, config, sort, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
    id,
    row.id,
    named.name,
    JSON.stringify(named.config),
    ts,
    ts,
  );
  return [{ id, name: named.name, config: named.config, updated_at: ts }];
}

function parseStoredRotation(rawText: string | null | undefined, validIds: string[]): DisplayRotation {
  if (!rawText) return { ...defaultDisplayRotation(), board_ids: [...validIds] };
  try {
    const raw = JSON.parse(rawText);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...defaultDisplayRotation(), board_ids: [...validIds] };
    const n = Number(raw.interval_seconds);
    const interval = Number.isFinite(n) ? Math.min(BOARD_ROTATION_MAX_SECONDS, Math.max(BOARD_ROTATION_MIN_SECONDS, Math.round(n))) : BOARD_ROTATION_DEFAULT_SECONDS;
    const ids = Array.isArray(raw.board_ids)
      ? [...new Set<string>((raw.board_ids as unknown[]).filter((id: unknown): id is string => typeof id === 'string' && validIds.includes(id)))]
      : [...validIds];
    return { enabled: raw.enabled === true, interval_seconds: interval, board_ids: ids };
  } catch {
    return { ...defaultDisplayRotation(), board_ids: [...validIds] };
  }
}

function validateRotationInput(input: unknown, validIds: string[]): DisplayRotation {
  if (input === undefined || input === null) return { ...defaultDisplayRotation(), board_ids: [...validIds] };
  if (typeof input !== 'object' || Array.isArray(input)) throw badRequest('Rotation settings are invalid.', 'BOARD_INVALID');
  const raw = input as Record<string, any>;
  const enabled = raw.enabled === true;
  let interval = BOARD_ROTATION_DEFAULT_SECONDS;
  if (raw.interval_seconds !== undefined) {
    const n = Number(raw.interval_seconds);
    if (!Number.isFinite(n) || Math.round(n) !== n || n < BOARD_ROTATION_MIN_SECONDS || n > BOARD_ROTATION_MAX_SECONDS) {
      throw badRequest(`Rotation interval must be between ${BOARD_ROTATION_MIN_SECONDS} and ${BOARD_ROTATION_MAX_SECONDS} seconds.`, 'BOARD_INVALID');
    }
    interval = n;
  }
  let ids: string[];
  if (raw.board_ids === undefined) {
    ids = [...validIds];
  } else {
    if (!Array.isArray(raw.board_ids)) throw badRequest('Rotation boards must be a list.', 'BOARD_INVALID');
    ids = [];
    for (const value of raw.board_ids) {
      if (typeof value !== 'string') throw badRequest('Rotation boards must be board ids.', 'BOARD_INVALID');
      if (!validIds.includes(value)) throw badRequest('Rotation refers to a board that does not exist.', 'BOARD_INVALID');
      if (!ids.includes(value)) ids.push(value);
    }
  }
  return { enabled, interval_seconds: interval, board_ids: ids };
}

/** Primary/first board for legacy endpoints and display list metadata. */
export function getDisplayBoard(row: any): BoardConfig {
  const orientation = displayOrientationForRow(row);
  if (row && typeof row.id === 'string') {
    const boards = queryDisplayBoards(row.id, orientation);
    if (boards.length > 0) return boards[0]!.config;
  }
  return legacyBoardFromRow(row, orientation);
}

export function getDisplayBoardLibrary(row: any, orientationOverride?: BoardOrientation): DisplayBoardLibrary {
  const orientation = orientationOverride || displayOrientationForRow(row);
  const boards = ensureDisplayBoards(row, orientation);
  const validIds = boards.map((b) => b.id);
  const rotation = parseStoredRotation(row.board_rotation, validIds);
  return { boards, rotation, orientation };
}

function resolveBoardsForSnapshot(row: any, boardOverride?: unknown, orientationInput?: BoardOrientation): { board: BoardConfig; orientation: BoardOrientation; rotation: { enabled: boolean; interval_seconds: number; boards: BoardConfig[] } } {
  const orientation = orientationInput || displayOrientationForRow(row);
  if (boardOverride !== undefined) {
    return {
      board: normalizeDisplayBoard(boardOverride, orientation),
      orientation,
      rotation: { enabled: false, interval_seconds: BOARD_ROTATION_DEFAULT_SECONDS, boards: [] },
    };
  }
  const library = getDisplayBoardLibrary(row, orientation);
  const selectedConfigs = library.rotation.board_ids
    .map((id) => library.boards.find((b) => b.id === id))
    .filter((b): b is DisplayBoardEntry => !!b)
    .map((b) => b.config);
  const interval = library.rotation.interval_seconds || BOARD_ROTATION_DEFAULT_SECONDS;
  if (library.rotation.enabled && selectedConfigs.length >= 2) {
    const index = Math.floor(Date.now() / (interval * 1000)) % selectedConfigs.length;
    return {
      board: selectedConfigs[index]!,
      orientation,
      rotation: { enabled: true, interval_seconds: interval, boards: selectedConfigs },
    };
  }
  if (library.rotation.enabled && selectedConfigs.length === 1) {
    return { board: selectedConfigs[0]!, orientation, rotation: { enabled: false, interval_seconds: interval, boards: [] } };
  }
  return { board: library.boards[0]?.config || defaultBoardConfig(orientation), orientation, rotation: { enabled: false, interval_seconds: interval, boards: [] } };
}

/** Legacy single-board save (updates the first/primary board of a display profile). */
export function saveDisplayBoard(displayId: string, input: unknown): BoardConfig {
  const row = resolveAdminDisplayProfile(displayId);
  const profileId = row.id;
  const orientation = displayOrientationForRow(row);
  const boards = ensureDisplayBoards(row, orientation);
  const primary = boards[0]!;
  const board = normalizeDisplayBoard(input, orientation);
  const named = withName(board, board.name, primary.name || 'Board', orientation);
  const ts = nowIso();
  qRun('UPDATE display_boards SET name = ?, config = ?, updated_at = ? WHERE id = ? AND display_id = ?', named.name, JSON.stringify(named.config), ts, primary.id, profileId);
  qRun('UPDATE display_profiles SET board_config = ?, updated_at = ? WHERE id = ?', JSON.stringify(named.config), ts, profileId);
  return named.config;
}

export function saveDisplayBoardLibrary(
  displayId: string,
  input: unknown,
): { boards: DisplayBoardEntry[]; rotation: DisplayRotation; orientation: BoardOrientation; board: BoardConfig; board_customized: boolean } {
  const row = resolveAdminDisplayProfile(displayId);
  const profileId = row.id;
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, any>) : {};
  if (!Array.isArray(raw.boards) || raw.boards.length === 0) throw badRequest('A display needs at least one board.', 'BOARD_INVALID');
  if (raw.boards.length > 12) throw badRequest('A display can hold at most 12 boards.', 'BOARD_INVALID');
  const currentOrientation = displayOrientationForRow(row);
  const orientation = parseOrientationInput(raw.orientation, currentOrientation);
  const existingIds = new Set(qAll<any>('SELECT id FROM display_boards WHERE display_id = ?', profileId).map((r) => r.id));
  const boards: Array<{ id: string; name: string; config: BoardConfig }> = [];
  const seen = new Set<string>();
  for (const [index, item] of raw.boards.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw badRequest(`Board ${index + 1} is invalid.`, 'BOARD_INVALID');
    const entry = item as Record<string, any>;
    let id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (id) {
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw badRequest(`Board ${index + 1} has an invalid id.`, 'BOARD_INVALID');
      if (seen.has(id)) throw badRequest('Board ids must be unique.', 'BOARD_INVALID');
      if (!existingIds.has(id)) {
        const other = qGet<any>('SELECT display_id FROM display_boards WHERE id = ?', id);
        if (other && other.display_id !== profileId) throw badRequest('That board id is already in use.', 'BOARD_INVALID');
      }
    } else {
      id = newId();
    }
    seen.add(id);
    let config: BoardConfig;
    try {
      config = normalizeBoardConfig(entry.config, orientation);
    } catch (err) {
      throw badRequest(`Board ${index + 1}: ${err instanceof Error ? err.message : 'invalid configuration.'}`, 'BOARD_INVALID');
    }
    const named = withName(config, entry.name, `Board ${index + 1}`, orientation);
    boards.push({ id, name: named.name, config: named.config });
  }
  const rotation = validateRotationInput(raw.rotation, boards.map((b) => b.id));
  const ts = nowIso();
  transaction(() => {
    for (const oldId of existingIds) {
      if (!seen.has(oldId)) qRun('DELETE FROM display_boards WHERE id = ? AND display_id = ?', oldId, profileId);
    }
    boards.forEach((b, index) => {
      const exists = qGet<any>('SELECT id FROM display_boards WHERE id = ? AND display_id = ?', b.id, profileId);
      if (exists) {
        qRun('UPDATE display_boards SET name = ?, config = ?, sort = ?, updated_at = ? WHERE id = ? AND display_id = ?', b.name, JSON.stringify(b.config), index + 1, ts, b.id, profileId);
      } else {
        qRun('INSERT INTO display_boards (id, display_id, name, config, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', b.id, profileId, b.name, JSON.stringify(b.config), index + 1, ts, ts);
      }
    });
    qRun('UPDATE display_profiles SET board_config = ?, board_rotation = ?, orientation = ?, updated_at = ? WHERE id = ?', JSON.stringify(boards[0]!.config), JSON.stringify(rotation), orientation, ts, profileId);
  });
  return {
    boards: boards.map((b) => ({ ...b, updated_at: ts })),
    rotation,
    orientation,
    board: boards[0]!.config,
    board_customized: true,
  };
}

/** Revoke every screen attached to a display profile (legacy endpoint). */
export function revokeDisplayToken(id: string): { ok: true } {
  ensureDisplayProfiles();
  const profile = getDisplayProfile(id);
  if (profile) {
    qRun('UPDATE display_tokens SET revoked_at = ? WHERE profile_id = ? AND revoked_at IS NULL', nowIso(), profile.id);
    return { ok: true };
  }
  const row = qGet<any>('SELECT id FROM display_tokens WHERE id = ?', id);
  if (!row) throw notFound('Display not found.');
  qRun('UPDATE display_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), id);
  return { ok: true };
}

export function revokeDisplayDevice(profileId: string, deviceId: string): { ok: true } {
  ensureDisplayProfiles();
  const profile = resolveAdminDisplayProfile(profileId);
  const device = qGet<any>('SELECT id FROM display_tokens WHERE id = ? AND profile_id = ?', deviceId, profile.id);
  if (!device) throw notFound('Screen not found.');
  qRun('UPDATE display_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), device.id);
  return { ok: true };
}

/**
 * Demo-mode only: a stable read-only token for the seeded `demo` display
 * profile. Stored encrypted in settings so every visitor gets the same
 * pre-paired demo screen, and so the admin console shows one "Demo screen"
 * rather than a new token per visitor.
 */
export function getDemoDisplaySession(): { token: string; display: { id: string; name: string; slug: string; view_member_id: string | null } } | null {
  ensureDisplayProfiles();
  const profile = findDisplayProfileBySlug('demo');
  if (!profile) return null;
  const display = {
    id: profile.id as string,
    name: profile.name as string,
    slug: profile.slug as string,
    view_member_id: (profile.view_member_id as string | null) || null,
  };
  const settingKey = 'demo_display_token_enc';
  const stored = getSetting<string | null>(settingKey, null);
  if (stored) {
    try {
      const token = decryptSecret(stored);
      const row = qGet<any>('SELECT id FROM display_tokens WHERE token_hash = ? AND revoked_at IS NULL AND profile_id = ?', hashToken(token), profile.id);
      if (row) return { token, display };
    } catch {
      /* fall through and issue a fresh demo token */
    }
  }
  const token = `opp_disp_${randomToken(32)}`;
  const ts = nowIso();
  qRun(
    `INSERT INTO display_tokens (id, addon_id, name, view_member_id, token_prefix, token_hash, created_at, last_seen_at, revoked_at, profile_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    newId(),
    CORE_DISPLAY_ID,
    'Demo screen',
    display.view_member_id,
    token.slice(0, 12),
    hashToken(token),
    ts,
    profile.id,
  );
  setSetting(settingKey, encryptSecret(token));
  return { token, display };
}

export interface DisplayAuthContext {
  /** The paired screen/device row. */
  token: any;
  device: any;
  /** The display profile whose boards and view this screen shows. */
  profile: any;
  viewMember: any | null;
}

export function resolveDisplayToken(token: string | null | undefined): DisplayAuthContext | null {
  if (!token) return null;
  ensureDisplayProfiles();
  const row = qGet<any>('SELECT * FROM display_tokens WHERE token_hash = ?', hashToken(token));
  if (!row || row.revoked_at || row.addon_id !== CORE_DISPLAY_ID) return null;
  const profile = row.profile_id ? qGet<any>('SELECT * FROM display_profiles WHERE id = ?', row.profile_id) : null;
  if (!profile || profile.addon_id !== CORE_DISPLAY_ID) return null;
  let viewMember: any = null;
  if (profile.view_member_id) {
    viewMember = getEntity('member', profile.view_member_id);
    if (!viewMember || viewMember.deleted_at || !viewMember.active || viewMember.kind !== 'adult') return null;
  }
  const last = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
  if (Date.now() - last > 60_000) {
    qRun('UPDATE display_tokens SET last_seen_at = ? WHERE id = ?', nowIso(), row.id);
  }
  return { token: row, device: row, profile, viewMember };
}

function icsStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function eventOccurrencesInWindow(ev: any, from: Date, to: Date): Array<{ start: Date; end: Date }> {
  const start = new Date(ev.start_at);
  if (Number.isNaN(start.getTime())) return [];
  const end = new Date(ev.end_at);
  const duration = Math.max(0, (Number.isNaN(end.getTime()) ? start.getTime() + 3_600_000 : end.getTime()) - start.getTime());
  if (!ev.rrule) {
    const endTime = start.getTime() + duration;
    if (start.getTime() < to.getTime() && endTime > from.getTime()) return [{ start, end: new Date(endTime) }];
    return [];
  }
  try {
    const lines = [`DTSTART:${icsStamp(start)}`, `RRULE:${ev.rrule}`];
    for (const ex of ev.exdates || []) {
      const d = new Date(ex);
      if (!Number.isNaN(d.getTime())) lines.push(`EXDATE:${icsStamp(d)}`);
    }
    const rule = rrulestr(lines.join('\n'), { dtstart: start });
    const dates = rule.between(from, to, true);
    return dates.map((d) => ({ start: d, end: new Date(d.getTime() + duration) }));
  } catch {
    return [];
  }
}

function displayCanSee(actor: any | null, record: any): boolean {
  if (actor) return canSee(actor, record.owner_id, record.visibility, record.visible_member_ids || []);
  return (record.visibility || 'all') === 'all';
}

export function buildDisplaySnapshot(ctx: DisplayAuthContext, opts: { from?: string; to?: string; board?: unknown; orientation?: BoardOrientation } = {}) {
  const now = new Date();
  let from = opts.from ? new Date(opts.from) : new Date(now.getTime() - 12 * 3_600_000);
  let to = opts.to ? new Date(opts.to) : new Date(now.getTime() + 14 * 86_400_000);
  if (Number.isNaN(from.getTime())) from = new Date(now.getTime() - 12 * 3_600_000);
  if (Number.isNaN(to.getTime())) to = new Date(now.getTime() + 14 * 86_400_000);
  if (to.getTime() <= from.getTime()) to = new Date(from.getTime() + 86_400_000);
  const MAX_WINDOW_MS = 70 * 86_400_000;
  if (to.getTime() - from.getTime() > MAX_WINDOW_MS) to = new Date(from.getTime() + MAX_WINDOW_MS);
  const orientation = normalizeBoardOrientation(opts.orientation ?? displayOrientationForRow(ctx.profile));
  const resolved = resolveBoardsForSnapshot(ctx.profile, opts.board, orientation);
  const board = resolved.board;
  const actor = ctx.viewMember ? ({ ...ctx.viewMember, role: 'member' } as any) : null;
  const tz = getSetting<string>('timezone', 'UTC');

  const members = qAll<any>('SELECT * FROM members WHERE deleted_at IS NULL ORDER BY kind DESC, created_at ASC').map((m) => publicMember(m));
  const statuses = qAll<any>('SELECT * FROM statuses WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC').map((r) => toClientRecord('status', decodeRow('status', r)));
  const categories = qAll<any>('SELECT * FROM categories WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC').map((r) => toClientRecord('category', decodeRow('category', r)));
  const labels = qAll<any>('SELECT * FROM labels WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE ASC').map((r) => toClientRecord('label', decodeRow('label', r)));
  const lists = qAll<any>('SELECT * FROM lists WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC').map((r) => toClientRecord('list', decodeRow('list', r)));
  const listItems = qAll<any>('SELECT * FROM list_items WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC')
    .map((r) => toClientRecord('list_item', decodeRow('list_item', r)))
    .filter((item: any) => lists.some((l: any) => l.id === item.list_id));
  const calendars = qAll<any>('SELECT id, name, color, kind, sort FROM calendars WHERE deleted_at IS NULL ORDER BY sort ASC, created_at ASC');

  const tasks = qAll<any>('SELECT * FROM tasks WHERE deleted_at IS NULL AND archived = 0 ORDER BY sort_order ASC, created_at ASC')
    .map((r) => decodeRow('task', r))
    .filter((t: any) => displayCanSee(actor, t))
    .map((t: any) => ({
      id: t.id,
      title: t.title,
      status_id: t.status_id,
      category_id: t.category_id ?? null,
      priority: t.priority,
      labels: t.labels || [],
      assignees: t.assignees || [],
      owner_id: t.owner_id || null,
      due_at: t.due_at || null,
      all_day: !!t.all_day,
      start_at: t.start_at || null,
      parent_id: t.parent_id || null,
      completed_at: t.completed_at || null,
      sort_order: t.sort_order || 0,
      created_at: t.created_at,
      updated_at: t.updated_at,
    }));

  const events = qAll<any>('SELECT * FROM events WHERE deleted_at IS NULL AND recurrence_id IS NULL ORDER BY start_at ASC LIMIT 5000')
    .map((r) => decodeRow('event', r))
    .filter((ev: any) => displayCanSee(actor, ev));
  const calById = new Map(calendars.map((c: any) => [c.id, c]));
  const occurrences: any[] = [];
  outer: for (const ev of events) {
    const cal = calById.get(ev.calendar_id);
    for (const occ of eventOccurrencesInWindow(ev, from, to)) {
      if (occ.start.getTime() > to.getTime() || occ.end.getTime() <= from.getTime()) continue;
      occurrences.push({
        event_id: ev.id,
        calendar_id: ev.calendar_id,
        calendar_name: cal?.name || 'Calendar',
        calendar_color: cal?.color || '#0E8F8B',
        title: ev.title,
        location: ev.location || '',
        start_at: occ.start.toISOString(),
        end_at: occ.end.toISOString(),
        all_day: !!ev.all_day,
        tags: ev.tags || [],
        owner_id: ev.owner_id || null,
      });
      if (occurrences.length >= 1200) break outer;
    }
  }
  occurrences.sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime());

  return {
    server_time: now.toISOString(),
    cursor: currentSeq(),
    refresh_seconds: 30,
    window: { from: from.toISOString(), to: to.toISOString() },
    household: {
      name: getSetting<string>('household_name', 'Our household'),
      timezone: tz,
    },
    display: {
      id: ctx.profile.id,
      name: ctx.profile.name,
      slug: ctx.profile.slug,
      device_id: ctx.device?.id || null,
      device_name: ctx.device?.name || null,
      view_member_id: ctx.profile.view_member_id || null,
      view_member_name: ctx.viewMember?.name || null,
      orientation: resolved.orientation,
    },
    members,
    statuses,
    categories,
    labels,
    lists,
    list_items: listItems,
    tasks,
    calendars,
    occurrences,
    board,
    rotation: resolved.rotation,
    weather: null as WeatherInfo | null,
    solar: null as { name: string; days: SolarDay[] } | null,
    daylight: null as DaylightInfo | null,
    photo_albums: [] as Awaited<ReturnType<typeof buildDisplayPhotoAlbums>>,
    rss_feeds: [] as DisplayRssFeed[],
  };
}

/** Snapshot plus weather and sunrise/sunset for the view member or household weather location. */
export async function buildDisplaySnapshotWithWeather(ctx: DisplayAuthContext, opts: { from?: string; to?: string; board?: unknown; orientation?: BoardOrientation } = {}) {
  const snapshot = buildDisplaySnapshot(ctx, opts);
  const location = resolveWeatherLocation(ctx.viewMember);
  if (location) {
    const [weather, solarDays] = await Promise.all([
      fetchWeather(location.latitude, location.longitude, location.name),
      fetchSolarTimes(location.latitude, location.longitude),
    ]);
    if (weather) snapshot.weather = weather;
    if (solarDays && solarDays.length) {
      snapshot.solar = { name: location.name, days: solarDays };
      const night = snapshot.board.theme.night;
      const daylight = computeDaylight(solarDays, Date.now(), {
        dark_before_sunset_minutes: night.dark_before_sunset_minutes,
        light_after_sunrise_minutes: night.light_after_sunrise_minutes,
      });
      if (daylight) snapshot.daylight = daylight;
    }
  }
  const boards = [snapshot.board, ...(snapshot.rotation?.boards || [])];
  [snapshot.photo_albums, snapshot.rss_feeds] = await Promise.all([
    buildDisplayPhotoAlbums(ctx.profile.id, boards),
    buildDisplayRssFeeds(boards),
  ]);
  return snapshot;
}

const FONT_SCALE_REBASE_KEY = 'display_font_scale_rebased_100';

/** Convert pre-rebase stored scales (where base CSS was 1.5x smaller) so boards keep their look. */
export function rebaseStoredFontScaleText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cfg: any;
  try {
    cfg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || cfg.fontScale === undefined || cfg.fontScale === null) return null;
  const oldScale = Number(cfg.fontScale);
  if (!Number.isFinite(oldScale)) return null;
  const rebased = normalizeBoardFontScale(oldScale / 1.5);
  if (rebased === oldScale) return null;
  cfg.fontScale = rebased;
  return JSON.stringify(cfg);
}

function migrateDisplayFontScalesOnce(): void {
  if (getSetting<boolean>(FONT_SCALE_REBASE_KEY, false)) return;
  transaction(() => {
    for (const row of qAll<any>('SELECT id, config FROM display_boards')) {
      const next = rebaseStoredFontScaleText(row.config);
      if (next) qRun('UPDATE display_boards SET config = ? WHERE id = ?', next, row.id);
    }
    for (const row of qAll<any>('SELECT id, board_config FROM display_profiles')) {
      const next = rebaseStoredFontScaleText(row.board_config);
      if (next) qRun('UPDATE display_profiles SET board_config = ? WHERE id = ?', next, row.id);
    }
    for (const row of qAll<any>('SELECT id, board_config FROM display_tokens')) {
      const next = rebaseStoredFontScaleText(row.board_config);
      if (next) qRun('UPDATE display_tokens SET board_config = ? WHERE id = ?', next, row.id);
    }
    setSetting(FONT_SCALE_REBASE_KEY, true);
  });
}

// Ensure legacy display tokens have profiles as soon as this module loads.
ensureDisplayProfiles();
migrateDisplayFontScalesOnce();
