import { useEffect, useState } from 'react';
import { Paperclip } from 'lucide-react';
import { useSyncState } from '../app/sync';
import { toast } from '../app/toast';

interface AttachmentLike {
  id: string;
  filename: string;
  mime: string;
}

/**
 * Attachments are fetched with the device token in the request header (never a
 * URL query string) and opened from a short-lived blob URL, so an uploaded
 * HTML/SVG file can never execute on the Oppidum origin.
 */
export function AttachmentView({ attachment }: { attachment: AttachmentLike }) {
  const { token } = useSyncState();
  const isImage = (attachment.mime || '').toLowerCase().startsWith('image/');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isImage || !token) {
      setPreviewUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    void (async () => {
      try {
        const res = await fetch(`/api/attachments/${encodeURIComponent(attachment.id)}`, {
          headers: { 'x-device-token': token },
        });
        if (!res.ok) return;
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setPreviewUrl(objectUrl);
      } catch {
        /* preview is optional */
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment.id, isImage, token]);

  const download = async () => {
    if (!token || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/attachments/${encodeURIComponent(attachment.id)}`, {
        headers: { 'x-device-token': token },
      });
      if (!res.ok) {
        toast('Could not open that attachment.', 'error');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = attachment.filename || 'file';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      toast('Couldn’t reach Oppidum to open that attachment.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className="attachment-thumb"
      onClick={() => void download()}
      title={attachment.filename}
      disabled={busy}
      style={{ cursor: busy ? 'wait' : 'pointer', font: 'inherit' }}
    >
      {isImage ? (
        previewUrl ? (
          <img src={previewUrl} alt={attachment.filename} loading="lazy" />
        ) : (
          <Paperclip size={16} />
        )
      ) : (
        <>
          <Paperclip size={16} /> {attachment.filename}
        </>
      )}
    </button>
  );
}
