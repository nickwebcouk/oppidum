import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useApp } from './app/context';
import { useSyncState } from './app/sync';
import { Shell } from './components/Shell';
import { ToastHost } from './components/ToastHost';
import { BrandMark } from './components/Brand';
import { SetupPage } from './pages/SetupPage';
import { LoginPage, RegisterPage } from './pages/EnrollPage';
import { AdminPage } from './pages/AdminPage';
import { SharePage } from './pages/SharePage';
import { TodayPage } from './pages/TodayPage';
import { TasksPage } from './pages/TasksPage';
import { CalendarPage } from './pages/CalendarPage';
import { ListsPage } from './pages/ListsPage';
import { SettingsPage } from './pages/SettingsPage';

function Splash({ text }: { text: string }) {
  return (
    <div className="centered-page">
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center' }}>
        <BrandMark size={58} />
        <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.5rem' }}>Oppidum</strong>
        <span className="muted small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
          <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> {text}
        </span>
      </div>
    </div>
  );
}

function RequireDevice() {
  const { bootstrap, bootstrapLoading, me } = useApp();
  const sync = useSyncState();
  if (bootstrapLoading) return <Splash text="Opening Oppidum…" />;
  if (!bootstrap?.configured) return <Navigate to="/setup" replace />;
  if (!sync.token) return <LoginPage />;
  if (!me) return <Splash text="Waking up your household…" />;
  return <Outlet />;
}

function NotFoundPage() {
  return (
    <div className="centered-page">
      <div className="auth-card" style={{ textAlign: 'center' }}>
        <BrandMark size={46} />
        <h1 style={{ marginTop: 10 }}>Page not found</h1>
        <p className="lead">That page doesn’t exist — it may have moved or the link is out of date.</p>
        <Link to="/today" className="btn btn-primary btn-block">
          Go to Today
        </Link>
      </div>
    </div>
  );
}

function JoinRedirect() {
  const location = useLocation();
  return <Navigate to={`/register${location.search}`} replace />;
}

function LoginRoute() {
  const { bootstrapLoading, bootstrap, me } = useApp();
  const sync = useSyncState();
  if (bootstrapLoading) return <Splash text="Opening Oppidum…" />;
  if (!bootstrap?.configured) return <Navigate to="/setup" replace />;
  if (sync.token && me) return <Navigate to="/today" replace />;
  return <LoginPage />;
}

function RegisterRoute() {
  const { bootstrapLoading, bootstrap, me } = useApp();
  const sync = useSyncState();
  const location = useLocation();
  if (bootstrapLoading) return <Splash text="Opening Oppidum…" />;
  if (!bootstrap?.configured) return <Navigate to="/setup" replace />;
  if (sync.token && me) return <Navigate to="/today" replace />;
  return <RegisterPage key={location.search} />;
}

export function App() {
  return (
    <>
      <Routes>
        <Route path="/setup" element={<SetupPage />} />
        <Route path="/login" element={<LoginRoute />} />
        <Route path="/register" element={<RegisterRoute />} />
        <Route path="/join" element={<JoinRedirect />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/share/:token" element={<SharePage />} />
        <Route element={<RequireDevice />}>
          <Route element={<Shell />}>
            <Route path="/" element={<Navigate to="/today" replace />} />
            <Route path="/today" element={<TodayPage />} />
            <Route path="/tasks" element={<TasksPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/lists" element={<ListsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      <ToastHost />
    </>
  );
}
