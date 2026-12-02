import type { Queryable } from './audit.js';
import { allDefinitions } from '../content/registry.js';
import { queueCount, type Submission, SUBMISSION_LABELS } from './review.js';
import type { SectionAccess } from './sections.js';
import { visibleSections, sectionsSummary } from './sections.js';
import { countTeam, type TeamPolicy } from './team.js';
import type { AdminUser } from './users.js';

/** Plain numbers and short lists for the three dashboards. Every query is bounded. */

export interface SectionCounts {
  id: string;
  label: string;
  draft: number;
  published: number;
  changed: number;
  inReview: number;
}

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

const TEAM_EVENTS = [
  'auth.sign_in_failed',
  'auth.two_step_failed',
  'user.created',
  'user.role_changed',
  'user.deactivated',
  'user.deleted',
  'user.password_reset',
  'two_step.reset',
  'ownership.transferred',
  'team.policy_changed',
  'passkey.added',
  'passkey.removed',
];

export interface EventRow {
  action: string;
  actor: string;
  createdAt: Date;
}

export async function recentTeamEvents(db: Queryable, limit = 8): Promise<EventRow[]> {
  const result = await db.query(
    'SELECT action, actor, created_at FROM audit_log WHERE action = ANY($1::text[]) ORDER BY id DESC LIMIT $2',
    [TEAM_EVENTS, limit],
  );
  return result.rows.map((row) => ({
    action: row.action as string,
    actor: row.actor as string,
    createdAt: row.created_at as Date,
  }));
}

export async function oldestWaiting(db: Queryable): Promise<Date | null> {
  const result = await db.query(
    "SELECT min(created_at) AS oldest FROM content_submissions WHERE status = 'pending'",
  );
  return (result.rows[0]?.oldest as Date | null) ?? null;
}

export interface OwnerDashboard {
  counts: Awaited<ReturnType<typeof countTeam>>;
  policy: TeamPolicy;
  waiting: number;
  oldestWaiting: Date | null;
  content: SectionCounts[];
  events: EventRow[];
}

export async function ownerDashboard(
  db: Queryable,
  owner: AdminUser,
  policy: TeamPolicy,
): Promise<OwnerDashboard> {
  const [counts, waiting, oldest, content, events] = await Promise.all([
    countTeam(db),
    queueCount(db, owner, policy.reviewPolicy),
    oldestWaiting(db),
    contentCounts(db),
    recentTeamEvents(db),
  ]);
  return { counts, policy, waiting, oldestWaiting: oldest, content, events };
}

export interface EditorSummary {
  id: string;
  name: string;
  sections: string;
  lastSignIn: Date | null;
  active: boolean;
}

export interface AdminDashboard {
  waiting: number;
  editors: EditorSummary[];
  recent: Array<{ title: string; section: string; status: string; editor: string; at: Date }>;
}

export async function adminDashboard(
  db: Queryable,
  admin: AdminUser,
  policy: TeamPolicy,
  editors: AdminUser[],
  accessOf: (user: AdminUser) => Promise<SectionAccess>,
): Promise<AdminDashboard> {
  const waiting = await queueCount(db, admin, policy.reviewPolicy);
  const summaries: EditorSummary[] = [];
  for (const editor of editors) {
    summaries.push({
      id: editor.id,
      name: editor.displayName,
      sections: sectionsSummary(await accessOf(editor), editor.role).text,
      lastSignIn: editor.lastLoginAt,
      active: editor.active,
    });
  }
  const result = await db.query(
    `SELECT s.status, s.created_at, i.title, i.type, u.display_name
     FROM content_submissions s
     JOIN content_items i ON i.id = s.item_id
     JOIN admin_users u ON ('user:' || u.id::text) = s.submitted_by
     WHERE u.manager_id = $1
     ORDER BY s.updated_at DESC, s.id DESC LIMIT 8`,
    [admin.id],
  );
  const labels = new Map(allDefinitions().map((def) => [def.id, def]));
  return {
    waiting,
    editors: summaries,
    recent: result.rows.map((row) => ({
      title: (row.title as string) || labels.get(row.type as string)?.singular || 'Untitled',
      section: labels.get(row.type as string)?.plural ?? (row.type as string),
      status: SUBMISSION_LABELS[row.status as Submission['status']],
      editor: row.display_name as string,
      at: row.created_at as Date,
    })),
  };
}

export interface EditorDashboard {
  sectionsText: string;
  sections: Array<{ id: string; label: string }>;
  drafts: Array<{ id: string; type: string; title: string; section: string; updatedAt: Date }>;
  submissions: Array<{
    title: string;
    section: string;
    status: string;
    statusKey: string;
    note: string;
    at: Date;
  }>;
  changesRequested: number;
}

export async function editorDashboard(
  db: Queryable,
  editor: AdminUser,
  access: SectionAccess,
): Promise<EditorDashboard> {
  const visible = visibleSections(access, editor.role);
  const ids = visible.map((def) => def.id);
  const labels = new Map(allDefinitions().map((def) => [def.id, def]));
  const drafts = await db.query(
    `SELECT id, type, title, updated_at FROM content_items
     WHERE type = ANY($1::text[]) AND status <> 'archived' AND (created_by = $2 OR updated_by = $2)
       AND (status = 'draft' OR current_version IS DISTINCT FROM published_version)
     ORDER BY updated_at DESC, id DESC LIMIT 8`,
    [ids, `user:${editor.id}`],
  );
  const subs = await db.query(
    `SELECT s.status, s.review_note, s.created_at, i.title, i.type
     FROM content_submissions s JOIN content_items i ON i.id = s.item_id
     WHERE s.submitted_by = $1 AND i.type = ANY($2::text[])
     ORDER BY s.updated_at DESC, s.id DESC LIMIT 8`,
    [`user:${editor.id}`, ids],
  );
  const open = await db.query(
    `SELECT count(*)::int AS n FROM (
       SELECT DISTINCT ON (s.item_id) s.status FROM content_submissions s JOIN content_items i ON i.id = s.item_id
       WHERE s.submitted_by = $1 AND i.type = ANY($2::text[])
       ORDER BY s.item_id, s.created_at DESC, s.id DESC) latest
     WHERE status = 'changes_requested'`,
    [`user:${editor.id}`, ids],
  );
  return {
    sectionsText: sectionsSummary(access, editor.role).text,
    sections: visible.map((def) => ({ id: def.id, label: def.plural })),
    drafts: drafts.rows.map((row) => ({
      id: row.id as string,
      type: row.type as string,
      title: (row.title as string) || labels.get(row.type as string)?.singular || 'Untitled',
      section: labels.get(row.type as string)?.plural ?? (row.type as string),
      updatedAt: row.updated_at as Date,
    })),
    submissions: subs.rows.map((row) => ({
      title: (row.title as string) || labels.get(row.type as string)?.singular || 'Untitled',
      section: labels.get(row.type as string)?.plural ?? (row.type as string),
      status: SUBMISSION_LABELS[row.status as Submission['status']],
      statusKey: row.status as string,
      note: (row.review_note as string) ?? '',
      at: row.created_at as Date,
    })),
    changesRequested: open.rows[0].n as number,
  };
}
