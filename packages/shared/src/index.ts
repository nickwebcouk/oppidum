// Shared domain types, constants and tiny helpers used by server and web.

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const STATUS_CATEGORIES = ['open', 'in_progress', 'blocked', 'done'] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export type Visibility = 'all' | 'selected';
export type MemberKind = 'adult' | 'child';
export type Role = 'admin' | 'member';
export type CalendarKind = 'native' | 'caldav' | 'google' | 'microsoft';
export type LinkedCalendarKind = 'caldav' | 'google' | 'microsoft';
export type CalendarProviderKind = LinkedCalendarKind;
export function isLinkedCalendarKind(kind: unknown): kind is LinkedCalendarKind {
  return kind === 'caldav' || kind === 'google' || kind === 'microsoft';
}
export type RsvpResponse = 'yes' | 'maybe' | 'no';
export type EventOrigin = 'oppidum' | 'external';

export const DEFAULT_STATUSES: Array<{ name: string; color: string; category: StatusCategory }> = [
  { name: 'To do', color: '#5A6684', category: 'open' },
  { name: 'In progress', color: '#0E8F8B', category: 'in_progress' },
  { name: 'Blocked', color: '#E5523A', category: 'blocked' },
  { name: 'Done', color: '#3C8C5A', category: 'done' },
];

export const SWATCHES = [
  { name: 'Tomato', value: '#E5523A' },
  { name: 'Tangerine', value: '#FF8A3D' },
  { name: 'Lemon', value: '#E8AE1F' },
  { name: 'Basil', value: '#3C8C5A' },
  { name: 'Teal', value: '#0E8F8B' },
  { name: 'Sky', value: '#3B82C4' },
  { name: 'Denim', value: '#234A78' },
  { name: 'Plum', value: '#7A4A8C' },
  { name: 'Berry', value: '#B03A6A' },
  { name: 'Cocoa', value: '#8A5A3C' },
  { name: 'Moss', value: '#6B7F3A' },
  { name: 'Slate', value: '#5A6684' },
] as const;

export const MEMBER_COLORS = ['#234A78', '#0E8F8B', '#E5523A', '#FF8A3D', '#7A4A8C', '#3C8C5A', '#B03A6A', '#8A5A3C'];
export const MEMBER_EMOJIS = ['🙂', '😎', '🦊', '🐻', '🐰', '🦉'];

/** User-selectable colour themes (see apps/web/src/styles.css for full token sets). */
export const COLOUR_THEMES = [
  {
    id: 'sunny',
    name: 'Sunny',
    description: 'Butter & lemon',
    light: {
      bg: '#FFF4DC',
      surface: '#FFFCF5',
      accent: '#FFC83D',
      onAccent: '#1C2742',
      ink: '#1C2742',
      accentSoft: '#FFE8A6',
    },
    dark: {
      bg: '#131B2E',
      surface: '#1B2740',
      accent: '#FFD25A',
      onAccent: '#1C2742',
      ink: '#F7F0E1',
      accentSoft: '#3D3A26',
    },
  },
  {
    id: 'coast',
    name: 'Coast',
    description: 'Sea mist & aqua',
    light: {
      bg: '#F0FAF7',
      surface: '#FBFEFD',
      accent: '#5EDDCE',
      onAccent: '#0C2F33',
      ink: '#12303A',
      accentSoft: '#C9F2EC',
    },
    dark: {
      bg: '#0D1D24',
      surface: '#13272F',
      accent: '#6FE6D9',
      onAccent: '#082A2C',
      ink: '#EBF7F4',
      accentSoft: '#173F40',
    },
  },
  {
    id: 'harbour',
    name: 'Harbour',
    description: 'Sky & deep blue',
    light: {
      bg: '#F0F6FC',
      surface: '#FBFDFF',
      accent: '#6DB8FF',
      onAccent: '#0C213A',
      ink: '#172A46',
      accentSoft: '#D5E8FC',
    },
    dark: {
      bg: '#0E1626',
      surface: '#15223A',
      accent: '#79C2FF',
      onAccent: '#081C33',
      ink: '#EDF4FF',
      accentSoft: '#1B3555',
    },
  },
  {
    id: 'garden',
    name: 'Garden',
    description: 'Sage & leaf',
    light: {
      bg: '#F3F8EA',
      surface: '#FCFDF8',
      accent: '#A8DC6A',
      onAccent: '#17300F',
      ink: '#1D3220',
      accentSoft: '#E1F3C8',
    },
    dark: {
      bg: '#101B14',
      surface: '#17271C',
      accent: '#B9E37C',
      onAccent: '#14280C',
      ink: '#F0F7E8',
      accentSoft: '#293D1F',
    },
  },
  {
    id: 'berry',
    name: 'Berry',
    description: 'Blush & berry',
    light: {
      bg: '#FDF1F5',
      surface: '#FFFBFD',
      accent: '#F58AB5',
      onAccent: '#3A0E25',
      ink: '#351B2E',
      accentSoft: '#FAD7E5',
    },
    dark: {
      bg: '#1B0F1A',
      surface: '#271724',
      accent: '#FF9CC6',
      onAccent: '#3A0E25',
      ink: '#FBEBF3',
      accentSoft: '#472437',
    },
  },
  {
    id: 'ember',
    name: 'Ember',
    description: 'Peach & tangerine',
    light: {
      bg: '#FFF3E8',
      surface: '#FFFCF8',
      accent: '#FFA24F',
      onAccent: '#351805',
      ink: '#33221B',
      accentSoft: '#FFE2CB',
    },
    dark: {
      bg: '#1E1510',
      surface: '#291E17',
      accent: '#FFAA66',
      onAccent: '#351805',
      ink: '#FFF1E3',
      accentSoft: '#45301F',
    },
  },
] as const;
export type ColourThemeId = (typeof COLOUR_THEMES)[number]['id'];
export const DEFAULT_COLOUR_THEME: ColourThemeId = 'sunny';
export function isColourThemeId(value: unknown): value is ColourThemeId {
  return typeof value === 'string' && (COLOUR_THEMES as ReadonlyArray<{ id: string }>).some((t) => t.id === value);
}

function splitGraphemes(text: string): string[] {
  if (!text) return [];
  try {
    if (typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function') {
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      return Array.from(segmenter.segment(text), (part) => part.segment);
    }
  } catch {
    /* fall through to code points */
  }
  return Array.from(text);
}

export function graphemeCount(value: string): number {
  return splitGraphemes(String(value ?? '')).length;
}

