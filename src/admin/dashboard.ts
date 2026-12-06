import type { Queryable } from './audit.js';
import { AUDIT_ACTIONS } from './audit.js';
import { allDefinitions } from '../content/registry.js';
import { seesEveryQueue } from './review.js';
import { sectionsSummary, visibleSections, type SectionAccess } from './sections.js';
import { listActiveSessions } from './sessions.js';
import type { TeamPolicy } from './team.js';
import type { AdminUser } from './users.js';

/**
 * Data for the three dashboards. Every figure is a bounded SQL aggregate or a short, limited
 * list, scoped to what the viewer may see inside the query itself. Queries for one dashboard
 * run in parallel, and each dashboard stays within QUERY_BUDGET (a test enforces it).
 *
 * Counts use `now` from the caller so the numbers and the tests share one clock. Nothing here
 * reads sign-in or security events: those live only in the audit log.
 */
export const QUERY_BUDGET = 10;
export const ACTIVITY_DAYS = 14;
export const STALE_HOURS = 24;
export const FEED_SIZE = 5;
export const STRIP_SIZE = 6;
export const NOTE_PREVIEW = 120;

/** Content and review events: the only events the "latest changes" list may show. */
export const FEED_ACTIONS: readonly string[] = AUDIT_ACTIONS.filter(
  (action) => action.startsWith('content.') || action.startsWith('review.'),
);
const ACTIVITY_ACTIONS = ['content.saved', 'content.published'] as const;

const literal = (values: readonly string[]): string =>
  values.map((value) => `'${value.replace(/'/g, "''")}'`).join(', ');
/** Both lists are fixed constants from code, never input, so printing them into SQL is safe. */
const FEED_SQL = literal(FEED_ACTIONS);
const ACTIVITY_SQL = literal(ACTIVITY_ACTIONS);

/* Shared pieces --------------------------------------------------------------------------- */

export type ActivityScope =
  { kind: 'all' } | { kind: 'team'; adminId: string } | { kind: 'self'; userId: string };

export interface ActivityPoint {
  /** UTC day as YYYY-MM-DD. */
  day: string;
  count: number;
}

function scopeClause(scope: ActivityScope, column: string, params: unknown[]): string {
  if (scope.kind === 'team') {
    params.push(scope.adminId);
    const at = `$${params.length}`;
    return `AND ${column} IN (SELECT 'user:' || id::text FROM admin_users WHERE id = ${at}::uuid OR manager_id = ${at}::uuid)`;
  }
  if (scope.kind === 'self') {
    params.push(`user:${scope.userId}`);
    return `AND ${column} = $${params.length}`;
  }
  return '';
}

/** Saves and publishes per UTC day for the last 14 days, zero-filled, grouped in the database. */
export async function activitySeries(
  db: Queryable,
  scope: ActivityScope,
  now: Date,
): Promise<ActivityPoint[]> {
  const params: unknown[] = [now];
  const scopeSql = scopeClause(scope, 'a.actor', params);
  const result = await db.query(
    `WITH bounds AS (SELECT (($1::timestamptz AT TIME ZONE 'UTC')::date) AS today),
          days AS (SELECT (b.today - ${ACTIVITY_DAYS - 1} + g)::date AS day
                   FROM bounds b, generate_series(0, ${ACTIVITY_DAYS - 1}) AS g),
          counted AS (
            SELECT (a.created_at AT TIME ZONE 'UTC')::date AS day, count(*)::int AS n
            FROM audit_log a, bounds b
            WHERE a.action IN (${ACTIVITY_SQL})
              AND a.created_at >= ((b.today - ${ACTIVITY_DAYS - 1})::timestamp AT TIME ZONE 'UTC')
              AND a.created_at < ((b.today + 1)::timestamp AT TIME ZONE 'UTC')
              ${scopeSql}
            GROUP BY 1)
     SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COALESCE(c.n, 0)::int AS n
     FROM days d LEFT JOIN counted c ON c.day = d.day ORDER BY d.day`,
    params,
  );
  return result.rows.map((row) => ({ day: row.day as string, count: row.n as number }));
}

