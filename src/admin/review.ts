import type pg from 'pg';
import { writeAudit, type AuditAction } from './audit.js';
import { notify, notifyMany } from './notifications.js';
import type { AdminServices } from './services.js';
import { getTeamPolicy } from './team.js';
import { allDefinitions, getDefinition } from '../content/registry.js';
import {
  isUuid,
  lockItem,
  publishLockedVersion,
  type Ctx,
  type ItemRow,
} from '../content/store.js';
import type { ContentDefinition, FieldValue } from '../content/types.js';
import { changedFields } from '../content/validate.js';
import {
  canDecideSubmission,
  type Actor,
  type ReviewPolicy,
  type Role,
} from '../security/permissions.js';

export const NOTE_LIMIT = 500;
export const QUEUE_PAGE_SIZE = 20;

export type SubmissionStatus =
  'pending' | 'approved' | 'changes_requested' | 'rejected' | 'withdrawn' | 'superseded';

export const SUBMISSION_LABELS: Record<SubmissionStatus, string> = {
  pending: 'In review',
  approved: 'Approved',
  changes_requested: 'Changes requested',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  superseded: 'Replaced by a newer submission',
};

export interface Submission {
  id: string;
  itemId: string;
  type: string;
  itemTitle: string;
  itemSlug: string;
  itemStatus: string;
  itemPublishedVersion: number | null;
  version: number;
  submittedBy: string;
  submitterName: string;
  submitterManagerId: string | null;
  note: string;
  liveVersion: number | null;
  status: SubmissionStatus;
  decidedBy: string | null;
  decidedAt: Date | null;
  reviewNote: string;
  createdAt: Date;
  /** The live version changed since this was submitted. */
  stale: boolean;
}

export type ReviewFailure = {
  ok: false;
  status: 400 | 403 | 404 | 409;
  message: string;
  stale?: boolean;
};
export type ReviewResult<T = object> = ({ ok: true } & T) | ReviewFailure;

const fail = (status: ReviewFailure['status'], message: string, stale = false): ReviewFailure => ({
  ok: false,
  status,
  message,
  ...(stale ? { stale: true } : {}),
});

/** Raised inside a transaction to roll it back with a failure. */
class Stop extends Error {
  constructor(readonly failure: ReviewFailure) {
    super(failure.message);
  }
}

async function inTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function guarded<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<ReviewResult<{ value: T }>> {
  try {
    return { ok: true, value: await inTransaction(pool, work) };
  } catch (error) {
    if (error instanceof Stop) return error.failure;
    throw error;
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F]/g;
export const cleanNote = (raw: string): string =>
  raw.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, NOTE_LIMIT);

async function record(
  client: pg.PoolClient,
  actor: string,
  ip: string | null,
  action: AuditAction,
  item: { id: string; type: string },
  metadata: Record<string, unknown>,
): Promise<void> {
  const ok = await writeAudit(client, {
    actor,
    action,
    entity: 'content',
    entityId: item.id,
    ip,
    metadata: { type: item.type, ...metadata },
  });
  if (!ok) throw new Error('Audit event could not be written');
}

const SELECT = `
  SELECT s.id, s.item_id, s.version, s.submitted_by, s.note, s.live_version, s.status,
         s.decided_by, s.decided_at, s.review_note, s.created_at,
         i.type, i.title AS item_title, i.slug AS item_slug, i.status AS item_status,
         i.published_version AS item_published_version,
         u.display_name AS submitter_name, u.manager_id AS submitter_manager_id
  FROM content_submissions s
  JOIN content_items i ON i.id = s.item_id
  LEFT JOIN admin_users u ON ('user:' || u.id::text) = s.submitted_by`;