/** True when the value is exactly one user-perceived character (emoji sequences count as one). */
export function isSingleGrapheme(value: string): boolean {
  return graphemeCount(String(value ?? '').trim()) === 1;
}

/**
 * Keep a single grapheme when typing/pasting into a one-character emoji field.
 * When the new value appended/prepended characters around the previous value,
 * keep the newly added grapheme so entering another emoji replaces the old one.
 */
export function lastGrapheme(value: string): string {
  const segs = splitGraphemes(String(value ?? '').trim());
  return segs[segs.length - 1] ?? '';
}

export function singleGrapheme(value: string, previous?: string): string {
  const text = String(value ?? '').trim();
  const segs = splitGraphemes(text);
  if (segs.length <= 1) return text;
  const prevSegs = previous ? splitGraphemes(String(previous).trim()) : [];
  const prev = prevSegs.length === 1 ? prevSegs[0] : '';
  if (prev) {
    if (segs[0] === prev) return segs[segs.length - 1] ?? prev;
    if (segs[segs.length - 1] === prev) return segs[0]!;
  }
  return segs[0]!;
}

export function newId(): string {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
  const time = Date.now();
  let t = time;
  const timeChars: string[] = [];
  for (let i = 0; i < 10; i++) {
    timeChars.unshift(alphabet[t % 32]);
    t = Math.floor(t / 32);
  }
  const bytes = new Uint8Array(16);
  const cryptoObj = (globalThis as unknown as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }).crypto;
  if (typeof cryptoObj?.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const rand: string[] = [];
  for (let i = 0; i < 16; i++) rand.push(alphabet[bytes[i]! % 32]);
  return timeChars.join('') + rand.join('');
}

export interface HouseholdSettings {
  name: string;
  timezone: string;
  default_event_reminder: number;
  default_task_reminder: number;
  external_sharing_enabled: boolean;
}

export interface DemoUserInfo {
  role: 'admin' | 'member';
  name: string;
  emoji: string;
  color: string;
}

export interface DemoInfo {
  enabled: boolean;
  reset_minutes: number;
  users: DemoUserInfo[];
}

export interface Bootstrap {
  configured: boolean;
  household: { name: string; timezone: string };
  version: { commit: string; branch: string; builtAt: string };
  vapidPublicKey: string | null;
  external_sharing_enabled: boolean;
  demo: DemoInfo | null;
}

export interface DeviceInfo {
  id: string;
  name: string;
  platform: string | null;
  member_id: string;
  created_at: string;
  last_seen_at: string | null;
}

export type ApiKeyScope = 'user' | 'admin';

export interface DisplayPairingRecord {
  id: string;
  code: string;
  status: 'pending' | 'approved' | 'claimed' | 'expired';
  name: string | null;
  expires_at: string;
  created_at: string;
  approved_at?: string | null;
}

export interface DisplayTokenRecord {
  id: string;
  name: string;
  view_member_id: string | null;
  view_member_name?: string | null;
  token_prefix: string;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
  /** True when an admin has saved a custom layout/theme for this display. */
  board_customized?: boolean;
  /** Primary board name, when configured. */
  board_name?: string | null;
}

export interface ApiKeyRecord {
  id: string;
  member_id: string;
  name: string;
  scope: ApiKeyScope;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  member_name?: string | null;
}

export interface BaseRecord {
  id: string;
  created_at: string;
  updated_at: string;
  version: number;
  deleted_at: string | null;
}

export interface MemberRecord extends BaseRecord {
  name: string;
  slug: string;
  kind: MemberKind;
  role: Role;
  color: string;
  emoji: string;
  active: boolean;
  /** Self-service colour theme chosen in Settings → Appearance. */
  colour_theme?: ColourThemeId;
  /** Optional place for the generic weather callout on Today. */
  location_name: string | null;
  latitude: number | null;
  longitude: number | null;
  /** Present only in admin endpoints. */
  email?: string | null;
}

export interface WeatherInfo {
  location: string;
  temperature_c: number;
  feels_like_c: number;
  is_day: boolean;
  kind: string;
  emoji: string;
  label: string;
}

export interface SavedWeatherLocation {
  name: string;
  latitude: number;
  longitude: number;
}

export interface StatusRecord extends BaseRecord {
  name: string;
  color: string;
  category: StatusCategory;
  sort: number;
}

export interface LabelRecord extends BaseRecord {
  name: string;
  color: string;
  /** Member who created it (admin endpoints also include the resolved creator name/role). */
  created_by?: string | null;
  created_by_name?: string | null;
  created_by_role?: string | null;
}

/** Household grouping / work stream (e.g. Kitchen, DIY, Christmas presents). */
export interface CategoryRecord extends BaseRecord {
  name: string;
  color: string;
  icon: string;
  sort: number;
  created_by?: string | null;
  created_by_name?: string | null;
  created_by_role?: string | null;
}

export interface TaskRecord extends BaseRecord {
  title: string;
  notes: string;
  status_id: string;
  category_id: string | null;
  priority: Priority;
  assignees: string[];
  labels: string[];
  owner_id: string | null;
  visibility: Visibility;
  visible_member_ids: string[];
  due_at: string | null;
  all_day: boolean;
  start_at: string | null;
  parent_id: string | null;
  recurrence_rule: string | null;
  sort_order: number;
  archived: boolean;
  completed_at: string | null;
  export_calendar_id: string | null;
  reminder_minutes: number | null;
  created_by: string | null;
}

export interface CommentRecord extends BaseRecord {
  task_id: string;
  author_id: string | null;
  body: string;
}

export interface AttachmentRecord extends BaseRecord {
  task_id: string;
  comment_id: string | null;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  author_id: string | null;
}

export interface ListRecord extends BaseRecord {
  name: string;
  color: string;
  icon: string;
  sort: number;
}

export interface ListItemRecord extends BaseRecord {
  list_id: string;
  category_id: string | null;
  text: string;
  note: string;
  qty: string;
  checked: boolean;
  checked_at: string | null;
  checked_by: string | null;
  sort: number;
  promoted_task_id: string | null;
}

export interface CalendarRecord extends BaseRecord {
  name: string;
  color: string;
  kind: CalendarKind;
  connection_id: string | null;
  /** CalDAV collection path, or the remote calendar id for Google/Microsoft. */
  href: string | null;
  sort: number;
}

