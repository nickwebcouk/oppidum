import { COLOUR_THEMES, DEFAULT_COLOUR_THEME, isColourThemeId, type ColourThemeId } from '@oppidum/shared';

export type ThemePref = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

/**
 * Put a <meta name="theme-color"> in the document and set it to the active
 * colour theme's accent. The manifest deliberately has no static theme_color:
 * Chrome for Android paints an installed PWA's *system navigation bar* from the
 * manifest value (baked at install / WebAPK update), which would clash with the
 * user's theme; the meta tag drives the status bar/browser chrome dynamically.
 */
export function setMetaThemeColour(colour: ColourThemeId, resolved: ResolvedTheme): void {
  const t = COLOUR_THEMES.find((item) => item.id === colour) ?? COLOUR_THEMES[0];
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', t[resolved].accent);
}

/**
 * Apply the saved appearance before React mounts so there is no flash of the
 * wrong palette or status-bar colour on launch.
 */
export function bootTheme(): void {
  let pref: ThemePref = 'system';
  let colour: ColourThemeId = DEFAULT_COLOUR_THEME;
  try {
    const stored = localStorage.getItem('oppidum_theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') pref = stored;
    const storedColour = localStorage.getItem('oppidum_colour_theme');
    if (isColourThemeId(storedColour)) colour = storedColour;
  } catch {
    /* private mode: use defaults */
  }
  let resolved: ResolvedTheme;
  if (pref === 'system') {
    try {
      resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      resolved = 'light';
    }
  } else {
    resolved = pref;
  }
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  root.dataset.colourTheme = colour;
  setMetaThemeColour(colour, resolved);
}
