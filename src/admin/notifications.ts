import type { Queryable } from './audit.js';

/**
 * In-app notifications. They are created only by server code, hold plain text only and
 * never carry field contents beyond an item title. Every read and change is scoped to the
 * signed-in person's own id in the query itself.
 */
export const NOTIFICATION_PAGE_SIZE = 20;
/** Unread notifications kept per person. The oldest unread ones beyond this are dropped. */
export const UNREAD_CAP = 200;
export const READ_RETENTION_DAYS = 60;

export interface NewNotification {
  userId: string;
  kind: string;
  title: string;
  body?: string;
  /** A path inside the admin, such as "/review". */
  link?: string;
}

export interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  createdAt: Date;
  readAt: Date | null;
}

const LINK_PATTERN = /^\/[A-Za-z0-9/_?=&-]*$/;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F]/g;

function plain(text: string, max: number): string {
  return text.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Creates one notification. Runs inside the caller's transaction when given a client. */
export async function notify(db: Queryable, input: NewNotification): Promise<void> {
  const title = plain(input.title, 120) || 'Notification';
  const link =
    input.link && LINK_PATTERN.test(input.link) && input.link.length <= 200 ? input.link : '';
  await db.query(
    `INSERT INTO admin_notifications (user_id, kind, title, body, link) VALUES ($1, $2, $3, $4, $5)`,
    [input.userId, plain(input.kind, 40) || 'general', title, plain(input.body ?? '', 300), link],
  );
  await db.query(
    `DELETE FROM admin_notifications WHERE id IN (
       SELECT id FROM admin_notifications WHERE user_id = $1 AND read_at IS NULL
       ORDER BY created_at DESC, id DESC OFFSET $2)`,
    [input.userId, UNREAD_CAP],
  );
}

export async function notifyMany(
  db: Queryable,
  userIds: readonly string[],
  input: Omit<NewNotification, 'userId'>,
): Promise<void> {
  for (const userId of new Set(userIds)) await notify(db, { ...input, userId });
}

export async function unreadCount(db: Queryable, userId: string): Promise<number> {
  const result = await db.query(
    'SELECT count(*)::int AS n FROM admin_notifications WHERE user_id = $1 AND read_at IS NULL',
    [userId],
  );
  return result.rows[0].n as number;
}

export async function listNotifications(
  db: Queryable,
  userId: string,
  page: number,
  unreadOnly = false,
): Promise<{ rows: NotificationRow[]; hasMore: boolean }> {
  const result = await db.query(
    `SELECT id, kind, title, body, link, created_at, read_at FROM admin_notifications
     WHERE user_id = $1 ${unreadOnly ? 'AND read_at IS NULL' : ''} ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
    [userId, NOTIFICATION_PAGE_SIZE + 1, (Math.max(1, page) - 1) * NOTIFICATION_PAGE_SIZE],
  );
  const rows = result.rows.map((row): NotificationRow => ({
    id: row.id as string,
    kind: row.kind as string,
    title: row.title as string,
    body: row.body as string,
    link: row.link as string,
    createdAt: row.created_at as Date,
    readAt: (row.read_at as Date | null) ?? null,
  }));
  return {
    rows: rows.slice(0, NOTIFICATION_PAGE_SIZE),
    hasMore: rows.length > NOTIFICATION_PAGE_SIZE,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marks one notification read. The person's id is part of the query, so guessing an id does nothing. */
export async function markRead(db: Queryable, userId: string, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const result = await db.query(
    'UPDATE admin_notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL',
    [id, userId],
  );
  return (result.rowCount ?? 0) === 1;
}

export async function markAllRead(db: Queryable, userId: string): Promise<number> {
  const result = await db.query(
    'UPDATE admin_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL',
    [userId],
  );
  return result.rowCount ?? 0;
}

/** Scheduled cleanup: read notifications older than 60 days go, and unread ones stay under the cap. */
export async function pruneNotifications(db: Queryable): Promise<number> {
  const old = await db.query(
    `DELETE FROM admin_notifications WHERE read_at IS NOT NULL
       AND created_at < now() - make_interval(days => $1)`,
    [READ_RETENTION_DAYS],
  );
  const over = await db.query(
    `DELETE FROM admin_notifications WHERE id IN (
       SELECT id FROM (
         SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS rn
         FROM admin_notifications WHERE read_at IS NULL) ranked
       WHERE rn > $1)`,
    [UNREAD_CAP],
  );
  return (old.rowCount ?? 0) + (over.rowCount ?? 0);
}