export interface EventRecord extends BaseRecord {
  calendar_id: string;
  uid: string;
  href: string | null;
  etag: string | null;
  title: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  timezone: string | null;
  rrule: string | null;
  exdates: string[];
  recurrence_id: string | null;
  master_id: string | null;
  owner_id: string | null;
  visibility: Visibility;
  visible_member_ids: string[];
  tags: string[];
  origin: EventOrigin;
  task_id: string | null;
  reminder_minutes: number | null;
}

export interface RsvpRecord extends BaseRecord {
  event_id: string;
  member_id: string | null;
  guest_name: string | null;
  response: RsvpResponse;
  message: string;
  share_link_id: string | null;
}

export interface NotificationRecord {
  id: string;
  member_id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  read_at: string | null;
  created_at: string;
}

export interface AdminMemberRecord extends MemberRecord {
  has_password: boolean;
}

export interface InviteRecord {
  id: string;
  code: string;
  label?: string | null;
  member_id: string | null;
  expires_at: string | null;
  max_uses: number;
  uses: number;
  revoked_at: string | null;
  created_at: string;
  member_name?: string | null;
  registered_names?: string[];
}

export interface DeviceAdminRecord extends DeviceInfo {
  member_name?: string;
  revoked_at?: string | null;
  token_prefix?: string;
}