export interface FeedRow {
  id: string;
  action: string;
  actor: string;
  actorName: string;
  avatarAssetId: string | null;
  itemId: string | null;
  /** Section id from the event, or the item's own when it still exists. */
  type: string;
  slug: string;
  /** The item's current title, or empty when it has been deleted. */
  title: string;
  /** True while the item still exists, so a link can be offered. */
  exists: boolean;
  at: Date;
}

/** The newest content and review events in scope. Never sign-in or security events. */
export async function latestChanges(
  db: Queryable,
  scope: ActivityScope,
  limit = FEED_SIZE,
): Promise<FeedRow[]> {
  const params: unknown[] = [Math.min(limit, 20)];
  const scopeSql = scopeClause(scope, 'actor', params);
  const result = await db.query(
    `WITH recent AS (
       SELECT id, actor, action, entity_id, metadata, created_at FROM audit_log
       WHERE action IN (${FEED_SQL}) AND entity = 'content' ${scopeSql}
       ORDER BY id DESC LIMIT $1)
     SELECT r.id::text, r.actor, r.action, r.entity_id, r.metadata, r.created_at,
            i.title AS item_title, i.type AS item_type, (i.id IS NOT NULL) AS item_exists,
            u.display_name, u.avatar_asset_id
     FROM recent r
     LEFT JOIN content_items i ON i.id::text = r.entity_id
     LEFT JOIN admin_users u ON ('user:' || u.id::text) = r.actor
     ORDER BY r.id DESC`,
    params,
  );
  return result.rows.map((row): FeedRow => {
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    const actor = row.actor as string;
    return {
      id: row.id as string,
      action: row.action as string,
      actor,
      actorName:
        (row.display_name as string | null) ??
        (actor === 'system' ? 'The system' : 'A removed account'),
      avatarAssetId: (row.avatar_asset_id as string | null) ?? null,
      itemId: (row.entity_id as string | null) ?? null,
      type: (row.item_type as string | null) ?? String(meta.type ?? ''),
      slug: String(meta.slug ?? ''),
      title: (row.item_title as string | null) ?? '',
      exists: row.item_exists === true,
      at: row.created_at as Date,
    };
  });
}

/** Active sign-in sessions of the viewer: a count, never the events themselves. */
export async function sessionCount(db: Queryable, userId: string, now: Date): Promise<number> {
  return (await listActiveSessions(db, userId, now.getTime())).length;
}

/* Review queue ---------------------------------------------------------------------------- */

export interface WaitingStats {
  waiting: number;
  oldest: Date | null;
  /** Submissions that have waited longer than STALE_HOURS. */
  stale: number;
}

/**
 * Submissions this reviewer may decide, under the same rule as the review queue itself:
 * never their own, and under the managing-admin policy only those from their own editors.
 */
export async function waitingStats(
  db: Queryable,
  reviewer: { id: string; role: AdminUser['role'] },
  policy: TeamPolicy,
  now: Date,
): Promise<WaitingStats> {
  const params: unknown[] = [`user:${reviewer.id}`, now];
  let scope = '';
  if (policy.reviewPolicy === 'managing-admin' && !seesEveryQueue(reviewer)) {
    params.push(reviewer.id);
    scope = ' AND u.manager_id = $3';
  }
  const result = await db.query(
    `SELECT count(*)::int AS waiting, min(s.created_at) AS oldest,
            count(*) FILTER (WHERE s.created_at < $2::timestamptz - interval '${STALE_HOURS} hours')::int AS stale
     FROM content_submissions s
     JOIN content_items i ON i.id = s.item_id
     LEFT JOIN admin_users u ON ('user:' || u.id::text) = s.submitted_by
     WHERE s.status = 'pending' AND s.submitted_by <> $1${scope}`,
    params,
  );
  const row = result.rows[0] as { waiting: number; oldest: Date | null; stale: number };
  return { waiting: row.waiting, oldest: row.oldest ?? null, stale: row.stale };
}

