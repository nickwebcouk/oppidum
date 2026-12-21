import type { MemberRecord } from '@oppidum/shared';

export function VisibilityPicker({
  members,
  ownerId,
  onOwnerChange,
  visibility,
  onVisibilityChange,
  visibleMemberIds,
  onVisibleIdsChange,
  ownerLabel = 'Owner',
  hint,
}: {
  members: MemberRecord[];
  ownerId: string | null;
  onOwnerChange: (id: string | null) => void;
  visibility: 'all' | 'selected';
  onVisibilityChange: (v: 'all' | 'selected') => void;
  visibleMemberIds: string[];
  onVisibleIdsChange: (ids: string[]) => void;
  ownerLabel?: string;
  hint?: string;
}) {
  const adults = members.filter((m) => m.kind === 'adult' && m.active);
  const toggle = (id: string) => {
    if (visibleMemberIds.includes(id)) onVisibleIdsChange(visibleMemberIds.filter((x) => x !== id));
    else onVisibleIdsChange([...visibleMemberIds, id]);
  };
  return (
    <>
      <div className="field">
        <label htmlFor="vis-owner">{ownerLabel}</label>
        <select id="vis-owner" className="input" value={ownerId || ''} onChange={(e) => onOwnerChange(e.target.value || null)}>
          <option value="">No owner</option>
          {members
            .filter((m) => m.active)
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.kind === 'child' ? ' (child)' : ''}
              </option>
            ))}
        </select>
      </div>
      <div className="field">
        <span className="label">Who can see it</span>
        <div className="chips" role="group" aria-label="Visibility">
          <button type="button" className={`chip ${visibility === 'all' ? 'active' : ''}`} aria-pressed={visibility === 'all'} onClick={() => onVisibilityChange('all')}>
            Everyone
          </button>
          <button
            type="button"
            className={`chip ${visibility === 'selected' ? 'active' : ''}`}
            aria-pressed={visibility === 'selected'}
            onClick={() => onVisibilityChange('selected')}
          >
            Only chosen people
          </button>
        </div>
        {visibility === 'selected' ? (
          <>
            <div className="chips" role="group" aria-label="Visible to">
              {adults.map((m) => {
                const active = visibleMemberIds.includes(m.id);
                const isOwner = ownerId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={`chip ${active || isOwner ? 'active' : ''}`}
                    aria-pressed={active || isOwner}
                    disabled={isOwner}
                    title={isOwner ? 'The owner always sees it' : undefined}
                    onClick={() => toggle(m.id)}
                  >
                    <span>{m.emoji}</span> {m.name}
                    {isOwner ? ' · owner' : ''}
                  </button>
                );
              })}
            </div>
            <p className="help">{hint || 'The owner always sees it. Admins can see everything.'}</p>
          </>
        ) : (
          <p className="help">{hint || 'Everyone in the household can see it. Admins can always see everything.'}</p>
        )}
      </div>
    </>
  );
}