export interface CaldavConnectionRecord {
  id: string;
  name: string;
  url: string;
  username: string;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CalendarFeedRecord {
  id: string;
  calendar_id: string;
  calendar_name?: string;
  color?: string;
  member_id: string;
  member_name?: string;
  token: string;
  created_at: string;
  revoked_at: string | null;
}

export interface HiddenEventRecord {
  id: string;
  calendar_id: string;
  href: string;
  uid: string;
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  hidden_at: string;
}

export interface FeedPreviewEvent {
  hidden: boolean;
  total_hidden: number;
  items: HiddenEventRecord[];
}

export interface ShareLinkRecord {
  id: string;
  event_id: string;
  event_title?: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  created_by: string | null;
  rsvp_count?: number;
}

export interface PublicShareEvent {
  token: string;
  event: {
    title: string;
    description: string;
    location: string;
    start_at: string;
    end_at: string;
    all_day: boolean;
    timezone: string | null;
    rrule: string | null;
    ics_url: string;
  };
  /** Only the requesting guest's own reply (matched by the edit token header). */
  my_response?: { guest_name: string; response: RsvpResponse; message: string; created_at: string } | null;
  expires_at: string | null;
  revoked: boolean;
}

// ---- Display board (widget grid) -----------------------------------------

export const BOARD_COLS = 12;
export const BOARD_ROWS = 8;

export type BoardOrientation = 'landscape' | 'portrait';
export interface BoardGridDims {
  cols: number;
  rows: number;
}
export const BOARD_ORIENTATIONS: Array<{ id: BoardOrientation; name: string; cols: number; rows: number; aspectLabel: string }> = [
  { id: 'landscape', name: 'Landscape', cols: 12, rows: 8, aspectLabel: '16:9' },
  { id: 'portrait', name: 'Portrait', cols: 8, rows: 12, aspectLabel: '9:16' },
];
export function normalizeBoardOrientation(value: unknown): BoardOrientation {
  return value === 'portrait' ? 'portrait' : 'landscape';
}
export function boardOrientationDims(value: unknown): BoardGridDims {
  const orientation = normalizeBoardOrientation(value);
  return orientation === 'portrait' ? { cols: 8, rows: 12 } : { cols: BOARD_COLS, rows: BOARD_ROWS };
}

export const BOARD_COLOR_TOKENS = [
  { id: 'bg', label: 'Background' },
  { id: 'panel', label: 'Widget panels' },
  { id: 'ink', label: 'Text' },
  { id: 'muted', label: 'Secondary text' },
  { id: 'accent', label: 'Accent' },
  { id: 'line', label: 'Borders' },
] as const;
export type BoardColorToken = (typeof BOARD_COLOR_TOKENS)[number]['id'];
export type BoardColors = Record<BoardColorToken, string>;

export interface BoardThemePreset {
  id: string;
  name: string;
  description: string;
  colors: BoardColors;
}

export const BOARD_THEME_PRESETS: BoardThemePreset[] = [
  {
    id: 'sunny',
    name: 'Sunny',
    description: 'Butter & lemon',
    colors: { bg: '#FFF4DC', panel: '#FFFCF5', ink: '#1C2742', muted: '#5E6678', accent: '#FFC83D', line: '#E7D9BE' },
  },
  {
    id: 'coast',
    name: 'Coast',
    description: 'Sea mist & aqua',
    colors: { bg: '#F0FAF7', panel: '#FBFEFD', ink: '#12303A', muted: '#4F6F75', accent: '#5EDDCE', line: '#CFE9E3' },
  },
  {
    id: 'harbour',
    name: 'Harbour',
    description: 'Sky & deep blue',
    colors: { bg: '#F0F6FC', panel: '#FBFDFF', ink: '#172A46', muted: '#5C6E88', accent: '#6DB8FF', line: '#D2E1F3' },
  },
  {
    id: 'garden',
    name: 'Garden',
    description: 'Sage & leaf',
    colors: { bg: '#F3F8EA', panel: '#FCFDF8', ink: '#1D3220', muted: '#5D725F', accent: '#A8DC6A', line: '#DCE8C9' },
  },
  {
    id: 'berry',
    name: 'Berry',
    description: 'Blush & berry',
    colors: { bg: '#FDF1F5', panel: '#FFFBFD', ink: '#351B2E', muted: '#7C5A70', accent: '#F58AB5', line: '#F0D4DF' },
  },
  {
    id: 'ember',
    name: 'Ember',
    description: 'Peach & tangerine',
    colors: { bg: '#FFF3E8', panel: '#FFFCF8', ink: '#33221B', muted: '#7A6255', accent: '#FFA24F', line: '#F1D8C1' },
  },
  {
    id: 'night',
    name: 'Night',
    description: 'Dim room, warm glow',
    colors: { bg: '#0D1424', panel: '#152036', ink: '#F7F0E1', muted: '#9AA6BA', accent: '#FFD25A', line: '#2A3A56' },
  },
];

export function isBoardHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function getBoardThemePreset(id: unknown): BoardThemePreset | undefined {
  return typeof id === 'string' ? BOARD_THEME_PRESETS.find((p) => p.id === id) : undefined;
}

export interface BoardNightTheme {
  enabled: boolean;
  /** Preset id, or `custom` when night colours were customised. */
  preset: string;
  colors: BoardColors;
  /** Switch to night colours this many minutes before sunset. */
  dark_before_sunset_minutes: number;
  /** Switch back to day colours this many minutes after sunrise. */
  light_after_sunrise_minutes: number;
}

export interface BoardTheme {
  /** Preset id, or `custom` when colours were customised. */
  preset: string;
  colors: BoardColors;
  night: BoardNightTheme;
}

function clampDayNightMinutes(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(180, Math.max(0, Math.round(n)));
}

function resolvePalette(presetInput: unknown, colorsInput: unknown, fallbackPreset: string): { preset: string; colors: BoardColors } {
  const presetMatch = getBoardThemePreset(presetInput);
  const base = presetMatch || getBoardThemePreset(fallbackPreset)!;
  const colors: BoardColors = { ...base.colors };
  const overrides = colorsInput && typeof colorsInput === 'object' ? (colorsInput as Record<string, unknown>) : {};
  for (const token of BOARD_COLOR_TOKENS) {
    const value = overrides[token.id];
    if (isBoardHexColor(value)) colors[token.id] = value;
  }
  const customised = BOARD_COLOR_TOKENS.some((token) => colors[token.id].toLowerCase() !== base.colors[token.id].toLowerCase());
  return { preset: presetMatch && !customised ? presetMatch.id : 'custom', colors };
}

export function resolveBoardTheme(input: unknown): BoardTheme {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const day = resolvePalette(raw.preset, raw.colors, 'sunny');
  const rawNight = raw.night && typeof raw.night === 'object' ? (raw.night as Record<string, unknown>) : {};
  const nightPalette = resolvePalette(rawNight.preset ?? 'night', rawNight.colors, 'night');
  return {
    preset: day.preset,
    colors: day.colors,
    night: {
      enabled: rawNight.enabled === true,
      preset: nightPalette.preset,
      colors: nightPalette.colors,
      dark_before_sunset_minutes: clampDayNightMinutes(rawNight.dark_before_sunset_minutes, 30),
      light_after_sunrise_minutes: clampDayNightMinutes(rawNight.light_after_sunrise_minutes, 0),
    },
  };
}

export type BoardWidgetType = 'clock' | 'agenda' | 'month' | 'tasks' | 'list' | 'weather' | 'photos' | 'rss';

export interface BoardWidget {
  id: string;
  type: BoardWidgetType;
  x: number;
  y: number;
  w: number;
  h: number;
  config: Record<string, any>;
}

export const BOARD_FONT_SCALE_MIN = 0.6;
export const BOARD_FONT_SCALE_MAX = 1.4;
export const BOARD_FONT_SCALE_DEFAULT = 1;
export const BOARD_FONT_SCALE_STEP = 0.05;

export function normalizeBoardFontScale(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return BOARD_FONT_SCALE_DEFAULT;
  const stepped = Math.round(n / BOARD_FONT_SCALE_STEP) * BOARD_FONT_SCALE_STEP;
  return Math.min(BOARD_FONT_SCALE_MAX, Math.max(BOARD_FONT_SCALE_MIN, Math.round(stepped * 100) / 100));
}

export interface BoardConfig {
  version: 1;
  name?: string;
  /** Show the household/status header above the widget grid. */
  showHeader: boolean;
  /** Multiplier for widget/header text size (0.6–1.4; default 1 = 100%). */
  fontScale: number;
  /** Scroll overflowing titles/list items sideways; true unless explicitly disabled. */
  scrollText: boolean;
  theme: BoardTheme;
  widgets: BoardWidget[];
}

export interface SolarDay {
  date: string;
  sunrise_at: string;
  sunset_at: string;
}

export interface DaylightOffsets {
  dark_before_sunset_minutes: number;
  light_after_sunrise_minutes: number;
}

export interface DaylightInfo extends DaylightOffsets {
  dark: boolean;
  next_change_at: string | null;
}

/**
 * Work out whether it is currently "night" for the given sunrise/sunset days,
 * including the configurable pre-sunset/post-sunrise offsets. Used by the API
 * snapshot (and mirrored in the display renderer for local switching).
 */
export function computeDaylight(days: SolarDay[], nowMs: number, offsets: DaylightOffsets): DaylightInfo | null {
  const darkBefore = clampDayNightMinutes(offsets.dark_before_sunset_minutes, 30) * 60_000;
  const lightAfter = clampDayNightMinutes(offsets.light_after_sunrise_minutes, 0) * 60_000;
  const events: Array<{ at: number; dark: boolean }> = [];
  for (const day of days || []) {
    const sunUp = Date.parse(day.sunrise_at);
    const sunDown = Date.parse(day.sunset_at);
    if (Number.isFinite(sunUp)) events.push({ at: sunUp + lightAfter, dark: false });
    if (Number.isFinite(sunDown)) events.push({ at: sunDown - darkBefore, dark: true });
  }
  events.sort((a, b) => a.at - b.at);
  if (events.length === 0) return null;
  let last: { at: number; dark: boolean } | null = null;
  let next: { at: number; dark: boolean } | null = null;
  for (const ev of events) {
    if (ev.at <= nowMs) last = ev;
    else if (!next) next = ev;
  }
  if (!last) return null;
  return {
    dark: last.dark,
    next_change_at: next ? new Date(next.at).toISOString() : null,
    dark_before_sunset_minutes: Math.round(darkBefore / 60_000),
    light_after_sunrise_minutes: Math.round(lightAfter / 60_000),
  };
}

export interface DisplayRotation {
  enabled: boolean;
  interval_seconds: number;
  board_ids: string[];
}
export const BOARD_ROTATION_MIN_SECONDS = 10;
export const BOARD_ROTATION_MAX_SECONDS = 3600;
export const BOARD_ROTATION_DEFAULT_SECONDS = 60;
export function defaultDisplayRotation(): DisplayRotation {
  return { enabled: false, interval_seconds: BOARD_ROTATION_DEFAULT_SECONDS, board_ids: [] };
}

export interface BoardWidgetDef {
  type: BoardWidgetType;
  name: string;
  description: string;
  icon: string;
  minW: number;
  minH: number;
  defaultW: number;
  defaultH: number;
  defaultConfig: Record<string, any>;
}

export const BOARD_WIDGET_DEFS: BoardWidgetDef[] = [
  {
    type: 'clock',
    name: 'Clock',
    description: 'Big time and date in the household timezone.',
    icon: '🕒',
    minW: 2,
    minH: 1,
    defaultW: 4,
    defaultH: 2,
    defaultConfig: { showDate: true, showSeconds: false, format24: true },
  },
  {
    type: 'agenda',
    name: 'Up next',
    description: 'Upcoming events grouped by day.',
    icon: '📅',
    minW: 3,
    minH: 2,
    defaultW: 4,
    defaultH: 5,
    defaultConfig: { days: 7, maxItems: 10, calendarIds: [], showLocation: true },
  },
  {
    type: 'month',
    name: 'Month calendar',
    description: 'A full month grid at a glance.',
    icon: '🗓️',
    minW: 4,
    minH: 4,
    defaultW: 5,
    defaultH: 6,
    defaultConfig: { calendarIds: [], startMonday: true, showTitles: true },
  },
  {
    type: 'tasks',
    name: 'Tasks',
    description: 'Open tasks, due dates and assignees.',
    icon: '✅',
    minW: 2,
    minH: 2,
    defaultW: 3,
    defaultH: 4,
    defaultConfig: { mode: 'open', maxItems: 8, assigneeIds: [], showMeta: true },
  },
  {
    type: 'list',
    name: 'List',
    description: 'Unchecked items from your shared lists.',
    icon: '🛒',
    minW: 2,
    minH: 2,
    defaultW: 3,
    defaultH: 4,
    defaultConfig: { listIds: [], maxLists: 3, maxItemsPerList: 6 },
  },
  {
    type: 'weather',
    name: 'Weather',
    description: 'Current conditions for the display’s view member location.',
    icon: '🌤️',
    minW: 2,
    minH: 2,
    defaultW: 2,
    defaultH: 2,
    defaultConfig: {},
  },
  {
    type: 'photos',
    name: 'Photos',
    description: 'Slideshow of photos from a linked album (e.g. Immich).',
    icon: '🖼️',
    minW: 2,
    minH: 2,
    defaultW: 4,
    defaultH: 3,
    defaultConfig: { sourceId: '', albumId: '', interval: 15, fit: 'cover', shuffle: true },
  },
  {
    type: 'rss',
    name: 'RSS feed',
    description: 'Latest headlines from an RSS or Atom feed, such as BBC News.',
    icon: '📰',
    minW: 3,
    minH: 2,
    defaultW: 4,
    defaultH: 4,
    defaultConfig: { url: '', title: '', maxItems: 8, showSummary: true, showDate: true, refreshMinutes: 15 },
  },
];

export function getBoardWidgetDef(type: unknown): BoardWidgetDef | undefined {
  return BOARD_WIDGET_DEFS.find((d) => d.type === type);
}

function clampInt(value: unknown, min: number, max: number, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be a number.`);
  return Math.min(max, Math.max(min, Math.round(value)));
}

function boolValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function idList(value: unknown, max = 80): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Calendar/list/member selections must be a list.');
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new Error('Selections must be text ids.');
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 120) throw new Error('Selection id is invalid.');
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length > max) throw new Error('Too many selections.');
  }
  return out;
}

export function normalizeWidgetConfig(type: BoardWidgetType, input: unknown): Record<string, any> {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, any>) : {};
  switch (type) {
    case 'clock':
      return {
        showDate: boolValue(raw.showDate, true),
        showSeconds: boolValue(raw.showSeconds, false),
        format24: boolValue(raw.format24, true),
      };
    case 'agenda':
      return {
        days: clampInt(raw.days, 1, 31, 7, 'Agenda days'),
        maxItems: clampInt(raw.maxItems, 1, 30, 10, 'Agenda max items'),
        calendarIds: idList(raw.calendarIds, 60),
        showLocation: boolValue(raw.showLocation, true),
      };
    case 'month':
      return {
        calendarIds: idList(raw.calendarIds, 60),
        startMonday: boolValue(raw.startMonday, true),
        showTitles: boolValue(raw.showTitles, true),
      };
    case 'tasks': {
      const mode = ['open', 'today', 'overdue', 'all'].includes(raw.mode) ? raw.mode : 'open';
      return {
        mode,
        maxItems: clampInt(raw.maxItems, 1, 30, 8, 'Tasks max items'),
        assigneeIds: idList(raw.assigneeIds, 60),
        showMeta: boolValue(raw.showMeta, true),
      };
    }
    case 'list':
      return {
        listIds: idList(raw.listIds, 60),
        maxLists: clampInt(raw.maxLists, 1, 8, 3, 'Lists shown'),
        maxItemsPerList: clampInt(raw.maxItemsPerList, 1, 20, 6, 'Items per list'),
      };
    case 'weather':
      return {};
    case 'photos': {
      const sourceId = typeof raw.sourceId === 'string' ? raw.sourceId.trim().slice(0, 120) : '';
      const albumId = typeof raw.albumId === 'string' ? raw.albumId.trim().slice(0, 120) : '';
      return {
        sourceId,
        albumId,
        interval: clampInt(raw.interval, 5, 3600, 15, 'Photo interval'),
        fit: raw.fit === 'contain' ? 'contain' : 'cover',
        shuffle: boolValue(raw.shuffle, true),
      };
    }
    case 'rss': {
      const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : '';
      let url = '';
      if (rawUrl) {
        if (rawUrl.length > 500) throw new Error('RSS feed URL is too long.');
        const URLCtor = (globalThis as any).URL;
        let parsed: any;
        try {
          parsed = new URLCtor(rawUrl);
        } catch {
          throw new Error('RSS feed URL must be a valid http:// or https:// address.');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('RSS feed URL must start with http:// or https://.');
        if (parsed.username || parsed.password) throw new Error('RSS feed URL must not include a username or password.');
        url = parsed.toString();
      }
      return {
        url,
        title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 80) : '',
        maxItems: clampInt(raw.maxItems, 1, 20, 8, 'RSS max items'),
        showSummary: boolValue(raw.showSummary, true),
        showDate: boolValue(raw.showDate, true),
        refreshMinutes: clampInt(raw.refreshMinutes, 5, 120, 15, 'RSS refresh minutes'),
      };
    }
  }
}

function overlaps(a: BoardWidget, b: BoardWidget): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function normalizeBoardConfig(input: unknown, orientationOverride?: unknown): BoardConfig {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, any>) : {};
  if (raw.version !== undefined && raw.version !== 1) throw new Error('Unsupported board config version.');
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : undefined;
  const showHeader = raw.showHeader !== false;
  const fontScale = normalizeBoardFontScale(raw.fontScale);
  const scrollText = raw.scrollText !== false;
  const orientation = normalizeBoardOrientation(orientationOverride !== undefined ? orientationOverride : raw.orientation);
  const dims = boardOrientationDims(orientation);
  const theme = resolveBoardTheme(raw.theme);
  if (!Array.isArray(raw.widgets)) throw new Error('Board widgets must be a list.');
  if (raw.widgets.length > 24) throw new Error('A board can hold at most 24 widgets.');
  const widgets: BoardWidget[] = [];
  for (const [index, item] of raw.widgets.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Widget ${index + 1} is invalid.`);
    const w = item as Record<string, any>;
    const id = typeof w.id === 'string' ? w.id.trim() : '';
    if (!id || id.length > 80) throw new Error(`Widget ${index + 1} needs an id.`);
    if (widgets.some((other) => other.id === id)) throw new Error(`Widget id “${id}” is used more than once.`);
    const def = getBoardWidgetDef(w.type);
    if (!def) throw new Error(`Widget ${index + 1} has an unknown type.`);
    const x = w.x, y = w.y, width = w.w, height = w.h;
    if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isInteger(n))) {
      throw new Error(`Widget “${def.name}” needs whole-number grid positions and sizes.`);
    }
    if (width < def.minW || height < def.minH) {
      throw new Error(`${def.name} must be at least ${def.minW}×${def.minH} cells.`);
    }
    if (x < 0 || y < 0 || x + width > dims.cols || y + height > dims.rows) {
      throw new Error(`${def.name} does not fit on the ${dims.cols}×${dims.rows} board.`);
    }
    const widget: BoardWidget = {
      id,
      type: def.type,
      x,
      y,
      w: width,
      h: height,
      config: normalizeWidgetConfig(def.type, w.config),
    };
    if (widgets.some((other) => overlaps(other, widget))) throw new Error(`${def.name} overlaps another widget.`);
    widgets.push(widget);
  }
  return { version: 1, ...(name ? { name } : {}), showHeader, fontScale, scrollText, theme, widgets };
}

