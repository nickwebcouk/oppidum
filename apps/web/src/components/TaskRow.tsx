import { Check, Clock, Flag } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { CategoryRecord, LabelRecord, StatusRecord, TaskRecord } from '@oppidum/shared';
import { toggleTaskDone } from '../app/actions';
import { useApp } from '../app/context';
import { db } from '../app/db';
import { formatTaskDue, todayStr } from '../app/time';
import { AvatarStack, useMembersMap } from './Avatar';

export function isTaskDone(task: Pick<TaskRecord, 'status_id'>, statuses: Array<Pick<StatusRecord, 'id' | 'category'>>): boolean {
  return statuses.find((s) => s.id === task.status_id)?.category === 'done';
}

export function isTaskOverdue(task: TaskRecord, statuses: Array<Pick<StatusRecord, 'id' | 'category'>>, tz: string): boolean {
  if (!task.due_at || isTaskDone(task, statuses)) return false;
  if (task.all_day) return task.due_at.slice(0, 10) < todayStr(tz);
  return new Date(task.due_at).getTime() < Date.now();
}

const PRIORITY_LABEL: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };

export function TaskRow({
  task,
  statuses,
  onOpen,
  compact,
  showCategory = true,
  showStatus = false,
}: {
  task: TaskRecord;
  statuses: StatusRecord[];
  onOpen: (id: string) => void;
  compact?: boolean;
  showCategory?: boolean;
  showStatus?: boolean;
}) {
  const { tz } = useApp();
  const members = useMembersMap();
  const labelsRaw = (useLiveQuery(() => db.labels.toArray(), []) ?? []) as LabelRecord[];
  const labels = labelsRaw.filter((l) => !l.deleted_at);
  const categoriesRaw = (useLiveQuery(() => db.categories.toArray(), []) ?? []) as CategoryRecord[];
  const categories = categoriesRaw.filter((c) => !c.deleted_at);
  const category = task.category_id ? categories.find((c) => c.id === task.category_id) : undefined;
  const status = statuses.find((s) => s.id === task.status_id);
  const done = isTaskDone(task, statuses);
  const overdue = isTaskOverdue(task, statuses, tz);
  return (
    <div className={`task-row ${done ? 'is-done' : ''}`}>
      <button
        type="button"
        className={`task-check ${done ? 'done' : ''} ${overdue ? 'overdue' : ''}`}
        aria-label={done ? `Mark “${task.title}” as not done` : `Mark “${task.title}” as done`}
        aria-pressed={done}
        onClick={() => void toggleTaskDone(task as any, statuses)}
      >
        <Check size={16} strokeWidth={3} />
      </button>
      <button type="button" className="task-main" onClick={() => onOpen(task.id)}>
        <span className="task-title">{task.title}</span>
        <span className="task-meta">
          {task.priority !== 'none' ? (
            <span className={`badge ${task.priority === 'urgent' || task.priority === 'high' ? 'overdue' : ''}`}>
              <Flag size={11} /> {PRIORITY_LABEL[task.priority] || task.priority}
            </span>
          ) : null}
          {task.due_at ? (
            <span className={`badge ${overdue ? 'overdue' : ''}`}>
              <Clock size={11} /> {formatTaskDue(task.due_at, task.all_day, tz)}
            </span>
          ) : null}
          {(task.assignees?.length || 0) > 0 ? <AvatarStack ids={task.assignees} members={members} /> : null}
          {showStatus && status ? (
            <span className="badge">
              <span className="chip-dot" style={{ background: status.color }} /> {status.name}
            </span>
          ) : null}
          {!compact && showCategory && category ? (
            <span className="badge">
              {category.icon || '📁'} {category.name}
            </span>
          ) : null}
          {!compact
            ? (task.labels || []).map((id) => {
                const label = labels.find((l) => l.id === id);
                if (!label) return null;
                return (
                  <span key={id} className="badge">
                    <span className="chip-dot" style={{ background: label.color }} /> {label.name}
                  </span>
                );
              })
            : null}
        </span>
      </button>
    </div>
  );
}
