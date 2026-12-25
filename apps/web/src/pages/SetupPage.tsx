import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check } from 'lucide-react';
import { BrandMark, SunArt } from '../components/Brand';
import { PasswordInput } from '../components/PasswordInput';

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
  const [params] = useSearchParams();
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
  const [error, setError] = useState<string | null>(() => params.get('error'));

  const validate = (e: React.FormEvent<HTMLFormElement>) => {
    if (password.length < 10) {
      e.preventDefault();
      setError('Use a password of at least 10 characters for the admin account.');
      return;
    }
    setError(null);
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
        <form className="stack" action="/setup" method="post" onSubmit={validate} style={{ position: 'relative', zIndex: 1 }}>
          <div className="field">
            <label htmlFor="setup-household">Household name</label>
            <input id="setup-household" name="householdName" className="input" value={householdName} onChange={(e) => setHouseholdName(e.target.value)} placeholder="e.g. The Smiths" maxLength={80} required />
          </div>
          <div className="field">
            <label htmlFor="setup-tz">Time zone</label>
            <select id="setup-tz" name="timezone" className="input" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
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
              name="weatherLocation"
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
              <input id="setup-name" name="adminName" className="input" value={adminName} onChange={(e) => setAdminName(e.target.value)} placeholder="e.g. Alex" maxLength={80} autoComplete="name" required />
            </div>
            <div className="field">
              <label htmlFor="setup-email">Admin email</label>
              <input id="setup-email" name="adminEmail" className="input" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="setup-password">Admin password</label>
            <PasswordInput id="setup-password" name="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 10 characters" autoComplete="new-password" minLength={10} required />
            <p className="help">Your admin login. Family members register with an invite code and choose their own password instead. You can reset this password later in the admin console or from the command line if you forget it.</p>
          </div>
          {error ? <p className="auth-error">{error}</p> : null}
          <button type="submit" className="btn btn-primary btn-block" disabled={!householdName.trim() || !adminName.trim() || !adminEmail.trim() || password.length < 10}>
            Create household <Check size={16} />
          </button>
        </form>
      </div>
    </div>
  );
}