export interface BoardPlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  resized: boolean;
}

/**
 * Find the best free grid slot for a new widget. Prefers the recommended size,
 * then progressively smaller sizes down to the widget's minimum so a widget
 * can still slot into less space instead of failing outright.
 */
export function findBoardWidgetPlacement(widgets: BoardWidget[], def: BoardWidgetDef, orientationInput: unknown = 'landscape'): BoardPlacement | null {
  const { cols, rows } = boardOrientationDims(orientationInput);
  const sizes: Array<{ w: number; h: number }> = [];
  for (let w = Math.min(def.defaultW, cols); w >= def.minW; w--) {
    for (let h = Math.min(def.defaultH, rows); h >= def.minH; h--) sizes.push({ w, h });
  }
  sizes.sort((a, b) => {
    const area = b.w * b.h - a.w * a.h;
    if (area !== 0) return area;
    const dist = Math.abs(a.w - def.defaultW) + Math.abs(a.h - def.defaultH) - (Math.abs(b.w - def.defaultW) + Math.abs(b.h - def.defaultH));
    if (dist !== 0) return dist;
    return b.w - a.w || b.h - a.h;
  });
  for (const size of sizes) {
    for (let y = 0; y <= rows - size.h; y++) {
      for (let x = 0; x <= cols - size.w; x++) {
        const candidate = { id: '__new__', type: def.type, x, y, w: size.w, h: size.h, config: {} };
        const blocked = widgets.some((other) => overlaps(other, candidate));
        if (!blocked) {
          return { x, y, w: size.w, h: size.h, resized: size.w !== def.defaultW || size.h !== def.defaultH };
        }
      }
    }
  }
  return null;
}

