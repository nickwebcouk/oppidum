import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  DEFAULT_COLOUR_THEME,
  isColourThemeId,
  type Bootstrap,
  type ColourThemeId,
  type DemoInfo,
  type MeResponse,
  type MemberRecord,
  type NotificationRecord,
} from '@oppidum/shared';
import { db } from './db';
import { setMetaThemeColour } from './themeBoot';
import { deviceApi, setDeviceToken, setUnauthorizedHandler, startSync, stopSync, useSyncState } from './sync';

type ThemePref = 'system' | 'light' | 'dark';

interface AppContextValue {
  bootstrap: Bootstrap | null;
  bootstrapLoading: boolean;
  demo: DemoInfo | null;
  refreshBootstrap: () => Promise<void>;
  refreshMe: () => Promise<void>;
  me: MeResponse | null;
  meLoading: boolean;
  member: MemberRecord | null;
  email: string | null;
  members: MemberRecord[];
  tz: string;
  householdName: string;
  defaultCalendarId: string | null;
  theme: ThemePref;
  setTheme: (t: ThemePref) => void;
  resolvedTheme: 'light' | 'dark';
  colourTheme: ColourThemeId;
  setColourTheme: (t: ColourThemeId) => Promise<boolean>;
  notifications: NotificationRecord[];
  unread: number;
  refreshNotifications: () => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);
const ME_CACHE_KEY = 'oppidum_me_cache';
const COLOUR_THEME_KEY = 'oppidum_colour_theme';

function readStoredColourTheme(): ColourThemeId {
  try {
    const stored = localStorage.getItem(COLOUR_THEME_KEY);
    if (isColourThemeId(stored)) return stored;
  } catch {
    /* ignore */
  }
  return DEFAULT_COLOUR_THEME;
}

function storeColourTheme(theme: ColourThemeId): void {
  try {
    localStorage.setItem(COLOUR_THEME_KEY, theme);
  } catch {
    /* ignore */
  }
}

function readCachedMe(): MeResponse | null {
  try {
    const raw = localStorage.getItem(ME_CACHE_KEY);
    return raw ? (JSON.parse(raw) as MeResponse) : null;
  } catch {
    return null;
  }
}

