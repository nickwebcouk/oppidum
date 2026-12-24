import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  Cloud,
  Copy,
  ExternalLink,
  FolderOpen,
  Link2,
  Monitor,
  Pencil,
  QrCode,
  RefreshCw,
  Shield,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { MEMBER_COLORS, STATUS_CATEGORIES, SWATCHES, type MemberRecord } from '@oppidum/shared';
import { useApp } from '../app/context';
import { BrandMark } from '../components/Brand';
import { DemoBanner, DemoDisabledNote, DemoSwitchUser } from '../components/DemoBanner';
import { MemberAvatar } from '../components/Avatar';
import { Sheet } from '../components/Sheet';
import { toast } from '../app/toast';
import { addDaysStr, dateLabel, fmtDateTime, formatEventWhen, todayStr } from '../app/time';
import { adminApi, apiError, copyText } from '../app/adminClient';
import { ColorPicker, EmojiInput, EmojiSuggestions } from '../components/Pickers';
import { PasswordInput } from '../components/PasswordInput';
import { BoardEditor } from '../components/BoardEditor';

const TABS = [
  ['overview', 'Overview'],
  ['import', 'Import queue'],
  ['members', 'Members'],
  ['displays', 'Displays'],
  ['calendars', 'Calendars'],
  ['statuses', 'Statuses & labels'],
  ['categories', 'Categories'],
  ['sharing', 'Sharing'],
  ['api', 'API & docs'],
  ['household', 'Household & backups'],
] as const;
const TAB_ALIASES: Record<string, Tab> = {
  invites: 'members',
  devices: 'members',
  apikeys: 'members',
  feeds: 'calendars',
};
type Tab = (typeof TABS)[number][0];

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

