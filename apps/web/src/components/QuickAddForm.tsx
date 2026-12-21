import { useState } from 'react';
import { useApp } from '../app/context';
import { createCategory, createLabel } from '../app/actions';
import { toast } from '../app/toast';

/**
 * Inline "add a category / label" form for any member. New shared items sync
 * and notify admins when created by a non-admin so they can rename/merge/fix.
 */
export function QuickAddForm({
  kind,
  onCreated,
  onCancel,
}: {
  kind: 'category' | 'label';
  onCreated: (item: { id: string; name: string }) => void;
  onCancel: () => void;
}) {
  const { member } = useApp();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const title = kind === 'category' ? 'category' : 'label';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!member || !name.trim() || busy) return;
    setBusy(true);
    try {
      const rec =
        kind === 'category'
          ? await createCategory({ name: name.trim() }, member)
          : await createLabel({ name: name.trim() }, member);
      toast(member.role === 'admin' ? `${title[0]!.toUpperCase()}${title.slice(1)} added` : `${title[0]!.toUpperCase()}${title.slice(1)} added — an admin has been notified`, 'success');
      onCreated(rec);
    } catch (err) {
      toast((err instanceof Error && err.message) || `Couldn’t add that ${title}.`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="panel-soft stack-sm" onSubmit={submit}>
      <strong className="small">New {title}</strong>
      <input
        className="input input-sm"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
        }}
        placeholder={kind === 'category' ? 'e.g. Kitchen, DIY, Christmas presents' : 'e.g. School, Urgent'}
        aria-label={`New ${title} name`}
        maxLength={kind === 'category' ? 60 : 40}
        autoFocus
      />
      <p className="help" style={{ margin: 0 }}>
        {member?.role === 'admin'
          ? `The ${title} is shared across the household.`
          : `An admin will be notified so they can rename, recolour or merge it later.`}
      </p>
      <div className="chips">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>
          {busy ? 'Adding…' : `Add ${title}`}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
