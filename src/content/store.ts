import { searchPage, SEARCH_BOUNDS } from '../admin/search.js';
import type pg from 'pg';
import { writeAudit, type AuditAction } from '../admin/audit.js';
import { checkSlug } from './slug.js';
import { checkImages, syncReferences } from './images.js';
import type { ContentDefinition, DisplayStatus, FieldValues, ItemStatus } from './types.js';
import { changedFields, defaultSlug, NOTE_MAX, titleOf, validateValues } from './validate.js';

export const REVISION_KEY = 'content_revision';
export const LIST_PAGE_SIZE = 25;
export const CONTENT_SEARCH_BOUND = SEARCH_BOUNDS.content;

export interface ItemRow {
  id: string;
  type: string;
  slug: string;
  status: ItemStatus;
  title: string;
  sortOrder: number;
  currentVersion: number;
  publishedVersion: number | null;
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
  archivedAt: Date | null;
}

export interface VersionRow {
  version: number;
  data: Record<string, unknown>;
  title: string;
  note: string;
  createdBy: string;
  createdAt: Date;
}

export interface Ctx {
  /** `user:<id>` or `system`. */
  actor: string;
  ip: string | null;
  maxVersions: number;
}

export type Failure = {
  ok: false;
  kind: 'invalid' | 'conflict' | 'missing' | 'refused';
  message: string;
  errors?: Record<string, string>;
};
export type Outcome<T = object> = ({ ok: true } & T) | Failure;

const fail = (
  kind: Failure['kind'],
  message: string,
  errors?: Record<string, string>,
): Failure => ({ ok: false, kind, message, ...(errors ? { errors } : {}) });

type Db = pg.Pool;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string): boolean => UUID.test(value);

function mapItem(row: Record<string, unknown>): ItemRow {
  return {
    id: row.id as string,
    type: row.type as string,
    slug: row.slug as string,
    status: row.status as ItemStatus,
    title: row.title as string,
    sortOrder: row.sort_order as number,
    currentVersion: row.current_version as number,
    publishedVersion: (row.published_version as number | null) ?? null,
    createdBy: row.created_by as string,
    updatedBy: row.updated_by as string,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
    publishedAt: (row.published_at as Date | null) ?? null,
    archivedAt: (row.archived_at as Date | null) ?? null,
  };
}

function mapVersion(row: Record<string, unknown>): VersionRow {
  return {
    version: row.version as number,
    data: row.data as Record<string, unknown>,
    title: row.title as string,
    note: row.note as string,
    createdBy: row.created_by as string,
    createdAt: row.created_at as Date,
  };
}

export function displayStatus(item: ItemRow): DisplayStatus {
  if (item.status === 'archived') return 'archived';
  if (item.status === 'draft') return 'draft';
  return item.publishedVersion === item.currentVersion ? 'published' : 'changed';
}

export const STATUS_LABELS: Record<DisplayStatus, string> = {
  draft: 'Draft',
  published: 'Published',
  changed: 'Published, unpublished changes',
  archived: 'Archived',
};

/* Transaction helper ------------------------------------------------------------------ */

async function inTransaction<T>(pool: Db, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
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

/** Raised inside a transaction to roll it back and return a failure. */
class Abort extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}

async function run<T>(
  pool: Db,
  work: (client: pg.PoolClient) => Promise<Outcome<T>>,
): Promise<Outcome<T>> {
  try {
    return await inTransaction(pool, work);
  } catch (error) {
    if (error instanceof Abort) return error.failure;
    throw error;
  }
}

export async function bumpRevision(client: pg.PoolClient): Promise<void> {
  await client.query(
    `INSERT INTO site_settings (key, value) VALUES ($1, '{"n": 1}'::jsonb)
     ON CONFLICT (key) DO UPDATE
       SET value = jsonb_build_object('n', COALESCE((site_settings.value->>'n')::bigint, 0) + 1),
           updated_at = now()`,
    [REVISION_KEY],
  );
}