function toSubmission(row: Record<string, unknown>): Submission {
  const itemStatus = row.item_status as string;
  const published = (row.item_published_version as number | null) ?? null;
  const liveNow = itemStatus === 'published' ? published : null;
  const liveThen = (row.live_version as number | null) ?? null;
  return {
    id: row.id as string,
    itemId: row.item_id as string,
    type: row.type as string,
    itemTitle: row.item_title as string,
    itemSlug: row.item_slug as string,
    itemStatus,
    itemPublishedVersion: published,
    version: row.version as number,
    submittedBy: row.submitted_by as string,
    submitterName: (row.submitter_name as string | null) ?? 'Removed user',
    submitterManagerId: (row.submitter_manager_id as string | null) ?? null,
    note: row.note as string,
    liveVersion: liveThen,
    status: row.status as SubmissionStatus,
    decidedBy: (row.decided_by as string | null) ?? null,
    decidedAt: (row.decided_at as Date | null) ?? null,
    reviewNote: row.review_note as string,
    createdAt: row.created_at as Date,
    stale: row.status === 'pending' && liveNow !== liveThen,
  };
}

type Db = Pick<pg.Pool, 'query'>;

export async function getSubmission(db: Db, id: string): Promise<Submission | null> {
  if (!isUuid(id)) return null;
  const result = await db.query(`${SELECT} WHERE s.id = $1`, [id]);
  return result.rows[0] ? toSubmission(result.rows[0]) : null;
}

/* Eligibility ------------------------------------------------------------------------ */

/** The reviewers a new submission goes to under the policy. The owner is always included. */
export async function eligibleReviewers(
  db: Db,
  submitter: { actor: string; managerId: string | null },
  policy: ReviewPolicy,
): Promise<string[]> {
  const result = await db.query(
    'SELECT id, role FROM admin_users WHERE active AND id::text <> $1',
    [submitter.actor.replace(/^user:/, '')],
  );
  return result.rows
    .filter((row) =>
      canDecideSubmission({ id: row.id as string, role: row.role as Role }, submitter, policy),
    )
    .map((row) => row.id as string);
}

/* Lists ------------------------------------------------------------------------------ */

/** The SQL that limits the queue to what a reviewer may decide, evaluated in the query itself. */
function queueFilter(
  reviewer: Actor,
  policy: ReviewPolicy,
  canSeeAll: boolean,
): { sql: string; params: unknown[] } {
  const params: unknown[] = [`user:${reviewer.id}`];
  let sql = "s.status = 'pending' AND s.submitted_by <> $1";
  if (!canSeeAll && policy === 'managing-admin') {
    params.push(reviewer.id);
    sql += ` AND u.manager_id = $${params.length}`;
  }
  return { sql, params };
}

/** Whether this reviewer is exempt from the managing-admin restriction. */
export function seesEveryQueue(reviewer: Actor): boolean {
  return canDecideSubmission(reviewer, { actor: 'user:none', managerId: null }, 'managing-admin');
}

export async function queueCount(db: Db, reviewer: Actor, policy: ReviewPolicy): Promise<number> {
  const filter = queueFilter(reviewer, policy, seesEveryQueue(reviewer));
  const result = await db.query(
    `SELECT count(*)::int AS n FROM content_submissions s
     JOIN content_items i ON i.id = s.item_id
     LEFT JOIN admin_users u ON ('user:' || u.id::text) = s.submitted_by
     WHERE ${filter.sql}`,
    filter.params,
  );
  return result.rows[0].n as number;
}

