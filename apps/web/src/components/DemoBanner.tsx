import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { useApp } from '../app/context';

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
          {admin ? <strong>The admin console is read-only in the demo. </strong> : null}
          This is a shared playground, not a real household. Everything you create resets automatically, and the following are disabled:
        </p>
        <ul>
          <li>Photo and file uploads</li>
          <li>External event sharing, guest RSVP links and calendar feeds / iCal subscriptions</li>
          <li>CalDAV, Google/Microsoft, Immich and display pairing</li>
          <li>Push notifications, API keys, backups, password and security changes</li>
          <li>Invites, member changes and other admin edits</li>
        </ul>
        <p>Try tasks, events, lists, comments, themes and the read-only admin console freely.</p>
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