async function audit(
  client: pg.PoolClient,
  ctx: Ctx,
  action: AuditAction,
  item: { id: string; type: string; slug: string },
  version: number | null,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const ok = await writeAudit(client, {
    actor: ctx.actor,
    action,
    entity: 'content',
    entityId: item.id,
    ip: ctx.ip,
    metadata: { type: item.type, slug: item.slug, ...(version ? { version } : {}), ...extra },
  });
  if (!ok) throw new Error('Audit event could not be written');
}

export async function lockItem(
  client: pg.PoolClient,
  type: string,
  id: string,
): Promise<ItemRow | null> {
  if (!isUuid(id)) return null;
  const result = await client.query(
    'SELECT * FROM content_items WHERE id = $1 AND type = $2 FOR UPDATE',
    [id, type],
  );
  return result.rows[0] ? mapItem(result.rows[0]) : null;
}

async function prune(client: pg.PoolClient, itemId: string, keep: number): Promise<void> {
  await client.query(
    `DELETE FROM content_versions
     WHERE item_id = $1
       AND version < COALESCE(
         (SELECT version FROM content_versions WHERE item_id = $1
          ORDER BY version DESC OFFSET $2 LIMIT 1), 0)
       AND version IS DISTINCT FROM (SELECT published_version FROM content_items WHERE id = $1)
       AND version <> (SELECT current_version FROM content_items WHERE id = $1)
       AND version NOT IN (
         SELECT version FROM content_submissions WHERE item_id = $1 AND status = 'pending')`,
    [itemId, Math.max(1, keep) - 1],
  );
}

/* Reads --------------------------------------------------------------------------------- */

export async function getItem(pool: Db, type: string, id: string): Promise<ItemRow | null> {
  if (!isUuid(id)) return null;
  const result = await pool.query('SELECT * FROM content_items WHERE id = $1 AND type = $2', [
    id,
    type,
  ]);
  return result.rows[0] ? mapItem(result.rows[0]) : null;
}

export async function getSingletonItem(pool: Db, def: ContentDefinition): Promise<ItemRow | null> {
  const result = await pool.query(
    'SELECT * FROM content_items WHERE type = $1 ORDER BY created_at LIMIT 1',
    [def.id],
  );
  return result.rows[0] ? mapItem(result.rows[0]) : null;
}

export async function getVersion(
  pool: Db,
  itemId: string,
  version: number,
): Promise<VersionRow | null> {
  const result = await pool.query(
    'SELECT * FROM content_versions WHERE item_id = $1 AND version = $2',
    [itemId, version],
  );
  return result.rows[0] ? mapVersion(result.rows[0]) : null;
}

export type StatusFilter = '' | 'all' | DisplayStatus;
export const STATUS_FILTERS: readonly StatusFilter[] = [
  '',
  'all',
  'draft',
  'published',
  'changed',
  'archived',
];

