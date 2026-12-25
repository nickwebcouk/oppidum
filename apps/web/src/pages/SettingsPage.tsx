import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BookOpen, Check, CloudOff, Copy, ExternalLink, Fingerprint, KeyRound, LogOut, MapPin, MessagesSquare, Moon, RefreshCw, ShieldCheck, Smile, Smartphone, Sun, SunMoon } from 'lucide-react';
import QRCode from 'qrcode';
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { COLOUR_THEMES, MEMBER_COLORS, isSingleGrapheme, singleGrapheme, type ApiKeyRecord } from '@oppidum/shared';
import { useApp } from '../app/context';
import { deviceApi, resetLocalData, stopSync, useSyncState } from '../app/sync';
import { MemberAvatar } from '../components/Avatar';
import { DemoDisabledNote } from '../components/DemoBanner';
import { ColorPicker, EmojiInput, EmojiSuggestions } from '../components/Pickers';
import { PasswordInput } from '../components/PasswordInput';
import { toast } from '../app/toast';
import { relativeToNowText } from '../app/time';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function SettingsPage() {
  const { me, member, email, theme, setTheme, resolvedTheme, colourTheme, setColourTheme, bootstrap, demo: demoInfo, householdName, tz, refreshMe } = useApp();
  const sync = useSyncState();
  const demo = !!demoInfo?.enabled;
  const [pushBusy, setPushBusy] = useState(false);
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [confirmResetLocal, setConfirmResetLocal] = useState(false);
  const [resettingLocal, setResettingLocal] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [locationQuery, setLocationQuery] = useState('');
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [confirmClearLocation, setConfirmClearLocation] = useState(false);
  const [profileEmoji, setProfileEmoji] = useState(member?.emoji || '🙂');
  const [profileColor, setProfileColor] = useState(member?.color || MEMBER_COLORS[0]);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const emojiInputRef = useRef<HTMLInputElement | null>(null);
  const profileEmojiRef = useRef(profileEmoji);
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [apiKeysLoading, setApiKeysLoading] = useState(true);
  const [keyName, setKeyName] = useState('');
  const [keyScope, setKeyScope] = useState<'user' | 'admin'>('user');
  const [keyBusy, setKeyBusy] = useState(false);
  const [newKeyToken, setNewKeyToken] = useState<string | null>(null);
  const [confirmRevokeKey, setConfirmRevokeKey] = useState<string | null>(null);
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [security, setSecurity] = useState<{ totp_enabled: boolean; recovery_codes_remaining: number; passkeys: Array<{ id: string; name: string; created_at: string; last_used_at: string | null }> } | null>(null);
  const [passkeyName, setPasskeyName] = useState('');
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauth_url: string; qr: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableTotpOpen, setDisableTotpOpen] = useState(false);
  const [disablePw, setDisablePw] = useState('');
  const passkeysSupported = useMemo(() => {
    try {
      return typeof window !== 'undefined' && browserSupportsWebAuthn();
    } catch {
      return false;
    }
  }, []);

  const loadSecurity = async () => {
    const res = await deviceApi<{ totp_enabled: boolean; recovery_codes_remaining: number; passkeys: any[] }>('/api/me/security');
    if (res.ok && res.data) setSecurity(res.data);
  };

  const loadApiKeys = async () => {
    const res = await deviceApi<{ keys: ApiKeyRecord[] }>('/api/me/api-keys');
    if (res.ok && res.data?.keys) setApiKeys(res.data.keys);
    setApiKeysLoading(false);
  };

  useEffect(() => {
    if (demo) {
      setApiKeysLoading(false);
      return;
    }
    void loadSecurity();
    void loadApiKeys();
  }, [demo]);

  useEffect(() => {
    if (!member) return;
    const one = singleGrapheme(member.emoji || '🙂') || '🙂';
    profileEmojiRef.current = one;
    setProfileEmoji(one);
    setProfileColor(member.color || MEMBER_COLORS[0]);
  }, [member?.emoji, member?.color]);

  // Keep the controlled value to exactly one grapheme even if a mobile IME or
  // paste slips multiple characters through before the change event settles.
  useEffect(() => {
    profileEmojiRef.current = profileEmoji;
    if (profileEmoji.trim() && !isSingleGrapheme(profileEmoji)) {
      const one = singleGrapheme(profileEmoji);
      profileEmojiRef.current = one;
      setProfileEmoji(one);
    }
  }, [profileEmoji]);

  const commitEmoji = (one: string) => {
    profileEmojiRef.current = one;
    setProfileEmoji(one);
    if (profileError) setProfileError(null);
  };

  const focusEmojiError = (message: string) => {
    setProfileError(message);
    toast(message, 'error');
    requestAnimationFrame(() => {
      const el = emojiInputRef.current;
      if (!el) return;
      el.focus();
      el.select();
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (profileBusy) return;
    const emoji = profileEmoji.trim();
    if (!emoji) {
      focusEmojiError('Pick or type one emoji first.');
      return;
    }
    if (!isSingleGrapheme(emoji)) {
      focusEmojiError('Use one emoji or character.');
      return;
    }
    setProfileError(null);
    setProfileBusy(true);
    try {
      const res = await deviceApi<{ ok?: boolean; error?: string; issues?: Array<{ path?: Array<string | number>; message?: string }> }>('/api/me/profile', {
        method: 'PUT',
        body: { emoji, color: profileColor },
      });
      if (!res.ok || !res.data?.ok) {
        const issue = Array.isArray(res.data?.issues) ? res.data.issues.find((i) => i?.message) : null;
        const message = issue?.message || res.data?.error || 'Could not save your avatar.';
        setProfileError(message);
        toast(message, 'error');
        requestAnimationFrame(() => {
          const el = emojiInputRef.current;
          if (!el) return;
          el.focus();
          el.select();
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
        return;
      }
      await refreshMe();
      toast('Avatar updated', 'success');
    } finally {
      setProfileBusy(false);
    }
  };

  const createApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (keyBusy || !member) return;
    const name = keyName.trim();
    if (!name) {
      toast('Give the key a name first.', 'error');
      return;
    }
    setKeyBusy(true);
    try {
      const res = await deviceApi<{ api_key?: ApiKeyRecord; token?: string; error?: string }>('/api/me/api-keys', {
        method: 'POST',
        body: { name, scope: member.role === 'admin' ? keyScope : 'user' },
      });
      if (!res.ok || !res.data?.token) {
        toast(res.data?.error || 'Could not create that API key.', 'error');
        return;
      }
      setNewKeyToken(res.data.token);
      setKeyName('');
      await loadApiKeys();
      toast('API key created — copy it now', 'success');
    } finally {
      setKeyBusy(false);
    }
  };

  const revokeApiKey = async (id: string) => {
    const res = await deviceApi(`/api/me/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      toast((res.data as any)?.error || 'Could not revoke that API key.', 'error');
      return;
    }
    setConfirmRevokeKey(null);
    await loadApiKeys();
    toast('API key revoked', 'success');
  };

  const addPasskey = async () => {
    if (passkeyBusy) return;
    setPasskeyBusy(true);
    try {
      const name = passkeyName.trim() || 'Passkey';
      const optRes = await deviceApi<{ flowId: string; options: any; error?: string }>('/api/me/passkeys/options', { method: 'POST', body: {} });
      if (!optRes.ok || !optRes.data?.options) {
        toast(optRes.data?.error || 'Could not start passkey setup.', 'error');
        return;
      }
      let response: any;
      try {
        response = await startRegistration({ optionsJSON: optRes.data.options });
      } catch (err: any) {
        toast(err?.name === 'NotAllowedError' ? 'Passkey setup was cancelled.' : 'Could not create a passkey on this device.', 'error');
        return;
      }
      const res = await deviceApi<{ ok?: boolean; error?: string }>('/api/me/passkeys', {
        method: 'POST',
        body: { flowId: optRes.data.flowId, response, name },
      });
      if (!res.ok || !res.data?.ok) {
        toast(res.data?.error || 'Could not save that passkey.', 'error');
        return;
      }
      setPasskeyName('');
      await loadSecurity();
      toast('Passkey added — you can use it to sign in on this device', 'success');
    } finally {
      setPasskeyBusy(false);
    }
  };

  const removePasskey = async (id: string) => {
    const res = await deviceApi(`/api/me/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      toast(res.data?.error || 'Could not remove that passkey.', 'error');
      return;
    }
    await loadSecurity();
    toast('Passkey removed', 'success');
  };

  const startTotpSetup = async () => {
    setTotpError(null);
    setRecoveryCodes(null);
    setTotpBusy(true);
    try {
      const res = await deviceApi<{ secret: string; otpauth_url: string; error?: string }>('/api/me/totp/setup', { method: 'POST', body: {} });
      if (!res.ok || !res.data?.secret) {
        setTotpError(res.data?.error || 'Could not start authenticator setup.');
        return;
      }
      let qr = '';
      try {
        qr = await QRCode.toDataURL(res.data.otpauth_url, { width: 240, margin: 1, color: { dark: '#1C2742', light: '#FFFFFF' } });
      } catch {
        qr = '';
      }
      setTotpSetup({ secret: res.data.secret, otpauth_url: res.data.otpauth_url, qr });
      setTotpCode('');
    } finally {
      setTotpBusy(false);
    }
  };

  const confirmTotp = async () => {
    if (!totpSetup || totpBusy) return;
    setTotpError(null);
    setTotpBusy(true);
    try {
      const res = await deviceApi<{ ok?: boolean; recovery_codes?: string[]; error?: string }>('/api/me/totp/confirm', {
        method: 'POST',
        body: { code: totpCode.trim() },
      });
      if (!res.ok || !res.data?.ok) {
        setTotpError(res.data?.error || 'That code didn’t work. Try again.');
        return;
      }
      setRecoveryCodes(res.data.recovery_codes || []);
      setTotpSetup(null);
      setTotpCode('');
      await loadSecurity();
      toast('Two-factor authentication is on', 'success');
    } finally {
      setTotpBusy(false);
    }
  };

  const disableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (totpBusy) return;
    setTotpError(null);
    setTotpBusy(true);
    try {
      const res = await deviceApi<{ ok?: boolean; error?: string }>('/api/me/totp/disable', {
        method: 'POST',
        body: { password: disablePw },
      });
      if (!res.ok || !res.data?.ok) {
        setTotpError(res.data?.error || 'Could not turn off two-factor authentication.');
        return;
      }
      setDisableTotpOpen(false);
      setDisablePw('');
      setRecoveryCodes(null);
      await loadSecurity();
      toast('Two-factor authentication is off', 'success');
    } finally {
      setTotpBusy(false);
    }
  };

  const saveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    const query = locationQuery.trim();
    if (query.length < 2 || locationBusy) return;
    setLocationBusy(true);
    setLocationError(null);
    try {
      const res = await deviceApi<{ ok: boolean; error?: string; member?: { location_name?: string | null } }>('/api/me/weatherlocation', {
        method: 'PUT',
        body: { query },
      });
      if (!res.ok || !res.data?.ok) {
        setLocationError(res.data?.error || 'Could not look up that place. Try a nearby town or city.');
        return;
      }
      setLocationQuery('');
      setConfirmClearLocation(false);
      await refreshMe();
      toast(`Location set to ${res.data.member?.location_name || query}`, 'success');
    } finally {
      setLocationBusy(false);
    }
  };

  const clearLocation = async () => {
    setLocationBusy(true);
    try {
      const res = await deviceApi('/api/me/weatherlocation', { method: 'DELETE' });
      if (!res.ok) {
        toast(res.data?.error || 'Could not remove your location.', 'error');
        return;
      }
      setConfirmClearLocation(false);
      await refreshMe();
      toast(me?.household_weather_location ? `Location removed — using household weather location: ${me.household_weather_location}` : 'Location removed — weather callout turned off', 'success');
    } finally {
      setLocationBusy(false);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwCurrent || pwNew.length < 10 || pwBusy) return;
    setPwBusy(true);
    setPwError(null);
    try {
      const res = await deviceApi<{ ok?: boolean; error?: string }>('/api/me/password', {
        method: 'POST',
        body: { current: pwCurrent, new: pwNew },
      });
      if (!res.ok || !res.data?.ok) {
        setPwError(res.data?.error || 'Could not change your password.');
        return;
      }
      setPwCurrent('');
      setPwNew('');
      toast('Password changed — use it next time you sign in', 'success');
    } finally {
      setPwBusy(false);
    }
  };

  const pushSupported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  const enablePush = async () => {
    if (!bootstrap?.vapidPublicKey) {
      toast('Notifications aren’t ready yet. Check that Oppidum finished setting up.', 'error');
      return;
    }
    if (!pushSupported) {
      toast('This browser doesn’t support web push. On iPhone or iPad, add Oppidum to your Home Screen first, then turn on notifications here.', 'error');
      return;
    }
    setPushBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        toast('Notifications weren’t allowed. You can change that in your browser settings.', 'error');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub =
        existing ||
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(bootstrap.vapidPublicKey),
        }));
      const json = sub.toJSON();
      const res = await deviceApi('/api/push/subscribe', {
        method: 'POST',
        body: { endpoint: json.endpoint, keys: json.keys },
      });
      if (!res.ok) {
        toast(res.data?.error || 'Could not save the notification subscription.', 'error');
        return;
      }
      setPushOn(true);
      toast('Notifications are on for this device', 'success');
    } catch (err) {
      console.warn(err);
      toast('Could not turn on notifications. On iPhone/iPad, install Oppidum to your Home Screen first.', 'error');
    } finally {
      setPushBusy(false);
    }
  };

  const disablePush = async () => {
    setPushBusy(true);
    try {
      if (pushSupported) {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await deviceApi('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
          await sub.unsubscribe().catch(() => undefined);
        }
      }
      setPushOn(false);
      toast('Notifications are off for this device', 'success');
    } finally {
      setPushBusy(false);
    }
  };

  const checkPush = async () => {
    if (!pushSupported) {
      setPushOn(false);
      return;
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      setPushOn(!!sub && Notification.permission === 'granted');
    } catch {
      setPushOn(false);
    }
  };
  if (pushOn === null) void checkPush();

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">This device, how Oppidum looks, and how it syncs.</p>
        </div>
      </div>

      <div className="settings-grid">
        <section className="panel">
          <div className="row-center" style={{ flexWrap: 'nowrap', alignItems: 'center' }}>
            <MemberAvatar member={member} size="lg" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <h2 className="section-title" style={{ margin: 0 }}>
                {member?.name}
              </h2>
              <p className="help">
                {member?.role === 'admin' ? 'Admin' : 'Member'} · {householdName}
              </p>
              {email ? <p className="help">Login: {email}</p> : null}
            </div>
            <a className="btn btn-ghost btn-sm" href="/admin">
              Admin console
            </a>
          </div>
          <p className="help" style={{ marginTop: 10 }}>
            Your name and calendar slug are managed by an admin. You can change your emoji and avatar colour below. This session is on <strong>{me?.device.name || 'this device'}</strong>.
          </p>
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            <Smile size={18} /> Avatar &amp; emoji
          </h2>
          <div className="row-center" style={{ gap: 12, marginBottom: 12 }}>
            <MemberAvatar member={member ? { ...member, emoji: profileEmoji, color: profileColor } : null} size="lg" />
            <p className="help" style={{ margin: 0 }}>
              This is how you show up on tasks, events, lists and around the household. Pick a quick emoji or type your own, then choose a colour.
            </p>
          </div>
          <form className="stack-sm" onSubmit={saveProfile}>
            <div className="field">
              <label htmlFor="profile-emoji">Emoji</label>
              <div className="row-center" style={{ alignItems: 'center', gap: 10 }}>
                <EmojiInput
                  ref={emojiInputRef}
                  id="profile-emoji"
                  value={profileEmoji}
                  onChange={commitEmoji}
                  placeholder="🙂"
                  ariaLabel="Your emoji — one character"
                  invalid={!!profileError}
                  describedBy={profileError ? 'profile-emoji-help profile-emoji-error' : 'profile-emoji-help'}
                />
                <p id="profile-emoji-help" className="help" style={{ margin: 0 }}>
                  One emoji or character. Pick a quick one below or type your own — choosing another replaces it.
                </p>
              </div>
              {profileError ? (
                <p id="profile-emoji-error" className="auth-error" role="alert" style={{ marginTop: 8 }}>
                  {profileError}
                </p>
              ) : null}
              <EmojiSuggestions value={profileEmoji} onChange={commitEmoji} label="Emoji suggestions" />
            </div>
            <div className="field">
              <label id="profile-colour-label">Colour</label>
              <ColorPicker value={profileColor} onChange={setProfileColor} colors={MEMBER_COLORS} label="Avatar colour" />
            </div>
            <button
              type="submit"
              className="btn btn-secondary btn-sm"
              style={{ alignSelf: 'flex-start' }}
              disabled={
                profileBusy ||
                !profileEmoji.trim() ||
                (member
                  ? profileEmoji.trim() === (member.emoji || '') && profileColor.toLowerCase() === (member.color || '').toLowerCase()
                  : false)
              }
            >
              {profileBusy ? 'Saving…' : 'Save avatar'}
            </button>
          </form>
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 6 }}>
            <MapPin size={18} /> Your location <span className="badge">Optional</span>
          </h2>
          {demo ? (
            <DemoDisabledNote>Weather locations are locked in the demo — the sample household already has a weather location.</DemoDisabledNote>
          ) : (
            <>

          <p className="help" style={{ marginBottom: 10 }}>
            Used for the small weather line on Today, like “🌧️ Rainy · 11°”. Weather data comes from Open-Meteo (free, no API key) and is fetched by this server.
            {me?.household_weather_location ? (
              <> If you leave this blank, Oppidum uses the household weather location: <strong>{me.household_weather_location}</strong> (set in Admin → Household).</>
            ) : (
              <> You can also set a household-wide weather location in Admin → Household or during setup.</>
            )}
          </p>
          {member?.location_name ? (
            <div className="panel-soft row-center" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <span style={{ fontWeight: 800 }}>
                <MapPin size={15} style={{ verticalAlign: '-2px', color: 'var(--teal)' }} /> {member.location_name}
              </span>
              {confirmClearLocation ? (
                <span className="chips">
                  <button type="button" className="btn btn-danger btn-sm" disabled={locationBusy} onClick={() => void clearLocation()}>
                    Remove location?
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmClearLocation(false)}>
                    Keep
                  </button>
                </span>
              ) : (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmClearLocation(true)}>
                  Remove
                </button>
              )}
            </div>
          ) : null}
          <form className="row" onSubmit={saveLocation} style={{ alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: '1 1 200px' }}>
              <label htmlFor="loc-query">{member?.location_name ? 'Change location' : 'Town or city'}</label>
              <input
                id="loc-query"
                className="input"
                value={locationQuery}
                onChange={(e) => {
                  setLocationQuery(e.target.value);
                  setLocationError(null);
                }}
                placeholder="e.g. Bristol"
                maxLength={100}
                autoComplete="address-level2"
              />
            </div>
            <button type="submit" className="btn btn-secondary" disabled={locationBusy || locationQuery.trim().length < 2}>
              <MapPin size={15} /> {locationBusy ? 'Looking up…' : member?.location_name ? 'Update' : 'Find & save'}
            </button>
          </form>
          {locationError ? (
            <p className="auth-error" style={{ marginTop: 8 }}>
              {locationError}
            </p>
          ) : null}
          <p className="help" style={{ marginTop: 8 }}>
            Coordinates are stored on this server (e.g. {member?.latitude != null && member?.longitude != null ? `${member.latitude.toFixed(2)}, ${member.longitude.toFixed(2)}` : 'none yet'}) and weather is refreshed at most every 15 minutes.
            {!member?.location_name && me?.household_weather_location ? ' Your personal location overrides the household default.' : ''}
          </p>

            </>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            <SunMoon size={18} /> Appearance
          </h2>
          <span className="label" style={{ display: 'block', marginBottom: 6 }}>
            Mode
          </span>
          <div className="theme-options" role="group" aria-label="Mode">
            {(
              [
                ['system', 'System', SunMoon],
                ['light', 'Light', Sun],
                ['dark', 'Dark', Moon],
              ] as const
            ).map(([value, label, Icon]) => (
              <button key={value} type="button" className={`chip ${theme === value ? 'active' : ''}`} aria-pressed={theme === value} onClick={() => setTheme(value)} style={{ minHeight: 40, padding: '6px 14px' }}>
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>
          <p className="help" style={{ marginTop: 8 }}>
            System follows your device’s light or dark setting. Mode is kept on this device.
          </p>

          <hr className="divider" style={{ margin: '14px 0' }} />

          <span className="label" style={{ display: 'block', marginBottom: 8 }}>
            Colour theme
          </span>
          <div className="colour-theme-options" role="group" aria-label="Colour theme">
            {COLOUR_THEMES.map((t) => {
              const palette = t[resolvedTheme];
              const active = colourTheme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  className="colour-theme-option"
                  aria-pressed={active}
                  aria-label={`${t.name} — ${t.description}`}
                  title={t.description}
                  onClick={() => {
                    if (active) return;
                    void setColourTheme(t.id).then((ok) => {
                      if (!ok) toast('Couldn’t save your colour theme. Check your connection and try again.', 'error');
                    });
                  }}
                >
                  <span className="colour-theme-preview" style={{ background: palette.bg, color: palette.ink }}>
                    <span className="colour-theme-aa" style={{ background: palette.surface, color: palette.ink }}>
                      Aa
                    </span>
                    <span className="colour-theme-dot" style={{ background: palette.accent, color: palette.onAccent }} />
                  </span>
                  <span className="colour-theme-meta">
                    <span className="colour-theme-name">{t.name}</span>
                    {active ? <Check size={15} aria-hidden="true" /> : null}
                  </span>
                  <span className="colour-theme-desc">{t.description}</span>
                </button>
              );
            })}
          </div>
          <p className="help" style={{ marginTop: 8 }}>
            Each colour theme has its own light and dark palette, and follows your account to your other devices.
          </p>
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            <Bell size={18} /> Notifications on this device
          </h2>
          {demo ? (
            <DemoDisabledNote>Push notifications are disabled in the demo.</DemoDisabledNote>
          ) : (
            <>

          {pushOn === null ? (
            <p className="help">Checking…</p>
          ) : pushOn ? (
            <>
              <p className="help" style={{ marginBottom: 10 }}>
                Web Push is on for this device. Reminders and family updates will arrive here, and in the inbox bell.
              </p>
              <button type="button" className="btn btn-ghost btn-sm" disabled={pushBusy} onClick={() => void disablePush()}>
                Turn off notifications here
              </button>
            </>
          ) : (
            <>
              <p className="help" style={{ marginBottom: 10 }}>
                Turn on web push to get event and task reminders, assignments, comments and RSVP updates even when Oppidum isn’t open. On iPhone/iPad, add Oppidum to your Home Screen first (Share → Add to Home Screen), open it from there, then turn this on.
              </p>
              {!pushSupported ? <p className="auth-error">This browser doesn’t offer web push for this site. Try the installed app or another browser.</p> : null}
              <button type="button" className="btn btn-primary btn-sm" disabled={pushBusy || !pushSupported} onClick={() => void enablePush()}>
                <Bell size={15} /> {pushBusy ? 'Turning on…' : 'Turn on notifications'}
              </button>
            </>
          )}

            </>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            <RefreshCw size={18} /> Sync &amp; offline
          </h2>
          <div className="stack-sm">
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Connection</span>
              <span className={`badge ${sync.online ? 'teal' : 'overdue'}`}>{sync.online ? 'Online' : 'Offline — changes are saved on this device'}</span>
            </div>
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Waiting to sync</span>
              <span className="badge">{sync.pending}</span>
            </div>
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Last refreshed</span>
              <span className="small" style={{ fontWeight: 700 }}>
                {sync.lastSyncAt ? relativeToNowText(sync.lastSyncAt) : 'Not yet'}
              </span>
            </div>
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Live updates</span>
              <span className="badge">{sync.sseConnected ? 'Connected' : sync.online ? 'Reconnecting…' : 'Paused offline'}</span>
            </div>
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Server version</span>
              <span className="small" style={{ fontWeight: 700 }}>
                {bootstrap?.version.branch}@{bootstrap?.version.commit?.slice(0, 7)}
              </span>
            </div>
          </div>
          {sync.error ? (
            <p className="auth-error" style={{ marginTop: 10 }}>
              <CloudOff size={13} style={{ verticalAlign: '-2px' }} /> {sync.error}
            </p>
          ) : null}
          <hr className="divider" style={{ margin: '12px 0' }} />
          <p className="help" style={{ marginBottom: 8 }}>
            Local offline data stuck or not refreshing? Reset this device’s offline copy and cached app files, then load fresh from your account on the server. Your account and server data are not changed{sync.pending > 0 ? `; ${sync.pending} unsynced local change${sync.pending === 1 ? '' : 's'} will be discarded` : ''}.
          </p>
          {resetError ? (
            <p className="auth-error" role="alert" style={{ marginBottom: 8 }}>
              {resetError}
            </p>
          ) : null}
          {confirmResetLocal ? (
            <div className="chips">
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={resettingLocal}
                onClick={() => {
                  setResettingLocal(true);
                  setResetError(null);
                  void resetLocalData().then((ok) => {
                    if (!ok) {
                      setResettingLocal(false);
                      setConfirmResetLocal(false);
                      setResetError('Could not delete local data — another Oppidum window/tab (including Chrome) is still open and holding it. Close all Oppidum windows/tabs, then try again.');
                    }
                  });
                }}
              >
                {resettingLocal ? 'Resetting…' : 'Reset local data & refresh?'}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={resettingLocal} onClick={() => setConfirmResetLocal(false)}>
                Keep
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setResetError(null); setConfirmResetLocal(true); }}>
              <RefreshCw size={15} /> Reset local data &amp; refresh
            </button>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            <KeyRound size={18} /> Sign-in &amp; password
          </h2>
          {demo ? (
            <DemoDisabledNote>Password changes are disabled in the demo — use the demo sign-in dropdown to switch users.</DemoDisabledNote>
          ) : (
            <>

          <p className="help" style={{ marginBottom: 10 }}>
            You sign in with <strong>{email || 'your email'}</strong> and your password on every device where you install Oppidum. Changing it here keeps your API keys working so integrations stay connected.
          </p>
          <form className="stack-sm" onSubmit={changePassword}>
            <div className="row">
              <div className="field">
                <label htmlFor="pw-current">Current password</label>
                <PasswordInput id="pw-current" value={pwCurrent} onChange={(e) => setPwCurrent(e.target.value)} autoComplete="current-password" />
              </div>
              <div className="field">
                <label htmlFor="pw-new">New password (10+ characters)</label>
                <PasswordInput id="pw-new" value={pwNew} onChange={(e) => setPwNew(e.target.value)} autoComplete="new-password" placeholder="At least 10 characters" />
              </div>
            </div>
            {pwError ? <p className="auth-error">{pwError}</p> : null}
            <button type="submit" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={pwBusy || !pwCurrent || pwNew.length < 10}>
              {pwBusy ? 'Changing…' : 'Change password'}
            </button>
          </form>
          <p className="help" style={{ marginTop: 8 }}>
            Forgot it? An admin can set a new one for you in Admin → Members.
          </p>

            </>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 6 }}>
            <KeyRound size={18} /> API keys
          </h2>
          {demo ? (
            <DemoDisabledNote>API keys are disabled in the demo.</DemoDisabledNote>
          ) : (
            <>

          <p className="help" style={{ marginBottom: 10 }}>
            API keys let scripts, Home Assistant and custom boards read and update Oppidum without signing in. Send the key as <code>Authorization: Bearer &lt;key&gt;</code> (or <code>X-API-Key</code>) to the same <code>/api/…</code> endpoints the app uses — for example <code>GET /api/sync/pull</code> and <code>POST /api/sync/push</code>.{' '}
            {member?.role === 'admin'
              ? 'A user key acts as you without admin powers; an admin key can also see everything and call /api/admin/…'
              : 'Your key can access your data with your normal visibility.'}
          </p>
          <p className="help" style={{ marginBottom: 12 }}>
            Keys are shown once when created and stored hashed on the server. Changing your password doesn’t disconnect them — revoke any you no longer need here.
          </p>
          {member?.role === 'admin' ? (
            <p className="help" style={{ marginBottom: 12 }}>
              Want a browsable API reference for developers? Once an active API key exists, turn on Swagger docs in <a href="/admin?tab=api">Admin → API &amp; docs</a>.
            </p>
          ) : null}

          {newKeyToken ? (
            <div className="panel-warn stack-sm" style={{ marginBottom: 12 }}>
              <strong className="small">Copy this API key now — it won’t be shown again</strong>
              <div className="add-item-row">
                <input
                  className="input input-sm"
                  readOnly
                  value={newKeyToken}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label="New API key"
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(newKeyToken).then(
                      () => toast('API key copied', 'success'),
                      () => toast('Select and copy the key manually.', 'info'),
                    );
                  }}
                >
                  <Copy size={15} /> Copy
                </button>
              </div>
              <button type="button" className="link-btn" style={{ alignSelf: 'flex-start', fontSize: '0.8rem' }} onClick={() => setNewKeyToken(null)}>
                I’ve saved it — hide
              </button>
            </div>
          ) : null}

          <form className="stack-sm" onSubmit={createApiKey}>
            <div className="row">
              <div className="field" style={{ flex: '1 1 220px' }}>
                <label htmlFor="api-key-name">Key name</label>
                <input
                  id="api-key-name"
                  className="input"
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  placeholder="e.g. Home Assistant"
                  maxLength={80}
                  autoComplete="off"
                />
              </div>
              {member?.role === 'admin' ? (
                <div className="field" style={{ flex: '0 1 200px' }}>
                  <label htmlFor="api-key-scope">Access</label>
                  <select
                    id="api-key-scope"
                    className="input"
                    value={keyScope}
                    onChange={(e) => setKeyScope(e.target.value === 'admin' ? 'admin' : 'user')}
                  >
                    <option value="user">User data</option>
                    <option value="admin">Admin — all data</option>
                  </select>
                </div>
              ) : null}
            </div>
            <button type="submit" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={keyBusy || !keyName.trim()}>
              <KeyRound size={15} /> {keyBusy ? 'Creating…' : 'Create API key'}
            </button>
          </form>

          {apiKeysLoading ? (
            <p className="help" style={{ marginTop: 12 }}>
              Loading API keys…
            </p>
          ) : apiKeys.length === 0 ? (
            <p className="help" style={{ marginTop: 12 }}>
              No API keys yet.
            </p>
          ) : (
            <div style={{ marginTop: 12 }}>
              {apiKeys.map((k) => (
                <div key={k.id} className="data-row">
                  <div className="data-row-main">
                    <strong>
                      {k.name}{' '}
                      <span className={`badge ${k.scope === 'admin' ? 'overdue' : ''}`}>{k.scope === 'admin' ? 'Admin — all data' : 'User data'}</span>{' '}
                      {k.revoked_at ? <span className="badge overdue">Revoked</span> : null}
                    </strong>
                    <small>
                      <code>{k.token_prefix}…</code> · created {new Date(k.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                      {k.last_used_at ? ` · last used ${new Date(k.last_used_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ' · not used yet'}
                      {k.expires_at ? ` · expires ${new Date(k.expires_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}
                    </small>
                  </div>
                  {!k.revoked_at ? (
                    confirmRevokeKey === k.id ? (
                      <span className="chips">
                        <button type="button" className="btn btn-danger btn-sm" onClick={() => void revokeApiKey(k.id)}>
                          Revoke key?
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmRevokeKey(null)}>
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmRevokeKey(k.id)}>
                        Revoke
                      </button>
                    )
                  ) : null}
                </div>
              ))}
            </div>
          )}

            </>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 6 }}>
            <Fingerprint size={18} /> Passkeys &amp; two-factor
          </h2>
          {demo ? (
            <DemoDisabledNote>Passkeys and two-factor authentication are disabled in the demo.</DemoDisabledNote>
          ) : (
            <>

          <p className="help" style={{ marginBottom: 12 }}>
            Optional extras for your login. A <strong>passkey</strong> lets you sign in with Face ID, Touch ID, Windows Hello or a security key instead of your password. <strong>Two-factor authentication</strong> asks for a 6-digit code from an authenticator app after your password (including the admin console) — passkey sign-ins don’t need the code.
          </p>

          <div className="stack-sm">
            <strong className="mini-heading">Passkeys</strong>
            {!passkeysSupported ? (
              <p className="help">This browser can’t use passkeys here. Open Oppidum over HTTPS in a recent browser (Safari 16+, Chrome, Edge, Firefox) to add one.</p>
            ) : null}
            {security?.passkeys?.length ? (
              <div>
                {security.passkeys.map((p) => (
                  <div key={p.id} className="data-row">
                    <div className="data-row-main">
                      <strong>{p.name}</strong>
                      <small>
                        Added {new Date(p.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                        {p.last_used_at ? ` · last used ${new Date(p.last_used_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ' · not used yet'}
                      </small>
                    </div>
                    <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => void removePasskey(p.id)}>
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            ) : security ? (
              <p className="help">No passkeys yet.</p>
            ) : (
              <p className="help">Loading…</p>
            )}
            {passkeysSupported ? (
              <div className="add-item-row">
                <input
                  className="input input-sm"
                  value={passkeyName}
                  onChange={(e) => setPasskeyName(e.target.value)}
                  placeholder="Passkey name (e.g. iPhone)"
                  maxLength={60}
                  aria-label="Passkey name"
                />
                <button type="button" className="btn btn-secondary btn-sm" disabled={passkeyBusy} onClick={() => void addPasskey()}>
                  <Fingerprint size={15} /> {passkeyBusy ? 'Waiting…' : 'Add passkey'}
                </button>
              </div>
            ) : null}
          </div>

          <hr className="divider" />

          <div className="stack-sm">
            <strong className="mini-heading">
              <ShieldCheck size={14} style={{ verticalAlign: '-2px' }} /> Authenticator app (2FA)
            </strong>
            {security?.totp_enabled ? (
              <>
                <p className="help">
                  Two-factor authentication is <strong>on</strong>.{' '}
                  {security.recovery_codes_remaining > 0 ? `${security.recovery_codes_remaining} recovery code${security.recovery_codes_remaining === 1 ? '' : 's'} remaining.` : 'No recovery codes remaining — turn 2FA off and on to generate new ones.'}
                </p>
                {disableTotpOpen ? (
                  <form className="stack-sm" onSubmit={disableTotp}>
                    <div className="field" style={{ maxWidth: 320 }}>
                      <label htmlFor="disable-2fa-pw">Confirm your password to turn off 2FA</label>
                      <PasswordInput id="disable-2fa-pw" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} autoComplete="current-password" />
                    </div>
                    {totpError ? <p className="auth-error">{totpError}</p> : null}
                    <div className="chips">
                      <button type="submit" className="btn btn-danger btn-sm" disabled={totpBusy || !disablePw}>
                        {totpBusy ? 'Turning off…' : 'Turn off two-factor'}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setDisableTotpOpen(false); setDisablePw(''); setTotpError(null); }}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { setDisableTotpOpen(true); setTotpError(null); }}>
                    Turn off two-factor
                  </button>
                )}
              </>
            ) : totpSetup ? (
              <>
                <p className="help">1. In your authenticator app (1Password, Google Authenticator, Apple Passwords…), add an account and scan this QR code — or enter the setup key.</p>
                {totpSetup.qr ? (
                  <div className="qr-box">
                    <img src={totpSetup.qr} alt="Authenticator QR code" />
                  </div>
                ) : null}
                <input className="input input-sm" readOnly value={totpSetup.secret} onFocus={(e) => e.currentTarget.select()} aria-label="Authenticator setup key" />
                <p className="help">2. Enter the 6-digit code your app shows to turn 2FA on.</p>
                <div className="add-item-row">
                  <input
                    className="input"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="123456"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={8}
                    aria-label="Authenticator code"
                  />
                  <button type="button" className="btn btn-primary btn-sm" disabled={totpBusy || totpCode.trim().length < 6} onClick={() => void confirmTotp()}>
                    {totpBusy ? 'Checking…' : 'Confirm & turn on'}
                  </button>
                </div>
                {totpError ? <p className="auth-error">{totpError}</p> : null}
                <button type="button" className="link-btn" style={{ alignSelf: 'flex-start', fontSize: '0.8rem' }} onClick={() => { setTotpSetup(null); setTotpCode(''); setTotpError(null); }}>
                  Cancel setup
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} disabled={totpBusy} onClick={() => void startTotpSetup()}>
                <ShieldCheck size={15} /> {totpBusy ? 'Preparing…' : 'Set up authenticator app'}
              </button>
            )}
            {recoveryCodes && recoveryCodes.length > 0 ? (
              <div className="panel-warn stack-sm">
                <strong className="small">Save these recovery codes — they won’t be shown again</strong>
                <p className="help">Each code works once if you lose your authenticator app. Keep them somewhere safe and offline.</p>
                <div className="chips">
                  {recoveryCodes.map((c) => (
                    <span key={c} className="code-chip">
                      {c}
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => {
                    void navigator.clipboard?.writeText(recoveryCodes.join('\n')).then(
                      () => toast('Recovery codes copied', 'success'),
                      () => toast('Select and copy the codes manually.', 'info'),
                    );
                  }}
                >
                  Copy codes
                </button>
              </div>
            ) : null}
            {!security?.totp_enabled && !totpSetup && totpError ? <p className="auth-error">{totpError}</p> : null}
          </div>

            </>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            <Smartphone size={18} /> This device
          </h2>
          <p className="help" style={{ marginBottom: 10 }}>
            Your account can be signed in on several devices. If a device is lost or shared by mistake, an admin can revoke its session under Admin → Members → Devices & keys. Signing out here ends this device’s session on the server and clears Oppidum’s local data from this browser.
          </p>
          <p className="help" style={{ marginBottom: 10 }}>
            New here or want to look something up? <a href="/manual.html" target="_blank" rel="noreferrer">Open the household manual</a> — a plain-language guide to every tab and setting.
          </p>
          {confirmSignOut ? (
            <div className="row-center">
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={async () => {
                  try {
                    await deviceApi('/api/auth/logout', { method: 'POST', body: {} });
                  } catch {
                    /* offline: still clear locally; token expires/revokes on next contact */
                  }
                  stopSync(true);
                }}
              >
                <LogOut size={15} /> Really sign out this device?
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmSignOut(false)}>
                Keep it
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmSignOut(true)}>
              <LogOut size={15} /> Sign out this device
            </button>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            <BookOpen size={18} /> About Oppidum
          </h2>
          <p className="help" style={{ marginBottom: 10 }}>
            Oppidum is free and open-source software licensed under <strong>AGPL-3.0-only</strong>. Source code, releases and the issue tracker are on GitHub. It is provided “as is” with no warranty — keep and test your own backups.
          </p>
          <div className="chips">
            <a className="btn btn-ghost btn-sm" href="https://github.com/nickwebcouk/oppidum" target="_blank" rel="noreferrer">
              <ExternalLink size={14} /> Source code
            </a>
            <a className="btn btn-ghost btn-sm" href="https://github.com/nickwebcouk/oppidum/discussions" target="_blank" rel="noreferrer">
              <MessagesSquare size={14} /> Questions &amp; help
            </a>
            <a className="btn btn-ghost btn-sm" href="https://github.com/nickwebcouk/oppidum/blob/main/SECURITY.md" target="_blank" rel="noreferrer">
              <ShieldCheck size={14} /> Security policy
            </a>
            <a className="btn btn-ghost btn-sm" href="/manual.html" target="_blank" rel="noreferrer">
              <BookOpen size={14} /> Household manual
            </a>
          </div>
        </section>
      </div>
    </>
  );
}
