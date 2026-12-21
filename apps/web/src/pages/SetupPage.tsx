import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import { useApp } from '../app/context';
import { BrandMark, SunArt } from '../components/Brand';
import { PasswordInput } from '../components/PasswordInput';
import { toast } from '../app/toast';

const COMMON_TZ = [
  'Europe/London',
  'Europe/Dublin',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Amsterdam',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
  'Pacific/Auckland',
  'Asia/Singapore',
  'UTC',
];

export function SetupPage() {
  const navigate = useNavigate();
  const { bootstrap, bootstrapLoading, refreshBootstrap } = useApp();
  const browserTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
    } catch {
      return 'Europe/London';
    }
  }, []);
  const tzOptions = useMemo(() => (COMMON_TZ.includes(browserTz) ? COMMON_TZ : [browserTz, ...COMMON_TZ]), [browserTz]);
  const [householdName, setHouseholdName] = useState('Our household');
  const [timezone, setTimezone] = useState(tzOptions[0] || 'Europe/London');
  const [weatherLocation, setWeatherLocation] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (bootstrapLoading) {
    return (
      <div className="centered-page">
        <div className="auth-card">
          <p className="muted">Loading…</p>
        </div>
      </div>
    );
  }

  if (bootstrap?.configured) {
    return (
      <div className="centered-page">
        <div className="auth-card">
          <div className="auth-head">
            <BrandMark size={46} />
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>Oppidum</strong>
          </div>
          <h1>Already set up</h1>
          <p className="lead">This household is ready to go. Sign in to the admin console, or create an invite so a family member can register their own login.</p>
          <div className="stack-sm">
            <Link to="/admin" className="btn btn-primary btn-block">
              Admin console <ArrowRight size={16} />
            </Link>
            <Link to="/today" className="btn btn-ghost btn-block">
              Go to Oppidum
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 10) {
      setError('Use a password of at least 10 characters for the admin account.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ householdName: householdName.trim(), timezone, adminName: adminName.trim(), adminEmail: adminEmail.trim(), password, weatherLocation: weatherLocation.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || (data?.issues || []).map((i: any) => `${i.path ? `${i.path}: ` : ''}${i.message}`).join(' '));
        return;
      }
      await refreshBootstrap();
      toast('Oppidum is set up — welcome home!', 'success');
      navigate('/admin');
    } catch {
      setError('Couldn’t reach Oppidum to finish setup. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="centered-page">
      <div className="auth-card wide" style={{ position: 'relative', overflow: 'hidden' }}>
        <SunArt />
        <div className="auth-head" style={{ position: 'relative', zIndex: 1 }}>
          <BrandMark size={46} />
          <div>
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>Oppidum</strong>
            <div className="muted small" style={{ fontWeight: 700 }}>
              First-time setup
            </div>
          </div>
        </div>
        <h1 style={{ position: 'relative', zIndex: 1 }}>Set up your household</h1>
        <p className="lead" style={{ position: 'relative', zIndex: 1 }}>
          One admin account, one household. After this you can add child profiles, send invite codes so adults can register their own login, and everyone signs in with their email and password on every device.
        </p>
        <form className="stack" onSubmit={submit} noValidate style={{ position: 'relative', zIndex: 1 }}>
          <div className="field">
            <label htmlFor="setup-household">Household name</label>
            <input id="setup-household" className="input" value={householdName} onChange={(e) => setHouseholdName(e.target.value)} placeholder="e.g. The Smiths" maxLength={80} required />
          </div>
          <div className="field">
            <label htmlFor="setup-tz">Time zone</label>
            <select id="setup-tz" className="input" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {tzOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
            <p className="help">Calendars, reminders and all-day events use this time zone.</p>
          </div>
          <div className="field">
            <label htmlFor="setup-weather-location">Weather location <span className="badge">Optional</span></label>
            <input
              id="setup-weather-location"
              className="input"
              value={weatherLocation}
              onChange={(e) => setWeatherLocation(e.target.value)}
              placeholder="e.g. Bristol"
              maxLength={120}
              autoComplete="address-level2"
            />
            <p className="help">Household default for the weather line and automatic day/night display colours (sunrise/sunset). Members can override it in Settings; you can change it later in Admin → Household.</p>
          </div>
          <hr className="divider" />
          <div className="row">
            <div className="field">
              <label htmlFor="setup-name">Your name</label>
              <input id="setup-name" className="input" value={adminName} onChange={(e) => setAdminName(e.target.value)} placeholder="e.g. Alex" maxLength={80} autoComplete="name" required />
            </div>
            <div className="field">
              <label htmlFor="setup-email">Admin email</label>
              <input id="setup-email" className="input" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="setup-password">Admin password</label>
            <PasswordInput id="setup-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 10 characters" autoComplete="new-password" minLength={10} required />
            <p className="help">Your admin login. Family members register with an invite code and choose their own password instead. You can reset this password later in the admin console or from the command line if you forget it.</p>
          </div>
          {error ? <p className="auth-error">{error}</p> : null}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || !householdName.trim() || !adminName.trim() || !adminEmail.trim() || password.length < 10}>
            {busy ? 'Setting up…' : 'Create household'} <Check size={16} />
          </button>
        </form>
      </div>
    </div>
  );
}