export async function listItems(
  pool: Db,
  def: ContentDefinition,
  filter: { q: string; status: StatusFilter; page: number },
): Promise<{ rows: ItemRow[]; hasMore: boolean; truncated: boolean }> {
  const params: unknown[] = [def.id];
  const where = ['type = $1'];
  switch (filter.status) {
    case '':
      where.push("status <> 'archived'");
      break;
    case 'draft':
      where.push("status = 'draft'");
      break;
    case 'published':
      where.push("status = 'published' AND published_version = current_version");
      break;
    case 'changed':
      where.push("status = 'published' AND published_version <> current_version");
      break;
    case 'archived':
      where.push("status = 'archived'");
      break;
    default:
      break;
  }
  const order =
    def.order === 'manual' ? 'sort_order ASC, created_at ASC, id ASC' : 'created_at DESC, id DESC';
  if (filter.q) {
    // Search: the most recently updated items of this section, ranked in application code.
    params.push(CONTENT_SEARCH_BOUND + 1);
    const result = await pool.query(
      `SELECT * FROM content_items WHERE ${where.join(' AND ')}
       ORDER BY updated_at DESC, id DESC LIMIT $${params.length}`,
      params,
    );
    const all = result.rows.map(mapItem);
    return searchPage(
      all.slice(0, CONTENT_SEARCH_BOUND),
      filter.q,
      (item) => ({ primary: item.title, secondary: item.slug }),
      filter.page,
      LIST_PAGE_SIZE,
      all.length <= CONTENT_SEARCH_BOUND,
    );
  }
  params.push(LIST_PAGE_SIZE + 1, (Math.max(1, filter.page) - 1) * LIST_PAGE_SIZE);
  const result = await pool.query(
    `SELECT * FROM content_items WHERE ${where.join(' AND ')}
     ORDER BY ${order} LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const rows = result.rows.map(mapItem);
  return {
    rows: rows.slice(0, LIST_PAGE_SIZE),
    hasMore: rows.length > LIST_PAGE_SIZE,
    truncated: false,
  };
}

/** Counts per display status for one section, for the content hub. Archived items are left out. */
export async function countByStatus(
  pool: Db,
  typeId: string,
): Promise<{ live: number; drafts: number }> {
  const result = await pool.query(
    `SELECT count(*) FILTER (WHERE status = 'published')::int AS live,
            count(*) FILTER (WHERE status = 'draft')::int AS drafts
     FROM content_items WHERE type = $1`,
    [typeId],
  );
  return { live: result.rows[0].live as number, drafts: result.rows[0].drafts as number };
}

export interface HistoryRow extends VersionRow {
  changed: string[];
  isCurrent: boolean;
  isPublished: boolean;
}

export async function listHistory(
  pool: Db,
  def: ContentDefinition,
  item: ItemRow,
  page: number,
): Promise<{ rows: HistoryRow[]; hasMore: boolean }> {
  const offset = (Math.max(1, page) - 1) * LIST_PAGE_SIZE;
  const result = await pool.query(
    `SELECT * FROM content_versions WHERE item_id = $1
     ORDER BY version DESC LIMIT $2 OFFSET $3`,
    [item.id, LIST_PAGE_SIZE + 2, offset],
  );
  const all = result.rows.map(mapVersion);
  const shown = all.slice(0, LIST_PAGE_SIZE);
  const rows = shown.map((row, index) => {
    const previous = all[index + 1] ?? null;
    return {
      ...row,
      changed: previous ? changedFields(def, previous.data, row.data) : [],
      isCurrent: row.version === item.currentVersion,
      isPublished: row.version === item.publishedVersion,
    };
  });
  const countAfter = await pool.query(
    'SELECT count(*)::int AS n FROM content_versions WHERE item_id = $1',
    [item.id],
  );
  return { rows, hasMore: offset + LIST_PAGE_SIZE < (countAfter.rows[0].n as number) };
}

export async function readRevision(pool: Pick<Db, 'query'>): Promise<number> {
  const result = await pool.query('SELECT value FROM site_settings WHERE key = $1', [REVISION_KEY]);
  const n = Number(result.rows[0]?.value?.n ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/* Writes -------------------------------------------------------------------------------- */

export interface SaveInput {
  values: Record<string, unknown>;
  /** Empty means "use the default". Ignored when the slug is locked. */
  slug: string;
  note: string;
}

function slugProblem(def: ContentDefinition, slug: string): string | null {
  if (def.slug.kind === 'fixed') return slug === def.slug.value ? null : 'This address is fixed.';
  return checkSlug(slug);
}

function cleanNote(note: string): string {
  return (
    note
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, NOTE_MAX)
  );
}

const SLUG_TAKEN = 'That address is already used by another item. Choose a different one.';

export async function createItem(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  input: SaveInput,
  options: { published?: boolean; sortOrder?: number } = {},
): Promise<Outcome<{ item: ItemRow }>> {
  const checked = validateValues(def, input.values);
  const errors = { ...checked.errors };
  const slug = input.slug.trim() || defaultSlug(def, checked.values);
  const problem = slugProblem(def, slug);
  if (problem) errors.slug = problem;
  if (Object.keys(errors).length > 0) {
    return fail('invalid', 'Fix the highlighted fields.', errors);
  }
  const title = titleOf(def, checked.values);
  const note = cleanNote(input.note);

  return run(pool, async (client) => {
    if (def.singleton) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `content-create:${def.id}`,
      ]);
      const existing = await client.query('SELECT 1 FROM content_items WHERE type = $1 LIMIT 1', [
        def.id,
      ]);
      if (existing.rows.length > 0) throw new Abort(fail('refused', 'This item already exists.'));
    }
    const imageErrors = await checkImages(client, def, checked.values);
    if (Object.keys(imageErrors).length > 0) {
      throw new Abort(fail('invalid', 'Fix the highlighted fields.', imageErrors));
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`content-order:${def.id}`]);
    const sort =
      options.sortOrder ??
      ((
        await client.query(
          'SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM content_items WHERE type = $1',
          [def.id],
        )
      ).rows[0].n as number);
    let row: ItemRow;
    try {
      const inserted = await client.query(
        `INSERT INTO content_items
           (type, slug, status, title, sort_order, current_version, published_version,
            created_by, updated_by, published_at)
         VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $7, $8)
         RETURNING *`,
        [
          def.id,
          slug,
          options.published ? 'published' : 'draft',
          title,
          sort,
          options.published ? 1 : null,
          ctx.actor,
          options.published ? new Date() : null,
        ],
      );
      row = mapItem(inserted.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new Abort(fail('invalid', SLUG_TAKEN, { slug: SLUG_TAKEN }));
      }
      throw error;
    }
    await client.query(
      `INSERT INTO content_versions (item_id, version, data, title, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, $4, $5)`,
      [row.id, JSON.stringify(checked.values), title, note, ctx.actor],
    );
    await syncReferences(client, def, row.id);
    await audit(client, ctx, 'content.created', row, 1);
    if (options.published) {
      await audit(client, ctx, 'content.published', row, 1);
      await bumpRevision(client);
    }
    return { ok: true, item: row };
  });
}

export function slugLocked(def: ContentDefinition, item: ItemRow): boolean {
  if (def.slug.kind === 'fixed') return true;
  return item.publishedAt !== null && !def.slugEditableAfterPublish;
}

async function currentVersionRow(client: pg.PoolClient, item: ItemRow): Promise<VersionRow> {
  const result = await client.query(
    'SELECT * FROM content_versions WHERE item_id = $1 AND version = $2',
    [item.id, item.currentVersion],
  );
  if (!result.rows[0]) throw new Error('Current version is missing');
  return mapVersion(result.rows[0]);
}

async function writeNewVersion(
  client: pg.PoolClient,
  ctx: Ctx,
  item: ItemRow,
  values: FieldValues,
  title: string,
  note: string,
  slug: string,
): Promise<number> {
  const next = item.currentVersion + 1;
  await client.query(
    `INSERT INTO content_versions (item_id, version, data, title, note, created_by)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6)`,
    [item.id, next, JSON.stringify(values), title, note, ctx.actor],
  );
  await client.query(
    `UPDATE content_items
       SET current_version = $2, title = $3, slug = $4, updated_by = $5, updated_at = now()
     WHERE id = $1`,
    [item.id, next, title, slug, ctx.actor],
  );
  await prune(client, item.id, ctx.maxVersions);
  return next;
}

export async function saveDraft(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
  baseVersion: number,
  input: SaveInput,
): Promise<Outcome<{ item: ItemRow; unchanged: boolean }>> {
  const checked = validateValues(def, input.values);
  const note = cleanNote(input.note);

  return run<{ item: ItemRow; unchanged: boolean }>(pool, async (client) => {
    const item = await lockItem(client, def.id, id);
    if (!item) throw new Abort(fail('missing', 'That item no longer exists.'));
    if (item.status === 'archived') {
      throw new Abort(fail('refused', 'Archived items cannot be edited. Restore it first.'));
    }
    if (item.currentVersion !== baseVersion) {
      throw new Abort(
        fail(
          'conflict',
          'Someone saved a newer version while you were editing. Your text is still below. Copy anything you need, then reload to see the latest version.',
        ),
      );
    }
    const errors = { ...checked.errors };
    const locked = slugLocked(def, item);
    let slug = item.slug;
    if (!locked) {
      slug = input.slug.trim() || item.slug;
      const problem = slugProblem(def, slug);
      if (problem) errors.slug = problem;
    } else if (input.slug.trim() !== '' && input.slug.trim() !== item.slug) {
      errors.slug = 'The address is locked once an item has been published.';
    }
    Object.assign(errors, await checkImages(client, def, checked.values));
    if (Object.keys(errors).length > 0) {
      throw new Abort(fail('invalid', 'Fix the highlighted fields.', errors));
    }
    const title = titleOf(def, checked.values);
    const current = await currentVersionRow(client, item);
    const sameValues = changedFields(def, current.data, checked.values).length === 0;
    if (sameValues && slug === item.slug) return { ok: true, item, unchanged: true };

    if (slug !== item.slug) {
      const taken = await client.query(
        'SELECT 1 FROM content_items WHERE type = $1 AND slug = $2 AND id <> $3',
        [def.id, slug, item.id],
      );
      if (taken.rows.length > 0) {
        throw new Abort(fail('invalid', SLUG_TAKEN, { slug: SLUG_TAKEN }));
      }
    }
    let next: number;
    try {
      next = await writeNewVersion(client, ctx, item, checked.values, title, note, slug);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new Abort(fail('invalid', SLUG_TAKEN, { slug: SLUG_TAKEN }));
      }
      throw error;
    }
    // A slug change on a published item changes a public address at once.
    if (slug !== item.slug && item.status === 'published') await bumpRevision(client);
    const updated = { ...item, currentVersion: next, title, slug };
    await syncReferences(client, def, item.id);
    await audit(client, ctx, 'content.saved', updated, next);
    return { ok: true, item: updated, unchanged: false };
  });
}

/**
 * Publishes one specific saved version. The caller has already locked the item row inside
 * its own transaction, so this routine is shared by direct publishing and by approving a
 * submission: versions, references, the revision counter and audit behave identically.
 */
export async function publishLockedVersion(
  client: pg.PoolClient,
  def: ContentDefinition,
  ctx: Ctx,
  item: ItemRow,
  version: number,
): Promise<Outcome<{ item: ItemRow; changed: boolean }>> {
  if (item.status === 'archived') {
    return fail('refused', 'Restore the item from the archive before publishing.');
  }
  const saved = await client.query(
    'SELECT data FROM content_versions WHERE item_id = $1 AND version = $2',
    [item.id, version],
  );
  if (!saved.rows[0]) return fail('missing', 'That version no longer exists.');
  if (version !== item.currentVersion) {
    // An older version can point to an image that was removed since it was saved.
    const imageErrors = await checkImages(client, def, saved.rows[0].data as FieldValues);
    if (Object.keys(imageErrors).length > 0) {
      return fail(
        'invalid',
        'That version uses an image that was deleted or no longer has alt text, so it cannot be published.',
      );
    }
  }
  if (item.status === 'published' && item.publishedVersion === version) {
    return { ok: true, item, changed: false };
  }
  await client.query(
    `UPDATE content_items
       SET status = 'published', published_version = $3,
           published_at = now(), updated_at = now(), updated_by = $2
     WHERE id = $1`,
    [item.id, ctx.actor, version],
  );
  await syncReferences(client, def, item.id);
  await bumpRevision(client);
  await audit(client, ctx, 'content.published', item, version);
  return {
    ok: true,
    item: { ...item, status: 'published', publishedVersion: version },
    changed: true,
  };
}

export async function publishItem(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
  expectedVersion: number | null,
): Promise<Outcome<{ item: ItemRow; changed: boolean }>> {
  return run<{ item: ItemRow; changed: boolean }>(pool, async (client) => {
    const item = await lockItem(client, def.id, id);
    if (!item) throw new Abort(fail('missing', 'That item no longer exists.'));
    if (item.status === 'archived') {
      throw new Abort(fail('refused', 'Restore the item from the archive before publishing.'));
    }
    if (expectedVersion !== null && expectedVersion !== item.currentVersion) {
      throw new Abort(
        fail(
          'conflict',
          'A newer version was saved since you opened this page. Review it and try again.',
        ),
      );
    }
    const result = await publishLockedVersion(client, def, ctx, item, item.currentVersion);
    if (!result.ok) throw new Abort(result);
    return result;
  });
}

export async function unpublishItem(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
): Promise<Outcome<{ item: ItemRow; changed: boolean }>> {
  return run<{ item: ItemRow; changed: boolean }>(pool, async (client) => {
    const item = await lockItem(client, def.id, id);
    if (!item) throw new Abort(fail('missing', 'That item no longer exists.'));
    if (item.status !== 'published') return { ok: true, item, changed: false };
    await client.query(
      `UPDATE content_items
         SET status = 'draft', published_version = NULL, updated_at = now(), updated_by = $2
       WHERE id = $1`,
      [item.id, ctx.actor],
    );
    await syncReferences(client, def, item.id);
    await bumpRevision(client);
    await audit(client, ctx, 'content.unpublished', item, item.publishedVersion);
    return { ok: true, item: { ...item, status: 'draft', publishedVersion: null }, changed: true };
  });
}

export async function archiveItem(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
): Promise<Outcome<{ item: ItemRow; changed: boolean }>> {
  if (def.singleton) return fail('refused', 'This item cannot be archived.');
  return run<{ item: ItemRow; changed: boolean }>(pool, async (client) => {
    const item = await lockItem(client, def.id, id);
    if (!item) throw new Abort(fail('missing', 'That item no longer exists.'));
    if (item.status === 'archived') return { ok: true, item, changed: false };
    // The published version number stays, so a restore can bring the item back as it was.
    await client.query(
      `UPDATE content_items
         SET status = 'archived', archived_at = now(), updated_at = now(), updated_by = $2
       WHERE id = $1`,
      [item.id, ctx.actor],
    );
    await syncReferences(client, def, item.id);
    if (item.status === 'published') await bumpRevision(client);
    await audit(client, ctx, 'content.archived', item, item.currentVersion);
    return { ok: true, item: { ...item, status: 'archived' }, changed: true };
  });
}

export async function unarchiveItem(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
): Promise<Outcome<{ item: ItemRow; changed: boolean }>> {
  return run<{ item: ItemRow; changed: boolean }>(pool, async (client) => {
    const item = await lockItem(client, def.id, id);
    if (!item) throw new Abort(fail('missing', 'That item no longer exists.'));
    if (item.status !== 'archived') return { ok: true, item, changed: false };
    const wasPublished = item.publishedVersion !== null;
    await client.query(
      `UPDATE content_items
         SET status = $2, archived_at = NULL, updated_at = now(), updated_by = $3
       WHERE id = $1`,
      [item.id, wasPublished ? 'published' : 'draft', ctx.actor],
    );
    await syncReferences(client, def, item.id);
    if (wasPublished) await bumpRevision(client);
    await audit(client, ctx, 'content.restored', item, item.currentVersion);
    return {
      ok: true,
      item: { ...item, status: wasPublished ? 'published' : 'draft', archivedAt: null },
      changed: true,
    };
  });
}

export async function deleteItem(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
): Promise<Outcome<{ deleted: true }>> {
  if (def.singleton) return fail('refused', 'This item cannot be deleted.');
  return run<{ deleted: true }>(pool, async (client) => {
    const item = await lockItem(client, def.id, id);
    if (!item) throw new Abort(fail('missing', 'That item no longer exists.'));
    if (item.status !== 'archived') {
      throw new Abort(fail('refused', 'Archive the item before deleting it permanently.'));
    }
    await client.query('DELETE FROM content_items WHERE id = $1', [item.id]);
    await audit(client, ctx, 'content.deleted', item, item.currentVersion);
    return { ok: true, deleted: true };
  });
}

export async function restoreVersion(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
  version: number,
): Promise<Outcome<{ item: ItemRow; unchanged: boolean; version: number }>> {
  return run<{ item: ItemRow; unchanged: boolean; version: number }>(pool, async (client) => {
    const item = await lockItem(client, def.id, id);
    if (!item) throw new Abort(fail('missing', 'That item no longer exists.'));
    if (item.status === 'archived') {
      throw new Abort(fail('refused', 'Archived items cannot be edited. Restore it first.'));
    }
    const old = await client.query(
      'SELECT * FROM content_versions WHERE item_id = $1 AND version = $2',
      [item.id, version],
    );
    if (!old.rows[0]) throw new Abort(fail('missing', 'That version no longer exists.'));
    const source = mapVersion(old.rows[0]);
    const picked: Record<string, unknown> = {};
    for (const field of def.fields) picked[field.name] = source.data[field.name];
    const checked = validateValues(def, picked);
    if (!checked.ok) {
      throw new Abort(
        fail('invalid', 'That version no longer fits the current rules for this content type.'),
      );
    }
    const imageErrors = await checkImages(client, def, checked.values);
    if (Object.keys(imageErrors).length > 0) {
      throw new Abort(
        fail(
          'invalid',
          'That version uses an image that was deleted or no longer has alt text, so it cannot be restored.',
        ),
      );
    }
    const current = await currentVersionRow(client, item);
    if (changedFields(def, current.data, checked.values).length === 0) {
      return { ok: true, item, unchanged: true, version: item.currentVersion };
    }
    const title = titleOf(def, checked.values);
    const next = await writeNewVersion(
      client,
      ctx,
      item,
      checked.values,
      title,
      `Restored from version ${version}`,
      item.slug,
    );
    await syncReferences(client, def, item.id);
    await audit(client, ctx, 'content.version_restored', item, next, { from: version });
    return {
      ok: true,
      item: { ...item, currentVersion: next, title },
      unchanged: false,
      version: next,
    };
  });
}

export type MoveDirection = 'up' | 'down' | 'top' | 'bottom';

export async function moveItem(
  pool: Db,
  def: ContentDefinition,
  ctx: Ctx,
  id: string,
  direction: MoveDirection,
): Promise<Outcome<{ moved: boolean }>> {
  if (def.order !== 'manual') return fail('refused', 'This list is not ordered by hand.');
  return run<{ moved: boolean }>(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`content-order:${def.id}`]);
    const all = await client.query(
      `SELECT id, status FROM content_items WHERE type = $1 AND status <> 'archived'
       ORDER BY sort_order ASC, created_at ASC, id ASC`,
      [def.id],
    );
    const rows = all.rows as { id: string; status: string }[];
    const index = rows.findIndex((row) => row.id === id);
    if (index === -1) throw new Abort(fail('missing', 'That item no longer exists.'));
    const target =
      direction === 'up'
        ? index - 1
        : direction === 'down'
          ? index + 1
          : direction === 'top'
            ? 0
            : rows.length - 1;
    if (target < 0 || target >= rows.length || target === index) {
      return { ok: true, moved: false };
    }

    const publishedBefore = rows.filter((r) => r.status === 'published').map((r) => r.id);
    const reordered = [...rows];
    const [moving] = reordered.splice(index, 1);
    reordered.splice(target, 0, moving as { id: string; status: string });
    const publishedAfter = reordered.filter((r) => r.status === 'published').map((r) => r.id);

    // Lock affected rows in a fixed order, then renumber the whole list so ties disappear.
    await client.query(
      'SELECT id FROM content_items WHERE type = $1 AND status <> $2 ORDER BY id FOR UPDATE',
      [def.id, 'archived'],
    );
    for (let position = 0; position < reordered.length; position += 1) {
      await client.query('UPDATE content_items SET sort_order = $2 WHERE id = $1', [
        (reordered[position] as { id: string }).id,
        (position + 1) * 10,
      ]);
    }
    if (JSON.stringify(publishedBefore) !== JSON.stringify(publishedAfter)) {
      await bumpRevision(client);
    }
    const item = rows[index] as { id: string };
    await audit(client, ctx, 'content.reordered', { id: item.id, type: def.id, slug: '' }, null, {
      direction,
    });
    return { ok: true, moved: true };
  });
}

export interface UsageRow {
  itemId: string;
  type: string;
  title: string;
  field: string;
  scope: 'current' | 'published';
}

/** Which content items use an image, for the media library's "used by" list. */
export async function listUsage(pool: Db, assetId: string): Promise<UsageRow[]> {
  const result = await pool.query(
    `SELECT i.id, i.type, i.title, r.field_name, r.scope
     FROM media_references r JOIN content_items i ON i.id = r.item_id
     WHERE r.asset_id = $1 ORDER BY i.title ASC, r.field_name ASC, r.scope ASC LIMIT 100`,
    [assetId],
  );
  return result.rows.map((row) => ({
    itemId: row.id as string,
    type: row.type as string,
    title: row.title as string,
    field: row.field_name as string,
    scope: row.scope as 'current' | 'published',
  }));
}