/* Owner ----------------------------------------------------------------------------------- */

export interface SectionStatus {
  id: string;
  label: string;
  /** Items with a published version, whatever else is happening to them. */
  liveTotal: number;
  /** Published and unchanged, not in review. */
  live: number;
  /** Published with a newer draft, not in review. */
  changed: number;
  /** Drafts that were never published, not in review. */
  draft: number;
  /** Items with a pending submission. */
  inReview: number;
}

/** One row per section. The four buckets (live, changed, draft, inReview) never overlap. */
export async function sectionStatuses(db: Queryable): Promise<SectionStatus[]> {
  const result = await db.query(
    `SELECT i.type,
            count(*) FILTER (WHERE i.status = 'published')::int AS live_total,
            count(*) FILTER (WHERE NOT p.pending AND i.status = 'published' AND i.published_version = i.current_version)::int AS live,
            count(*) FILTER (WHERE NOT p.pending AND i.status = 'published' AND i.published_version <> i.current_version)::int AS changed,
            count(*) FILTER (WHERE NOT p.pending AND i.status = 'draft')::int AS draft,
            count(*) FILTER (WHERE p.pending)::int AS in_review
     FROM content_items i
     CROSS JOIN LATERAL (SELECT EXISTS (
       SELECT 1 FROM content_submissions s WHERE s.item_id = i.id AND s.status = 'pending') AS pending) p
     WHERE i.status <> 'archived' GROUP BY i.type`,
  );
  const byType = new Map(result.rows.map((row) => [row.type as string, row]));
  return allDefinitions().map((def) => {
    const row = byType.get(def.id);
    const n = (key: string): number => (row?.[key] as number | undefined) ?? 0;
    return {
      id: def.id,
      label: def.plural,
      liveTotal: n('live_total'),
      live: n('live'),
      changed: n('changed'),
      draft: n('draft'),
      inReview: n('in_review'),
    };
  });
}

export interface TeamFigures {
  owners: number;
  admins: number;
  editors: number;
  inactive: number;
  /** Active accounts other than the viewer with no authenticator and no passkey. */
  withoutTwoStep: number;
}

export async function teamFigures(db: Queryable, viewerId: string): Promise<TeamFigures> {
  const result = await db.query(
    `SELECT count(*) FILTER (WHERE role = 'owner')::int AS owners,
            count(*) FILTER (WHERE role = 'admin')::int AS admins,
            count(*) FILTER (WHERE role = 'editor')::int AS editors,
            count(*) FILTER (WHERE NOT active)::int AS inactive,
            count(*) FILTER (WHERE active AND id <> $1::uuid AND totp_enabled_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM admin_passkeys p WHERE p.user_id = admin_users.id))::int AS without_two_step
     FROM admin_users`,
    [viewerId],
  );
  const row = result.rows[0] as Record<string, number>;
  return {
    owners: row.owners as number,
    admins: row.admins as number,
    editors: row.editors as number,
    inactive: row.inactive as number,
    withoutTwoStep: row.without_two_step as number,
  };
}

export interface Person {
  id: string;
  name: string;
  active: boolean;
  role: string;
  avatarAssetId: string | null;
}

/** Up to six people for the team strip: the owner, then admins, then editors. */
export async function teamStrip(db: Queryable): Promise<Person[]> {
  const result = await db.query(
    `SELECT id, display_name, active, role, avatar_asset_id FROM admin_users
     ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, lower(display_name), email
     LIMIT ${STRIP_SIZE}`,
  );
  return result.rows.map((row) => ({
    id: row.id as string,
    name: row.display_name as string,
    active: row.active as boolean,
    role: row.role as string,
    avatarAssetId: (row.avatar_asset_id as string | null) ?? null,
  }));
}

export interface SiteFacts {
  policySaved: boolean;
  settingsPublished: boolean;
  shareImage: boolean;
  storageTested: boolean;
  hasTeam: boolean;
}