export interface BoardLayoutPreset {
  id: string;
  name: string;
  description: string;
}

export const BOARD_LAYOUT_PRESETS: BoardLayoutPreset[] = [
  { id: 'family', name: 'Family board', description: 'Up next, tasks, clock and lists.' },
  { id: 'month', name: 'Month at a glance', description: 'A big month calendar beside clock, agenda and tasks.' },
  { id: 'kitchen', name: 'Kitchen day', description: 'Clock and weather over today’s agenda, tasks and one list.' },
  { id: 'weekend', name: 'Weekend', description: 'Month grid with a longer agenda and compact tasks.' },
  { id: 'minimal', name: 'Minimal', description: 'Big clock, weather, clean agenda and tasks.' },
];

function presetWidget(
  presetId: string,
  index: number,
  type: BoardWidgetType,
  x: number,
  y: number,
  w: number,
  h: number,
  config: Record<string, any> = {},
): BoardWidget {
  const def = getBoardWidgetDef(type)!;
  return {
    id: `${presetId}-${index}-${type}`,
    type,
    x,
    y,
    w,
    h,
    config: normalizeWidgetConfig(type, { ...def.defaultConfig, ...config }),
  };
}

interface AutoFitSize {
  w: number;
  h: number;
}

interface AutoFitItem extends AutoFitSize {
  index: number;
  desiredX: number;
  desiredY: number;
}

function chooseAutoFitSize(widget: BoardWidget, def: BoardWidgetDef, rotatedW: number, rotatedH: number, cols: number, rows: number): AutoFitSize | null {
  if (rotatedW >= def.minW && rotatedH >= def.minH && rotatedW <= cols && rotatedH <= rows) return { w: rotatedW, h: rotatedH };
  const maxArea = widget.w * widget.h;
  let best: (AutoFitSize & { area: number; dist: number }) | null = null;
  const maxW = Math.min(cols, Math.floor(maxArea / def.minH));
  for (let w = def.minW; w <= maxW; w++) {
    const maxH = Math.min(rows, Math.floor(maxArea / w));
    for (let h = def.minH; h <= maxH; h++) {
      const area = w * h;
      const dist = Math.abs(w - rotatedW) + Math.abs(h - rotatedH);
      if (
        !best ||
        area > best.area ||
        (area === best.area && dist < best.dist) ||
        (area === best.area && dist === best.dist && (w < best.w || (w === best.w && h < best.h)))
      ) {
        best = { w, h, area, dist };
      }
    }
  }
  return best ? { w: best.w, h: best.h } : null;
}

