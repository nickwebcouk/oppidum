import { useLiveQuery } from 'dexie-react-hooks';
import type { MemberRecord } from '@oppidum/shared';
import { db } from '../app/db';

export function useMembersMap(): Map<string, MemberRecord> {
  const members = useLiveQuery(async () => (await db.members.toArray()).filter((m) => !m.deleted_at), []) ?? [];
  return new Map(members.map((m) => [m.id, m as MemberRecord]));
}

export function MemberAvatar({
  member,
  size = 'md',
  title,
}: {
  member?: Pick<MemberRecord, 'name' | 'emoji' | 'color' | 'kind'> | null;
  size?: 'md' | 'lg';
  title?: string;
}) {
  if (!member) {
    return (
      <span className={`avatar ${size === 'lg' ? 'lg' : ''}`} style={{ background: 'var(--ink-soft)' }} title={title || 'Unknown member'}>
        ?
      </span>
    );
  }
  return (
    <span
      className={`avatar ${size === 'lg' ? 'lg' : ''} ${member.kind === 'child' ? 'child' : ''}`}
      style={{ background: member.color }}
      title={title || member.name}
      aria-label={title || member.name}
    >
      {member.emoji || member.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function AvatarStack({ ids, members, max = 3 }: { ids: string[]; members: Map<string, MemberRecord>; max?: number }) {
  const shown = ids.slice(0, max);
  const extra = ids.length - shown.length;
  if (ids.length === 0) return null;
  return (
    <span className="avatar-stack">
      {shown.map((id) => (
        <MemberAvatar key={id} member={members.get(id)} />
      ))}
      {extra > 0 ? (
        <span className="avatar" style={{ background: 'var(--ink-soft)' }} title={`${extra} more`}>
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

export function memberName(members: Map<string, MemberRecord>, id: string | null | undefined): string {
  if (!id) return 'Unassigned';
  return members.get(id)?.name || 'Unknown';
}
