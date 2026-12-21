import Dexie, { type Table } from 'dexie';
import type {
  AttachmentRecord,
  CalendarRecord,
  CategoryRecord,
  CommentRecord,
  EventRecord,
  LabelRecord,
  ListItemRecord,
  ListRecord,
  MemberRecord,
  RsvpRecord,
  StatusRecord,
  TaskRecord,
} from '@oppidum/shared';

export type Pending<T> = T & { _pending?: number | boolean };

export interface OutboxOp {
  op_id: string;
  entity: string;
  action: 'create' | 'update' | 'delete';
  entity_id: string;
  data?: Record<string, any>;
  base_version?: number | null;
  created_at: string;
}

export interface MetaRow {
  key: string;
  value: any;
}

export class OppidumDB extends Dexie {
  members!: Table<Pending<MemberRecord>, string>;
  statuses!: Table<Pending<StatusRecord>, string>;
  labels!: Table<Pending<LabelRecord>, string>;
  categories!: Table<Pending<CategoryRecord>, string>;
  tasks!: Table<Pending<TaskRecord>, string>;
  comments!: Table<Pending<CommentRecord>, string>;
  attachments!: Table<Pending<AttachmentRecord>, string>;
  lists!: Table<Pending<ListRecord>, string>;
  list_items!: Table<Pending<ListItemRecord>, string>;
  calendars!: Table<Pending<CalendarRecord>, string>;
  events!: Table<Pending<EventRecord>, string>;
  rsvps!: Table<Pending<RsvpRecord>, string>;
  outbox!: Table<OutboxOp, string>;
  meta!: Table<MetaRow, string>;

  constructor() {
    super('oppidum');
    this.version(1).stores({
      members: 'id, slug',
      statuses: 'id, sort',
      labels: 'id',
      tasks: 'id, status_id, parent_id, due_at, updated_at',
      comments: 'id, task_id',
      attachments: 'id, task_id',
      lists: 'id, sort',
      list_items: 'id, list_id, sort',
      calendars: 'id, sort',
      events: 'id, calendar_id, start_at',
      rsvps: 'id, event_id',
      outbox: 'op_id, created_at, entity, entity_id',
      meta: 'key',
    });
    // v2 adds shared categories/work streams (tasks and list items reference them).
    this.version(2).stores({
      categories: 'id, sort',
    });
  }
}

export const db = new OppidumDB();

export const ENTITY_TABLE: Record<string, string> = {
  task: 'tasks',
  comment: 'comments',
  list: 'lists',
  list_item: 'list_items',
  event: 'events',
  rsvp: 'rsvps',
  member: 'members',
  status: 'statuses',
  label: 'labels',
  category: 'categories',
  attachment: 'attachments',
  calendar: 'calendars',
};

export const PULL_KEY_TO_ENTITY: Record<string, string> = {
  members: 'member',
  statuses: 'status',
  labels: 'label',
  categories: 'category',
  tasks: 'task',
  comments: 'comment',
  attachments: 'attachment',
  lists: 'list',
  list_items: 'list_item',
  calendars: 'calendar',
  events: 'event',
  rsvps: 'rsvp',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function tableForEntity(entity: string): any {
  const name = ENTITY_TABLE[entity];
  return name ? (db as any)[name] : null;
}