/** What the owner's checklist needs from the database, in one query. */
export async function siteFacts(db: Queryable): Promise<SiteFacts> {
  const result = await db.query(
    `SELECT
       EXISTS (SELECT 1 FROM site_settings WHERE key = 'team_settings') AS policy_saved,
       EXISTS (SELECT 1 FROM content_items WHERE type = 'site-settings' AND status = 'published') AS settings_published,
       EXISTS (SELECT 1 FROM content_items i
               JOIN content_versions v ON v.item_id = i.id AND v.version = i.current_version
               WHERE i.type = 'site-settings' AND COALESCE(v.data->>'defaultShareImage', '') <> '') AS share_image,
       COALESCE((SELECT a.metadata->>'result' = 'ok' FROM audit_log a
                 WHERE a.action = 'storage.connection_tested' ORDER BY a.id DESC LIMIT 1), false) AS storage_tested,
       EXISTS (SELECT 1 FROM admin_users WHERE role <> 'owner') AS has_team`,
  );
  const row = result.rows[0] as Record<string, boolean>;
  return {
    policySaved: row.policy_saved === true,
    settingsPublished: row.settings_published === true,
    shareImage: row.share_image === true,
    storageTested: row.storage_tested === true,
    hasTeam: row.has_team === true,
  };
}

export interface LibraryFigures {
  /** Library images (profile pictures are not counted). */
  files: number;
  /** Bytes of every stored image, which is what the storage limit counts. */
  usedBytes: number;
}

export async function libraryFigures(db: Queryable): Promise<LibraryFigures> {
  const result = await db.query(
    `SELECT count(*) FILTER (WHERE purpose = 'library')::int AS files,
            COALESCE(SUM(total_bytes), 0)::bigint AS bytes
     FROM media_assets WHERE state = 'ready'`,
  );
  return { files: result.rows[0].files as number, usedBytes: Number(result.rows[0].bytes) };
}

/* Admin ----------------------------------------------------------------------------------- */

export interface EditorStats {
  total: number;
  active: number;
  withoutTwoStep: number;
}

