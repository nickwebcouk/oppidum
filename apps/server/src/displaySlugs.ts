import { slugify } from './util.ts';

/**
 * Reserved single-segment paths that belong to the app or server. Display slugs
 * avoid these so display links like /display/admin cannot be confused with app
 * routes.
 */
export const DISPLAY_RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'assets',
  'calendar',
  'display',
  'docs',
  'enroll',
  'favicon.ico',
  'feeds',
  'icons',
  'join',
  'lists',
  'login',
  'logout',
  'manifest.webmanifest',
  'register',
  'robots.txt',
  'settings',
  'setup',
  'shell.js',
  'share',
  'sw.js',
  'tasks',
  'today',
  'workbox',
]);

export const DISPLAY_SLUG_MAX_LENGTH = 40;

export function normalizeDisplaySlugInput(input: unknown): string | null {
  const raw = String(input ?? '').trim().toLowerCase();
  if (!raw) return null;
  const slug = slugify(raw).slice(0, DISPLAY_SLUG_MAX_LENGTH);
  if (!slug || DISPLAY_RESERVED_SLUGS.has(slug)) return null;
  return slug;
}

export function uniqueDisplaySlug(name: string, used: Iterable<string>): string {
  const usedSet = new Set<string>();
  for (const slug of used) usedSet.add(String(slug).toLowerCase());
  let base = slugify(String(name || '').trim() || 'display').slice(0, DISPLAY_SLUG_MAX_LENGTH) || 'display';
  if (DISPLAY_RESERVED_SLUGS.has(base)) base = `${base}-screen`.slice(0, DISPLAY_SLUG_MAX_LENGTH);
  let candidate = base;
  let n = 2;
  while (usedSet.has(candidate) || DISPLAY_RESERVED_SLUGS.has(candidate)) {
    const suffix = `-${n++}`;
    candidate = `${base.slice(0, DISPLAY_SLUG_MAX_LENGTH - suffix.length)}${suffix}`;
  }
  return candidate;
}