function packWithOrder(order: number[], items: AutoFitItem[], cols: number, rows: number): { placements: Array<{ x: number; y: number }>; score: number } | null {
  const occupied = new Uint8Array(cols * rows);
  const placements: Array<{ x: number; y: number }> = new Array(items.length);
  let score = 0;
  for (const idx of order) {
    const item = items[idx]!;
    let best: { x: number; y: number } | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let y = 0; y <= rows - item.h; y++) {
      for (let x = 0; x <= cols - item.w; x++) {
        const candidateScore = Math.abs(x - item.desiredX) + Math.abs(y - item.desiredY);
        if (candidateScore >= bestScore) continue;
        let free = true;
        for (let yy = y; yy < y + item.h && free; yy++) {
          const rowOffset = yy * cols;
          for (let xx = x; xx < x + item.w; xx++) {
            if (occupied[rowOffset + xx]) {
              free = false;
              break;
            }
          }
        }
        if (!free) continue;
        best = { x, y };
        bestScore = candidateScore;
      }
    }
    if (!best) return null;
    for (let yy = best.y; yy < best.y + item.h; yy++) {
      for (let xx = best.x; xx < best.x + item.w; xx++) occupied[yy * cols + xx] = 1;
    }
    placements[idx] = best;
    score += bestScore;
  }
  return { placements, score };
}

function packAutoFitItems(items: AutoFitItem[], cols: number, rows: number): { placements: Array<{ x: number; y: number }>; score: number } | null {
  const indices = items.map((_, i) => i);
  const orders: number[][] = [];
  const seen = new Set<string>();
  const addOrder = (order: number[]) => {
    const key = order.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    orders.push(order);
  };
  const area = (i: number) => items[i]!.w * items[i]!.h;
  addOrder([...indices].sort((a, b) => items[a]!.desiredY - items[b]!.desiredY || items[a]!.desiredX - items[b]!.desiredX));
  addOrder([...indices].sort((a, b) => items[a]!.desiredX - items[b]!.desiredX || items[a]!.desiredY - items[b]!.desiredY));
  addOrder([...indices].sort((a, b) => area(b) - area(a) || items[a]!.desiredY - items[b]!.desiredY || items[a]!.desiredX - items[b]!.desiredX));
  addOrder([...indices].sort((a, b) => area(b) - area(a) || items[a]!.desiredX - items[b]!.desiredX || items[a]!.desiredY - items[b]!.desiredY));
  addOrder([...indices].sort((a, b) => items[b]!.h - items[a]!.h || items[b]!.w - items[a]!.w || items[a]!.desiredY - items[b]!.desiredY || items[a]!.desiredX - items[b]!.desiredX));
  addOrder([...indices].sort((a, b) => items[b]!.w - items[a]!.w || items[b]!.h - items[a]!.h || items[a]!.desiredX - items[b]!.desiredX || items[a]!.desiredY - items[b]!.desiredY));
  addOrder([...indices].sort((a, b) => items[a]!.desiredX + items[a]!.desiredY - (items[b]!.desiredX + items[b]!.desiredY)));
  let best: { placements: Array<{ x: number; y: number }>; score: number } | null = null;
  for (const order of orders) {
    const packed = packWithOrder(order, items, cols, rows);
    if (packed && (!best || packed.score < best.score)) best = packed;
  }
  return best;
}

function autoFitRotatedWidgets(
  widgets: BoardWidget[],
  defs: BoardWidgetDef[],
  rotatedPositions: Array<{ x: number; y: number }>,
  cols: number,
  rows: number,
): BoardWidget[] | null {
  const initialSizes: AutoFitSize[] = [];
  for (const [index, widget] of widgets.entries()) {
    const def = defs[index]!;
    const size = chooseAutoFitSize(widget, def, widget.h, widget.w, cols, rows);
    if (!size) return null;
    initialSizes.push(size);
  }
  const sizeKey = (sizes: AutoFitSize[]) => sizes.map((size) => `${size.w}x${size.h}`).join('|');
  interface SearchState {
    sizes: AutoFitSize[];
    cost: number;
  }
  const queue: SearchState[] = [{ sizes: initialSizes, cost: 0 }];
  const seen = new Set<string>([sizeKey(initialSizes)]);
  let attempts = 0;
  while (queue.length && attempts < 240) {
    let bestIndex = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i]!.cost < queue[bestIndex]!.cost) bestIndex = i;
    }
    const state = queue.splice(bestIndex, 1)[0]!;
    attempts++;
    const items: AutoFitItem[] = state.sizes.map((size, index) => ({
      index,
      w: size.w,
      h: size.h,
      desiredX: rotatedPositions[index]!.x,
      desiredY: rotatedPositions[index]!.y,
    }));
    const packed = packAutoFitItems(items, cols, rows);
    if (packed) {
      return widgets.map((widget, index) => ({
        ...widget,
        x: packed.placements[index]!.x,
        y: packed.placements[index]!.y,
        w: state.sizes[index]!.w,
        h: state.sizes[index]!.h,
        config: { ...widget.config },
      }));
    }
    for (let index = 0; index < state.sizes.length; index++) {
      const current = state.sizes[index]!;
      const def = defs[index]!;
      if (current.w > def.minW) {
        const next = state.sizes.map((size) => ({ ...size }));
        next[index]!.w = current.w - 1;
        const key = sizeKey(next);
        if (!seen.has(key)) {
          seen.add(key);
          queue.push({ sizes: next, cost: state.cost + current.h });
        }
      }
      if (current.h > def.minH) {
        const next = state.sizes.map((size) => ({ ...size }));
        next[index]!.h = current.h - 1;
        const key = sizeKey(next);
        if (!seen.has(key)) {
          seen.add(key);
          queue.push({ sizes: next, cost: state.cost + current.w });
        }
      }
    }
  }
  return null;
}

export function rotateBoardWidgets(widgets: BoardWidget[], fromInput: unknown, toInput: unknown): BoardWidget[] {
  const from = normalizeBoardOrientation(fromInput);
  const to = normalizeBoardOrientation(toInput);
  if (from === to) return widgets.map((w) => ({ ...w, config: { ...w.config } }));
  const fromDims = boardOrientationDims(from);
  const toDims = boardOrientationDims(to);
  const rotated = widgets.map((w) => {
    if (from === 'landscape' && to === 'portrait') {
      return { ...w, x: fromDims.rows - (w.y + w.h), y: w.x, w: w.h, h: w.w, config: { ...w.config } };
    }
    return { ...w, x: w.y, y: fromDims.cols - (w.x + w.w), w: w.h, h: w.w, config: { ...w.config } };
  });
  const defs = rotated.map((w) => getBoardWidgetDef(w.type));
  if (defs.some((def, index) => !def || def.minW > toDims.cols || def.minH > toDims.rows)) {
    throw new Error(`These widgets cannot fit on the ${toDims.cols}×${toDims.rows} ${to} board.`);
  }
  const widgetDefs = defs as BoardWidgetDef[];
  const validSimpleRotation = rotated.every((w, index) => w.w >= widgetDefs[index]!.minW && w.h >= widgetDefs[index]!.minH);
  if (validSimpleRotation) return rotated;
  const fitted = autoFitRotatedWidgets(widgets, widgetDefs, rotated.map((w) => ({ x: w.x, y: w.y })), toDims.cols, toDims.rows);
  if (!fitted) {
    throw new Error(`Could not rearrange the widgets to fit the ${to} board — try resizing or removing a widget first.`);
  }
  return fitted;
}

