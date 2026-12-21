import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck } from 'lucide-react';
import { useApp } from '../app/context';
import { relativeToNowText } from '../app/time';

export function Inbox() {
  const navigate = useNavigate();
  const { notifications, unread, markNotificationRead, markAllNotificationsRead } = useApp();
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSlot(document.getElementById('inbox-slot'));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const panel =
    open && slot ? (
      <div className="inbox-panel" id="inbox-panel" ref={panelRef} role="dialog" aria-label="Notifications">
        <div className="inbox-head">
          <strong>Inbox</strong>
          {unread > 0 ? (
            <button type="button" className="link-btn" style={{ fontSize: '0.78rem' }} onClick={() => void markAllNotificationsRead()}>
              <CheckCheck size={13} style={{ verticalAlign: '-2px' }} /> Mark all read
            </button>
          ) : null}
        </div>
        {notifications.length === 0 ? (
          <div className="omni-empty">Nothing yet. Reminders and updates will land here.</div>
        ) : (
          notifications.map((n) => (
            <button
              key={n.id}
              type="button"
              className={`inbox-item ${n.read_at ? '' : 'unread'}`}
              onClick={() => {
                if (!n.read_at) void markNotificationRead(n.id);
                setOpen(false);
                if (n.url) navigate(n.url);
              }}
            >
              <strong>{n.title}</strong>
              {n.body ? <span>{n.body}</span> : null}
              <small>{relativeToNowText(n.created_at)}</small>
            </button>
          ))
        )}
      </div>
    ) : null;

  return (
    <>
      <div ref={wrapRef}>
        <button
          type="button"
          className={`icon-btn ${unread > 0 ? 'has-badge' : ''}`}
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
          aria-expanded={open}
          aria-controls="inbox-panel"
          onClick={() => setOpen((v) => !v)}
        >
          <Bell size={19} />
        </button>
      </div>
      {panel ? createPortal(panel, slot!) : null}
    </>
  );
}