function writeCachedMe(me: MeResponse | null): void {
  try {
    if (me) localStorage.setItem(ME_CACHE_KEY, JSON.stringify(me));
    else localStorage.removeItem(ME_CACHE_KEY);
  } catch {
    /* ignore */
  }
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const sync = useSyncState();
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [bootstrapLoading, setBootstrapLoading] = useState(true);
  const [demoInfo, setDemoInfo] = useState<DemoInfo | null>(null);
  const [me, setMe] = useState<MeResponse | null>(() => readCachedMe());
  const [meLoading, setMeLoading] = useState<boolean>(() => !!sync.token && !readCachedMe());
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [theme, setThemeState] = useState<ThemePref>(() => {
    try {
      const stored = localStorage.getItem('oppidum_theme');
      if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
    } catch {
      /* ignore */
    }
    return 'system';
  });
  const [colourTheme, setColourThemeState] = useState<ColourThemeId>(() => readStoredColourTheme());
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => {
    try {
      const stored = localStorage.getItem('oppidum_theme');
      if (stored === 'light' || stored === 'dark') return stored;
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const pendingColourThemeRef = useRef<ColourThemeId | null>(null);
  const meRequestRef = useRef(0);

  const applyColourTheme = useCallback((next: ColourThemeId) => {
    setColourThemeState(next);
    storeColourTheme(next);
    document.documentElement.dataset.colourTheme = next;
  }, []);

  const refreshBootstrap = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (sync.token) headers['x-device-token'] = sync.token;
      const res = await fetch('/api/bootstrap', { headers, credentials: 'same-origin' });
      if (res.ok) setBootstrap((await res.json()) as Bootstrap);
      else if (res.status === 401) setBootstrap(null);
    } catch {
      /* offline: keep whatever we had */
    }
  }, [sync.token]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/demo/config', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as DemoInfo;
          if (!cancelled) setDemoInfo(data?.enabled ? data : null);
        } else if (!cancelled) {
          setDemoInfo(null);
        }
      } catch {
        if (!cancelled) setDemoInfo(null);
      } finally {
        if (!cancelled) setBootstrapLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void refreshBootstrap();
  }, [refreshBootstrap]);

  const refreshMe = useCallback(async () => {
    if (!sync.token) {
      setMe(null);
      writeCachedMe(null);
      void db.meta.put({ key: 'default_calendar_id', value: null });
      setMeLoading(false);
      return;
    }
    const requestId = ++meRequestRef.current;
    setMeLoading(true);
    const res = await deviceApi<MeResponse>('/api/me');
    if (requestId !== meRequestRef.current) return;
    if (res.ok && res.data) {
      setMe(res.data);
      writeCachedMe(res.data);
      void db.meta.put({ key: 'default_calendar_id', value: res.data.default_calendar_id ?? null });
      void refreshBootstrap();
    } else if (res.status === 401) {
      setMe(null);
      writeCachedMe(null);
    }
    setMeLoading(false);
  }, [sync.token, refreshBootstrap]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setMe(null);
      writeCachedMe(null);
      setNotifications([]);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (sync.token) {
      startSync();
      void refreshMe();
    } else {
      stopSync(false);
      setMe(null);
      writeCachedMe(null);
      setNotifications([]);
    }
  }, [sync.token, refreshMe]);

  const refreshNotifications = useCallback(async () => {
    if (!sync.token) return;
    const res = await deviceApi<{ unread: number; items: NotificationRecord[] }>('/api/notifications?limit=60');
    if (res.ok && res.data && Array.isArray(res.data.items)) {
      setNotifications(res.data.items);
    }
  }, [sync.token]);

  useEffect(() => {
    if (!me || !sync.token) return;
    void refreshNotifications();
    const timer = setInterval(() => {
      if (navigator.onLine) void refreshNotifications();
    }, 30_000);
    const onFocus = () => void refreshNotifications();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [me?.device.id, sync.token, refreshNotifications]);

  useEffect(() => {
    if (sync.lastSyncAt) void refreshNotifications();
  }, [sync.lastSyncAt, refreshNotifications]);

  const markNotificationRead = useCallback(async (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: new Date().toISOString() } : n)));
    await deviceApi(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    setNotifications((prev) => prev.map((n) => (n.read_at ? n : { ...n, read_at: new Date().toISOString() })));
    await deviceApi('/api/notifications/read-all', { method: 'POST' });
  }, []);

  const setTheme = useCallback((t: ThemePref) => {
    setThemeState(t);
    try {
      localStorage.setItem('oppidum_theme', t);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved: 'light' | 'dark' = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme;
      setResolvedTheme(resolved);
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  // Apply the colour theme to <html> (CSS token blocks key off data-colour-theme).
  useEffect(() => {
    document.documentElement.dataset.colourTheme = colourTheme;
  }, [colourTheme]);

  // Match the status bar / browser chrome to the resolved theme accent.
  useEffect(() => {
    setMetaThemeColour(colourTheme, resolvedTheme);
  }, [colourTheme, resolvedTheme]);

  // Adopt the account's saved theme when /api/me loads.
  const serverColourTheme = me?.member?.colour_theme;
  useEffect(() => {
    if (!isColourThemeId(serverColourTheme)) return;
    if (pendingColourThemeRef.current) return;
    if (serverColourTheme !== colourTheme) applyColourTheme(serverColourTheme);
  }, [serverColourTheme, colourTheme, applyColourTheme]);

  const setColourTheme = useCallback(
    async (next: ColourThemeId): Promise<boolean> => {
      if (!isColourThemeId(next) || !sync.token) return false;
      const previous = colourTheme;
      if (next === previous) return true;
      pendingColourThemeRef.current = next;
      applyColourTheme(next);
      const res = await deviceApi<{ ok?: boolean; member?: MemberRecord }>('/api/me/colour-theme', {
        method: 'PUT',
        body: { colour_theme: next },
      });
      pendingColourThemeRef.current = null;
      if (!res.ok || !res.data?.ok) {
        applyColourTheme(previous);
        return false;
      }
      const ownId = me?.member.id;
      const returned = res.data.member;
      setMe((prev) => {
        if (!prev) return prev;
        const ownMember = returned ? { ...prev.member, ...returned } : { ...prev.member, colour_theme: next };
        const updated: MeResponse = {
          ...prev,
          member: ownMember,
        };
        writeCachedMe(updated);
        return updated;
      });
      if (ownId) {
        try {
          await db.members.update(
            ownId,
            returned
              ? { colour_theme: next, version: returned.version, updated_at: returned.updated_at }
              : { colour_theme: next },
          );
        } catch {
          /* the next sync pull will catch up */
        }
      }
      return true;
    },
    [colourTheme, sync.token, applyColourTheme, me?.member.id],
  );

  const members = useLiveQuery(async () => {
    const all = await db.members.toArray();
    return all.filter((m) => !m.deleted_at).sort((a, b) => (a.kind === b.kind ? a.created_at.localeCompare(b.created_at) : a.kind === 'adult' ? -1 : 1)) as MemberRecord[];
  }, []) ?? [];

  // Pick up colour-theme changes synced from another device (only newer member records win).
  useEffect(() => {
    if (!sync.token || !me?.member.id || pendingColourThemeRef.current) return;
    const own = members.find((m) => m.id === me.member.id);
    if (!own || !isColourThemeId(own.colour_theme)) return;
    if ((own.version ?? 0) < (me.member.version ?? 0)) return;
    if (own.colour_theme !== colourTheme) applyColourTheme(own.colour_theme);
  }, [members, me?.member.id, me?.member.version, sync.token, colourTheme, applyColourTheme]);

  const value: AppContextValue = useMemo(
    () => ({
      bootstrap,
      bootstrapLoading,
      demo: demoInfo,
      refreshBootstrap,
      refreshMe,
      me,
      meLoading,
      member: me?.member ?? null,
      email: me?.email ?? null,
      members,
      tz: me?.household.timezone || bootstrap?.household.timezone || 'UTC',
      householdName: me?.household.name || bootstrap?.household.name || 'Oppidum',
      defaultCalendarId: me?.default_calendar_id ?? null,
      theme,
      setTheme,
      resolvedTheme,
      colourTheme,
      setColourTheme,
      notifications,
      unread: notifications.filter((n) => !n.read_at).length,
      refreshNotifications,
      markNotificationRead,
      markAllNotificationsRead,
    }),
    [
      bootstrap,
      bootstrapLoading,
      demoInfo,
      refreshBootstrap,
      refreshMe,
      me,
      meLoading,
      members,
      theme,
      setTheme,
      resolvedTheme,
      colourTheme,
      setColourTheme,
      notifications,
      refreshNotifications,
      markNotificationRead,
      markAllNotificationsRead,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export { setDeviceToken };
