import { NavLink, Outlet } from 'react-router-dom';
import { CalendarDays, CloudOff, ListChecks, RefreshCw, Settings, SquareCheck, SunMedium } from 'lucide-react';
import { useApp } from '../app/context';
import { useSyncState } from '../app/sync';
import { BrandMark } from './Brand';
import { DemoBanner, DemoSwitchUser } from './DemoBanner';
import { OmniBox } from './OmniBox';
import { Inbox } from './Inbox';
import { MemberAvatar } from './Avatar';

const NAV = [
  { to: '/today', label: 'Today', icon: SunMedium },
  { to: '/tasks', label: 'Tasks', icon: SquareCheck },
  { to: '/calendar', label: 'Calendar', icon: CalendarDays },
  { to: '/lists', label: 'Lists', icon: ListChecks },
];

function SyncBadge() {
  const sync = useSyncState();
  if (!sync.online) {
    return (
      <span className="badge" title="You're offline. Everything still works and will sync when you reconnect.">
        <CloudOff size={12} /> Offline
      </span>
    );
  }
  if (sync.pending > 0 && !sync.syncing) {
    return (
      <span className="badge lemon" title="Changes saved on this device are waiting to sync.">
        {sync.pending} waiting
      </span>
    );
  }
  if (sync.syncing) {
    return (
      <span className="badge teal" title="Syncing with Oppidum.">
        <RefreshCw size={12} style={{ animation: 'spin 1.2s linear infinite' }} /> Syncing
      </span>
    );
  }
  return null;
}

export function Shell() {
  const { member, householdName } = useApp();
  return (
    <div className="app-shell">
      <aside className="rail" aria-label="Main navigation">
        <div className="brand">
          <BrandMark size={38} />
          <span>Oppidum</span>
        </div>
        <nav className="rail-nav">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => (isActive ? 'active' : '')}>
              <Icon size={19} aria-hidden="true" /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="rail-footer">
          <NavLink to="/settings" className={({ isActive }) => `rail-member ${isActive ? 'active' : ''}`} style={{ textDecoration: 'none' }}>
            <MemberAvatar member={member} />
            <span style={{ minWidth: 0 }}>
              <strong style={{ fontSize: '0.87rem', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' }}>{member?.name}</strong>
              <small>{householdName}</small>
            </span>
            <Settings size={16} style={{ marginLeft: 'auto', color: 'var(--ink-soft)', flex: 'none' }} aria-hidden="true" />
          </NavLink>
          <NavLink to="/admin" className="rail-edit-link">
            Admin console →
          </NavLink>
        </div>
      </aside>
      <div className="main-area">
        <header className="topbar">
          <NavLink to="/today" className="brand" aria-label="Oppidum — Today">
            <BrandMark size={32} />
            <span>Oppidum</span>
          </NavLink>
          <OmniBox />
          <div className="topbar-right">
            <DemoSwitchUser />
            <SyncBadge />
            <Inbox />
            <NavLink to="/settings" className="icon-btn" aria-label="Settings" style={{ overflow: 'hidden', padding: 0 }}>
              <MemberAvatar member={member} />
            </NavLink>
          </div>
          {/* Mobile: inbox panel portals here as an in-flow accordion below the header. Desktop: popup anchored to the topbar. */}
          <div className="inbox-slot" id="inbox-slot" />
        </header>
        <main className="content">
          <DemoBanner />
          <Outlet />
        </main>
      </div>
      <nav className="bottom-nav" aria-label="Main navigation">
        {NAV.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon size={21} aria-hidden="true" />
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
