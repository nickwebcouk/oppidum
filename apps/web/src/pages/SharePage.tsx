import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CalendarPlus, Clock, MapPin, Repeat, Users } from 'lucide-react';
import type { PublicShareEvent, RsvpResponse } from '@oppidum/shared';
import { BrandMark } from '../components/Brand';
import { toast } from '../app/toast';
import { describeRRule, fmtDateTime, formatEventWhen } from '../app/time';

const RSVP_LABEL: Record<RsvpResponse, string> = { yes: 'Going', maybe: 'Maybe', no: 'Can’t make it' };

export function SharePage() {
  const { token = '' } = useParams();
  const [data, setData] = useState<PublicShareEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem('oppidum_guest_name') || '';
    } catch {
      return '';
    }
  });
  const [response, setResponse] = useState<RsvpResponse>('yes');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState<{ name: string; response: RsvpResponse } | null>(null);

  const load = useCallback(async () => {
    try {
      let editToken = '';
      try {
        const savedName = localStorage.getItem('oppidum_guest_name') || '';
        if (savedName) editToken = localStorage.getItem(`oppidum_guest_edit_${token}_${savedName.toLowerCase()}`) || '';
      } catch {
        /* ignore */
      }
      const res = await fetch(`/api/public/share/${encodeURIComponent(token)}`, {
        headers: editToken ? { 'x-rsvp-edit-token': editToken } : undefined,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.error || 'This invite link isn’t available.');
        setData(null);
      } else {
        setData(body as PublicShareEvent);
        setError(null);
        const own = (body as PublicShareEvent).my_response;
        if (own) {
          setMine({ name: own.guest_name, response: own.response });
          setName(own.guest_name);
          setResponse(own.response);
          setMessage(own.message || '');
        }
      }
    } catch {
      setError('Couldn’t reach Oppidum to load this invitation.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const submitRsvp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    const guestName = name.trim();
    const editKey = `oppidum_guest_edit_${token}_${guestName.toLowerCase()}`;
    try {
      let editToken = '';
      try {
        editToken = localStorage.getItem(editKey) || '';
      } catch {
        /* ignore */
      }
      const res = await fetch(`/api/public/share/${encodeURIComponent(token)}/rsvp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: guestName, response, message: message.trim(), ...(editToken ? { edit_token: editToken } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(body?.error || 'Could not send your reply.', 'error');
        if (res.status === 410) setError(body?.error || 'This invite link is no longer active.');
        return;
      }
      try {
        localStorage.setItem('oppidum_guest_name', guestName);
        if (body?.edit_token) localStorage.setItem(editKey, String(body.edit_token));
      } catch {
        /* ignore */
      }
      setMine({ name: guestName, response });
      setMessage('');
      toast('Your reply was sent', 'success');
      await load();
    } catch {
      toast('Couldn’t reach Oppidum. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="centered-page">
        <div className="auth-card">
          <p className="muted">Loading invitation…</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="centered-page">
        <div className="auth-card" style={{ textAlign: 'center' }}>
          <BrandMark size={46} />
          <h1 style={{ marginTop: 10 }}>Invitation unavailable</h1>
          <p className="lead">{error || 'This invite link is no longer active.'}</p>
          <p className="help">Ask the person who shared it for a fresh link.</p>
        </div>
      </div>
    );
  }

  const ev = data.event;
  const tz = ev.timezone || 'UTC';
  return (
    <div className="centered-page">
      <div className="share-card">
        <div className="share-banner" style={{ ['--cal-color' as any]: '#0E8F8B' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.82rem', opacity: 0.95 }}>
            <img src="/icons/icon.svg" alt="" width={26} height={26} style={{ borderRadius: 8 }} />
            You’re invited · via Oppidum
          </div>
          <h1>{ev.title}</h1>
          <p>{formatEventWhen({ start_at: ev.start_at, end_at: ev.end_at, all_day: ev.all_day }, tz)}</p>
        </div>
        <div className="share-body">
          <div className="stack-sm">
            <div className="share-row">
              <Clock size={18} style={{ color: 'var(--teal)', flex: 'none' }} />
              <span>
                {fmtDateTime(ev.start_at, tz, ev.all_day)}
                {ev.all_day ? '' : ` – ${fmtDateTime(ev.end_at, tz, false)}`}
              </span>
            </div>
            {ev.location ? (
              <div className="share-row">
                <MapPin size={18} style={{ color: 'var(--teal)', flex: 'none' }} />
                <span>{ev.location}</span>
              </div>
            ) : null}
            {ev.rrule ? (
              <div className="share-row">
                <Repeat size={18} style={{ color: 'var(--teal)', flex: 'none' }} />
                <span>{describeRRule(ev.rrule)}</span>
              </div>
            ) : null}
          </div>

          {ev.description ? (
            <div className="panel-soft" style={{ whiteSpace: 'pre-wrap' }}>
              {ev.description}
            </div>
          ) : null}

          <a className="btn btn-primary btn-block" href={ev.ics_url}>
            <CalendarPlus size={17} /> Add to my calendar
          </a>

          <hr className="divider" />
          {mine ? (
            <div className="panel-warn">
              <strong>
                Thanks, {mine.name} — you replied “{RSVP_LABEL[mine.response]}”.
              </strong>
              <p className="help" style={{ marginTop: 4 }}>
                You can change your reply below any time before the event.
              </p>
            </div>
          ) : null}
          <form className="stack" onSubmit={submitRsvp}>
            <h2 className="section-title" style={{ fontSize: '1.08rem' }}>
              <Users size={17} /> Will you be there?
            </h2>
            <div className="field">
              <label htmlFor="rsvp-name">Your name</label>
              <input id="rsvp-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Alex" maxLength={80} required />
            </div>
            <div className="rsvp-options" role="group" aria-label="Your reply">
              {(['yes', 'maybe', 'no'] as RsvpResponse[]).map((r) => (
                <button key={r} type="button" className={`btn ${response === r ? (r === 'yes' ? 'btn-primary' : r === 'no' ? 'btn-danger' : 'btn-secondary') : 'btn-ghost'}`} aria-pressed={response === r} onClick={() => setResponse(r)}>
                  {RSVP_LABEL[r]}
                </button>
              ))}
            </div>
            <div className="field">
              <label htmlFor="rsvp-message">Message (optional)</label>
              <textarea id="rsvp-message" className="input" style={{ minHeight: 70 }} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Anything the host should know?" maxLength={500} />
            </div>
            <button type="submit" className="btn btn-secondary btn-block" disabled={busy || !name.trim()}>
              {busy ? 'Sending…' : mine ? 'Update my reply' : 'Send my reply'}
            </button>
            <p className="help" style={{ margin: 0 }}>Only you can see your reply on this page — other guests’ replies stay private to the host.</p>
          </form>

          {data.expires_at ? <p className="help">This link stops working on {fmtDateTime(data.expires_at, tz, false)}.</p> : null}
        </div>
      </div>
    </div>
  );
}