export async function listQueue(
  db: Db,
  reviewer: Actor,
  policy: ReviewPolicy,
  options: { page: number; order: 'oldest' | 'newest' },
): Promise<{ rows: Submission[]; hasMore: boolean }> {
  const filter = queueFilter(reviewer, policy, seesEveryQueue(reviewer));
  const params = [
    ...filter.params,
    QUEUE_PAGE_SIZE + 1,
    (Math.max(1, options.page) - 1) * QUEUE_PAGE_SIZE,
  ];
  const direction = options.order === 'newest' ? 'DESC' : 'ASC';
  const result = await db.query(
    `${SELECT} WHERE ${filter.sql}
     ORDER BY s.created_at ${direction}, s.id ${direction}
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const rows = result.rows.map(toSubmission);
  return { rows: rows.slice(0, QUEUE_PAGE_SIZE), hasMore: rows.length > QUEUE_PAGE_SIZE };
}

/** A person's own submissions, limited to sections they can still open. */
export async function listMine(
  db: Db,
  userId: string,
  sections: { all: boolean; ids: readonly string[] },
  page: number,
): Promise<{ rows: Submission[]; hasMore: boolean }> {
  const params: unknown[] = [`user:${userId}`];
  let scope = '';
  if (!sections.all) {
    params.push([...sections.ids]);
    scope = ` AND i.type = ANY($${params.length}::text[])`;
  }
  params.push(QUEUE_PAGE_SIZE + 1, (Math.max(1, page) - 1) * QUEUE_PAGE_SIZE);
  const result = await db.query(
    `${SELECT} WHERE s.submitted_by = $1${scope}
     ORDER BY s.created_at DESC, s.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const rows = result.rows.map(toSubmission);
  return { rows: rows.slice(0, QUEUE_PAGE_SIZE), hasMore: rows.length > QUEUE_PAGE_SIZE };
}

export interface ReviewStatus {
  pending: boolean;
  changesRequested: boolean;
}

/** The newest submission outcome per item, so lists can say "In review" or "Changes requested". */
export async function reviewStatusFor(
  db: Db,
  itemIds: readonly string[],
): Promise<Map<string, ReviewStatus>> {
  const map = new Map<string, ReviewStatus>();
  if (itemIds.length === 0) return map;
  const result = await db.query(
    `SELECT DISTINCT ON (item_id) item_id, status FROM content_submissions
     WHERE item_id = ANY($1::uuid[])
     ORDER BY item_id, created_at DESC, id DESC`,
    [[...itemIds]],
  );
  for (const row of result.rows) {
    const status = row.status as string;
    // Only the newest submission counts, so an approved or withdrawn one clears an older request.
    if (status === 'pending' || status === 'changes_requested') {
      map.set(row.item_id as string, {
        pending: status === 'pending',
        changesRequested: status === 'changes_requested',
      });
    }
  }
  return map;
}

/* Submitting and withdrawing ----------------------------------------------------------- */

export interface Submitter {
  id: string;
  role: Role;
  displayName: string;
  managerId: string | null;
}

export async function submitForReview(
  svc: AdminServices,
  def: ContentDefinition,
  who: Submitter,
  itemId: string,
  version: number,
  rawNote: string,
  ip: string | null,
): Promise<ReviewResult<{ submissionId: string }>> {
  const note = cleanNote(rawNote);
  const actor = `user:${who.id}`;
  const done = await guarded(svc.pool, async (client) => {
    const item = await lockItem(client, def.id, itemId);
    if (!item) throw new Stop(fail(404, 'That item no longer exists.'));
    if (item.status === 'archived') {
      throw new Stop(fail(409, 'Archived items cannot be submitted. Restore it first.'));
    }
    const saved = await client.query(
      'SELECT 1 FROM content_versions WHERE item_id = $1 AND version = $2',
      [item.id, version],
    );
    if (!saved.rows[0]) throw new Stop(fail(404, 'That version no longer exists.'));
    if (item.status === 'published' && item.publishedVersion === version) {
      throw new Stop(fail(409, 'That version is already live.'));
    }
    const superseded = await client.query(
      `UPDATE content_submissions SET status = 'superseded', updated_at = now()
       WHERE item_id = $1 AND status = 'pending' RETURNING id`,
      [item.id],
    );
    const inserted = await client.query(
      `INSERT INTO content_submissions (item_id, version, submitted_by, note, live_version)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [item.id, version, actor, note, item.status === 'published' ? item.publishedVersion : null],
    );
    const submissionId = inserted.rows[0].id as string;
    await record(client, actor, ip, 'review.submitted', item, {
      version,
      superseded: superseded.rowCount ?? 0,
    });
    const policy = await getTeamPolicy(client);
    const reviewers = await eligibleReviewers(
      client,
      { actor, managerId: who.managerId },
      policy.reviewPolicy,
    );
    await notifyMany(client, reviewers, {
      kind: 'review.submitted',
      title: 'A submission is waiting for review',
      body: `${who.displayName} submitted "${item.title || def.singular}" in ${def.plural}.`,
      link: `/review/${submissionId}`,
    });
    return submissionId;
  });
  return done.ok ? { ok: true, submissionId: done.value } : done;
}

export async function withdrawSubmission(
  svc: AdminServices,
  who: { id: string },
  submissionId: string,
  ip: string | null,
): Promise<ReviewResult<{ typeId: string }>> {
  const peek = await getSubmission(svc.pool, submissionId);
  if (!peek || peek.submittedBy !== `user:${who.id}`)
    return fail(404, 'That submission does not exist.');
  const done = await guarded(svc.pool, async (client) => {
    const item = await lockItem(client, peek.type, peek.itemId);
    if (!item) throw new Stop(fail(404, 'That item no longer exists.'));
    const updated = await client.query(
      `UPDATE content_submissions SET status = 'withdrawn', updated_at = now()
       WHERE id = $1 AND submitted_by = $2 AND status = 'pending'`,
      [peek.id, `user:${who.id}`],
    );
    if ((updated.rowCount ?? 0) !== 1) {
      throw new Stop(fail(409, 'That submission is no longer pending.'));
    }
    await record(client, `user:${who.id}`, ip, 'review.withdrawn', item, { version: peek.version });
    return peek.type;
  });
  return done.ok ? { ok: true, typeId: done.value } : done;
}

/* Deciding ------------------------------------------------------------------------------- */

export type Decision = 'approve' | 'changes' | 'reject';

export interface DecideInput {
  note: string;
  /** Required to approve when the live version changed since the submission. */
  confirmStale: boolean;
}

export async function decideSubmission(
  svc: AdminServices,
  reviewer: Actor & { displayName: string },
  submissionId: string,
  decision: Decision,
  input: DecideInput,
  ctx: Ctx,
): Promise<ReviewResult<{ itemId: string }>> {
  const note = cleanNote(input.note);
  if (decision !== 'approve' && note.length < 1) {
    return fail(400, 'Write a note so the editor knows why.');
  }
  const peek = await getSubmission(svc.pool, submissionId);
  if (!peek) return fail(404, 'That submission does not exist.');
  const def = getDefinition(peek.type);
  if (!def) return fail(404, 'That submission does not exist.');

  const done = await guarded(svc.pool, async (client) => {
    // Lock order is always the item first, then the submission, so racing reviewers and
    // submitters can never deadlock, and only one decision can succeed.
    const item = await lockItem(client, def.id, peek.itemId);
    if (!item) throw new Stop(fail(404, 'That item no longer exists.'));
    const row = await client.query(`${SELECT} WHERE s.id = $1 FOR UPDATE OF s`, [peek.id]);
    if (!row.rows[0]) throw new Stop(fail(404, 'That submission does not exist.'));
    const sub = toSubmission(row.rows[0]);
    if (sub.status !== 'pending') {
      throw new Stop(
        fail(
          409,
          `This submission is no longer pending. Its status is now "${SUBMISSION_LABELS[sub.status].toLowerCase()}".`,
        ),
      );
    }
    const policy = await getTeamPolicy(client);
    if (
      !canDecideSubmission(
        reviewer,
        { actor: sub.submittedBy, managerId: sub.submitterManagerId },
        policy.reviewPolicy,
      )
    ) {
      throw new Stop(fail(403, 'You cannot decide on this submission.'));
    }

    const actor = `user:${reviewer.id}`;
    let status: SubmissionStatus;
    let action: AuditAction;
    if (decision === 'approve') {
      if (sub.stale && !input.confirmStale) {
        throw new Stop(
          fail(
            409,
            'The live version changed after this was submitted. Confirm that you have compared it before approving.',
            true,
          ),
        );
      }
      const published = await publishLockedVersion(client, def, ctx, item, sub.version);
      if (!published.ok) {
        throw new Stop(
          fail(
            published.kind === 'invalid' ? 400 : published.kind === 'missing' ? 404 : 409,
            published.message,
          ),
        );
      }
      status = 'approved';
      action = 'review.approved';
    } else if (decision === 'changes') {
      status = 'changes_requested';
      action = 'review.changes_requested';
    } else {
      status = 'rejected';
      action = 'review.rejected';
    }
    await client.query(
      `UPDATE content_submissions
         SET status = $2, decided_by = $3, decided_at = now(), review_note = $4, updated_at = now()
       WHERE id = $1`,
      [sub.id, status, actor, note],
    );
    await record(client, actor, ctx.ip, action, item, { version: sub.version, submission: sub.id });

    const submitterId = sub.submittedBy.replace(/^user:/, '');
    const exists = await client.query('SELECT 1 FROM admin_users WHERE id::text = $1', [
      submitterId,
    ]);
    if (exists.rows[0]) {
      const verb =
        status === 'approved'
          ? 'approved'
          : status === 'rejected'
            ? 'rejected'
            : 'sent back with changes requested';
      await notify(client, {
        userId: submitterId,
        kind: 'review.decided',
        title: `Your submission was ${verb}`,
        body: `"${item.title || def.singular}" in ${def.plural}.`,
        link: '/submissions',
      });
    }
    return item.id;
  });
  return done.ok ? { ok: true, itemId: done.value } : done;
}

/* Comparison --------------------------------------------------------------------------- */

export interface FieldComparison {
  name: string;
  label: string;
  kind: string;
  hidden: boolean;
  /** Null when the item has no live version. */
  live: string | null;
  submitted: string;
}

function show(kind: string, value: unknown): string {
  if (kind === 'boolean') return value === true ? 'Yes' : 'No';
  if (value === null || value === undefined) return '';
  return String(value as FieldValue);
}

/**
 * Every changed field with the live value and the submitted value. Plain text only:
 * markdown is shown as its source. Sensitive fields are named but never shown.
 */
export function compareVersions(
  def: ContentDefinition,
  live: Record<string, unknown> | null,
  submitted: Record<string, unknown>,
): FieldComparison[] {
  const changed = new Set(changedFields(def, live, submitted));
  return def.fields
    .filter((field) => live === null || changed.has(field.label))
    .map((field) => ({
      name: field.name,
      label: field.label,
      kind: field.kind,
      hidden: field.sensitive === true,
      live: live === null ? null : show(field.kind, live[field.name]),
      submitted: show(field.kind, submitted[field.name]),
    }))
    .filter((entry) => live !== null || entry.submitted !== '' || entry.kind === 'boolean');
}

export async function loadComparisonSource(
  db: Db,
  item: ItemRow,
  submission: Submission,
): Promise<{ live: Record<string, unknown> | null; submitted: Record<string, unknown> | null }> {
  const read = async (version: number): Promise<Record<string, unknown> | null> => {
    const result = await db.query(
      'SELECT data FROM content_versions WHERE item_id = $1 AND version = $2',
      [item.id, version],
    );
    return (result.rows[0]?.data as Record<string, unknown> | undefined) ?? null;
  };
  const liveVersion = item.status === 'published' ? item.publishedVersion : null;
  return {
    live: liveVersion !== null ? await read(liveVersion) : null,
    submitted: await read(submission.version),
  };
}

export function sectionLabel(typeId: string): string {
  return allDefinitions().find((def) => def.id === typeId)?.plural ?? typeId;
}

/** The newest submission for an item, whatever its status. */
export async function latestSubmissionFor(db: Db, itemId: string): Promise<Submission | null> {
  if (!isUuid(itemId)) return null;
  const result = await db.query(
    `${SELECT} WHERE s.item_id = $1 ORDER BY s.created_at DESC, s.id DESC LIMIT 1`,
    [itemId],
  );
  return result.rows[0] ? toSubmission(result.rows[0]) : null;
}