export function boardPresetWidgets(presetId: string, orientationInput: unknown = 'landscape'): BoardWidget[] {
  const orientation = normalizeBoardOrientation(orientationInput);
  let widgets: BoardWidget[];
  switch (presetId) {
    case 'month':
      widgets = [
        presetWidget('month', 1, 'month', 0, 0, 6, 8),
        presetWidget('month', 2, 'clock', 6, 0, 3, 2),
        presetWidget('month', 3, 'agenda', 6, 2, 3, 6),
        presetWidget('month', 4, 'tasks', 9, 0, 3, 8, { maxItems: 10 }),
      ];
      break;
    case 'kitchen':
      widgets = [
        presetWidget('kitchen', 1, 'clock', 0, 0, 6, 2),
        presetWidget('kitchen', 2, 'weather', 6, 0, 3, 2),
        presetWidget('kitchen', 3, 'list', 9, 0, 3, 8),
        presetWidget('kitchen', 4, 'agenda', 0, 2, 5, 6, { days: 2, maxItems: 8 }),
        presetWidget('kitchen', 5, 'tasks', 5, 2, 4, 6, { mode: 'today' }),
      ];
      break;
    case 'weekend':
      widgets = [
        presetWidget('weekend', 1, 'month', 0, 0, 6, 8),
        presetWidget('weekend', 2, 'agenda', 6, 0, 6, 5, { days: 4, maxItems: 10 }),
        presetWidget('weekend', 3, 'clock', 6, 5, 3, 3),
        presetWidget('weekend', 4, 'tasks', 9, 5, 3, 3, { maxItems: 6 }),
      ];
      break;
    case 'minimal':
      widgets = [
        presetWidget('minimal', 1, 'clock', 0, 0, 8, 3),
        presetWidget('minimal', 2, 'weather', 8, 0, 4, 3),
        presetWidget('minimal', 3, 'agenda', 0, 3, 6, 5, { days: 5 }),
        presetWidget('minimal', 4, 'tasks', 6, 3, 6, 5, { maxItems: 8 }),
      ];
      break;
    case 'family':
    default:
      widgets = [
        presetWidget('family', 1, 'agenda', 0, 0, 4, 8),
        presetWidget('family', 2, 'tasks', 4, 0, 4, 8),
        presetWidget('family', 3, 'clock', 8, 0, 4, 2),
        presetWidget('family', 4, 'list', 8, 2, 4, 6),
      ];
      break;
  }
  return orientation === 'portrait' ? rotateBoardWidgets(widgets, 'landscape', 'portrait') : widgets;
}

export function createBoardFromPreset(
  presetId = 'family',
  themeInput?: { preset?: string; colors?: Partial<BoardColors> },
  orientationInput: BoardOrientation = 'landscape',
): BoardConfig {
  const preset = BOARD_LAYOUT_PRESETS.find((p) => p.id === presetId) || BOARD_LAYOUT_PRESETS[0]!;
  const orientation = normalizeBoardOrientation(orientationInput);
  return {
    version: 1,
    name: preset.name,
    showHeader: true,
    fontScale: BOARD_FONT_SCALE_DEFAULT,
    scrollText: true,
    theme: resolveBoardTheme({ preset: themeInput?.preset || 'sunny', colors: themeInput?.colors || {} }),
    widgets: boardPresetWidgets(preset.id, orientation),
  };
}

export function defaultBoardConfig(orientation: BoardOrientation = 'landscape'): BoardConfig {
  return createBoardFromPreset('family', undefined, orientation);
}

// ---- Sync protocol -------------------------------------------------------

export const SYNC_ENTITIES = ['task', 'comment', 'list', 'list_item', 'category', 'label', 'event', 'rsvp'] as const;
export type SyncEntity = (typeof SYNC_ENTITIES)[number];

export type SyncPayload = Record<string, unknown>;

export interface SyncOp {
  op_id: string;
  entity: SyncEntity;
  action: 'create' | 'update' | 'delete';
  entity_id: string;
  data?: SyncPayload;
  base_version?: number | null;
  created_at: string;
}

export interface SyncOpResult {
  op_id: string;
  ok: boolean;
  code?: string;
  error?: string;
  entity?: { entity: string; record: unknown };
}

export interface PullResponse {
  cursor: number;
  server_time: string;
  entities: {
    members?: MemberRecord[];
    statuses?: StatusRecord[];
    labels?: LabelRecord[];
    categories?: CategoryRecord[];
    tasks?: TaskRecord[];
    comments?: CommentRecord[];
    attachments?: AttachmentRecord[];
    lists?: ListRecord[];
    list_items?: ListItemRecord[];
    calendars?: CalendarRecord[];
    events?: EventRecord[];
    rsvps?: RsvpRecord[];
  };
  removed?: { entity: string; id: string }[];
}

export interface PushRequest {
  ops: SyncOp[];
}

export interface PushResponse {
  results: SyncOpResult[];
  cursor: number;
  server_time: string;
}

export interface MeResponse {
  device: DeviceInfo;
  member: MemberRecord;
  email: string | null;
  members: MemberRecord[];
  household: { name: string; timezone: string };
  household_weather_location?: string | null;
  default_calendar_id: string | null;
  settings: {
    external_sharing_enabled: boolean;
    default_event_reminder: number;
    default_task_reminder: number;
  };
  feed_urls: Array<{ calendar_id: string; url: string }>;
}

export function isAdmin(member: Pick<MemberRecord, 'role' | 'kind'> | null | undefined): boolean {
  return !!member && member.role === 'admin';
}

/** Can this member see a record with owner/visible semantics? Admins see everything. */
export function canSee(
  viewer: Pick<MemberRecord, 'id' | 'role'>,
  ownerId: string | null,
  visibility: Visibility,
  visibleMemberIds: string[],
): boolean {
  if (viewer.role === 'admin') return true;
  if (ownerId && ownerId === viewer.id) return true;
  if (visibility === 'all') return true;
  return visibleMemberIds.includes(viewer.id);
}