export async function editorStats(db: Queryable, adminId: string): Promise<EditorStats> {
  const result = await db.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE active)::int AS active,
            count(*) FILTER (WHERE active AND totp_enabled_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM admin_passkeys p WHERE p.user_id = u.id))::int AS without_two_step
     FROM admin_users u WHERE u.manager_id = $1::uuid AND u.role = 'editor'`,
    [adminId],
  );
  const row = result.rows[0] as Record<string, number>;
  return {
    total: row.total as number,
    active: row.active as number,
    withoutTwoStep: row.without_two_step as number,
  };
}

export interface EditorRow {
  id: string;
  name: string;
  active: boolean;
  avatarAssetId: string | null;
  sections: string;
  lastSignIn: Date | null;
  changesRequested: number;
}

/** The admin's editors who most need a look first: changes requested, then active ones. */
export async function editorRows(db: Queryable, adminId: string): Promise<EditorRow[]> {
  const result = await db.query(
    `SELECT u.id, u.display_name, u.active, u.last_login_at, u.avatar_asset_id, u.section_mode,
            COALESCE((SELECT array_agg(s.content_type ORDER BY s.content_type)
                      FROM admin_user_sections s WHERE s.user_id = u.id), '{}') AS sections,
            (SELECT count(*)::int FROM (
               SELECT DISTINCT ON (cs.item_id) cs.status FROM content_submissions cs
               WHERE cs.submitted_by = 'user:' || u.id::text
               ORDER BY cs.item_id, cs.created_at DESC, cs.id DESC) latest
             WHERE latest.status = 'changes_requested') AS changes
     FROM admin_users u WHERE u.manager_id = $1::uuid AND u.role = 'editor'
     ORDER BY changes DESC, u.active DESC, u.last_login_at DESC NULLS LAST, lower(u.display_name)
     LIMIT ${STRIP_SIZE}`,
    [adminId],
  );
  return result.rows.map((row): EditorRow => {
    const access: SectionAccess = {
      all: row.section_mode === 'all',
      ids: new Set(row.sections as string[]),
    };
    return {
      id: row.id as string,
      name: row.display_name as string,
      active: row.active as boolean,
      avatarAssetId: (row.avatar_asset_id as string | null) ?? null,
      sections: sectionsSummary(access, 'editor').text,
      lastSignIn: (row.last_login_at as Date | null) ?? null,
      changesRequested: row.changes as number,
    };
  });
}

/** Items from the admin's own editors whose newest submission is waiting on the editor. */
export async function teamChangesRequested(db: Queryable, adminId: string): Promise<number> {
  const result = await db.query(
    `SELECT count(*)::int AS n FROM (
       SELECT DISTINCT ON (s.item_id) s.status FROM content_submissions s
       WHERE s.submitted_by IN (SELECT 'user:' || id::text FROM admin_users WHERE manager_id = $1::uuid)
       ORDER BY s.item_id, s.created_at DESC, s.id DESC) latest
     WHERE latest.status = 'changes_requested'`,
    [adminId],
  );
  return result.rows[0].n as number;
}

/* Editor ---------------------------------------------------------------------------------- */

export interface EditorSection {
  id: string;
  label: string;
  /** Items live on the public site in this section. */
  live: number;
  /** The editor's own drafts and unpublished changes. */
  drafts: number;
  /** The editor's own submissions waiting for a decision. */
  inReview: number;
}

export async function editorSections(
  db: Queryable,
  editor: { id: string },
  access: SectionAccess,
  role: AdminUser['role'],
): Promise<EditorSection[]> {
  const visible = visibleSections(access, role);
  if (visible.length === 0) return [];
  const me = `user:${editor.id}`;
  const result = await db.query(
    `SELECT i.type,
            count(*) FILTER (WHERE i.status = 'published')::int AS live,
            count(*) FILTER (WHERE (i.created_by = $2 OR i.updated_by = $2)
              AND (i.status = 'draft' OR i.current_version IS DISTINCT FROM i.published_version))::int AS drafts,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM content_submissions s
              WHERE s.item_id = i.id AND s.status = 'pending' AND s.submitted_by = $2))::int AS in_review
     FROM content_items i WHERE i.type = ANY($1::text[]) AND i.status <> 'archived' GROUP BY i.type`,
    [visible.map((def) => def.id), me],
  );
  const byType = new Map(result.rows.map((row) => [row.type as string, row]));
  return visible.map((def) => {
    const row = byType.get(def.id);
    return {
      id: def.id,
      label: def.plural,
      live: (row?.live as number | undefined) ?? 0,
      drafts: (row?.drafts as number | undefined) ?? 0,
      inReview: (row?.in_review as number | undefined) ?? 0,
    };
  });
}

export interface DraftRow {
  id: string;
  type: string;
  title: string;
  updatedAt: Date;
}

export async function editorDrafts(
  db: Queryable,
  editor: { id: string },
  typeIds: readonly string[],
): Promise<DraftRow[]> {
  if (typeIds.length === 0) return [];
  const result = await db.query(
    `SELECT id, type, title, updated_at FROM content_items
     WHERE type = ANY($1::text[]) AND status <> 'archived' AND (created_by = $2 OR updated_by = $2)
       AND (status = 'draft' OR current_version IS DISTINCT FROM published_version)
     ORDER BY updated_at DESC, id DESC LIMIT 5`,
    [[...typeIds], `user:${editor.id}`],
  );
  return result.rows.map((row) => ({
    id: row.id as string,
    type: row.type as string,
    title: row.title as string,
    updatedAt: row.updated_at as Date,
  }));
}

export interface SubmissionRow {
  title: string;
  type: string;
  itemId: string;
  status: string;
  at: Date;
}

export async function editorSubmissions(
  db: Queryable,
  editor: { id: string },
  typeIds: readonly string[],
): Promise<SubmissionRow[]> {
  if (typeIds.length === 0) return [];
  const result = await db.query(
    `SELECT s.status, s.updated_at, i.id AS item_id, i.title, i.type
     FROM content_submissions s JOIN content_items i ON i.id = s.item_id
     WHERE s.submitted_by = $1 AND i.type = ANY($2::text[])
     ORDER BY s.updated_at DESC, s.id DESC LIMIT 5`,
    [`user:${editor.id}`, [...typeIds]],
  );
  return result.rows.map((row) => ({
    title: row.title as string,
    type: row.type as string,
    itemId: row.item_id as string,
    status: row.status as string,
    at: row.updated_at as Date,
  }));
}

export interface ChangesRequested {
  count: number;
  /** The newest few, each with a short preview of the reviewer's note. */
  items: Array<{ itemId: string; type: string; title: string; note: string }>;
}

/** Items whose newest submission came back with a request for changes. */
export async function editorChangesRequested(
  db: Queryable,
  editor: { id: string },
  typeIds: readonly string[],
): Promise<ChangesRequested> {
  if (typeIds.length === 0) return { count: 0, items: [] };
  const result = await db.query(
    `SELECT l.item_id, l.review_note, i.title, i.type, count(*) OVER ()::int AS total
     FROM (SELECT DISTINCT ON (s.item_id) s.item_id, s.status, s.review_note, s.updated_at, s.id
           FROM content_submissions s WHERE s.submitted_by = $1
           ORDER BY s.item_id, s.created_at DESC, s.id DESC) l
     JOIN content_items i ON i.id = l.item_id
     WHERE l.status = 'changes_requested' AND i.type = ANY($2::text[]) AND i.status <> 'archived'
     ORDER BY l.updated_at DESC, l.id DESC LIMIT 3`,
    [`user:${editor.id}`, [...typeIds]],
  );
  const rows = result.rows;
  return {
    count: rows.length > 0 ? (rows[0].total as number) : 0,
    items: rows.map((row) => ({
      itemId: row.item_id as string,
      type: row.type as string,
      title: row.title as string,
      note: String(row.review_note ?? '').slice(0, NOTE_PREVIEW),
    })),
  };
}

/** Counts of the editor's own submissions by status. */
export async function editorSubmissionCounts(
  db: Queryable,
  editor: { id: string },
  typeIds: readonly string[],
): Promise<Record<string, number>> {
  if (typeIds.length === 0) return {};
  const result = await db.query(
    `SELECT s.status, count(*)::int AS n FROM content_submissions s
     JOIN content_items i ON i.id = s.item_id
     WHERE s.submitted_by = $1 AND i.type = ANY($2::text[]) GROUP BY s.status`,
    [`user:${editor.id}`, [...typeIds]],
  );
  const counts: Record<string, number> = {};
  for (const row of result.rows) counts[row.status as string] = row.n as number;
  return counts;
}

/* Content hub counts ---------------------------------------------------------------------- */

export interface SectionCounts {
  id: string;
  label: string;
  draft: number;
  published: number;
  changed: number;
  inReview: number;
}

/** Per section counts used by the content hub. Unchanged from 1.4.0. */
export async function contentCounts(db: Queryable): Promise<SectionCounts[]> {
  const result = await db.query(
    `SELECT i.type,
            count(*) FILTER (WHERE i.status = 'draft')::int AS draft,
            count(*) FILTER (WHERE i.status = 'published' AND i.published_version = i.current_version)::int AS published,
            count(*) FILTER (WHERE i.status = 'published' AND i.published_version <> i.current_version)::int AS changed,
            count(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM content_submissions s WHERE s.item_id = i.id AND s.status = 'pending'))::int AS in_review
     FROM content_items i WHERE i.status <> 'archived' GROUP BY i.type`,
  );
  const byType = new Map(result.rows.map((row) => [row.type as string, row]));
  return allDefinitions().map((def) => {
    const row = byType.get(def.id);
    return {
      id: def.id,
      label: def.plural,
      draft: (row?.draft as number | undefined) ?? 0,
      published: (row?.published as number | undefined) ?? 0,
      changed: (row?.changed as number | undefined) ?? 0,
      inReview: (row?.in_review as number | undefined) ?? 0,
    };
  });
}
