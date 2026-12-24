import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Fingerprint, KeyRound, LogIn, ShieldCheck, UserPlus } from 'lucide-react';
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { useApp } from '../app/context';
import { setDeviceToken } from '../app/sync';
import { BrandMark } from '../components/Brand';
import { DemoBanner } from '../components/DemoBanner';
import { PasswordInput } from '../components/PasswordInput';
import { toast } from '../app/toast';

function formatCodeInput(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

function defaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'My device';
  const ua = navigator.userAgent || '';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'PC';
  if (/Linux/i.test(ua)) return 'Linux device';
  return 'My device';
}

function platformLabel(): string | null {
  if (typeof navigator === 'undefined') return null;
  return navigator.platform || null;
}

function apiMessage(data: any, fallback: string): string {
  if (!data) return fallback;
  if (data.error) return data.error;
  if (Array.isArray(data.issues) && data.issues.length) return data.issues.map((i: any) => i.message).join(' ');
  return fallback;
}

// ---------------------------------------------------------------------------
// Sign in (used as the app gate and at /login)
// ---------------------------------------------------------------------------

export function LoginPage({ inviteCode }: { inviteCode?: string }) {
  const navigate = useNavigate();
  const { bootstrap, householdName } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState(defaultDeviceName);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const demo = bootstrap?.demo?.enabled ? bootstrap.demo : null;
  const [demoRole, setDemoRole] = useState<'admin' | 'member'>(() => bootstrap?.demo?.users?.[0]?.role || 'admin');
  const [demoBusy, setDemoBusy] = useState(false);
  useEffect(() => {
    if (!demo?.users?.length) return;
    if (!demo.users.some((u) => u.role === demoRole)) setDemoRole(demo.users[0]!.role);
  }, [demo, demoRole]);
  const passkeysSupported = useMemo(() => {
    try {
      return typeof window !== 'undefined' && browserSupportsWebAuthn();
    } catch {
      return false;
    }
  }, []);
  const household = bootstrap?.configured ? bootstrap.household.name : householdName;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password, deviceName: deviceName.trim() || defaultDeviceName(), platform: platformLabel() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiMessage(data, 'Email or password is incorrect.'));
        return;
      }
      if (data.mfa_required && data.mfaToken) {
        setMfaToken(data.mfaToken);
        setMfaCode('');
        setPassword('');
        return;
      }
      setDeviceToken(data.token);
      toast(`Welcome back, ${data.member?.name || 'friend'}!`, 'success');
      navigate('/today');
    } catch {
      setError('Couldn’t reach Oppidum. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const submitDemo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (demoBusy) return;
    setDemoBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/demo/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: demoRole, deviceName: defaultDeviceName(), platform: platformLabel() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiMessage(data, 'Could not start the demo. Refresh and try again.'));
        return;
      }
      setDeviceToken(data.token);
      toast(`Welcome to the demo, ${data.member?.name || 'friend'}!`, 'success');
      navigate('/today');
    } catch {
      setError('Couldn’t reach Oppidum. Check your connection and try again.');
    } finally {
      setDemoBusy(false);
    }
  };

  const submitMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaToken || !mfaCode.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login/totp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mfaToken, code: mfaCode.trim(), deviceName: deviceName.trim() || defaultDeviceName(), platform: platformLabel() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiMessage(data, 'That code didn’t work. Try again.'));
        return;
      }
      setDeviceToken(data.token);
      toast(`Welcome back, ${data.member?.name || 'friend'}!`, 'success');
      navigate('/today');
    } catch {
      setError('Couldn’t reach Oppidum. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const signInWithPasskey = async () => {
    if (passkeyBusy) return;
    setPasskeyBusy(true);
    setError(null);
    try {
      const optRes = await fetch('/api/auth/passkey/options', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const optData = await optRes.json().catch(() => ({}));
      if (!optRes.ok) {
        setError(apiMessage(optData, 'Could not start passkey sign-in.'));
        return;
      }
      let assertion: any;
      try {
        assertion = await startAuthentication({ optionsJSON: optData.options });
      } catch (err: any) {
        setError(err?.name === 'NotAllowedError' ? 'Passkey sign-in was cancelled.' : 'Could not use a passkey on this device.');
        return;
      }
      const res = await fetch('/api/auth/passkey/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowId: optData.flowId, response: assertion, deviceName: deviceName.trim() || defaultDeviceName(), platform: platformLabel() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiMessage(data, 'That passkey didn’t work. Try again or use your password.'));
        return;
      }
      setDeviceToken(data.token);
      toast(`Welcome back, ${data.member?.name || 'friend'}!`, 'success');
      navigate('/today');
    } catch {
      setError('Couldn’t reach Oppidum. Check your connection and try again.');
    } finally {
      setPasskeyBusy(false);
    }
  };

  return (
    <div className="centered-page">
      <div className="auth-card wide">
        <div className="auth-head">
          <BrandMark size={46} />
          <div>
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>Oppidum</strong>
            <div className="muted small" style={{ fontWeight: 700 }}>
              {household}
            </div>
          </div>
        </div>
        <h1>{demo ? `Try ${household}` : `Sign in to ${household}`}</h1>
        {demo ? (
          <>
            <p className="lead">Explore Oppidum with sample data — pick a demo user, no password needed.</p>
            <DemoBanner />
            {!demo.users.length ? (
              <p className="help">The demo household is starting up. Refresh in a moment.</p>
            ) : (
              <form className="stack" onSubmit={submitDemo} noValidate>
                <div className="field">
                  <label htmlFor="demo-user">Sign in as</label>
                  <select id="demo-user" className="input" value={demoRole} onChange={(e) => setDemoRole(e.target.value === 'admin' ? 'admin' : 'member')}>
                    {demo.users.map((u) => (
                      <option key={u.role} value={u.role}>
                        {u.emoji} {u.name} — {u.role === 'admin' ? 'Admin (read-only console)' : 'Regular user'}
                      </option>
                    ))}
                  </select>
                  <p className="help">There is no password in the demo. Choose Admin to look around the read-only admin console, or Regular user to try the everyday app.</p>
                </div>
                {error ? <p className="auth-error">{error}</p> : null}
                <button type="submit" className="btn btn-primary btn-block" disabled={demoBusy || !demo.users.length}>
                  <LogIn size={16} /> {demoBusy ? 'Entering…' : 'Enter demo'}
                </button>
              </form>
            )}
            <p className="help" style={{ textAlign: 'center', margin: 0 }}>
              Want to see Big Screen? <a href="/display" target="_blank" rel="noreferrer">Open the pre-paired demo display ↗</a> — no pairing needed.
            </p>
          </>
        ) : (
          <>
            <p className="lead">Every member has their own email and password. Install Oppidum on any device and sign in there too — no pairing codes.</p>

            {!bootstrap?.configured ? (
          <>
            <p className="help" style={{ marginBottom: 10 }}>
              Oppidum hasn’t been set up yet.
            </p>
            <Link to="/setup" className="btn btn-primary btn-block">
              Set up Oppidum <ArrowRight size={16} />
            </Link>
          </>
        ) : mfaToken ? (
          <form className="stack" onSubmit={submitMfa} noValidate>
            <div className="panel-soft">
              <strong className="small">Two-factor authentication is on</strong>
              <p className="help" style={{ marginTop: 4 }}>
                Enter the 6-digit code from your authenticator app — or one of your recovery codes.
              </p>
            </div>
            <div className="field">
              <label htmlFor="login-mfa">Authenticator or recovery code</label>
              <input
                id="login-mfa"
                className="input"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder="123456"
                inputMode="text"
                autoComplete="one-time-code"
                autoFocus
                maxLength={32}
              />
            </div>
            {error ? <p className="auth-error">{error}</p> : null}
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || !mfaCode.trim()}>
              <ShieldCheck size={16} /> {busy ? 'Checking code…' : 'Verify & sign in'}
            </button>
            <button
              type="button"
              className="link-btn"
              style={{ alignSelf: 'center' }}
              onClick={() => {
                setMfaToken(null);
                setMfaCode('');
                setError(null);
              }}
            >
              Use password instead
            </button>
          </form>
        ) : (
          <>
            <form className="stack" onSubmit={submit} noValidate>
              <div className="field">
                <label htmlFor="login-email">Email</label>
                <input id="login-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username webauthn" placeholder="you@example.com" required />
              </div>
              <div className="field">
                <label htmlFor="login-password">Password</label>
                <PasswordInput id="login-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="Your password" required />
              </div>
              <div className="field">
                <label htmlFor="login-device">Name this device</label>
                <input id="login-device" className="input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={80} placeholder="e.g. Alex’s iPhone" />
                <p className="help">Shown to admins so they can sign out a lost or old device.</p>
              </div>
              {error ? <p className="auth-error">{error}</p> : null}
              <button type="submit" className="btn btn-primary btn-block" disabled={busy || !email.trim() || !password}>
                <LogIn size={16} /> {busy ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
            {passkeysSupported ? (
              <>
                <div className="row-center" style={{ margin: '12px 0 10px' }} aria-hidden="true">
                  <hr className="divider" style={{ flex: 1, margin: 0 }} />
                  <span className="help">or</span>
                  <hr className="divider" style={{ flex: 1, margin: 0 }} />
                </div>
                <button type="button" className="btn btn-secondary btn-block" onClick={() => void signInWithPasskey()} disabled={passkeyBusy}>
                  <Fingerprint size={16} /> {passkeyBusy ? 'Waiting for passkey…' : 'Sign in with a passkey'}
                </button>
                <p className="help" style={{ textAlign: 'center', marginTop: 6 }}>
                  Use Face ID, Touch ID, Windows Hello or a security key — no password needed.
                </p>
              </>
            ) : null}
          </>
        )}
          </>
        )}

        {!demo ? (
          <>
            <div className="auth-links">
              <Link to={`/register${inviteCode ? `?code=${encodeURIComponent(inviteCode)}` : ''}`}>
                <u>Have an invite code? Create your account</u>
              </Link>
              <Link to="/admin">Admin console →</Link>
            </div>
            <p className="help" style={{ marginTop: 10, textAlign: 'center' }}>
              Forgot your password? Ask an admin to set a new one in Admin → Members.
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Register with an invite code (creates the member's own login)
// ---------------------------------------------------------------------------

interface InvitePreview {
  valid: boolean;
  reason: string | null;
  household: { name: string };
  label?: string | null;
}

export function RegisterPage() {
  const navigate = useNavigate();
  const { bootstrap } = useApp();
  const [params] = useSearchParams();
  const [code, setCode] = useState(() => formatCodeInput(params.get('code') || ''));
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState(defaultDeviceName);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const platform = useMemo(platformLabel, []);

  useEffect(() => {
    if (normalized.length < 8) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/join/preview?code=${encodeURIComponent(normalized)}`);
        const data = (await res.json()) as InvitePreview;
        if (!cancelled) setPreview(data);
      } catch {
        if (!cancelled) setPreview(null);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [normalized]);

  const canSubmit =
    normalized.length === 8 &&
    !!preview?.valid &&
    name.trim().length > 0 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) &&
    password.length >= 10 &&
    deviceName.trim().length > 0 &&
    !busy;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: normalized,
          name: name.trim(),
          email: email.trim(),
          password,
          deviceName: deviceName.trim(),
          platform,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiMessage(data, 'That invite didn’t work. Check the code and try again.'));
        return;
      }
      setDeviceToken(data.token);
      toast(`Welcome to ${preview?.household.name || 'the household'}, ${data.member?.name || name.trim()}!`, 'success');
      navigate('/today');
    } catch {
      setError('Couldn’t reach Oppidum. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const household = preview?.valid ? preview.household.name : bootstrap?.household.name || 'the household';

  return (
    <div className="centered-page">
      <div className="auth-card wide">
        <div className="auth-head">
          <BrandMark size={46} />
          <div>
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>Oppidum</strong>
            <div className="muted small" style={{ fontWeight: 700 }}>
              {household}
            </div>
          </div>
        </div>
        <h1>Create your account</h1>
        <p className="lead">You need an invite code from a household admin — there’s no open registration. Once you create your login, use it on every device where you install Oppidum.</p>
        <p className="help" style={{ marginTop: -4 }}>Tip: install Oppidum as an app — on iPhone/iPad use Safari’s Share → Add to Home Screen; on Android use Chrome’s Install app / Add to Home screen; then sign in there too.</p>

        {!bootstrap?.configured ? (
          <Link to="/setup" className="btn btn-primary btn-block">
            Set up Oppidum first <ArrowRight size={16} />
          </Link>
        ) : (
          <form className="stack" onSubmit={submit} noValidate>
            <div className="field">
              <label htmlFor="reg-code">
                <KeyRound size={13} style={{ verticalAlign: '-2px' }} /> Invite code
              </label>
              <input
                id="reg-code"
                className="input"
                value={code}
                onChange={(e) => setCode(formatCodeInput(e.target.value))}
                placeholder="ABCD-EFGH"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.15rem', letterSpacing: '0.08em' }}
                required
              />
              {normalized.length === 8 && previewLoading ? <p className="help">Checking code…</p> : null}
              {preview && !preview.valid ? <p className="auth-error">{preview.reason || 'That invite code isn’t valid.'}</p> : null}
              {preview?.valid ? (
                <p className="help" style={{ color: 'var(--basil)', fontWeight: 800 }}>
                  Code accepted — you’re joining {preview.household.name}.{preview.label ? ` (${preview.label})` : ''}
                </p>
              ) : null}
            </div>

            <div className="row">
              <div className="field">
                <label htmlFor="reg-name">Your name</label>
                <input id="reg-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Jordan" maxLength={80} autoComplete="name" required />
              </div>
              <div className="field">
                <label htmlFor="reg-email">Email you’ll sign in with</label>
                <input id="reg-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
              </div>
            </div>
            <div className="field">
              <label htmlFor="reg-password">Choose a password</label>
              <PasswordInput id="reg-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 10 characters" autoComplete="new-password" minLength={10} required />
              <p className="help">Your login for Oppidum. An admin can reset it for you if you forget it.</p>
            </div>
            <div className="field">
              <label htmlFor="reg-device">Name this device</label>
              <input id="reg-device" className="input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={80} />
            </div>

            {error ? <p className="auth-error">{error}</p> : null}

            <button type="submit" className="btn btn-primary btn-block" disabled={!canSubmit}>
              <UserPlus size={16} /> {busy ? 'Creating your account…' : 'Create account & sign in'}
            </button>
          </form>
        )}

        <div className="auth-links">
          <Link to="/login">
            <u>Already have an account? Sign in</u>
          </Link>
          <span className="muted">
            <ShieldCheck size={12} style={{ verticalAlign: '-2px' }} /> Invite-only
          </span>
        </div>
      </div>
    </div>
  );
}
