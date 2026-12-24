import { useState, type ReactNode } from 'react';
import { Info, Users } from 'lucide-react';
import { useApp } from '../app/context';
import { resetLocalData, setDeviceToken } from '../app/sync';
import { toast } from '../app/toast';

export function DemoBanner({ admin = false }: { admin?: boolean }) {
  const { bootstrap } = useApp();
  const demo = bootstrap?.demo;
  if (!demo?.enabled) return null;
  const minutes = demo.reset_minutes;
  return (
    <details className="demo-banner" role="note">
      <summary>
        <span className="demo-badge">Demo</span>
        <span className="demo-summary-text">
          Sample data — resets every {minutes} minute{minutes === 1 ? '' : 's'}. <span className="demo-more">See what’s disabled</span>
        </span>
      </summary>
      <div className="demo-banner-body">
        <p>
          {admin ? <strong>The admin console is read-only in the demo, except the demo Big Screen board editor under Displays. </strong> : null}
          This is a shared playground, not a real household. Everything you create resets automatically, and the following are disabled:
        </p>
        <ul>
          <li>Photo and file uploads</li>
          <li>External event sharing, guest RSVP links and calendar feeds / iCal subscriptions</li>
          <li>CalDAV, Google/Microsoft, real Immich connections, display pairing and RSS feed widgets</li>
          <li>Push notifications, API keys, backups, password and security changes</li>
          <li>Invites, member changes and other admin edits</li>
        </ul>
        <p>
          Try tasks, events, lists, comments, themes and the read-only admin console freely — and open the{' '}
          <a href="/display" target="_blank" rel="noreferrer">
            pre-paired demo Big Screen
          </a>{' '}
          (no pairing needed). Under <strong>Admin → Displays → Edit board</strong> you can rearrange the boards, change text sizes,
          themes and rotation, and try the bundled pretend Immich album.
        </p>
      </div>
    </details>
  );
}

export function DemoDisabledNote({ children }: { children: ReactNode }) {
  const { bootstrap } = useApp();
  if (!bootstrap?.demo?.enabled) return null;
  return (
    <p className="demo-disabled-note" role="note">
      <Info size={14} aria-hidden="true" /> {children}
    </p>
  );
}

export function DemoSwitchUser() {
  const { bootstrap, member } = useApp();
  const demo = bootstrap?.demo;
  const [busy, setBusy] = useState(false);
  if (!demo?.enabled || !member) return null;
  const other = demo.users.find((u) => u.role !== member.role);
  if (!other) return null;
  const label = other.role === 'admin' ? 'Admin' : 'Regular user';

  const switchUser = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch('/api/demo/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: other.role, deviceName: 'Demo switch', platform: 'demo' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        toast(data.error || 'Could not switch demo user.', 'error');
        setBusy(false);
        return;
      }
      try {
        localStorage.removeItem('oppidum_me_cache');
      } catch {
        /* ignore */
      }
      setDeviceToken(data.token);
      const reset = await resetLocalData();
      if (!reset) {
        toast('Close any other Oppidum tabs, then try switching again.', 'error');
        setBusy(false);
      }
    } catch {
      toast('Could not switch demo user.', 'error');
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm demo-switch-btn"
      onClick={() => void switchUser()}
      disabled={busy}
      title={`Switch demo user to ${other.name} (${label})`}
    >
      <Users size={15} aria-hidden="true" />
      <span className="demo-switch-label">{busy ? 'Switching…' : `Switch to ${other.name}`}</span>
    </button>
  );
}