function AdminLogin({ onLogin }: { onLogin: (member: MemberRecord) => void }) {
  const { bootstrap } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const configured = bootstrap?.configured !== false;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await adminApi('/api/admin/login', { method: 'POST', body: { email: email.trim(), password } });
    setBusy(false);
    if (!res.ok) {
      setError(apiError(res.data, 'Email or password is incorrect.'));
      return;
    }
    if (res.data?.mfa_required && res.data?.mfaToken) {
      setMfaToken(res.data.mfaToken);
      setMfaCode('');
      setPassword('');
      return;
    }
    onLogin(res.data.member);
  };

  const submitMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaToken || !mfaCode.trim()) return;
    setBusy(true);
    setError(null);
    const res = await adminApi('/api/admin/login/totp', { method: 'POST', body: { mfaToken, code: mfaCode.trim() } });
    setBusy(false);
    if (!res.ok) {
      setError(apiError(res.data, 'That code didn’t work. Try again.'));
      return;
    }
    onLogin(res.data.member);
  };

  const isDemo = !!bootstrap?.demo?.enabled;

  if (isDemo) {
    return (
      <div className="centered-page">
        <div className="auth-card">
          <div className="auth-head">
            <BrandMark size={46} />
            <div>
              <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>Oppidum</strong>
              <div className="muted small" style={{ fontWeight: 700 }}>
                Admin console · Demo
              </div>
            </div>
          </div>
          <h1>Demo admin console</h1>
          <DemoDisabledNote>
            The admin console is read-only in the demo, except editing the demo Big Screen layout under Displays. Choose the Admin user on the demo sign-in screen to look around.
          </DemoDisabledNote>
          <Link className="btn btn-primary btn-block" to="/login" style={{ marginTop: 12 }}>
            Go to demo sign in
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="centered-page">
      <div className="auth-card">
        <div className="auth-head">
          <BrandMark size={46} />
          <div>
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>Oppidum</strong>
            <div className="muted small" style={{ fontWeight: 700 }}>
              Admin console
            </div>
          </div>
        </div>
        <h1>Admin sign in</h1>
        <p className="lead">For managing members, invites, devices, calendars and backups. New members register with an invite code and create their own login.</p>
        {!configured ? (
          <>
            <p className="help" style={{ marginBottom: 10 }}>
              Oppidum hasn’t been set up yet.
            </p>
            <Link className="btn btn-primary btn-block" to="/setup">
              Set up household
            </Link>
          </>
        ) : mfaToken ? (
          <form className="stack" onSubmit={submitMfa} noValidate>
            <div className="panel-soft">
              <strong className="small">Two-factor authentication is on</strong>
              <p className="help" style={{ marginTop: 4 }}>
                Enter the 6-digit code from your authenticator app, or a recovery code.
              </p>
            </div>
            <div className="field">
              <label htmlFor="admin-mfa">Authenticator or recovery code</label>
              <input
                id="admin-mfa"
                className="input"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                autoComplete="one-time-code"
                inputMode="text"
                placeholder="123456"
                maxLength={32}
                autoFocus
                required
              />
            </div>
            {error ? <p className="auth-error">{error}</p> : null}
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || !mfaCode.trim()}>
              {busy ? 'Checking code…' : 'Verify & sign in'}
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
          <form className="stack" onSubmit={submit}>
            <div className="field">
              <label htmlFor="admin-email">Email</label>
              <input id="admin-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
            </div>
            <div className="field">
              <label htmlFor="admin-password">Password</label>
              <PasswordInput id="admin-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </div>
            {error ? <p className="auth-error">{error}</p> : null}
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || !email.trim() || !password}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        )}
        <div className="auth-links">
          <Link to="/today">← Back to Oppidum</Link>
          <Link to="/register">Register with an invite</Link>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function OverviewTab({ onNavigate }: { onNavigate: (tab: Tab) => void }) {
  const { bootstrap } = useApp();
  const [data, setData] = useState<any>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const reload = useCallback(async () => {
    const res = await adminApi('/api/admin/overview');
    if (res.ok) setData(res.data);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const syncNow = async (id: string) => {
    setSyncingId(id);
    const res = await adminApi(`/api/admin/caldav/${id}/sync`, { method: 'POST' });
    setSyncingId(null);
    if (!res.ok) toast(apiError(res.data, 'Sync failed.'), 'error');
    else toast('Calendar refreshed', 'success');
    await reload();
  };

  if (!data) return <p className="muted">Loading overview…</p>;
  const c = data.counts || {};
  return (
    <div className="stack">
      {c.pending_events > 0 ? (
        <div className="panel-warn row-center" style={{ justifyContent: 'space-between' }}>
          <div>
            <strong>
              {c.pending_events} {c.pending_events === 1 ? 'event is' : 'events are'} hidden because they have no visibility block.
            </strong>
            <p className="help">Review them to bring them in, or hide them so you aren’t asked again.</p>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('import')}>
            Review import queue
          </button>
        </div>
      ) : null}

      <div className="stat-row">
        {[
          ['Members', c.members],
          ['Children', c.children],
          ['Devices', c.devices],
          ['Open tasks', c.tasks],
          ['Lists', c.lists],
          ['Calendars', c.calendars],
          ['Waiting import', c.pending_events],
          ['Hidden events', c.hidden_events],
        ].map(([label, value]) => (
          <div key={String(label)} className="stat-tile">
            <b>{Number(value || 0)}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>

      <div className="admin-grid two">
        <section className="panel">
          <div className="section-head">
            <h2 className="section-title">
              <CalendarDays size={18} /> Linked calendars
            </h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate('calendars')}>
              Manage
            </button>
          </div>
          {(data.caldav || []).length === 0 ? (
            <p className="help">No linked external calendars yet. Connect an external calendar in Calendars to sync the family calendar.</p>
          ) : (
            <div>
              {data.caldav.map((conn: any) => (
                <div key={conn.id} className="data-row">
                  <div className="data-row-main">
                    <strong>
                      {conn.calendar_name || conn.name}{' '}
                      {conn.last_error ? <span className="badge overdue">Sync error</span> : <span className="badge done">Connected</span>}
                    </strong>
                    <small>
                      {conn.url}
                      {conn.last_sync_at ? ` · last sync ${fmtDateTime(conn.last_sync_at, data.household?.timezone || 'UTC')}` : ' · not synced yet'}
                      {conn.last_error ? ` · ${conn.last_error}` : ''}
                    </small>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={syncingId === conn.id} onClick={() => void syncNow(conn.id)}>
                    <RefreshCw size={14} style={syncingId === conn.id ? { animation: 'spin 1s linear infinite' } : undefined} /> Sync now
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            Household
          </h2>
          <div className="stack-sm">
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Name</span>
              <strong className="small">{data.household?.name}</strong>
            </div>
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Time zone</span>
              <strong className="small">{data.household?.timezone}</strong>
            </div>
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Version</span>
              <span className="small" style={{ fontWeight: 700 }}>
                {data.version?.branch}@{String(data.version?.commit || '').slice(0, 7)}
              </span>
            </div>
            <hr className="divider" />
            <div className="chips">
              <button type="button" className="chip" onClick={() => onNavigate('members')}>
                Add members
              </button>
              <button type="button" className="chip" onClick={() => onNavigate('members')}>
                Create invite
              </button>
              <button type="button" className="chip" onClick={() => onNavigate('calendars')}>
                Connect calendar
              </button>
              <button type="button" className="chip" onClick={() => onNavigate('import')}>
                Import events
              </button>
            </div>
          </div>
        </section>
      </div>
      <p className="help">Oppidum {bootstrap?.configured ? 'is configured' : ''} · data stays on this server.</p>
    </div>
  );
}

function ImportTab() {
  const { bootstrap } = useApp();
  const tz = bootstrap?.household.timezone || 'UTC';
  const [queue, setQueue] = useState<any>(null);
  const [members, setMembers] = useState<any[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [expandedDesc, setExpandedDesc] = useState<string | null>(null);
  const [ownerId, setOwnerId] = useState('');
  const [visibility, setVisibility] = useState<'all' | 'selected'>('all');
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [tagsText, setTagsText] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmHideAll, setConfirmHideAll] = useState(false);
  const [busyAll, setBusyAll] = useState(false);

  const reload = useCallback(async () => {
    const [q, m] = await Promise.all([adminApi('/api/admin/import-queue'), adminApi('/api/admin/members')]);
    if (q.ok) setQueue(q.data);
    if (m.ok) setMembers((m.data.members || []).filter((x: any) => x.active && !x.deleted_at));
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const openRow = (id: string) => {
    if (expanded === id) {
      setExpanded(null);
      return;
    }
    setExpanded(id);
    setOwnerId('');
    setVisibility('all');
    setVisibleIds([]);
    setTagsText('');
  };

  const bringIn = async (id: string) => {
    setBusyId(id);
    const res = await adminApi(`/api/admin/import-queue/${id}/import`, {
      method: 'POST',
      body: {
        owner_id: ownerId || null,
        visibility,
        visible_member_ids: visibility === 'selected' ? visibleIds : [],
        tags: tagsText.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
      },
    });
    setBusyId(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not bring that event in.'), 'error');
      return;
    }
    toast('Event brought in — the visibility block was written to the calendar', 'success');
    setExpanded(null);
    await reload();
  };

  const hideOne = async (id: string) => {
    setBusyId(id);
    const res = await adminApi(`/api/admin/import-queue/${id}/hide`, { method: 'POST' });
    setBusyId(null);
    if (!res.ok) toast(apiError(res.data, 'Could not hide that event.'), 'error');
    else toast('Hidden — it won’t be suggested again');
    await reload();
  };

  const hideAll = async () => {
    if (!confirmHideAll) {
      setConfirmHideAll(true);
      return;
    }
    setBusyAll(true);
    const res = await adminApi('/api/admin/import-queue/hide-all', { method: 'POST', body: {} });
    setBusyAll(false);
    setConfirmHideAll(false);
    if (!res.ok) toast(apiError(res.data, 'Could not hide the remaining events.'), 'error');
    else toast(`Hidden ${res.data.hidden || 0} events — they won’t be suggested again`, 'success');
    await reload();
  };

  if (!queue) return <p className="muted">Loading import queue…</p>;
  const pending: any[] = queue.pending || [];
  const adults = members.filter((m) => m.kind === 'adult');

  return (
    <div className="stack">
      <section className="panel">
        <h2 className="section-title" style={{ marginBottom: 8 }}>
          Events without a visibility block
        </h2>
        <p className="help">
          Oppidum only shows events that carry an <code>owner:</code> or <code>visible:</code> line in the description of an event — in a <code>---</code> block at the end of its notes in Radicale / Apple Calendar / any linked calendar. Everything else stays out of the app. Bring an event in here and Oppidum writes the block back to the calendar; or add the block yourself in your calendar app and it will appear on the next scan. Hidden events are remembered on this server and never suggested again. If a hidden event later gains a block, it appears as normal.
        </p>
      </section>

      {pending.length === 0 ? (
        <div className="empty">
          <strong>Nothing waiting to be imported</strong>
          <span>
            {queue.hidden_count ? `${queue.hidden_count} events have been hidden and won’t be suggested again.` : 'Every event in your linked calendars is either visible or hidden.'}
          </span>
        </div>
      ) : (
        <>
          <div className="row-center" style={{ justifyContent: 'space-between' }}>
            <strong className="small">
              {pending.length} {pending.length === 1 ? 'event' : 'events'} waiting · {queue.hidden_count || 0} hidden so far
            </strong>
            <button type="button" className={`btn btn-sm ${confirmHideAll ? 'btn-danger' : 'btn-ghost'}`} disabled={busyAll} onClick={() => void hideAll()}>
              {confirmHideAll ? `Hide all ${pending.length} remaining? Click again` : `Hide remaining (${pending.length})`}
            </button>
          </div>
          <div className="stack-sm">
            {pending.map((ev: any) => {
              const isOpen = expanded === ev.id;
              const hasDescription = typeof ev.description === 'string' && ev.description.trim().length > 0;
              const descOpen = expandedDesc === ev.id;
              return (
                <div key={ev.id} className="queue-row">
                  <div className="row-center" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h4 style={{ margin: 0 }}>{ev.title || '(untitled event)'}</h4>
                      <p className="help">
                        {ev.all_day
                          ? dateLabel(String(ev.start_at).slice(0, 10), { weekday: true, day: 'numeric', month: 'short', year: true })
                          : formatEventWhen({ start_at: ev.start_at, end_at: ev.end_at, all_day: false }, tz)}
                        {' · '}
                        <span className="badge">
                          <span className="chip-dot" style={{ background: ev.calendar_color }} /> {ev.calendar_name}
                        </span>
                      </p>
                      {hasDescription ? (
                        <div className="import-desc-block">
                          <button
                            type="button"
                            className="import-desc-toggle"
                            aria-expanded={descOpen}
                            aria-controls={`import-desc-${ev.id}`}
                            onClick={() => setExpandedDesc((cur) => (cur === ev.id ? null : ev.id))}
                          >
                            <ChevronDown size={14} style={{ transform: descOpen ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
                            {descOpen ? 'Hide description' : 'Show description'}
                          </button>
                          {descOpen ? (
                            <div id={`import-desc-${ev.id}`} className="import-desc">
                              {ev.description}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    <div className="chips">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => openRow(ev.id)} aria-expanded={isOpen}>
                        {isOpen ? 'Close' : 'Bring in…'}
                        <ChevronDown size={14} style={{ transform: isOpen ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === ev.id} onClick={() => void hideOne(ev.id)}>
                        Hide
                      </button>
                    </div>
                  </div>
                  {isOpen ? (
                    <div className="panel stack-sm" style={{ padding: 12 }}>
                      <div className="row">
                        <div className="field">
                          <label htmlFor={`owner-${ev.id}`}>Owner (optional)</label>
                          <select id={`owner-${ev.id}`} className="input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                            <option value="">No owner</option>
                            {members.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                                {m.kind === 'child' ? ' (child)' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="field">
                          <span className="label">Who can see it</span>
                          <div className="chips">
                            <button type="button" className={`chip ${visibility === 'all' ? 'active' : ''}`} onClick={() => setVisibility('all')}>
                              Everyone
                            </button>
                            <button type="button" className={`chip ${visibility === 'selected' ? 'active' : ''}`} onClick={() => setVisibility('selected')}>
                              Only chosen people
                            </button>
                          </div>
                        </div>
                      </div>
                      {visibility === 'selected' ? (
                        <div className="field">
                          <span className="label">Visible to</span>
                          <div className="chips">
                            {adults.map((m) => {
                              const active = visibleIds.includes(m.id) || ownerId === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  className={`chip ${active ? 'active' : ''}`}
                                  disabled={ownerId === m.id}
                                  onClick={() => setVisibleIds((ids) => (ids.includes(m.id) ? ids.filter((x) => x !== m.id) : [...ids, m.id]))}
                                >
                                  {m.emoji} {m.name}
                                </button>
                              );
                            })}
                          </div>
                          <p className="help">The owner always sees it; admins see everything.</p>
                        </div>
                      ) : null}
                      <div className="field">
                        <label htmlFor={`tags-${ev.id}`}>Tags (optional)</label>
                        <input id={`tags-${ev.id}`} className="input" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="e.g. school, medical" />
                      </div>
                      <div className="chips">
                        <button type="button" className="btn btn-primary btn-sm" disabled={busyId === ev.id} onClick={() => void bringIn(ev.id)}>
                          {busyId === ev.id ? 'Writing to calendar…' : 'Bring in'}
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(null)}>
                          Cancel
                        </button>
                        {visibility === 'selected' && !ownerId && visibleIds.length === 0 ? <span className="help">Pick an owner or at least one person.</span> : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function MembersTab() {
  const [members, setMembers] = useState<any[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [apiKeys, setApiKeys] = useState<any[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [resetSecurityId, setResetSecurityId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', kind: 'adult', role: 'member', email: '', password: '', emoji: '🙂', color: MEMBER_COLORS[0] });
  const [edit, setEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [deviceBusy, setDeviceBusy] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState<string | null>(null);
  const [confirmKeyId, setConfirmKeyId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [m, d, k] = await Promise.all([adminApi('/api/admin/members'), adminApi('/api/admin/devices'), adminApi('/api/admin/api-keys')]);
    if (m.ok) setMembers(m.data.members || []);
    if (d.ok) setDevices(d.data.devices || []);
    if (k.ok) setApiKeys(k.data.keys || []);
    setLoaded(true);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const randIndex = () => Math.floor(Math.random() * MEMBER_COLORS.length);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setBusy(true);
    const res = await adminApi('/api/admin/members', {
      method: 'POST',
      body: {
        name: form.name.trim(),
        kind: form.kind,
        role: form.kind === 'adult' ? form.role : 'member',
        email: form.email.trim() || undefined,
        password: form.password || undefined,
        emoji: form.emoji || '🙂',
        color: form.color,
      },
    });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not add that member.'), 'error');
      return;
    }
    toast(`${form.name.trim()} added`, 'success');
    setForm({ name: '', kind: 'adult', role: 'member', email: '', password: '', emoji: '🙂', color: MEMBER_COLORS[randIndex()] });
    await reload();
  };

  const startEdit = (m: any) => {
    setEditingId(m.id);
    setEdit({ name: m.name, slug: m.slug, kind: m.kind, role: m.role, email: m.email || '', password: '', emoji: m.emoji, color: m.color, active: !!m.active });
  };
  const saveEdit = async (id: string) => {
    if (!edit) return;
    setBusy(true);
    const body: any = {
      name: edit.name.trim(),
      slug: edit.slug.trim(),
      kind: edit.kind,
      role: edit.kind === 'adult' ? edit.role : 'member',
      emoji: edit.emoji || '🙂',
      color: edit.color,
      active: edit.active,
    };
    if (edit.email.trim()) body.email = edit.email.trim();
    if (edit.password) body.password = edit.password;
    const res = await adminApi(`/api/admin/members/${id}`, { method: 'PATCH', body });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not save that member.'), 'error');
      return;
    }
    toast('Member updated', 'success');
    setEditingId(null);
    await reload();
  };
  const toggleActive = async (m: any) => {
    const res = await adminApi(`/api/admin/members/${m.id}`, { method: 'PATCH', body: { active: !m.active } });
    if (!res.ok) toast(apiError(res.data, 'Could not update that member.'), 'error');
    else toast(m.active ? `${m.name} deactivated — their devices were signed out` : `${m.name} reactivated`, 'success');
    await reload();
  };
  const remove = async (id: string) => {
    const res = await adminApi(`/api/admin/members/${id}`, { method: 'DELETE' });
    if (!res.ok) toast(apiError(res.data, 'Could not remove that member.'), 'error');
    else toast('Member removed', 'success');
    setConfirmId(null);
    await reload();
  };
  const resetSecurity = async (id: string, name: string) => {
    const res = await adminApi(`/api/admin/members/${id}/reset-security`, { method: 'POST', body: {} });
    if (!res.ok) toast(apiError(res.data, 'Could not reset that member’s sign-in security.'), 'error');
    else toast(`Two-factor and passkeys cleared for ${name}`, 'success');
    setResetSecurityId(null);
    await reload();
  };
  const revokeDevice = async (id: string) => {
    setDeviceBusy(id);
    const res = await adminApi(`/api/admin/devices/${id}/revoke`, { method: 'POST' });
    setDeviceBusy(null);
    if (!res.ok) toast(apiError(res.data, 'Could not revoke that device.'), 'error');
    else toast('Session revoked — that device will need to sign in again', 'success');
    await reload();
  };
  const revokeKey = async (id: string) => {
    setKeyBusy(id);
    const res = await adminApi(`/api/admin/api-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
    setKeyBusy(null);
    if (!res.ok) toast(apiError(res.data, 'Could not revoke that API key.'), 'error');
    else toast('API key revoked', 'success');
    setConfirmKeyId(null);
    await reload();
  };

  if (!loaded) return <p className="muted">Loading members…</p>;
  return (
    <div className="stack">
      <div className="admin-grid two">
        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 10 }}>
            Add a member
          </h2>
          <form className="stack" onSubmit={add}>
            <div className="row">
              <div className="field">
                <label htmlFor="m-name">Name</label>
                <input id="m-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Deborah" maxLength={80} required />
              </div>
              <div className="field" style={{ flex: '0 1 120px' }}>
                <label htmlFor="m-kind">Type</label>
                <select id="m-kind" className="input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, role: e.target.value === 'child' ? 'member' : form.role })}>
                  <option value="adult">Adult</option>
                  <option value="child">Child profile</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="m-emoji">Emoji</label>
              <div className="row" style={{ alignItems: 'center' }}>
                <EmojiInput
                  id="m-emoji"
                  value={form.emoji}
                  onChange={(emoji) => setForm({ ...form, emoji })}
                  ariaLabel="Member emoji — one character"
                />
                <div style={{ flex: 1, minWidth: 160 }}>
                  <EmojiSuggestions value={form.emoji} onChange={(emoji) => setForm({ ...form, emoji })} label="Quick emoji" />
                </div>
              </div>
              <p className="help">One emoji or character — pick a quick one or type your own.</p>
            </div>
            <div className="field">
              <span className="label">Colour</span>
              <ColorPicker value={form.color} onChange={(c) => setForm({ ...form, color: c })} colors={MEMBER_COLORS} label="Member colour" />
            </div>
            {form.kind === 'adult' ? (
              <div className="field">
                <label htmlFor="m-role">Role</label>
                <select id="m-role" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                  <option value="member">Member — can sign in on any device</option>
                  <option value="admin">Admin — can open this console</option>
                </select>
              </div>
            ) : null}
            {form.kind === 'adult' ? (
              <div className="row">
                <div className="field">
                  <label htmlFor="m-email">Login email</label>
                  <input id="m-email" className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@example.com" autoComplete="off" required />
                </div>
                <div className="field">
                  <label htmlFor="m-pass">Login password</label>
                  <PasswordInput id="m-pass" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="At least 10 characters" autoComplete="new-password" required />
                </div>
              </div>
            ) : null}
            <p className="help">
              {form.kind === 'child'
                ? 'Child profiles have no login. Adults can assign tasks and events to them and filter by them across the app.'
                : 'Every adult signs in with their email and password on any device. You can enter their login here, or send them an invite code in the Invites section below so they create their own.'}
            </p>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !form.name.trim() || (form.kind === 'adult' && (!form.email.trim() || form.password.length < 10))}
            >
              Add member
            </button>
          </form>
        </section>

        <section className="panel">
          <h2 className="section-title" style={{ marginBottom: 6 }}>
            Household members
          </h2>
          <p className="help" style={{ marginTop: 0, marginBottom: 10 }}>
            Devices and API keys are grouped under each member — use the caret to view them. Displays (TVs and kiosks) are not shown here; manage paired displays under <strong>Displays</strong>.
          </p>
          <div>
            {members.map((m) => {
              const memberDevices = devices.filter((d) => d.member_id === m.id);
              const memberKeys = apiKeys.filter((k) => k.member_id === m.id);
              const isExpanded = expandedId === m.id;
              return (
                <div key={m.id} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
                  <div className="data-row" style={{ borderTop: 'none', padding: 0 }}>
                    <MemberAvatar member={m} size="lg" />
                    <div className="data-row-main">
                      <strong>
                        {m.name} <span className="muted small" style={{ fontWeight: 700 }}>@{m.slug}</span>
                      </strong>
                      <small>
                        <span className="badge">{m.kind === 'child' ? 'Child profile' : m.role === 'admin' ? 'Admin' : 'Adult member'}</span>{' '}
                        {!m.active ? <span className="badge overdue">Inactive</span> : null}
                        {m.email ? ` · ${m.email}` : ''}
                      </small>
                    </div>
                    <div className="chips">
                      <button type="button" className="btn btn-ghost btn-sm" aria-expanded={isExpanded} onClick={() => setExpandedId(isExpanded ? null : m.id)}>
                        <ChevronDown size={14} style={{ transform: isExpanded ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
                        Devices &amp; keys{memberDevices.length + memberKeys.length ? ` (${memberDevices.length + memberKeys.length})` : ''}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => (editingId === m.id ? setEditingId(null) : startEdit(m))}>
                        {editingId === m.id ? 'Close' : 'Edit'}
                      </button>
                      {editingId !== m.id ? (
                        <>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void toggleActive(m)}>
                            {m.active ? 'Deactivate' : 'Reactivate'}
                          </button>
                          {confirmId === m.id ? (
                            <button type="button" className="btn btn-danger btn-sm" onClick={() => void remove(m.id)}>
                              Really remove?
                            </button>
                          ) : (
                            <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmId(m.id)}>
                              Remove
                            </button>
                          )}
                        </>
                      ) : null}
                    </div>
                  </div>

                  {isExpanded ? (
                    <div className="panel-soft stack-sm" style={{ marginTop: 9 }}>
                      <p className="help" style={{ margin: 0 }}>
                        Access for {m.name}. Displays (TVs and kiosks) are not shown here — manage them under <strong>Displays</strong>.
                      </p>
                      <div>
                        <strong className="small">Signed-in devices</strong>
                        {memberDevices.length === 0 ? (
                          <p className="help">No signed-in devices.</p>
                        ) : (
                          memberDevices.map((d) => (
                            <div key={d.id} className="data-row" style={{ padding: '7px 0' }}>
                              <div className="data-row-main">
                                <strong>
                                  {d.name} {d.revoked_at ? <span className="badge overdue">Revoked</span> : <span className="badge done">Active</span>}
                                </strong>
                                <small>
                                  {d.platform || 'Unknown platform'} · enrolled {dateLabel(String(d.created_at).slice(0, 10), { weekday: false, day: 'numeric', month: 'short', year: true })}
                                  {d.last_seen_at ? ` · last seen ${fmtDateTime(d.last_seen_at, 'UTC')}` : ''}
                                </small>
                              </div>
                              {!d.revoked_at ? (
                                <button type="button" className="btn btn-quiet-danger btn-sm" disabled={deviceBusy === d.id} onClick={() => void revokeDevice(d.id)}>
                                  {deviceBusy === d.id ? 'Revoking…' : 'Revoke'}
                                </button>
                              ) : null}
                            </div>
                          ))
                        )}
                      </div>
                      <div>
                        <strong className="small">API keys</strong>
                        {memberKeys.length === 0 ? (
                          <p className="help">
                            No API keys for this member.{' '}
                            {m.kind === 'child'
                              ? 'Child profiles cannot sign in or use API keys.'
                              : 'They can create personal keys in Settings → API keys; admins can also create admin keys there.'}
                          </p>
                        ) : (
                          memberKeys.map((k) => (
                            <div key={k.id} className="data-row" style={{ padding: '7px 0' }}>
                              <div className="data-row-main">
                                <strong>
                                  {k.name}{' '}
                                  <span className={`badge ${k.scope === 'admin' ? 'overdue' : ''}`}>{k.scope === 'admin' ? 'Admin — all data' : 'User data'}</span>{' '}
                                  {k.revoked_at ? <span className="badge overdue">Revoked</span> : <span className="badge done">Active</span>}
                                </strong>
                                <small>
                                  <code>{k.token_prefix}…</code> · created {fmtDateTime(k.created_at, 'UTC')}
                                  {k.last_used_at ? ` · last used ${fmtDateTime(k.last_used_at, 'UTC')}` : ' · not used yet'}
                                  {k.expires_at ? ` · expires ${fmtDateTime(k.expires_at, 'UTC')}` : ''}
                                </small>
                              </div>
                              {!k.revoked_at ? (
                                confirmKeyId === k.id ? (
                                  <span className="chips">
                                    <button type="button" className="btn btn-danger btn-sm" disabled={keyBusy === k.id} onClick={() => void revokeKey(k.id)}>
                                      Revoke key?
                                    </button>
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmKeyId(null)}>
                                      Keep
                                    </button>
                                  </span>
                                ) : (
                                  <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmKeyId(k.id)}>
                                    Revoke
                                  </button>
                                )
                              ) : null}
                            </div>
                          ))
                        )}
                        <p className="help">Keys are stored hashed and shown only by prefix. See the API &amp; API keys documentation (README) for scopes and examples.</p>
                      </div>
                    </div>
                  ) : null}

                  {editingId === m.id && edit ? (
                    <div className="panel-soft stack-sm" style={{ marginTop: 9 }}>
                      <div className="row">
                        <div className="field">
                          <label htmlFor={`e-name-${m.id}`}>Name</label>
                          <input id={`e-name-${m.id}`} className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                        </div>
                        <div className="field">
                          <label htmlFor={`e-slug-${m.id}`}>Slug (calendar owner:/visible:)</label>
                          <input id={`e-slug-${m.id}`} className="input" value={edit.slug} onChange={(e) => setEdit({ ...edit, slug: e.target.value })} />
                        </div>
                      </div>
                      <div className="row">
                        <div className="field">
                          <label htmlFor={`e-kind-${m.id}`}>Type</label>
                          <select id={`e-kind-${m.id}`} className="input" value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value, role: e.target.value === 'child' ? 'member' : edit.role })}>
                            <option value="adult">Adult</option>
                            <option value="child">Child profile</option>
                          </select>
                        </div>
                        {edit.kind === 'adult' ? (
                          <div className="field">
                            <label htmlFor={`e-role-${m.id}`}>Role</label>
                            <select id={`e-role-${m.id}`} className="input" value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>
                              <option value="member">Member</option>
                              <option value="admin">Admin</option>
                            </select>
                          </div>
                        ) : null}
                      </div>
                      <div className="field">
                        <label htmlFor={`e-emoji-${m.id}`}>Emoji</label>
                        <div className="row" style={{ alignItems: 'center' }}>
                          <EmojiInput
                            id={`e-emoji-${m.id}`}
                            value={edit.emoji}
                            onChange={(emoji) => setEdit({ ...edit, emoji })}
                            ariaLabel="Member emoji — one character"
                          />
                          <div style={{ flex: 1, minWidth: 160 }}>
                            <EmojiSuggestions value={edit.emoji} onChange={(emoji) => setEdit({ ...edit, emoji })} label="Quick emoji" />
                          </div>
                        </div>
                      </div>
                      <div className="field">
                        <span className="label">Colour</span>
                        <ColorPicker value={edit.color} onChange={(c) => setEdit({ ...edit, color: c })} colors={MEMBER_COLORS} label="Member colour" />
                      </div>
                      {edit.kind === 'adult' ? (
                        <div className="row">
                          <div className="field">
                            <label htmlFor={`e-email-${m.id}`}>Login email</label>
                            <input id={`e-email-${m.id}`} className="input" type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} autoComplete="off" />
                          </div>
                          <div className="field">
                            <label htmlFor={`e-pass-${m.id}`}>{m.has_password ? 'New password (optional)' : 'Set a password (required)'}</label>
                            <PasswordInput id={`e-pass-${m.id}`} value={edit.password} onChange={(e) => setEdit({ ...edit, password: e.target.value })} placeholder={m.has_password ? 'Leave blank to keep' : 'At least 10 characters'} autoComplete="new-password" />
                          </div>
                        </div>
                      ) : null}
                      {edit.kind === 'adult' && !m.has_password ? <p className="help">This adult doesn’t have a login yet — add an email and password so they can sign in.</p> : null}
                      <div className="chips">
                        {m.has_totp ? <span className="badge done">2FA on</span> : null}
                        {m.passkey_count ? <span className="badge teal">{m.passkey_count} passkey{m.passkey_count === 1 ? '' : 's'}</span> : null}
                        {m.has_totp || m.passkey_count ? (
                          resetSecurityId === m.id ? (
                            <>
                              <button type="button" className="btn btn-danger btn-sm" onClick={() => void resetSecurity(m.id, m.name)}>
                                Confirm: reset 2FA &amp; passkeys
                              </button>
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setResetSecurityId(null)}>
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setResetSecurityId(m.id)}>
                              Reset 2FA &amp; passkeys
                            </button>
                          )
                        ) : null}
                      </div>
                      <div className="chips">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy || !edit.name.trim() || (edit.kind === 'adult' && (!edit.email.trim() || (!m.has_password && edit.password.length < 10) || (edit.password.length > 0 && edit.password.length < 10)))}
                          onClick={() => void saveEdit(m.id)}
                        >
                          Save member
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingId(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      </div>
      <InvitesTab />
    </div>
  );
}

function InvitesTab() {
  const [invites, setInvites] = useState<any[]>([]);
  const [label, setLabel] = useState('');
  const [maxUses, setMaxUses] = useState('1');
  const [days, setDays] = useState('7');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<any | null>(null);
  const [qr, setQr] = useState<{ title: string; url: string; dataUrl: string } | null>(null);

  const reload = useCallback(async () => {
    const res = await adminApi('/api/admin/invites');
    if (res.ok) setInvites(res.data.invites || []);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const res = await adminApi('/api/admin/invites', {
      method: 'POST',
      body: {
        label: label.trim(),
        max_uses: Math.max(1, Math.min(100, Number(maxUses) || 1)),
        expires_in_days: days === '' ? null : Math.max(1, Math.min(365, Number(days) || 7)),
      },
    });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not create an invite.'), 'error');
      return;
    }
    setCreated(res.data.invite);
    setLabel('');
    toast('Invite created', 'success');
    await reload();
  };

  const revoke = async (id: string) => {
    const res = await adminApi(`/api/admin/invites/${id}/revoke`, { method: 'POST' });
    if (!res.ok) toast(apiError(res.data, 'Could not revoke that invite.'), 'error');
    else toast('Invite revoked', 'success');
    await reload();
  };

  const showQr = async (title: string, url: string) => {
    try {
      const dataUrl = await QRCode.toDataURL(url, { width: 280, margin: 1, color: { dark: '#1C2742', light: '#FFFFFF' } });
      setQr({ title, url, dataUrl });
    } catch {
      toast('Could not make a QR code.', 'error');
    }
  };

  const inviteStatus = (i: any): { label: string; cls: string; active: boolean } => {
    if (i.revoked_at) return { label: 'Revoked', cls: 'overdue', active: false };
    if (i.expires_at && new Date(i.expires_at).getTime() <= Date.now()) return { label: 'Expired', cls: 'overdue', active: false };
    if (i.uses >= i.max_uses) return { label: 'Used up', cls: '', active: false };
    return { label: 'Active', cls: 'done', active: true };
  };

  return (
    <div className="admin-grid two">
      <section className="panel stack">
        <h2 className="section-title">Create an invite</h2>
        <form className="stack" onSubmit={create}>
          <div className="field">
            <label htmlFor="inv-label">Label / note (optional)</label>
            <input id="inv-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. For Deborah" maxLength={80} />
            <p className="help">Invite codes are the only way to register — there’s no open sign-up. Each use lets one new adult create their own account with an email and password. Share the link, code or QR; once they’ve registered, they sign in on any device with their login.</p>
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="inv-uses">Accounts it can create</label>
              <input id="inv-uses" className="input" type="number" min={1} max={100} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="inv-days">Expires after (days)</label>
              <input id="inv-days" className="input" type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} placeholder="Never if blank" />
            </div>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create invite code'}
          </button>
        </form>
        {created ? (
          <div className="panel-warn stack-sm">
            <span className="label">New invite — share this code or link</span>
            <div className="row-center">
              <span className="code-chip">{created.display_code}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyText(created.join_url)}>
                <Copy size={14} /> Copy link
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void showQr(`Invite ${created.display_code}`, created.join_url)}>
                <QrCode size={14} /> QR code
              </button>
            </div>
            <p className="help">
              {created.label ? `Note: ${created.label} · ` : ''}up to {created.max_uses} {created.max_uses === 1 ? 'account' : 'accounts'}
              {created.expires_at ? ` · expires ${fmtDateTime(created.expires_at, 'UTC')}` : ' · never expires'}
            </p>
            <input className="input input-sm" readOnly value={created.join_url} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
          </div>
        ) : null}
        <p className="help">
          Send the link or code to the person. They open it, enter their name and email, and choose a password — that’s their login for Oppidum on every device. Oppidum can be installed as an app: on iPhone/iPad use Safari’s Share → Add to Home Screen, on Android use Chrome’s Install app / Add to Home screen, then sign in there too.
        </p>
      </section>

      <section className="panel">
        <h2 className="section-title" style={{ marginBottom: 10 }}>
          Invites
        </h2>
        {invites.length === 0 ? (
          <p className="help">No invites yet.</p>
        ) : (
          <div>
            {invites.map((i) => {
              const st = inviteStatus(i);
              return (
                <div key={i.id} className="data-row">
                  <div className="data-row-main">
                    <strong style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="code-chip">{i.display_code}</span>
                      <span className={`badge ${st.cls}`}>{st.label}</span>
                    </strong>
                    <small>
                      {i.label ? `${i.label} · ` : ''}
                      {Array.isArray(i.registered_names) && i.registered_names.length ? `Registered: ${i.registered_names.join(', ')}` : 'Not used yet'} · {i.uses}/{i.max_uses} used ·{' '}
                      {i.expires_at ? `expires ${dateLabel(i.expires_at.slice(0, 10), { weekday: false, day: 'numeric', month: 'short' })}` : 'no expiry'}
                    </small>
                  </div>
                  <div className="chips">
                    {st.active ? (
                      <>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyText(i.join_url)}>
                          <Copy size={14} /> Copy
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void showQr(`Invite ${i.display_code}`, i.join_url)}>
                          <QrCode size={14} /> QR
                        </button>
                        <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => void revoke(i.id)}>
                          Revoke
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <Sheet open={!!qr} onClose={() => setQr(null)} title={qr?.title || 'QR code'} icon={<QrCode size={18} />} footer={<button type="button" className="btn btn-ghost" onClick={() => setQr(null)}>Close</button>}>
        {qr ? (
          <>
            <div className="qr-box">
              <img src={qr.dataUrl} alt="QR code for invite link" />
            </div>
            <p className="help" style={{ textAlign: 'center' }}>
              Scan with the phone’s camera to open the invite link.
            </p>
            <input className="input input-sm" readOnly value={qr.url} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
          </>
        ) : null}
      </Sheet>
    </div>
  );
}

function DevicesTab() {
  const [devices, setDevices] = useState<any[]>([]);
  const reload = useCallback(async () => {
    const res = await adminApi('/api/admin/devices');
    if (res.ok) setDevices(res.data.devices || []);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const revoke = async (id: string) => {
    const res = await adminApi(`/api/admin/devices/${id}/revoke`, { method: 'POST' });
    if (!res.ok) toast(apiError(res.data, 'Could not revoke that device.'), 'error');
    else toast('Session revoked — that device will need to sign in again', 'success');
    await reload();
  };
  return (
    <section className="panel">
      <h2 className="section-title" style={{ marginBottom: 4 }}>
        Signed-in devices
      </h2>
      <p className="help" style={{ marginBottom: 10 }}>
        Every sign-in creates a session on a device. Revoking signs that device out immediately and removes its notifications; the member can sign back in with their email and password. Lost or replaced phone? Revoke its session here.
      </p>
      {devices.length === 0 ? <p className="help">No devices signed in yet — members sign in with their email and password.</p> : null}
      <div>
        {devices.map((d) => (
          <div key={d.id} className="data-row">
            <div className="data-row-main">
              <strong>
                {d.name} <span className="muted small">· {d.member_name}</span> {d.revoked_at ? <span className="badge overdue">Revoked</span> : <span className="badge done">Active</span>}
              </strong>
              <small>
                {d.platform || 'Unknown platform'} · enrolled {dateLabel(String(d.created_at).slice(0, 10), { weekday: false, day: 'numeric', month: 'short', year: true })}
                {d.last_seen_at ? ` · last seen ${fmtDateTime(d.last_seen_at, 'UTC')}` : ''}
              </small>
            </div>
            {!d.revoked_at ? (
              <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => void revoke(d.id)}>
                Revoke
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function ApiKeysTab() {
  const [keys, setKeys] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const reload = useCallback(async () => {
    const res = await adminApi('/api/admin/api-keys');
    if (res.ok) setKeys(res.data.keys || []);
    setLoading(false);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const revoke = async (id: string) => {
    const res = await adminApi(`/api/admin/api-keys/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
    if (!res.ok) toast(apiError(res.data, 'Could not revoke that API key.'), 'error');
    else toast('API key revoked', 'success');
    setConfirmId(null);
    await reload();
  };
  return (
    <section className="panel">
      <h2 className="section-title" style={{ marginBottom: 4 }}>
        API keys
      </h2>
      <p className="help" style={{ marginBottom: 10 }}>
        API keys let members connect scripts, Home Assistant or custom boards. Members create and revoke their own keys in Settings → API keys; admins can also create admin keys there that allow all household data and the admin API. Revoking a key stops it immediately. Keys are stored hashed, so only their prefix is shown here.
      </p>
      {loading ? (
        <p className="help">Loading API keys…</p>
      ) : keys.length === 0 ? (
        <p className="help">No API keys yet — members create them in Settings → API keys.</p>
      ) : (
        <div>
          {keys.map((k) => (
            <div key={k.id} className="data-row">
              <div className="data-row-main">
                <strong>
                  {k.name} <span className="muted small">· {k.member_name}</span>{' '}
                  <span className={`badge ${k.scope === 'admin' ? 'overdue' : ''}`}>{k.scope === 'admin' ? 'Admin — all data' : 'User data'}</span>{' '}
                  {k.revoked_at ? <span className="badge overdue">Revoked</span> : <span className="badge done">Active</span>}
                </strong>
                <small>
                  <code>{k.token_prefix}…</code> · created {fmtDateTime(k.created_at, 'UTC')}
                  {k.last_used_at ? ` · last used ${fmtDateTime(k.last_used_at, 'UTC')}` : ' · not used yet'}
                  {k.expires_at ? ` · expires ${fmtDateTime(k.expires_at, 'UTC')}` : ''}
                </small>
              </div>
              {!k.revoked_at ? (
                confirmId === k.id ? (
                  <span className="chips">
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void revoke(k.id)}>
                      Revoke key?
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmId(null)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmId(k.id)}>
                    Revoke
                  </button>
                )
              ) : null}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function OAuthCalendarPicker({ conn, onLinked }: { conn: any; onLinked: () => void | Promise<void> }) {
  const linkedInitial = (conn.calendars || []).length;
  const [open, setOpen] = useState(linkedInitial === 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remote, setRemote] = useState<any[]>([]);
  const [linkedIds, setLinkedIds] = useState<string[]>([]);
  const [picks, setPicks] = useState<Record<string, { checked: boolean; name: string; color: string; make_primary: boolean }>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await adminApi(`/api/admin/calendar-oauth/connections/${conn.id}/calendars`);
    setLoading(false);
    if (!res.ok) {
      setError(apiError(res.data, 'Could not list calendars from this account.'));
      return;
    }
    const list: any[] = res.data.calendars || [];
    const linked = new Set<string>((res.data.linked || []).map((c: any) => c.href));
    setRemote(list);
    setLinkedIds([...linked]);
    setPicks(
      Object.fromEntries(
        list.map((c: any) => [
          c.id,
          { checked: linked.has(c.id) ? false : list.length === 1 && linked.size === 0, name: c.name || 'Calendar', color: c.color || '#0E8F8B', make_primary: false },
        ]),
      ),
    );
  }, [conn.id]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const chosen = remote.filter((c) => !linkedIds.includes(c.id) && picks[c.id]?.checked);
  const submit = async () => {
    if (!chosen.length) {
      toast('Tick at least one calendar to link.', 'error');
      return;
    }
    setBusy(true);
    const res = await adminApi(`/api/admin/calendar-oauth/connections/${conn.id}/link`, {
      method: 'POST',
      body: {
        calendars: chosen.map((c) => ({
          id: c.id,
          name: picks[c.id]?.name?.trim() || c.name,
          color: picks[c.id]?.color || c.color || '#0E8F8B',
          make_primary: !!picks[c.id]?.make_primary,
        })),
      },
    });
    setBusy(false);
    if (!res.ok) {
      setError(apiError(res.data, 'Could not link those calendars.'));
      return;
    }
    const d: any = res.data || {};
    let msg = `Linked ${(d.calendars || []).length} calendar${(d.calendars || []).length === 1 ? '' : 's'} — syncing in the background`;
    if (d.merged?.moved) msg += ` · moved ${d.merged.moved} native event${d.merged.moved === 1 ? '' : 's'} into the primary calendar`;
    toast(msg, 'success');
    if (d.merge_error) toast(d.merge_error, 'error');
    if (d.merged?.failed?.length) toast(`${d.merged.failed.length} event${d.merged.failed.length === 1 ? '' : 's'} could not be moved and stayed in the native calendar.`, 'error');
    setOpen(false);
    await onLinked();
  };

  return (
    <div className="stack-sm" style={{ marginTop: 8 }}>
      {linkedInitial === 0 ? (
        <p className="help">This account is connected but has no calendars linked yet. Choose which of its calendars Oppidum should sync.</p>
      ) : null}
      <div className="chips">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen((v) => !v)}>
          <Link2 size={14} /> {open ? 'Close calendar picker' : 'Add calendars from this account'}
        </button>
      </div>
      {open ? (
        <div className="panel-soft stack-sm">
          {loading ? <p className="help">Loading calendars from {conn.provider_label || 'the account'}…</p> : null}
          {error ? <p className="auth-error">{error}</p> : null}
          {!loading && !error && remote.length === 0 ? <p className="help">No calendars were found in this account.</p> : null}
          {!loading && remote.length > 0 ? (
            <div className="stack-sm">
              {remote.map((c) => {
                const already = linkedIds.includes(c.id);
                const pick = picks[c.id];
                return (
                  <div key={c.id} className="stack-sm" style={{ padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
                    <label className="check-row" style={{ alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={already ? true : !!pick?.checked}
                        disabled={already || !pick}
                        onChange={(e) => setPicks((prev) => ({ ...prev, [c.id]: { ...prev[c.id]!, checked: e.target.checked } }))}
                      />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <strong>{c.name}</strong>
                        {c.primary ? <span className="badge lemon" style={{ marginLeft: 6 }}>Provider default</span> : null}
                        {already ? <span className="badge done" style={{ marginLeft: 6 }}>Linked</span> : null}
                        <span className="help" style={{ display: 'block', marginTop: 2, overflowWrap: 'anywhere' }}>{c.id}</span>
                      </span>
                    </label>
                    {!already && pick?.checked ? (
                      <div className="row" style={{ alignItems: 'flex-end' }}>
                        <div className="field" style={{ flex: 1, minWidth: 140 }}>
                          <label htmlFor={`oauth-cal-name-${conn.id}-${c.id}`}>Name in Oppidum</label>
                          <input
                            id={`oauth-cal-name-${conn.id}-${c.id}`}
                            className="input"
                            value={pick.name}
                            maxLength={60}
                            onChange={(e) => setPicks((prev) => ({ ...prev, [c.id]: { ...prev[c.id]!, name: e.target.value } }))}
                          />
                        </div>
                        <label className="check-row" style={{ flex: '0 0 auto', paddingBottom: 9 }}>
                          <input
                            type="checkbox"
                            checked={pick.make_primary}
                            onChange={(e) => setPicks((prev) => ({ ...prev, [c.id]: { ...prev[c.id]!, make_primary: e.target.checked } }))}
                          />
                          <span>Make primary &amp; merge native</span>
                        </label>
                      </div>
                    ) : null}
                    {!already && pick?.checked ? (
                      <div className="field">
                        <span className="label">Colour in Oppidum</span>
                        <ColorPicker value={pick.color} onChange={(color) => setPicks((prev) => ({ ...prev, [c.id]: { ...prev[c.id]!, color } }))} label={`${c.name} colour`} />
                      </div>
                    ) : null}
                  </div>
                );
              })}
              <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={busy || chosen.length === 0} onClick={() => void submit()}>
                {busy ? 'Linking…' : `Link ${chosen.length || ''} selected calendar${chosen.length === 1 ? '' : 's'}`}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function formatSyncInterval(seconds?: number): string {
  const sec = Math.max(1, Number(seconds) || 60);
  if (sec % 60 === 0) return `${sec / 60} min`;
  if (sec >= 60) return `${Math.floor(sec / 60)} min ${sec % 60}s`;
  return `${sec}s`;
}

function OAuthSetupNotes({ provider }: { provider: 'google' | 'microsoft' }) {
  if (provider === 'google') {
    return (
      <div className="oauth-setup-note">
        <strong>Why do I need a Google Cloud project?</strong>
        <p className="help">
          There is no shared Oppidum Google app or subscription you can sign in with: Google requires each self-hosted Oppidum to have its own OAuth client, so only your household&apos;s server can access your calendars. It is free — no paid Google Workspace plan, billing or subscription is needed.
        </p>
        <ol className="oauth-steps">
          <li>Open <strong>Google Cloud Console</strong>, create a project (e.g. “Oppidum”) and enable <strong>Google Calendar API</strong> in APIs &amp; Services → Library.</li>
          <li>On the <strong>OAuth consent screen / Google Auth Platform</strong> choose <strong>External</strong>, then set publishing status to <strong>In production</strong>. In Testing, Google expires sign-in after 7 days. Google will show a “Google hasn&apos;t verified this app” warning because you made it yourself — that is normal for a private household app and needs no verification.</li>
          <li>Create an <strong>OAuth client ID</strong> of type <strong>Web application</strong> and add the Redirect URI below to Authorised redirect URIs.</li>
          <li>Paste the Client ID and client secret below, click <strong>Save app settings</strong>, then <strong>Connect Google Calendar</strong>.</li>
        </ol>
        <p className="help">Sign-in tokens are stored encrypted on this server and only used for calendar sync.</p>
      </div>
    );
  }
  return (
    <div className="oauth-setup-note">
      <strong>Why do I need an Azure / Microsoft Entra app?</strong>
      <p className="help">
        There is no shared Oppidum Microsoft app or Microsoft 365 add-on/subscription for calendar access. A home Microsoft 365 or Outlook.com account does not include its own Microsoft Entra admin centre; instead you use the Azure portal / Microsoft Entra admin centre once to register a free app that accepts personal Microsoft accounts. No paid Azure plan is needed for the registration.
      </p>
      <ol className="oauth-steps">
        <li>Sign in to the <strong>Azure portal / Microsoft Entra admin center</strong> with your Microsoft account (creating a free Azure account gives you a directory if you don&apos;t have one).</li>
        <li>Go to <strong>App registrations → New registration</strong>. For Supported account types choose the option that includes <strong>Personal Microsoft accounts</strong> (e.g. “Accounts in any organizational directory and personal Microsoft accounts”).</li>
        <li>Add the Redirect URI below as a <strong>Web</strong> redirect URI.</li>
        <li>Under <strong>API permissions</strong>, add Microsoft Graph <strong>Delegated</strong> permissions <code>Calendars.ReadWrite</code>, <code>User.Read</code> and <code>offline_access</code>.</li>
        <li>Under <strong>Certificates &amp; secrets</strong> create a new client secret, then paste the <strong>Application (client) ID</strong> and secret value below. Leave Tenant as <code>common</code> for personal accounts.</li>
      </ol>
      <p className="help">Work/school Microsoft 365 accounts may need a tenant administrator to register the app or grant consent. Sign-in tokens are stored encrypted on this server and only used for calendar sync.</p>
    </div>
  );
}

function CalendarsTab() {
  const { refreshMe } = useApp();
  const [connections, setConnections] = useState<any[]>([]);
  const [calendars, setCalendars] = useState<any[]>([]);
  const [oauth, setOauth] = useState<any[]>([]);
  const [oauthForms, setOauthForms] = useState<Record<string, { client_id: string; client_secret: string; tenant: string }>>({});
  const [defaultCalId, setDefaultCalId] = useState<string | null>(null);
  const [nativeName, setNativeName] = useState('');
  const [nativeColor, setNativeColor] = useState<string>(SWATCHES[2].value);
  const [nativeDefault, setNativeDefault] = useState(false);
  const [confirmCal, setConfirmCal] = useState<string | null>(null);
  const [confirmConn, setConfirmConn] = useState<string | null>(null);
  const [confirmMerge, setConfirmMerge] = useState<string | null>(null);
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [moveSourceCal, setMoveSourceCal] = useState<string | null>(null);
  const [moveTargetNative, setMoveTargetNative] = useState('');
  const [movingId, setMovingId] = useState<string | null>(null);
  const [confirmRemoveCal, setConfirmRemoveCal] = useState<string | null>(null);
  const [busyConn, setBusyConn] = useState(false);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [syncingConn, setSyncingConn] = useState<string | null>(null);
  const [syncingCal, setSyncingCal] = useState<string | null>(null);
  const [form, setForm] = useState<{ name: string; calendar_name: string; color: string; url: string; username: string; password: string; make_primary: boolean }>({
    name: '',
    calendar_name: '',
    color: SWATCHES[4].value,
    url: '',
    username: '',
    password: '',
    make_primary: false,
  });
  const primaryTouched = useRef(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [externalProvider, setExternalProvider] = useState<'caldav' | 'google' | 'microsoft'>('caldav');

  const reload = useCallback(async () => {
    const [c, n, o] = await Promise.all([adminApi('/api/admin/caldav'), adminApi('/api/admin/calendars'), adminApi('/api/admin/calendar-oauth')]);
    if (c.ok) setConnections(c.data.connections || []);
    if (n.ok) {
      setCalendars((n.data.calendars || []).filter((x: any) => x.kind === 'native'));
      setDefaultCalId(n.data.default_calendar_id || null);
    }
    if (o.ok) {
      const providers: any[] = o.data.providers || [];
      setOauth(providers);
      setOauthForms((prev) => {
        const next = { ...prev };
        for (const p of providers) {
          next[p.provider] = {
            client_id: prev[p.provider]?.client_id || p.client_id || '',
            client_secret: prev[p.provider]?.client_secret || '',
            tenant: prev[p.provider]?.tenant || p.tenant || 'common',
          };
        }
        return next;
      });
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (!primaryTouched.current && connections.length > 0) {
      setForm((f) => (f.make_primary ? { ...f, make_primary: false } : f));
    }
  }, [connections.length]);

  const addNative = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nativeName.trim()) return;
    const res = await adminApi('/api/admin/calendars', { method: 'POST', body: { name: nativeName.trim(), color: nativeColor, make_default: nativeDefault } });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not add that calendar.'), 'error');
      return;
    }
    toast(nativeDefault ? 'Native calendar added and set as default' : 'Native calendar added', 'success');
    setNativeName('');
    setNativeDefault(false);
    await reload();
    if (nativeDefault) void refreshMe();
  };
  const deleteNative = async (id: string) => {
    const res = await adminApi(`/api/admin/calendars/${id}`, { method: 'DELETE' });
    if (!res.ok) toast(apiError(res.data, 'Could not delete that calendar.'), 'error');
    else toast('Calendar removed', 'success');
    setConfirmCal(null);
    await reload();
    if (defaultCalId === id) void refreshMe();
  };
  const makeDefaultNative = async (id: string) => {
    const res = await adminApi(`/api/admin/calendars/${id}`, { method: 'PATCH', body: { make_default: true } });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not change the default calendar.'), 'error');
      return;
    }
    toast('Default calendar updated — new events will go there', 'success');
    await reload();
    void refreshMe();
  };

  const saveProvider = async (provider: any) => {
    const f = oauthForms[provider.provider] || { client_id: '', client_secret: '', tenant: 'common' };
    setBusyProvider(provider.provider);
    const res = await adminApi(`/api/admin/calendar-oauth/${provider.provider}`, {
      method: 'PUT',
      body: {
        client_id: f.client_id.trim(),
        ...(f.client_secret.trim() ? { client_secret: f.client_secret.trim() } : {}),
        ...(provider.provider === 'microsoft' ? { tenant: f.tenant.trim() || 'common' } : {}),
      },
    });
    setBusyProvider(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not save those app settings.'), 'error');
      return;
    }
    toast(`${provider.name} app settings saved`, 'success');
    setOauth((prev) => prev.map((p) => (p.provider === provider.provider ? res.data.provider : p)));
    setOauthForms((prev) => ({ ...prev, [provider.provider]: { ...prev[provider.provider]!, client_secret: '' } }));
  };
  const connectProvider = async (provider: any) => {
    setBusyProvider(provider.provider);
    const res = await adminApi(`/api/admin/calendar-oauth/${provider.provider}/start`, { method: 'POST' });
    if (!res.ok) {
      setBusyProvider(null);
      toast(apiError(res.data, 'Could not start account sign-in.'), 'error');
      return;
    }
    window.location.href = res.data.url;
  };

  const syncConnection = async (connId: string) => {
    setSyncingConn(connId);
    const res = await adminApi(`/api/admin/caldav/${connId}/sync`, { method: 'POST' });
    setSyncingConn(null);
    if (!res.ok) toast(apiError(res.data, 'Sync failed.'), 'error');
    else toast('Calendar synced', 'success');
    await reload();
  };
  const syncCalendar = async (calId: string) => {
    setSyncingCal(calId);
    const res = await adminApi(`/api/admin/calendars/${calId}/sync`, { method: 'POST' });
    setSyncingCal(null);
    if (!res.ok) toast(apiError(res.data, 'Sync failed.'), 'error');
    else toast('Calendar synced', 'success');
    await reload();
  };
  const makePrimaryCalendar = async (calId: string) => {
    setMergingId(calId);
    const res = await adminApi(`/api/admin/calendars/${calId}/merge-native`, { method: 'POST' });
    setMergingId(null);
    setConfirmMerge(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not make that calendar primary.'), 'error');
      await reload();
      return;
    }
    const d: any = res.data || {};
    let msg = `Primary calendar set — moved ${d.moved || 0} native event${d.moved === 1 ? '' : 's'}`;
    if (d.archived_calendars) msg += ` and archived ${d.archived_calendars} empty native calendar${d.archived_calendars === 1 ? '' : 's'}`;
    toast(msg, 'success');
    if (d.failed?.length) toast(`${d.failed.length} event${d.failed.length === 1 ? '' : 's'} could not be moved and stayed in the native calendar. ${d.failed[0].title || ''}: ${d.failed[0].error || ''}`, 'error');
    await reload();
    void refreshMe();
    setTimeout(() => void reload(), 2000);
  };
  const moveCalendarToNative = async (calId: string) => {
    if (!moveTargetNative) {
      toast('Choose a native calendar first.', 'error');
      return;
    }
    setMovingId(calId);
    const res = await adminApi(`/api/admin/calendars/${calId}/move-to-native`, { method: 'POST', body: { calendar_id: moveTargetNative } });
    setMovingId(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not move the events to that calendar.'), 'error');
      return;
    }
    const d: any = res.data || {};
    toast(`Moved ${d.moved || 0} event${d.moved === 1 ? '' : 's'} to ${d.target_calendar_name || 'the native calendar'} and disconnected that calendar`, 'success');
    setMoveSourceCal(null);
    setMoveTargetNative('');
    await reload();
    void refreshMe();
  };
  const removeLinkedCalendar = async (calId: string) => {
    const res = await adminApi(`/api/admin/linked-calendars/${calId}`, { method: 'DELETE' });
    if (!res.ok) toast(apiError(res.data, 'Could not remove that calendar.'), 'error');
    else toast('Calendar removed — its events are hidden from Oppidum', 'success');
    setConfirmRemoveCal(null);
    await reload();
    void refreshMe();
  };
  const removeConnection = async (connId: string) => {
    const res = await adminApi(`/api/admin/caldav/${connId}`, { method: 'DELETE' });
    if (!res.ok) toast(apiError(res.data, 'Could not remove that connection.'), 'error');
    else toast('Connection removed — its events are hidden from Oppidum', 'success');
    setConfirmConn(null);
    await reload();
    void refreshMe();
  };
  const addCaldav = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!form.name.trim() || !form.url.trim() || !form.username.trim() || !form.password) {
      setFormError('Fill in the name, calendar URL, username and password.');
      return;
    }
    setBusyConn(true);
    const res = await adminApi('/api/admin/caldav', {
      method: 'POST',
      body: {
        name: form.name.trim(),
        calendar_name: form.calendar_name.trim() || form.name.trim(),
        color: form.color,
        url: form.url.trim(),
        username: form.username.trim(),
        password: form.password,
        make_primary: form.make_primary,
      },
    });
    setBusyConn(false);
    if (!res.ok) {
      setFormError(apiError(res.data, 'Could not connect to that calendar.'));
      return;
    }
    const data: any = res.data || {};
    let msg = 'Connected — syncing in the background';
    if (data.merged) {
      const parts: string[] = [];
      if (data.merged.moved) parts.push(`moved ${data.merged.moved} native event${data.merged.moved === 1 ? '' : 's'} into ${form.calendar_name.trim() || form.name.trim()}`);
      if (data.merged.archived_calendars) parts.push(`archived ${data.merged.archived_calendars} empty native calendar${data.merged.archived_calendars === 1 ? '' : 's'}`);
      if (parts.length) msg = `Connected — ${parts.join(' and ')}, syncing in the background`;
    }
    toast(msg, 'success');
    if (data.merged?.failed?.length) toast(`${data.merged.failed.length} event${data.merged.failed.length === 1 ? '' : 's'} could not be moved and stayed in the native calendar. ${data.merged.failed[0].title || ''}: ${data.merged.failed[0].error || ''}`, 'error');
    if (data.merge_error) toast(data.merge_error, 'error');
    primaryTouched.current = false;
    setForm({ name: '', calendar_name: '', color: SWATCHES[4].value, url: '', username: '', password: '', make_primary: false });
    await reload();
    if (data.make_primary || data.merged) void refreshMe();
    setTimeout(() => void reload(), 2500);
  };

  const selectedOAuth = oauth.find((p: any) => p.provider === externalProvider);
  const selectedOAuthForm = oauthForms[externalProvider] || { client_id: '', client_secret: '', tenant: 'common' };
  const selectedEnvManaged = selectedOAuth?.source === 'env';

  return (
    <div className="stack">
      <section className="panel stack">
        <div>
          <h2 className="section-title">Native calendars</h2>
          <p className="help">Stored in Oppidum, offline-first. Privacy is set per event (owner + visible), and you can create secret ICS feeds for Apple/Google/Outlook below.</p>
        </div>
        <div>
          {calendars.length === 0 ? <p className="help">No active native calendars yet — add one below.</p> : null}
          {calendars.map((c) => (
            <div key={c.id} className="data-row">
              <div className="data-row-main">
                <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  <span className="chip-dot" style={{ background: c.color }} /> {c.name} <span className="badge">Native</span>
                  {defaultCalId === c.id ? <span className="badge lemon">Default</span> : null}
                </strong>
              </div>
              <div className="chips">
                {defaultCalId !== c.id ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void makeDefaultNative(c.id)}>
                    Make default
                  </button>
                ) : null}
                {confirmCal === c.id ? (
                  <>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void deleteNative(c.id)}>
                      Delete calendar &amp; its events?
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmCal(null)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmCal(c.id)}>
                    Delete
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        <form className="panel-soft stack-sm" onSubmit={addNative}>
          <strong className="small">Add a native calendar</strong>
          <div className="field">
            <label htmlFor="cal-name">Name</label>
            <input id="cal-name" className="input" value={nativeName} onChange={(e) => setNativeName(e.target.value)} placeholder="e.g. Family, Birthdays" maxLength={60} />
          </div>
          <div className="field">
            <span className="label">Colour</span>
            <ColorPicker value={nativeColor} onChange={setNativeColor} />
          </div>
          <label className="check-row" style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" style={{ marginTop: 3 }} checked={nativeDefault} onChange={(e) => setNativeDefault(e.target.checked)} />
            <span>
              Make this the default calendar for new events
              <span className="help" style={{ display: 'block', marginTop: 2 }}>
                New events will start here for everyone. Existing events stay in their calendars; you can change this at any time.
              </span>
            </span>
          </label>
          <button type="submit" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!nativeName.trim()}>
            Add calendar
          </button>
        </form>
      </section>

      <section className="panel stack">
        <div>
          <h2 className="section-title">Linked external calendars</h2>
          <p className="help">
            Two-way sync with CalDAV collections (Radicale, Nextcloud, Fastmail, iCloud), Google Calendar and Microsoft 365. Events without <code>owner:</code>/<code>visible:</code> in the description of an event stay hidden until imported. Linked calendars can be moved into a native calendar or merged with native events at any time.
          </p>
        </div>

        {connections.length === 0 ? <p className="help">No external calendars linked yet.</p> : null}
        {connections.map((conn) => {
          const cals: any[] = conn.calendars || (conn.calendar ? [conn.calendar] : []);
          const isOAuth = conn.provider === 'google' || conn.provider === 'microsoft';
          return (
            <div key={conn.id} className="panel-soft stack-sm">
              <div className="row-center" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <span>{conn.name}</span>
                    <span className="badge">{conn.provider_label || 'CalDAV'}</span>
                    {conn.last_error ? <span className="badge overdue">Sync error</span> : <span className="badge done">Connected</span>}
                  </strong>
                  <p className="help" style={{ overflowWrap: 'anywhere' }}>
                    {isOAuth ? `Signed in as ${conn.account_email || conn.username || 'account'}` : `${conn.url} · user ${conn.username}`}
                    {' · '}syncs every {formatSyncInterval(conn.sync_interval_seconds)}
                    {conn.next_sync_at
                      ? new Date(conn.next_sync_at).getTime() <= Date.now()
                        ? ' · next sync due now'
                        : ` · next sync ${fmtDateTime(conn.next_sync_at, 'UTC')}`
                      : ' · next sync due shortly'}
                    {conn.last_sync_at ? ` · last sync ${fmtDateTime(conn.last_sync_at, 'UTC')}` : ' · not synced yet'}
                    {conn.last_error ? ` · ${conn.last_error}` : ''}
                  </p>
                </div>
              </div>
              <div className="chips">
                <button type="button" className="btn btn-ghost btn-sm" disabled={syncingConn === conn.id || cals.length === 0} onClick={() => void syncConnection(conn.id)}>
                  <RefreshCw size={14} style={syncingConn === conn.id ? { animation: 'spin 1s linear infinite' } : undefined} /> {syncingConn === conn.id ? 'Syncing…' : 'Sync account'}
                </button>
                {confirmConn === conn.id ? (
                  <>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeConnection(conn.id)}>
                      {isOAuth ? 'Disconnect account? Its calendars leave Oppidum' : 'Remove connection? Its events leave Oppidum'}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmConn(null)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmConn(conn.id)}>
                    <Unplug size={14} /> {isOAuth ? 'Disconnect account' : 'Remove connection'}
                  </button>
                )}
              </div>
              {cals.length === 0 ? null : (
                <div className="stack-sm">
                  {cals.map((cal) => (
                    <div key={cal.id} className="queue-row" style={{ padding: '10px 12px', borderTop: '1px solid var(--line)' }}>
                      <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <span className="chip-dot" style={{ background: cal.color || 'var(--teal)' }} />
                        {cal.name}
                        <span className="badge">{cal.event_count || 0} events</span>
                        {defaultCalId === cal.id ? <span className="badge lemon">Default</span> : null}
                      </strong>
                      <div className="chips">
                        <button type="button" className="btn btn-ghost btn-sm" disabled={syncingCal === cal.id} onClick={() => void syncCalendar(cal.id)}>
                          <RefreshCw size={14} style={syncingCal === cal.id ? { animation: 'spin 1s linear infinite' } : undefined} /> {syncingCal === cal.id ? 'Syncing…' : 'Sync now'}
                        </button>
                        {confirmMerge === cal.id ? (
                          <>
                            <button type="button" className="btn btn-secondary btn-sm" disabled={mergingId === cal.id} onClick={() => void makePrimaryCalendar(cal.id)}>
                              {mergingId === cal.id ? 'Moving native events…' : 'Confirm: make primary & move native events here'}
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmMerge(null)}>
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmMerge(cal.id)}>
                            Make primary &amp; merge native
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={calendars.length === 0}
                          title={calendars.length === 0 ? 'Add a native calendar first' : 'Move these events into a native calendar and stop syncing this linked calendar'}
                          onClick={() => {
                            setMoveSourceCal(cal.id);
                            setMoveTargetNative(defaultCalId && calendars.some((c) => c.id === defaultCalId) ? defaultCalId : calendars[0]?.id || '');
                          }}
                        >
                          Move to native &amp; disconnect…
                        </button>
                        {confirmRemoveCal === cal.id ? (
                          <>
                            <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeLinkedCalendar(cal.id)}>
                              Remove calendar? Its events leave Oppidum
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmRemoveCal(null)}>
                              Keep
                            </button>
                          </>
                        ) : (
                          <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmRemoveCal(cal.id)}>
                            Remove
                          </button>
                        )}
                      </div>
                      {moveSourceCal === cal.id ? (
                        <div className="panel-warn stack-sm">
                          <strong className="small">Move events into a native calendar and disconnect this linked calendar?</strong>
                          <p className="help">
                            Every visible event in this linked calendar moves into the native calendar you choose, keeping its owner, visibility, tags, reminders, RSVPs and share links. Oppidum stops syncing it and removes it; the events in the external calendar are left untouched. Reconnecting it later would import those external events again.
                          </p>
                          <div className="field">
                            <label htmlFor={`move-target-${cal.id}`}>Native calendar</label>
                            <select id={`move-target-${cal.id}`} className="input" value={moveTargetNative} onChange={(e) => setMoveTargetNative(e.target.value)}>
                              <option value="">Choose a native calendar…</option>
                              {calendars.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="chips">
                            <button type="button" className="btn btn-danger btn-sm" disabled={!moveTargetNative || movingId === cal.id} onClick={() => void moveCalendarToNative(cal.id)}>
                              {movingId === cal.id ? 'Moving events…' : 'Move events & disconnect'}
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMoveSourceCal(null)}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
              {isOAuth ? <OAuthCalendarPicker conn={conn} onLinked={reload} /> : null}
            </div>
          );
        })}
      </section>

      <section className="panel stack">
        <div>
          <h2 className="section-title">Connect an external calendar</h2>
          <p className="help">
            Choose the provider you use — you only need to fill in one of these. Your calendar stays on that provider; Oppidum syncs events both ways using the same privacy block and import queue.
          </p>
          <p className="help">
            Google Calendar and Microsoft 365 need a one-time free app registration by your household: there is no shared Oppidum app or subscription you can sign in with. Open a provider below for the why and step-by-step instructions.
          </p>
        </div>
        <div className="chips" role="group" aria-label="External calendar provider">
          {([
            ['caldav', 'Radicale / CalDAV'],
            ['google', 'Google Calendar'],
            ['microsoft', 'Microsoft 365'],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" className={`chip ${externalProvider === id ? 'active' : ''}`} aria-pressed={externalProvider === id} onClick={() => setExternalProvider(id)}>
              {label}
            </button>
          ))}
        </div>

        {externalProvider === 'caldav' ? (
          <form className="panel-soft stack-sm" onSubmit={addCaldav}>
            <strong className="small">Radicale / CalDAV</strong>
            <p className="help" style={{ margin: 0 }}>
              Works with Radicale, Nextcloud, Fastmail and iCloud calendars (use an app-specific password where your provider requires one). Enter the calendar collection URL (ending with a slash).
            </p>
            <div className="row">
              <div className="field">
                <label htmlFor="cd-name">Connection name</label>
                <input id="cd-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Radicale" />
              </div>
              <div className="field">
                <label htmlFor="cd-cal">Calendar name in Oppidum</label>
                <input id="cd-cal" className="input" value={form.calendar_name} onChange={(e) => setForm({ ...form, calendar_name: e.target.value })} placeholder="e.g. Family" />
              </div>
            </div>
            <div className="field">
              <label htmlFor="cd-url">Calendar collection URL</label>
              <input id="cd-url" className="input" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://calendar.example/radicale/user/family/" autoCapitalize="off" spellCheck={false} />
              <p className="help">The URL of the calendar collection itself (ending with a slash), not the server home page.</p>
            </div>
            <div className="row">
              <div className="field">
                <label htmlFor="cd-user">Username</label>
                <input id="cd-user" className="input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoComplete="off" />
              </div>
              <div className="field">
                <label htmlFor="cd-pass">Password / app password</label>
                <PasswordInput id="cd-pass" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" />
              </div>
            </div>
            <div className="field">
              <span className="label">Colour</span>
              <ColorPicker value={form.color} onChange={(c) => setForm({ ...form, color: c })} />
            </div>
            <label className="check-row" style={{ alignItems: 'flex-start' }}>
              <input
                type="checkbox"
                style={{ marginTop: 4 }}
                checked={form.make_primary}
                onChange={(e) => {
                  primaryTouched.current = true;
                  setForm({ ...form, make_primary: e.target.checked });
                }}
              />
              <span>Make this the main calendar and merge native events</span>
            </label>
            <p className="help">
              New events will default to this linked calendar. Existing events from your native calendars are moved here with their owner/visible/tags block written into the notes, and native calendars left empty are removed along with their feeds. An event that fails to move stays in its native calendar. You can also do this later from the calendar&apos;s “Make primary &amp; merge native” button.
            </p>
            {formError ? <p className="auth-error">{formError}</p> : null}
            <p className="help">Credentials are stored encrypted on the server and only used for sync. Create a dedicated calendar user with access to just this calendar where you can.</p>
            <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busyConn}>
              {busyConn ? 'Testing connection…' : 'Connect external calendar'}
            </button>
          </form>
        ) : selectedOAuth ? (
          <div className="panel-soft stack-sm">
            <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              <Cloud size={15} /> {selectedOAuth.name}
              {selectedOAuth.configured ? <span className="badge done">Configured</span> : <span className="badge">Not set up</span>}
              {selectedEnvManaged ? <span className="badge lemon">Server env</span> : null}
            </strong>
            <OAuthSetupNotes provider={selectedOAuth.provider} />
            <div className="field">
              <label htmlFor={`oauth-redirect-${selectedOAuth.provider}`}>Redirect URI (copy into the provider app)</label>
              <div className="row" style={{ alignItems: 'center' }}>
                <input id={`oauth-redirect-${selectedOAuth.provider}`} className="input" readOnly value={selectedOAuth.redirect_uri} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, minWidth: 0 }} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyText(selectedOAuth.redirect_uri)}>
                  <Copy size={14} />
                </button>
              </div>
            </div>
            {!selectedEnvManaged ? (
              <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: 1, minWidth: 150 }}>
                  <label htmlFor={`oauth-id-${selectedOAuth.provider}`}>Client ID</label>
                  <input
                    id={`oauth-id-${selectedOAuth.provider}`}
                    className="input"
                    value={selectedOAuthForm.client_id}
                    onChange={(e) => setOauthForms({ ...oauthForms, [selectedOAuth.provider]: { ...selectedOAuthForm, client_id: e.target.value } })}
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                </div>
                <div className="field" style={{ flex: 1, minWidth: 150 }}>
                  <label htmlFor={`oauth-secret-${selectedOAuth.provider}`}>Client secret</label>
                  <PasswordInput
                    id={`oauth-secret-${selectedOAuth.provider}`}
                    value={selectedOAuthForm.client_secret}
                    placeholder={selectedOAuth.has_secret ? 'Saved — leave blank to keep' : 'Paste client secret'}
                    onChange={(e) => setOauthForms({ ...oauthForms, [selectedOAuth.provider]: { ...selectedOAuthForm, client_secret: e.target.value } })}
                    autoComplete="new-password"
                  />
                </div>
                {selectedOAuth.provider === 'microsoft' ? (
                  <div className="field" style={{ flex: '0 1 160px', minWidth: 120 }}>
                    <label htmlFor={`oauth-tenant-${selectedOAuth.provider}`}>Tenant</label>
                    <input
                      id={`oauth-tenant-${selectedOAuth.provider}`}
                      className="input"
                      value={selectedOAuthForm.tenant}
                      onChange={(e) => setOauthForms({ ...oauthForms, [selectedOAuth.provider]: { ...selectedOAuthForm, tenant: e.target.value } })}
                      placeholder="common"
                      autoCapitalize="off"
                      spellCheck={false}
                    />
                  </div>
                ) : null}
                <button type="button" className="btn btn-ghost btn-sm" disabled={busyProvider === selectedOAuth.provider || !selectedOAuthForm.client_id.trim()} onClick={() => void saveProvider(selectedOAuth)}>
                  Save app settings
                </button>
              </div>
            ) : (
              <p className="help" style={{ margin: 0 }}>Client credentials are configured through server environment variables.</p>
            )}
            <div className="chips">
              <button type="button" className="btn btn-secondary btn-sm" disabled={!selectedOAuth.configured || busyProvider === selectedOAuth.provider} onClick={() => void connectProvider(selectedOAuth)}>
                <Link2 size={14} /> {selectedOAuth.configured ? `Connect ${selectedOAuth.name}` : 'Add app settings first'}
              </button>
            </div>
          </div>
        ) : (
          <p className="help">Loading provider settings…</p>
        )}
      </section>

      <FeedsTab />
    </div>
  );
}

function DisplaysTab() {
  const { bootstrap } = useApp();
  const demo = !!bootstrap?.demo?.enabled;
  const [pairings, setPairings] = useState<any[]>([]);
  const [displays, setDisplays] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [photoSources, setPhotoSources] = useState<any[]>([]);
  const [photoForm, setPhotoForm] = useState({ name: '', base_url: '', api_key: '' });
  const [photoBusy, setPhotoBusy] = useState(false);
  const [confirmPhotoSource, setConfirmPhotoSource] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [confirmDevice, setConfirmDevice] = useState<string | null>(null);
  const [editingDisplay, setEditingDisplay] = useState<any | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string; slug: string } | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [moveDevice, setMoveDevice] = useState<{ profileId: string; deviceId: string; target: string } | null>(null);

  const reload = useCallback(async () => {
    const [p, d, m, ps] = await Promise.all([
      adminApi('/api/admin/display-pairings'),
      adminApi('/api/admin/displays'),
      adminApi('/api/admin/members'),
      adminApi('/api/admin/photo-sources'),
    ]);
    if (p.ok) setPairings(p.data.pairings || []);
    if (d.ok) setDisplays(d.data.displays || []);
    if (m.ok) setMembers((m.data.members || []).filter((x: any) => x.active && x.kind === 'adult'));
    if (ps.ok) setPhotoSources(ps.data.sources || []);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const revokeDisplay = async (id: string) => {
    setBusy(`display:${id}`);
    const res = await adminApi(`/api/admin/displays/${id}`, { method: 'DELETE' });
    setBusy(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not revoke that display.'), 'error');
      return;
    }
    toast('All screens revoked', 'success');
    setConfirmRevoke(null);
    await reload();
  };
  const revokeDevice = async (profileId: string, deviceId: string) => {
    setBusy(`device:${deviceId}`);
    const res = await adminApi(`/api/admin/displays/${profileId}/devices/${deviceId}`, { method: 'DELETE' });
    setBusy(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not revoke that screen.'), 'error');
      return;
    }
    toast('Screen revoked', 'success');
    setConfirmDevice(null);
    await reload();
  };
  const saveRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renaming) return;
    setRenameBusy(true);
    const res = await adminApi(`/api/admin/displays/${renaming.id}`, {
      method: 'PATCH',
      body: { name: renaming.name.trim(), slug: renaming.slug.trim() },
    });
    setRenameBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not update that display.'), 'error');
      return;
    }
    toast('Display updated', 'success');
    setRenaming(null);
    await reload();
  };
  const moveScreen = async () => {
    if (!moveDevice || !moveDevice.target) return;
    setBusy(`move:${moveDevice.deviceId}`);
    const res = await adminApi(`/api/admin/displays/${moveDevice.profileId}/devices/${moveDevice.deviceId}/move`, {
      method: 'POST',
      body: { profile_id: moveDevice.target },
    });
    setBusy(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not move that screen.'), 'error');
      return;
    }
    toast('Screen moved', 'success');
    setMoveDevice(null);
    await reload();
  };
  const connectPhotoSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!photoForm.base_url.trim() || !photoForm.api_key.trim()) return;
    setPhotoBusy(true);
    const res = await adminApi('/api/admin/photo-sources', {
      method: 'POST',
      body: { provider: 'immich', name: photoForm.name.trim() || undefined, base_url: photoForm.base_url.trim(), api_key: photoForm.api_key.trim() },
    });
    setPhotoBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not connect that Immich server.'), 'error');
      return;
    }
    toast('Immich photo source connected', 'success');
    setPhotoForm({ name: '', base_url: '', api_key: '' });
    await reload();
  };
  const removePhotoSource = async (id: string) => {
    setBusy(`photo-source:${id}`);
    const res = await adminApi(`/api/admin/photo-sources/${id}`, { method: 'DELETE' });
    setBusy(null);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not remove that photo source.'), 'error');
      return;
    }
    toast('Photo source removed', 'success');
    setConfirmPhotoSource(null);
    await reload();
  };

  if (editingDisplay) {
    return (
      <BoardEditor
        display={editingDisplay}
        onClose={() => setEditingDisplay(null)}
        onSaved={reload}
      />
    );
  }

  return (
    <div className="stack">
      <section className="panel stack">
        <div>
          <h2 className="section-title">Displays</h2>
          <p className="help">
            Big Screen is built into Oppidum: pair a TV, kiosk or spare screen and build its boards here. Each display has a name, slug and boards, and one or more screens can show it. Screens run in a sandboxed frame with a read-only token — they cannot see admin data, edit anything or access Oppidum’s sign-in tokens.
          </p>
          <p className="help">
            A screen gets a read-only token scoped to the display’s <strong>household view</strong> (only items shared with all adults) or a chosen member’s view (as a regular member, never admin). Open a display’s slug link like <code>/display/kitchen</code> on another screen to request adding it to that display (display links always start with <code>/display/</code> — there is no short <code>/kitchen</code> address). Rename displays or change slugs without disconnecting screens; revoke one screen or all screens at any time.
          </p>
          {demo ? (
            <DemoDisabledNote>
              Demo mode: <strong>Edit board</strong> on the pre-paired Demo Big Screen is enabled so you can rearrange widgets, change text sizes, themes and rotation and try the pretend Immich album. Pairing, renaming, revoking and RSS feed widgets are disabled; changes reset with the demo.
            </DemoDisabledNote>
          ) : null}
        </div>

        <div className="row-center" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong className="small">Pairing &amp; displays</strong>
          <a className="btn btn-ghost btn-sm" href="/display" target="_blank" rel="noreferrer">
            <ExternalLink size={14} /> Open display
          </a>
        </div>

        <div className="stack-sm">
          <strong className="small">Waiting for approval</strong>
          {pairings.length === 0 ? <p className="help">No display is waiting to pair. Open <code>/display</code> on the TV to get a code.</p> : null}
          {pairings.map((p) => (
            <PairingRow key={p.id} pairing={p} members={members} displays={displays} onDone={reload} />
          ))}
        </div>

        <div className="stack-sm">
          <strong className="small">Displays &amp; screens</strong>
          {displays.length === 0 ? <p className="help">No displays yet. Open <code>/display</code> on the TV to request pairing.</p> : null}
          {displays.map((d) => {
            const devices: any[] = Array.isArray(d.devices) ? d.devices : [];
            const activeDevices = devices.filter((dev) => !dev.revoked_at);
            const otherDisplays = displays.filter((x) => x.id !== d.id);
            return (
              <div key={d.id} className="panel-soft stack-sm">
                <div className="row-center" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                  <div className="data-row-main">
                    <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <Monitor size={15} /> {d.name}
                      <span className="badge">/{d.slug}</span>
                      {activeDevices.length > 0 ? <span className="badge done">{activeDevices.length} screen{activeDevices.length === 1 ? '' : 's'}</span> : <span className="badge overdue">No active screens</span>}
                      {d.board_customized ? <span className="badge lemon">Custom board</span> : null}
                    </strong>
                    <small>
                      {d.board_name || 'Default board'} · {d.view_member_name ? `Viewing as ${d.view_member_name}` : 'Household view'} · {devices.length} screen{devices.length === 1 ? '' : 's'} approved
                    </small>
                    <small>
                      Add a screen: open <a href={`/display/${d.slug}`} target="_blank" rel="noreferrer"><code>/display/{d.slug}</code></a> on it, then approve the request here.
                    </small>
                  </div>
                  <div className="chips">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingDisplay(d)}>
                      <Pencil size={14} /> Edit board
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setRenaming({ id: d.id, name: d.name, slug: d.slug })}
                    >
                      Rename
                    </button>
                    <a className="btn btn-ghost btn-sm" href={`/display/${d.slug}`} target="_blank" rel="noreferrer">
                      <ExternalLink size={14} /> Open
                    </a>
                    {activeDevices.length > 0 ? (
                      <details className="action-menu">
                        <summary className="btn btn-ghost btn-sm" aria-label={`Manage ${d.name}`}>
                          Manage <ChevronDown size={14} />
                        </summary>
                        <div className="action-menu-list">
                          {confirmRevoke === d.id ? (
                            <>
                              <button type="button" className="btn btn-danger btn-sm" disabled={busy === `display:${d.id}`} onClick={() => void revokeDisplay(d.id)}>
                                Confirm revoke all screens
                              </button>
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmRevoke(null)}>
                                Keep
                              </button>
                            </>
                          ) : (
                            <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmRevoke(d.id)}>
                              <Unplug size={14} /> Revoke all screens
                            </button>
                          )}
                        </div>
                      </details>
                    ) : null}
                  </div>
                </div>

                {renaming?.id === d.id ? (
                  <form className="stack-sm" onSubmit={saveRename} style={{ borderTop: '1px dashed var(--line)', paddingTop: 10 }}>
                    <div className="row">
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor={`display-name-${d.id}`}>Display name</label>
                        <input
                          id={`display-name-${d.id}`}
                          className="input"
                          value={renaming!.name}
                          maxLength={80}
                          onChange={(e) => setRenaming({ ...renaming!, name: e.target.value })}
                        />
                      </div>
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor={`display-slug-${d.id}`}>Slug</label>
                        <input
                          id={`display-slug-${d.id}`}
                          className="input"
                          value={renaming!.slug}
                          maxLength={40}
                          pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                          autoCapitalize="off"
                          spellCheck={false}
                          onChange={(e) => setRenaming({ ...renaming!, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
                        />
                      </div>
                    </div>
                    <p className="help" style={{ margin: 0 }}>
                      Used in the display link: <code>/display/{renaming!.slug || 'slug'}</code>. Changing the slug keeps already-paired screens connected.
                    </p>
                    <div className="chips">
                      <button type="submit" className="btn btn-primary btn-sm" disabled={renameBusy || !renaming!.name.trim() || !renaming!.slug.trim()}>
                        {renameBusy ? 'Saving…' : 'Save changes'}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRenaming(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : null}

                <div className="stack-sm" style={{ borderTop: '1px dashed var(--line)', paddingTop: 10 }}>
                  <strong className="small">Screens showing {d.name}</strong>
                  {devices.length === 0 ? (
                    <p className="help">No screens added yet. Open <code>/display/{d.slug}</code> on a screen to request pairing.</p>
                  ) : null}
                  {devices.map((dev: any) => {
                    const key = `${d.id}:${dev.id}`;
                    const isMoving = moveDevice?.profileId === d.id && moveDevice?.deviceId === dev.id;
                    return (
                      <div key={dev.id} className="data-row">
                        <div className="data-row-main">
                          <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            {dev.name}
                            {dev.revoked_at ? <span className="badge overdue">Revoked</span> : <span className="badge done">Active</span>}
                          </strong>
                          <small>
                            {dev.token_prefix}… · {dev.last_seen_at ? `last seen ${fmtDateTime(dev.last_seen_at, 'UTC')}` : 'not connected yet'}
                          </small>
                        </div>
                        {!dev.revoked_at ? (
                          <div className="chips" style={{ alignItems: 'flex-start', flexDirection: 'column' }}>
                            {isMoving ? (
                              <div className="chips">
                                <select
                                  className="input"
                                  style={{ width: 'auto' }}
                                  aria-label="Move screen to display"
                                  value={moveDevice!.target}
                                  onChange={(e) => setMoveDevice({ ...moveDevice!, target: e.target.value })}
                                >
                                  <option value="">Move to…</option>
                                  {otherDisplays.map((o) => (
                                    <option key={o.id} value={o.id}>
                                      {o.name} (/{o.slug})
                                    </option>
                                  ))}
                                </select>
                                <button type="button" className="btn btn-secondary btn-sm" disabled={!moveDevice!.target || busy === `move:${dev.id}`} onClick={() => void moveScreen()}>
                                  {busy === `move:${dev.id}` ? 'Moving…' : 'Move'}
                                </button>
                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMoveDevice(null)}>
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="chips">
                                {otherDisplays.length > 0 ? (
                                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMoveDevice({ profileId: d.id, deviceId: dev.id, target: '' })}>
                                    Move
                                  </button>
                                ) : null}
                                {confirmDevice === key ? (
                                  <>
                                    <button type="button" className="btn btn-danger btn-sm" disabled={busy === `device:${dev.id}`} onClick={() => void revokeDevice(d.id, dev.id)}>
                                      Confirm revoke screen
                                    </button>
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDevice(null)}>
                                      Keep
                                    </button>
                                  </>
                                ) : (
                                  <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmDevice(key)}>
                                    <Unplug size={14} /> Revoke screen
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <details className="provider-accordion">
          <summary>External Providers</summary>
          <div className="provider-accordion-body stack-sm">
            <details className="provider-accordion provider-accordion-nested">
              <summary>
                🖼️ Immich
                {photoSources.length > 0 ? <span className="badge">{photoSources.length} connected</span> : null}
              </summary>
              <div className="provider-accordion-body stack-sm">
                <p className="help" style={{ marginTop: 0 }}>
                  Connect a photo library so a <strong>Photos</strong> widget can pick an album. Create an API key in Immich under Account settings → API keys with the <code>album.read</code>, <code>asset.read</code> and <code>asset.view</code> permissions (Immich v4 lists album photos via metadata search, which needs asset.read, and thumbnails need asset.view), then paste it here. Keys are stored encrypted and photos are fetched through this server.
                </p>
          {photoSources.length === 0 ? <p className="help">No photo libraries connected yet.</p> : null}
          {photoSources.map((ps) => (
            <div key={ps.id} className="data-row">
              <div className="data-row-main">
                <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  🖼️ {ps.name} <span className="badge">Immich</span>
                </strong>
                <small>{ps.base_url}</small>
              </div>
              {!demo ? (
                <div className="chips">
                  {confirmPhotoSource === ps.id ? (
                    <>
                      <button type="button" className="btn btn-danger btn-sm" disabled={busy === `photo-source:${ps.id}`} onClick={() => void removePhotoSource(ps.id)}>
                        Confirm remove source?
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmPhotoSource(null)}>
                        Keep
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmPhotoSource(ps.id)}>
                      Remove
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          ))}
          {demo ? (
            <DemoDisabledNote>Demo mode offers a bundled pretend Immich album above so you can preview and edit the Photos widget — connecting or removing real photo libraries is disabled.</DemoDisabledNote>
          ) : null}
          {!demo ? (
          <form className="stack-sm" onSubmit={connectPhotoSource}>
            <strong className="small">Connect Immich</strong>
            <div className="row">
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="photo-source-name">Name (optional)</label>
                <input id="photo-source-name" className="input" value={photoForm.name} onChange={(e) => setPhotoForm({ ...photoForm, name: e.target.value })} placeholder="e.g. Home photos" maxLength={80} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label htmlFor="photo-source-url">Immich server URL</label>
                <input id="photo-source-url" className="input" type="url" value={photoForm.base_url} onChange={(e) => setPhotoForm({ ...photoForm, base_url: e.target.value })} placeholder="https://photos.example.com" autoCapitalize="off" spellCheck={false} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="photo-source-key">API key</label>
              <PasswordInput id="photo-source-key" value={photoForm.api_key} onChange={(e) => setPhotoForm({ ...photoForm, api_key: e.target.value })} placeholder="Paste Immich API key" autoComplete="new-password" />
            </div>
            <button type="submit" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={photoBusy || !photoForm.base_url.trim() || !photoForm.api_key.trim()}>
              {photoBusy ? 'Testing connection…' : 'Connect Immich'}
            </button>
          </form>
          ) : null}
              </div>
            </details>
          </div>
        </details>
      </section>
    </div>
  );
}

function PairingRow({ pairing, members, displays, onDone }: { pairing: any; members: any[]; displays: any[]; onDone: () => void | Promise<void> }) {
  const isTargeted = !!pairing.target_profile_id;
  const [name, setName] = useState(pairing.target_name ? '' : pairing.name && pairing.name !== 'Display' ? pairing.name : 'Display');
  const [view, setView] = useState('');
  const [profileId, setProfileId] = useState('');
  const [busy, setBusy] = useState(false);
  const selectedProfile = profileId ? displays.find((d) => d.id === profileId) : null;
  const approve = async () => {
    setBusy(true);
    const body: Record<string, any> = { name: name.trim() || undefined };
    if (!isTargeted) {
      if (profileId) body.profile_id = profileId;
      else body.view_member_id = view || null;
    }
    const res = await adminApi(`/api/admin/display-pairings/${pairing.id}/approve`, {
      method: 'POST',
      body,
    });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not approve that display.'), 'error');
      await onDone();
      return;
    }
    toast('Display approved — the screen will start shortly', 'success');
    await onDone();
  };
  const deny = async () => {
    setBusy(true);
    const res = await adminApi(`/api/admin/display-pairings/${pairing.id}/deny`, { method: 'POST' });
    setBusy(false);
    if (!res.ok) toast(apiError(res.data, 'Could not dismiss that pairing request.'), 'error');
    else toast('Pairing request dismissed', 'success');
    await onDone();
  };
  return (
    <div className="queue-row">
      <div className="row-center" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <strong style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="badge lemon" style={{ fontSize: '1rem', letterSpacing: '.08em' }}>{pairing.code}</span>
            {isTargeted ? `Add screen to ${pairing.target_name || 'display'}` : 'Big Screen pairing'}
            {pairing.target_slug ? <span className="badge">/{pairing.target_slug}</span> : null}
          </strong>
          <p className="help" style={{ marginTop: 4 }}>
            {isTargeted ? (
              <>
                Requested via <code>/display/{pairing.target_slug}</code>. Approving adds this screen to <strong>{pairing.target_name}</strong> and shows its boards and view. Code expires {fmtDateTime(pairing.expires_at, 'UTC')}.
              </>
            ) : (
              <>Code expires {fmtDateTime(pairing.expires_at, 'UTC')}. Create a new display, or attach this screen to an existing display to share its boards.</>
            )}
          </p>
        </div>
      </div>
      {isTargeted ? (
        <div className="field" style={{ maxWidth: 360 }}>
          <label htmlFor={`pair-name-${pairing.id}`}>Screen label (optional)</label>
          <input id={`pair-name-${pairing.id}`} className="input" value={name} maxLength={80} placeholder={`${pairing.target_name || 'Display'} screen`} onChange={(e) => setName(e.target.value)} />
        </div>
      ) : (
        <>
          <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div className="field" style={{ flex: 1, minWidth: 170 }}>
              <label htmlFor={`pair-name-${pairing.id}`}>{selectedProfile ? 'Screen label (optional)' : 'Display name'}</label>
              <input
                id={`pair-name-${pairing.id}`}
                className="input"
                value={name}
                maxLength={80}
                placeholder={selectedProfile ? `${selectedProfile.name} screen` : 'e.g. Kitchen TV'}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="field" style={{ flex: 1, minWidth: 190 }}>
              <label htmlFor={`pair-profile-${pairing.id}`}>Show boards from</label>
              <select
                id={`pair-profile-${pairing.id}`}
                className="input"
                value={profileId}
                onChange={(e) => {
                  setProfileId(e.target.value);
                  if (e.target.value) setName('');
                }}
              >
                <option value="">Create a new display</option>
                {displays.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} (/{d.slug})
                  </option>
                ))}
              </select>
            </div>
          </div>
          {selectedProfile ? (
            <p className="help" style={{ margin: 0 }}>
              This screen will share <strong>{selectedProfile.name}</strong>’s boards and view ({selectedProfile.view_member_name ? `viewing as ${selectedProfile.view_member_name}` : 'household view'}).
            </p>
          ) : (
            <div className="field" style={{ maxWidth: 360 }}>
              <label htmlFor={`pair-view-${pairing.id}`}>View</label>
              <select id={`pair-view-${pairing.id}`} className="input" value={view} onChange={(e) => setView(e.target.value)}>
                <option value="">Household view (shared with everyone)</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    View as {m.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
      )}
      <div className="chips">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void approve()}>
          <Check size={14} /> {busy ? 'Working…' : isTargeted ? `Approve for ${pairing.target_name || 'display'}` : 'Approve display'}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void deny()}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

function FeedsTab() {
  const [feeds, setFeeds] = useState<any[]>([]);
  const [calendars, setCalendars] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [calendarId, setCalendarId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const [f, c, m] = await Promise.all([adminApi('/api/admin/feeds'), adminApi('/api/admin/calendars'), adminApi('/api/admin/members')]);
    if (f.ok) setFeeds(f.data.feeds || []);
    if (c.ok) setCalendars((c.data.calendars || []).filter((x: any) => x.kind === 'native'));
    if (m.ok) setMembers((m.data.members || []).filter((x: any) => x.active && x.kind === 'adult'));
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!calendarId || !memberId) {
      toast('Pick a calendar (or All calendars) and the member whose view the feed should show.', 'error');
      return;
    }
    setBusy(true);
    const res = await adminApi('/api/admin/feeds', { method: 'POST', body: { calendar_id: calendarId, member_id: memberId } });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not create the feed.'), 'error');
      return;
    }
    toast('ICS feed created — copy the URL below', 'success');
    await reload();
  };
  const revoke = async (id: string) => {
    const res = await adminApi(`/api/admin/feeds/${id}`, { method: 'DELETE' });
    if (!res.ok) toast(apiError(res.data, 'Could not revoke the feed.'), 'error');
    else toast('Feed revoked', 'success');
    await reload();
  };

  return (
    <div className="stack">
      <section className="panel stack">
        <h2 className="section-title">ICS feeds for calendars</h2>
        <p className="help">
          A read-only subscription URL you can add to Apple Calendar, Google Calendar or Outlook — it contains only events the chosen member can see. Create one for a native calendar or one combined feed for <strong>All calendars</strong> (native and linked). Revoke any feed at any time; the URL is the secret, so treat it like a password.
        </p>
        <form className="stack" onSubmit={create}>
          <div className="field">
            <label htmlFor="feed-cal">Calendar</label>
            <select id="feed-cal" className="input" value={calendarId} onChange={(e) => setCalendarId(e.target.value)}>
              <option value="">Choose a calendar…</option>
              <option value="all">All calendars (native + linked)</option>
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {calendars.length === 0 ? (
              <p className="help">No native calendars yet — you can still create an All calendars feed to combine linked calendars.</p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="feed-member">Show events as seen by</label>
            <select id="feed-member" className="input" value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              <option value="">Choose a member…</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.emoji} {m.name}
                  {m.role === 'admin' ? ' (admin — sees everything)' : ''}
                </option>
              ))}
            </select>
            <p className="help">Admins see every event, so picking a non-admin member gives a stricter shared-only feed.</p>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy || !calendarId || !memberId}>
            {busy ? 'Creating…' : 'Create secret feed URL'}
          </button>
        </form>
      </section>
      <section className="panel">
        <h2 className="section-title" style={{ marginBottom: 10 }}>
          Feeds
        </h2>
        {feeds.length === 0 ? <p className="help">No feeds yet.</p> : null}
        {feeds.map((f) => (
          <div key={f.id} className="queue-row" style={{ marginBottom: 8 }}>
            <div className="row-center" style={{ justifyContent: 'space-between' }}>
              <strong style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span className="chip-dot" style={{ background: f.calendar_color }} /> {f.calendar_name} · as {f.member_name}
                {f.revoked_at ? <span className="badge overdue">Revoked</span> : <span className="badge done">Active</span>}
              </strong>
            </div>
            {!f.revoked_at ? (
              <div className="row-center">
                <input className="input input-sm" readOnly value={f.url} onFocus={(e) => e.currentTarget.select()} aria-label="ICS feed URL" />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyText(f.url)}>
                  <Copy size={14} /> Copy
                </button>
                <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => void revoke(f.id)}>
                  Revoke
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </section>
    </div>
  );
}

function StatusesLabelsTab() {
  const [statuses, setStatuses] = useState<any[]>([]);
  const [labels, setLabels] = useState<any[]>([]);
  const [stName, setStName] = useState('');
  const [stColor, setStColor] = useState<string>(SWATCHES[5].value);
  const [stCat, setStCat] = useState('open');
  const [lbName, setLbName] = useState('');
  const [lbColor, setLbColor] = useState<string>(SWATCHES[0].value);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [labelEditor, setLabelEditor] = useState<any | null>(null);
  const [leName, setLeName] = useState('');
  const [leColor, setLeColor] = useState<string>(SWATCHES[0].value);
  const [confirmLabelDelete, setConfirmLabelDelete] = useState(false);
  const [labelMerge, setLabelMerge] = useState<any | null>(null);
  const [labelMergeInto, setLabelMergeInto] = useState('');
  const [confirmLabelMerge, setConfirmLabelMerge] = useState(false);

  const reload = useCallback(async () => {
    const [s, l] = await Promise.all([adminApi('/api/admin/statuses'), adminApi('/api/admin/labels')]);
    if (s.ok) setStatuses((s.data.statuses || []).sort((a: any, b: any) => a.sort - b.sort));
    if (l.ok) setLabels(l.data.labels || []);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const addStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stName.trim()) return;
    const res = await adminApi('/api/admin/statuses', { method: 'POST', body: { name: stName.trim(), color: stColor, category: stCat } });
    if (!res.ok) toast(apiError(res.data, 'Could not add that status.'), 'error');
    else toast('Status added', 'success');
    setStName('');
    await reload();
  };
  const delStatus = async (id: string) => {
    const res = await adminApi(`/api/admin/statuses/${id}`, { method: 'DELETE' });
    if (!res.ok) toast(apiError(res.data, 'Could not delete that status.'), 'error');
    else toast('Status removed — its tasks moved to another status', 'success');
    setConfirmId(null);
    await reload();
  };
  const addLabel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lbName.trim()) return;
    const res = await adminApi('/api/admin/labels', { method: 'POST', body: { name: lbName.trim(), color: lbColor } });
    if (!res.ok) toast(apiError(res.data, 'Could not add that label.'), 'error');
    else toast('Label added', 'success');
    setLbName('');
    await reload();
  };
  const delLabel = async (id: string) => {
    const res = await adminApi(`/api/admin/labels/${id}`, { method: 'DELETE' });
    if (!res.ok) toast(apiError(res.data, 'Could not delete that label.'), 'error');
    else toast('Label removed', 'success');
    setConfirmId(null);
    await reload();
  };
  const openLabelEdit = (l: any) => {
    setLeName(l.name || '');
    setLeColor(l.color || SWATCHES[0].value);
    setConfirmLabelDelete(false);
    setLabelEditor(l);
  };
  const saveLabelEdit = async () => {
    if (!labelEditor || !leName.trim()) return;
    const res = await adminApi(`/api/admin/labels/${labelEditor.id}`, {
      method: 'PATCH',
      body: { name: leName.trim(), color: leColor },
    });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not save that label.'), 'error');
      return;
    }
    toast('Label updated', 'success');
    setLabelEditor(null);
    await reload();
  };
  const removeLabelEdit = async () => {
    if (!labelEditor) return;
    const res = await adminApi(`/api/admin/labels/${labelEditor.id}`, { method: 'DELETE' });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not delete that label.'), 'error');
      return;
    }
    toast('Label removed — tasks keep everything else', 'success');
    setLabelEditor(null);
    await reload();
  };
  const mergeLabel = async () => {
    if (!labelMerge || !labelMergeInto) return;
    const target = labels.find((l) => l.id === labelMergeInto);
    const res = await adminApi(`/api/admin/labels/${labelMerge.id}/merge`, { method: 'POST', body: { into_id: labelMergeInto } });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not merge that label.'), 'error');
      return;
    }
    const d: any = res.data || {};
    toast(`Merged “${labelMerge.name}” into “${target?.name || 'label'}” — updated ${d.tasks_moved || 0} task${d.tasks_moved === 1 ? '' : 's'}`, 'success');
    setLabelMerge(null);
    setLabelMergeInto('');
    setConfirmLabelMerge(false);
    await reload();
  };

  return (
    <>
    <div className="stack">
      <section className="panel stack">
        <h2 className="section-title">Task statuses</h2>
        <p className="help">Each status maps to a behaviour: open, in progress, blocked, or done. Done statuses tick tasks off and complete repeating tasks; the rest appear as columns on the board.</p>
        <div>
          {statuses.map((s) => (
            <div key={s.id} className="data-row">
              <span className="status-dot" style={{ background: s.color }} />
              <div className="data-row-main">
                <strong>{s.name}</strong>
                <small>{s.category.replace('_', ' ')}</small>
              </div>
              {confirmId === s.id ? (
                <div className="chips">
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => void delStatus(s.id)}>
                    Delete status? Tasks will move
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmId(null)}>
                    Keep
                  </button>
                </div>
              ) : (
                <button type="button" className="btn btn-quiet-danger btn-sm" disabled={statuses.length <= 1} onClick={() => setConfirmId(s.id)}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
        <form className="panel-soft stack-sm" onSubmit={addStatus}>
          <strong className="small">Add a status</strong>
          <div className="row">
            <div className="field">
              <label htmlFor="st-new">Name</label>
              <input id="st-new" className="input" value={stName} onChange={(e) => setStName(e.target.value)} placeholder="e.g. Waiting" maxLength={40} />
            </div>
            <div className="field">
              <label htmlFor="st-cat">Behaviour</label>
              <select id="st-cat" className="input" value={stCat} onChange={(e) => setStCat(e.target.value)}>
                <option value="open">Open (default)</option>
                <option value="in_progress">In progress</option>
                <option value="blocked">Blocked</option>
                <option value="done">Done — completes the task</option>
              </select>
            </div>
          </div>
          <div className="field">
            <span className="label">Colour</span>
            <ColorPicker value={stColor} onChange={setStColor} />
          </div>
          <button type="submit" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!stName.trim()}>
            Add status
          </button>
        </form>
      </section>

      <section className="panel stack">
        <h2 className="section-title">Task labels</h2>
        <p className="help">Labels colour-code and filter tasks. They are shared across the household.</p>
        <div>
          {labels.length === 0 ? <p className="help">No labels yet.</p> : null}
          {labels.map((l) => (
            <div key={l.id} className="data-row">
              <span className="chip-dot" style={{ background: l.color }} />
              <div className="data-row-main">
                <strong style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {l.name}
                  {l.created_by && l.created_by_role !== 'admin' ? <span className="badge lemon">Member-added</span> : null}
                </strong>
                {l.created_by_name ? (
                  <small>
                    Added by {l.created_by_name}
                    {l.created_by_role && l.created_by_role !== 'admin' ? ' · member' : ''}
                  </small>
                ) : null}
              </div>
              <div className="chips">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => openLabelEdit(l)}>
                  <Pencil size={14} /> Edit
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={labels.length < 2}
                  title={labels.length < 2 ? 'Add another label to merge into' : 'Move tasks to another label'}
                  onClick={() => {
                    setLabelMerge(l);
                    setLabelMergeInto('');
                    setConfirmLabelMerge(false);
                  }}
                >
                  Merge
                </button>
                {confirmId === l.id ? (
                  <>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void delLabel(l.id)}>
                      Delete label?
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmId(null)}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmId(l.id)} aria-label={`Delete label ${l.name}`}>
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        <form className="panel-soft stack-sm" onSubmit={addLabel}>
          <strong className="small">Add a label</strong>
          <div className="field">
            <label htmlFor="lb-new">Name</label>
            <input id="lb-new" className="input" value={lbName} onChange={(e) => setLbName(e.target.value)} placeholder="e.g. School" maxLength={40} />
          </div>
          <div className="field">
            <span className="label">Colour</span>
            <ColorPicker value={lbColor} onChange={setLbColor} />
          </div>
          <button type="submit" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!lbName.trim()}>
            Add label
          </button>
        </form>
      </section>
    </div>
    <Sheet
      open={!!labelEditor}
      onClose={() => setLabelEditor(null)}
      title="Edit label"
      icon={<Pencil size={18} />}
      footer={
        <>
          {confirmLabelDelete ? (
            <>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeLabelEdit()}>
                <Trash2 size={15} /> Really delete label?
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmLabelDelete(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmLabelDelete(true)}>
              <Trash2 size={15} /> Delete label
            </button>
          )}
          <div className="toolbar-spacer" />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLabelEditor(null)}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={!leName.trim()} onClick={() => void saveLabelEdit()}>
            Save label
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="label-edit-name">Name</label>
        <input id="label-edit-name" className="input" value={leName} onChange={(e) => setLeName(e.target.value)} maxLength={40} autoFocus />
      </div>
      <div className="field">
        <span className="label">Colour</span>
        <ColorPicker value={leColor} onChange={setLeColor} />
      </div>
      <p className="help">Renaming or recolouring updates every task using this label. Deleting removes the label from tasks (they stay otherwise unchanged).</p>
    </Sheet>
    <Sheet
      open={!!labelMerge}
      onClose={() => setLabelMerge(null)}
      title={labelMerge ? `Merge “${labelMerge.name}”` : 'Merge label'}
      icon={<Pencil size={18} />}
      footer={
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLabelMerge(null)}>
            Cancel
          </button>
          <div className="toolbar-spacer" />
          {confirmLabelMerge ? (
            <>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void mergeLabel()}>
                Really merge &amp; remove “{labelMerge?.name}”?
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmLabelMerge(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-secondary btn-sm" disabled={!labelMergeInto} onClick={() => setConfirmLabelMerge(true)}>
              Merge label…
            </button>
          )}
        </>
      }
    >
      <p className="help">
        Moves every task using <strong>{labelMerge?.name}</strong> onto the label below (without duplicates), then removes <strong>{labelMerge?.name}</strong>. This cannot be undone.
      </p>
      <div className="field">
        <label htmlFor="merge-label-target">Merge into</label>
        <select
          id="merge-label-target"
          className="input"
          value={labelMergeInto}
          onChange={(e) => {
            setLabelMergeInto(e.target.value);
            setConfirmLabelMerge(false);
          }}
        >
          <option value="">Choose a label…</option>
          {labels
            .filter((l) => l.id !== labelMerge?.id)
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
        </select>
      </div>
    </Sheet>
    </>
  );
}

const CATEGORY_ICONS = ['📁', '🍳', '🔨', '🛒', '🎄', '🎁', '🧾', '🏡', '🚗', '🌱', '🧹', '📚'];

function CategoriesTab() {
  const [categories, setCategories] = useState<any[]>([]);
  const [editing, setEditing] = useState<{ mode: 'new' | 'edit'; id?: string } | null>(null);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('📁');
  const [color, setColor] = useState<string>(SWATCHES[4].value);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [mergeSource, setMergeSource] = useState<any | null>(null);
  const [mergeInto, setMergeInto] = useState('');
  const [confirmMerge, setConfirmMerge] = useState(false);

  const reload = useCallback(async () => {
    const res = await adminApi('/api/admin/categories');
    if (res.ok) setCategories(res.data.categories || []);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const openNew = () => {
    setName('');
    setIcon('📁');
    setColor(SWATCHES[4].value);
    setConfirmDelete(false);
    setEditing({ mode: 'new' });
  };
  const openEdit = (c: any) => {
    setName(c.name || '');
    setIcon(c.icon || '📁');
    setColor(c.color || SWATCHES[4].value);
    setConfirmDelete(false);
    setEditing({ mode: 'edit', id: c.id });
  };
  const save = async () => {
    if (!editing || !name.trim()) return;
    const body = { name: name.trim(), icon: icon.trim() || '📁', color };
    const res =
      editing.mode === 'new'
        ? await adminApi('/api/admin/categories', { method: 'POST', body })
        : await adminApi(`/api/admin/categories/${editing.id}`, { method: 'PATCH', body });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not save that category.'), 'error');
      return;
    }
    toast(editing.mode === 'new' ? 'Category added' : 'Category updated', 'success');
    setEditing(null);
    await reload();
  };
  const remove = async () => {
    if (!editing?.id) return;
    const res = await adminApi(`/api/admin/categories/${editing.id}`, { method: 'DELETE' });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not delete that category.'), 'error');
      return;
    }
    toast('Category removed — its tasks and list items are now uncategorised', 'success');
    setEditing(null);
    await reload();
  };
  const merge = async () => {
    if (!mergeSource || !mergeInto) return;
    const target = categories.find((c) => c.id === mergeInto);
    const res = await adminApi(`/api/admin/categories/${mergeSource.id}/merge`, { method: 'POST', body: { into_id: mergeInto } });
    if (!res.ok) {
      toast(apiError(res.data, 'Could not merge that category.'), 'error');
      return;
    }
    const d: any = res.data || {};
    toast(
      `Merged “${mergeSource.name}” into “${target?.name || 'category'}” — moved ${d.tasks_moved || 0} task${d.tasks_moved === 1 ? '' : 's'} and ${d.list_items_moved || 0} list item${d.list_items_moved === 1 ? '' : 's'}`,
      'success',
    );
    setMergeSource(null);
    setMergeInto('');
    setConfirmMerge(false);
    await reload();
  };

  return (
    <>
      <div className="stack">
        <section className="panel stack">
          <div className="section-head" style={{ alignItems: 'flex-start' }}>
            <div>
              <h2 className="section-title">
                <FolderOpen size={18} /> Categories &amp; work streams
              </h2>
              <p className="help" style={{ margin: 0 }}>
                Group tasks by work stream (e.g. Kitchen, DIY) and list items by kind (e.g. Christmas meals, Christmas presents, Normal shopping). Categories are shared across the household and available through the sync/admin APIs.
              </p>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={openNew}>
              New category
            </button>
          </div>
          {categories.length === 0 ? (
            <p className="help">No categories yet. Add things like Kitchen, DIY, Christmas meals, Christmas presents or Normal shopping.</p>
          ) : (
            <div>
              {categories.map((c) => (
                <div key={c.id} className="data-row">
                  <div className="data-row-main">
                    <strong style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '1.1rem' }} aria-hidden="true">
                        {c.icon || '📁'}
                      </span>
                      <span className="chip-dot" style={{ background: c.color }} />
                      {c.name}
                      {c.created_by && c.created_by_role !== 'admin' ? <span className="badge lemon">Member-added</span> : null}
                    </strong>
                    {c.created_by_name ? (
                      <small>
                        Added by {c.created_by_name}
                        {c.created_by_role && c.created_by_role !== 'admin' ? ' · member' : ''}
                      </small>
                    ) : null}
                  </div>
                  <div className="chips">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(c)}>
                      <Pencil size={14} /> Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={categories.length < 2}
                      title={categories.length < 2 ? 'Add another category to merge into' : 'Move tasks and list items to another category'}
                      onClick={() => {
                        setMergeSource(c);
                        setMergeInto('');
                        setConfirmMerge(false);
                      }}
                    >
                      Merge
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
      <Sheet
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.mode === 'new' ? 'New category' : 'Edit category'}
        icon={<FolderOpen size={18} />}
        footer={
          <>
            {editing?.mode === 'edit' ? (
              confirmDelete ? (
                <>
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => void remove()}>
                    <Trash2 size={15} /> Really delete category?
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>
                    Keep it
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={15} /> Delete category
                </button>
              )
            ) : null}
            <div className="toolbar-spacer" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={!name.trim()} onClick={() => void save()}>
              {editing?.mode === 'new' ? 'Create category' : 'Save category'}
            </button>
          </>
        }
      >
        <div className="field">
          <label htmlFor="category-name">Name</label>
          <input id="category-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Kitchen, DIY, Christmas presents" maxLength={60} autoFocus />
        </div>
        <div className="field">
          <label htmlFor="category-icon">Icon</label>
          <div className="row-center" style={{ alignItems: 'center', gap: 10 }}>
            <EmojiInput
              id="category-icon"
              value={icon}
              onChange={setIcon}
              ariaLabel="Category icon — one character"
              style={{ width: 60, minWidth: 60, flex: '0 0 60px', height: 44, fontSize: '1.35rem' }}
            />
            <div className="chips" role="group" aria-label="Icon suggestions">
              {CATEGORY_ICONS.map((ic) => (
                <button key={ic} type="button" className={`chip ${icon === ic ? 'active' : ''}`} aria-pressed={icon === ic} onClick={() => setIcon(ic)} style={{ fontSize: '1rem', padding: '4px 9px' }}>
                  {ic}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="field">
          <span className="label">Colour</span>
          <ColorPicker value={color} onChange={setColor} />
        </div>
        <p className="help">Deleting a category leaves its tasks and list items in place, just uncategorised. Renaming or recolouring updates them everywhere.</p>
      </Sheet>
      <Sheet
        open={!!mergeSource}
        onClose={() => setMergeSource(null)}
        title={mergeSource ? `Merge “${mergeSource.name}”` : 'Merge category'}
        icon={<FolderOpen size={18} />}
        footer={
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMergeSource(null)}>
              Cancel
            </button>
            <div className="toolbar-spacer" />
            {confirmMerge ? (
              <>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => void merge()}>
                  Really merge &amp; remove “{mergeSource?.name}”?
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmMerge(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-secondary btn-sm" disabled={!mergeInto} onClick={() => setConfirmMerge(true)}>
                Merge category…
              </button>
            )}
          </>
        }
      >
        <p className="help">
          Moves every task and list item using <strong>{mergeSource?.name}</strong> onto the category you pick below, then removes <strong>{mergeSource?.name}</strong>. This cannot be undone.
        </p>
        <div className="field">
          <label htmlFor="merge-category-target">Merge into</label>
          <select
            id="merge-category-target"
            className="input"
            value={mergeInto}
            onChange={(e) => {
              setMergeInto(e.target.value);
              setConfirmMerge(false);
            }}
          >
            <option value="">Choose a category…</option>
            {categories
              .filter((c) => c.id !== mergeSource?.id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon || '📁'} {c.name}
                </option>
              ))}
          </select>
        </div>
      </Sheet>
    </>
  );
}

function SharingTab() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    const res = await adminApi('/api/admin/overview');
    if (res.ok) setEnabled(!!res.data.settings?.external_sharing_enabled);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const toggle = async (next: boolean) => {
    setBusy(true);
    const res = await adminApi('/api/admin/settings', { method: 'PATCH', body: { external_sharing_enabled: next } });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not change that setting.'), 'error');
      return;
    }
    setEnabled(next);
    toast(next ? 'External invite links are on' : 'External invite links are off', 'success');
  };
  return (
    <div className="stack">
      <section className="panel stack">
        <h2 className="section-title">
          <Shield size={18} /> Invite links for people outside the household
        </h2>
        <p className="help">
          This is <strong>off by default</strong>. When you turn it on, anyone who can see an event (its owner, people in its visible list, or an admin) can create a share link for that single event. The link is long and unguessable, and is shown only once when created — store it safely.
        </p>
        <div className="panel-warn">
          <strong className="small">What a share link lets someone do</strong>
          <ul className="help" style={{ paddingLeft: 18, margin: '6px 0 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
            <li>View that one event’s title, time, location and notes (never its visibility block).</li>
            <li>Add it to their own calendar by downloading an .ics file.</li>
            <li>RSVP by typing a name — no account needed. Their name and reply appear on the event for the household, but guests only ever see their own reply on the public page.</li>
            <li>Keep access until the link expires or someone revokes it. Links default to 30 days and can be revoked from the event.</li>
          </ul>
          <p className="help" style={{ marginTop: 8 }}>
            Only enable this if Oppidum is served over HTTPS and you’re comfortable sharing individual event details with people outside the household. It never exposes tasks, lists or other events.
          </p>
        </div>
        {enabled === null ? (
          <p className="help">Loading…</p>
        ) : (
          <label className="check-row" style={{ fontWeight: 800 }}>
            <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
            Allow event share links and guest RSVP
          </label>
        )}
        <p className="help">Current status: {enabled === null ? '…' : enabled ? 'ON — visible members can create invite links from any event.' : 'OFF — the invite link section is hidden and the server refuses new links.'}</p>
      </section>
    </div>
  );
}

function ApiDocsTab() {
  const [status, setStatus] = useState<{ enabled: boolean; active_api_keys: number; url: string; spec_url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    const res = await adminApi('/api/admin/api-docs');
    if (res.ok) setStatus(res.data);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const toggle = async (next: boolean) => {
    setBusy(true);
    const res = await adminApi('/api/admin/api-docs', { method: 'PUT', body: { enabled: next } });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not change the API docs setting.'), 'error');
      await reload();
      return;
    }
    setStatus(res.data);
    toast(next ? 'API docs are on' : 'API docs are off', 'success');
  };
  const noKeys = !!status && status.active_api_keys < 1;
  return (
    <div className="stack">
      <section className="panel stack">
        <h2 className="section-title">
          <BookOpen size={18} /> Swagger API docs
        </h2>
        <p className="help" style={{ margin: 0 }}>
          Oppidum has a full HTTP API for scripts, Home Assistant and other integrations. API keys are created per member in{' '}
          <Link to="/settings">Settings → API keys</Link> (an admin can choose a <strong>User data</strong> key or an <strong>Admin — all data</strong> key).
        </p>
        <p className="help" style={{ margin: 0 }}>
          This switch publishes an interactive Swagger UI at <code>/api/docs</code> so API developers can read and try the endpoints. It can only be switched on while at least one active API key exists, and it turns itself off automatically if the last active key is revoked.
        </p>
        {status === null ? (
          <p className="help">Loading API docs status…</p>
        ) : (
          <>
            <div className="panel-warn stack-sm">
              <strong className="small">What the switch does</strong>
              <ul className="help" style={{ paddingLeft: 18, margin: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <li>When <strong>on</strong>, anyone who can reach this Oppidum address can read the API reference and see endpoint descriptions. They still need a valid API key to read or change household data.</li>
                <li>When <strong>off</strong>, <code>/api/docs</code> returns a plain “not found” page — the reference is hidden.</li>
                <li>API keys themselves are unaffected: scripts already using a key keep working whether the docs are on or off.</li>
              </ul>
            </div>
            <label className="check-row" style={{ fontWeight: 800 }}>
              <input type="checkbox" checked={status.enabled} disabled={busy || (noKeys && !status.enabled)} onChange={(e) => void toggle(e.target.checked)} />
              Enable Swagger API docs
            </label>
            {noKeys ? (
              <p className="help" style={{ margin: 0 }}>
                No active API keys yet — <Link to="/settings">create an API key in Settings → API keys</Link> first. Once a key exists, this switch becomes available.
              </p>
            ) : (
              <p className="help" style={{ margin: 0 }}>
                {status.active_api_keys} active API key{status.active_api_keys === 1 ? '' : 's'}. Status:{' '}
                <strong>{status.enabled ? 'ON — the Swagger UI is live.' : 'OFF — the API reference is hidden.'}</strong>
              </p>
            )}
            {status.enabled ? (
              <div className="panel-soft stack-sm">
                <div className="row-center" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <a className="btn btn-primary btn-sm" href={status.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={14} /> Open API docs
                  </a>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyText(status.url)}>
                    <Copy size={14} /> Copy link
                  </button>
                </div>
                <div className="field">
                  <label htmlFor="api-docs-url">Share this link with API developers</label>
                  <input id="api-docs-url" className="input input-sm" readOnly value={status.url} onFocus={(e) => e.currentTarget.select()} />
                </div>
                <div className="field">
                  <label htmlFor="api-docs-spec">OpenAPI JSON (for code generators)</label>
                  <div className="row-center">
                    <input id="api-docs-spec" className="input input-sm" readOnly value={status.spec_url} onFocus={(e) => e.currentTarget.select()} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyText(status.spec_url)}>
                      <Copy size={14} /> Copy
                    </button>
                  </div>
                </div>
                <p className="help" style={{ margin: 0 }}>
                  Tip: on the docs page, use <strong>Authorize</strong> to paste an API key once — Swagger UI will send it with “Try it out” requests. Keys are stored hashed and can be revoked in Settings or under each member’s <strong>Devices &amp; keys</strong>.
                </p>
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}

const TZ_OPTIONS = ['Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'Europe/Rome', 'Europe/Amsterdam', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Australia/Sydney', 'Pacific/Auckland', 'Asia/Singapore', 'UTC'];

function HouseholdTab() {
  const [data, setData] = useState<any>(null);
  const [backups, setBackups] = useState<any[]>([]);
  const [name, setName] = useState('');
  const [tz, setTz] = useState('Europe/London');
  const [weatherLocation, setWeatherLocation] = useState('');
  const [evRem, setEvRem] = useState('30');
  const [taskRem, setTaskRem] = useState('60');
  const [busy, setBusy] = useState(false);
  const [weatherBusy, setWeatherBusy] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '' });
  const [pwBusy, setPwBusy] = useState(false);

  const reload = useCallback(async () => {
    const [o, b] = await Promise.all([adminApi('/api/admin/overview'), adminApi('/api/admin/backups')]);
    if (o.ok) {
      setData(o.data);
      setName(o.data.household?.name || '');
      setTz(o.data.household?.timezone || 'UTC');
      setWeatherLocation(o.data.household?.weather_location?.name || '');
      setEvRem(String(o.data.settings?.default_event_reminder ?? 30));
      setTaskRem(String(o.data.settings?.default_task_reminder ?? 60));
    }
    if (b.ok) setBackups(b.data.backups || []);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const res = await adminApi('/api/admin/settings', {
      method: 'PATCH',
      body: {
        household_name: name.trim(),
        timezone: tz,
        default_event_reminder: Math.max(0, Number(evRem) || 0),
        default_task_reminder: Math.max(0, Number(taskRem) || 0),
      },
    });
    setBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not save settings.'), 'error');
      return;
    }
    toast('Household settings saved', 'success');
    await reload();
  };
  const saveWeatherLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    setWeatherBusy(true);
    const query = weatherLocation.trim();
    const res = await adminApi('/api/admin/settings', { method: 'PATCH', body: { weather_location: query } });
    setWeatherBusy(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not save the weather location.'), 'error');
      return;
    }
    const saved = res.data?.weather_location;
    toast(saved?.name ? `Weather location set to ${saved.name}` : 'Household weather location cleared', 'success');
    await reload();
  };
  const backupNow = async () => {
    const res = await adminApi('/api/admin/backups', { method: 'POST' });
    if (!res.ok) toast(apiError(res.data, 'Backup failed.'), 'error');
    else toast('Backup created', 'success');
    await reload();
  };
  const changePw = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwBusy(true);
    const res = await adminApi('/api/admin/me/password', { method: 'POST', body: { current: pw.current, new: pw.next } });
    setPwBusy(false);
    if (!res.ok) toast(apiError(res.data, 'Could not change your password.'), 'error');
    else {
      toast('Admin password changed', 'success');
      setPw({ current: '', next: '' });
    }
  };
  const tzOptions = useMemo(() => (data?.household?.timezone && !TZ_OPTIONS.includes(data.household.timezone) ? [data.household.timezone, ...TZ_OPTIONS] : TZ_OPTIONS), [data]);

  return (
    <div className="admin-grid two">
      <div className="stack">
        <section className="panel stack">
          <h2 className="section-title">Household</h2>
          <form className="stack" onSubmit={save}>
            <div className="field">
              <label htmlFor="h-name">Household name</label>
              <input id="h-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </div>
            <div className="field">
              <label htmlFor="h-tz">Time zone</label>
              <select id="h-tz" className="input" value={tz} onChange={(e) => setTz(e.target.value)}>
                {tzOptions.map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </div>
            <div className="row">
              <div className="field">
                <label htmlFor="h-ev">Default event reminder (minutes before)</label>
                <input id="h-ev" className="input" type="number" min={0} max={10080} value={evRem} onChange={(e) => setEvRem(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="h-task">Default task reminder (minutes before)</label>
                <input id="h-task" className="input" type="number" min={0} max={10080} value={taskRem} onChange={(e) => setTaskRem(e.target.value)} />
              </div>
            </div>
            <p className="help">All-day tasks remind at 08:00 on their due date. Reminders arrive as Web Push if a phone has notifications on, and always land in the inbox.</p>
            <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy || !name.trim()}>
              {busy ? 'Saving…' : 'Save household settings'}
            </button>
          </form>
        </section>

        <section className="panel stack">
          <h2 className="section-title">Household weather location</h2>
          <form className="stack" onSubmit={saveWeatherLocation}>
            <div className="field">
              <label htmlFor="h-weather">Town or city</label>
              <input
                id="h-weather"
                className="input"
                value={weatherLocation}
                onChange={(e) => setWeatherLocation(e.target.value)}
                placeholder="e.g. Bristol"
                maxLength={120}
                autoComplete="address-level2"
              />
              <p className="help">
                Used for the Today weather line and display sunrise/sunset day/night mode. Members can override it with their own location in Settings. Leave blank and confirm to turn household weather off.
              </p>
            </div>
            <button type="submit" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={weatherBusy}>
              {weatherBusy ? 'Looking up…' : 'Confirm weather location'}
            </button>
          </form>
        </section>

        <section className="panel stack">
          <h2 className="section-title">Change admin password</h2>
          <form className="stack" onSubmit={changePw}>
            <div className="row">
              <div className="field">
                <label htmlFor="pw-cur">Current password</label>
                <PasswordInput id="pw-cur" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" />
              </div>
              <div className="field">
                <label htmlFor="pw-new">New password (10+ characters)</label>
                <PasswordInput id="pw-new" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" />
              </div>
            </div>
            <button type="submit" className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={pwBusy || !pw.current || pw.next.length < 10}>
              {pwBusy ? 'Changing…' : 'Change password'}
            </button>
          </form>
        </section>
      </div>

      <section className="panel stack">
        <div className="section-head">
          <h2 className="section-title">Backups</h2>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void backupNow()}>
            Back up now
          </button>
        </div>
        <p className="help">
          Oppidum snapshots the SQLite database automatically once a day after 02:00 household time and keeps the 14 most recent copies. Photo and file attachments live in <code>/data/oppidum/uploads</code> — include that folder in your host backups. Download a database backup here any time.
        </p>
        {backups.length === 0 ? (
          <p className="help">No backups yet — create one now or wait for the automatic daily backup.</p>
        ) : (
          <div>
            {backups.map((b) => (
              <div key={b.name} className="data-row">
                <div className="data-row-main">
                  <strong>{b.name}</strong>
                  <small>
                    {(b.size / 1024).toFixed(1)} KB · {fmtDateTime(b.created_at, 'UTC')}
                  </small>
                </div>
                <a className="btn btn-ghost btn-sm" href={`/api/admin/backups/${encodeURIComponent(b.name)}/download`}>
                  Download
                </a>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Console shell
// ---------------------------------------------------------------------------

function AdminConsole({ member, onSignedOut }: { member: MemberRecord; onSignedOut: () => void }) {
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t && TAB_ALIASES[t]) return TAB_ALIASES[t];
      if (t && TABS.some(([id]) => id === t)) return t as Tab;
    } catch {
      /* ignore */
    }
    return 'overview';
  });
  const go = (t: Tab) => {
    setTab(t);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', t);
      window.history.replaceState(null, '', url.toString());
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    const handler = () => onSignedOut();
    window.addEventListener('oppidum-admin-unauthorized', handler);
    return () => window.removeEventListener('oppidum-admin-unauthorized', handler);
  }, [onSignedOut]);

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const oauth = url.searchParams.get('oauth');
      if (!oauth) return;
      if (oauth === 'connected') toast('Calendar account connected — choose which calendars to link', 'success');
      else if (oauth === 'error') toast('Could not connect that calendar account. Check the app settings and try again.', 'error');
      for (const key of ['oauth', 'reason', 'provider', 'connection_id']) url.searchParams.delete(key);
      window.history.replaceState(null, '', url.toString());
    } catch {
      /* ignore */
    }
  }, []);

  const signOut = async () => {
    await adminApi('/api/admin/logout', { method: 'POST' });
    onSignedOut();
  };

  return (
    <div className="admin-shell">
      <div className="admin-top">
        <div className="brand">
          <BrandMark size={38} />
          <span>Oppidum</span>
        </div>
        <span className="badge lemon">Admin console</span>
        <div className="admin-top-actions">
          <span className="help" style={{ fontWeight: 700 }}>
            {member.emoji} {member.name}
          </span>
          <DemoSwitchUser />
          <Link to="/today" className="btn btn-ghost btn-sm">
            <ArrowLeft size={14} /> Open Oppidum
          </Link>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </div>
      <DemoBanner admin />
      <nav className="admin-tabs" aria-label="Admin sections">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => go(id)}>
            {label}
          </button>
        ))}
      </nav>
      {tab === 'overview' ? <OverviewTab onNavigate={go} /> : null}
      {tab === 'import' ? <ImportTab /> : null}
      {tab === 'members' ? <MembersTab /> : null}
      {tab === 'displays' ? <DisplaysTab /> : null}
      {tab === 'calendars' ? <CalendarsTab /> : null}
      {tab === 'statuses' ? <StatusesLabelsTab /> : null}
      {tab === 'categories' ? <CategoriesTab /> : null}
      {tab === 'sharing' ? <SharingTab /> : null}
      {tab === 'api' ? <ApiDocsTab /> : null}
      {tab === 'household' ? <HouseholdTab /> : null}
      <p className="help" style={{ marginTop: 18 }}>
        <Link to="/today">← Back to Oppidum</Link> · Admin console · {new Date().getFullYear()}
      </p>
    </div>
  );
}

export function AdminPage() {
  const [state, setState] = useState<{ loading: boolean; member: MemberRecord | null }>({ loading: true, member: null });
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/session');
        const data = await res.json();
        if (!cancelled) setState({ loading: false, member: data?.authenticated ? data.member : null });
      } catch {
        if (!cancelled) setState({ loading: false, member: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  if (state.loading) {
    return (
      <div className="centered-page">
        <div className="auth-card">
          <p className="muted">Loading admin console…</p>
        </div>
      </div>
    );
  }
  if (!state.member) return <AdminLogin onLogin={(m) => setState({ loading: false, member: m })} />;
  return <AdminConsole member={state.member} onSignedOut={() => setState({ loading: false, member: null })} />;
}

void addDaysStr;
void todayStr;
void formatEventWhen;
void STATUS_CATEGORIES;
void X;
void CalendarDays;
void Check;
