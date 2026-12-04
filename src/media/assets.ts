import type pg from 'pg';
import { writeAudit, type AuditAction } from '../admin/audit.js';
import { bumpRevision } from '../content/store.js';
import { searchPage, SEARCH_BOUNDS } from '../admin/search.js';
import { isAssetId, VARIANT_NAMES, variantKey, type VariantName } from './types.js';

export interface AssetRow {
  id: string;
  state: 'uploading' | 'ready' | 'deleting';
  hash: string;
  displayName: string;
  title: string;
  alt: string;
  decorative: boolean;
  width: number;
  height: number;
  dominant: string;
  totalBytes: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  /** Library images appear in the media library. Avatars never do. */
  purpose: 'library' | 'avatar';
}

export interface VariantRow {
  name: VariantName;
  key: string;
  width: number;
  height: number;
  byteSize: number;
}

export interface MediaCtx {
  /** `user:<id>` or `system`. */
  actor: string;
  ip: string | null;
}

type Db = Pick<pg.Pool, 'query'>;

export function mapAsset(row: Record<string, unknown>): AssetRow {
  return {
    id: row.id as string,
    state: row.state as AssetRow['state'],
    hash: row.content_hash as string,
    displayName: row.display_name as string,
    title: row.title as string,
    alt: row.alt_text as string,
    decorative: row.decorative as boolean,
    width: row.width as number,
    height: row.height as number,
    dominant: row.dominant_color as string,
    totalBytes: Number(row.total_bytes),
    createdBy: row.created_by as string,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
    purpose: row.purpose === 'avatar' ? 'avatar' : 'library',
  };
}

function mapVariant(row: Record<string, unknown>): VariantRow {
  return {
    name: row.name as VariantName,
    key: row.storage_key as string,
    width: row.width as number,
    height: row.height as number,
    byteSize: Number(row.byte_size),
  };
}

/** Removes path parts and control characters. The result is a display name only. */
export function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F\u2028\u2029\u202A-\u202E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const safe = cleaned.replace(/^\.+/, '').slice(0, 200).trim();
  return safe === '' ? 'image' : safe;
}

export function titleFromName(name: string): string {
  return name
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .slice(0, 120)
    .trim();
}

export async function getAsset(db: Db, id: string): Promise<AssetRow | null> {
  if (!isAssetId(id)) return null;
  const result = await db.query('SELECT * FROM media_assets WHERE id = $1', [id]);
  return result.rows[0] ? mapAsset(result.rows[0]) : null;
}

export async function getReadyAsset(db: Db, id: string): Promise<AssetRow | null> {
  const asset = await getAsset(db, id);
  return asset && asset.state === 'ready' ? asset : null;
}

export async function getVariants(db: Db, id: string): Promise<VariantRow[]> {
  const result = await db.query(
    'SELECT * FROM media_variants WHERE asset_id = $1 ORDER BY width ASC',
    [id],
  );
  return result.rows.map(mapVariant);
}

/** Variants of ready assets only, for building addresses. */
export async function variantsFor(db: Db, ids: string[]): Promise<Map<string, VariantRow[]>> {
  const valid = ids.filter(isAssetId);
  const map = new Map<string, VariantRow[]>();
  if (valid.length === 0) return map;
  const result = await db.query(
    `SELECT v.* FROM media_variants v JOIN media_assets a ON a.id = v.asset_id
     WHERE a.state = 'ready' AND v.asset_id = ANY($1::uuid[]) ORDER BY v.width ASC`,
    [valid],
  );
  for (const row of result.rows) {
    const list = map.get(row.asset_id as string) ?? [];
    list.push(mapVariant(row));
    map.set(row.asset_id as string, list);
  }
  return map;
}

export async function findByHash(db: Db, hash: string): Promise<AssetRow | null> {
  const result = await db.query(
    "SELECT * FROM media_assets WHERE content_hash = $1 AND state <> 'deleting' LIMIT 1",
    [hash],
  );
  return result.rows[0] ? mapAsset(result.rows[0]) : null;
}

export async function libraryTotals(db: Db): Promise<{ files: number; bytes: number }> {
  const result = await db.query(
    "SELECT count(*) FILTER (WHERE purpose = 'library')::int AS n, COALESCE(SUM(total_bytes), 0)::bigint AS bytes FROM media_assets WHERE state = 'ready'",
  );
  return { files: result.rows[0].n as number, bytes: Number(result.rows[0].bytes) };
}

/** Counts every row, in any state: the endpoint and bucket stay locked while any exist. */
export async function countAllAssets(db: Db): Promise<number> {
  const result = await db.query('SELECT count(*)::int AS n FROM media_assets');
  return result.rows[0].n as number;
}

export const PAGE_SIZE = 24;
export type LibraryFilter = '' | 'unused' | 'noalt';

export interface LibraryRow extends AssetRow {
  usedBy: number;
}

/** Candidates read for a search. A library with more images than this tells the person so. */
export const LIBRARY_SEARCH_BOUND = SEARCH_BOUNDS.media;

export async function listLibrary(
  db: Db,
  filter: { q: string; filter: LibraryFilter; page: number },
): Promise<{ rows: LibraryRow[]; hasMore: boolean; truncated: boolean }> {
  // Profile pictures are never part of the library.
  const where = ["a.state = 'ready'", "a.purpose = 'library'"];
  if (filter.filter === 'unused') {
    where.push('NOT EXISTS (SELECT 1 FROM media_references r WHERE r.asset_id = a.id)');
  } else if (filter.filter === 'noalt') {
    where.push("a.alt_text = '' AND NOT a.decorative");
  }
  const select = `SELECT a.*, (SELECT count(DISTINCT r.item_id) FROM media_references r WHERE r.asset_id = a.id)::int AS used_by
     FROM media_assets a WHERE ${where.join(' AND ')}
     ORDER BY a.created_at DESC, a.id DESC`;
  if (filter.q) {
    const result = await db.query(`${select} LIMIT $1`, [LIBRARY_SEARCH_BOUND + 1]);
    const all = result.rows.map((row) => ({ ...mapAsset(row), usedBy: row.used_by as number }));
    const loaded = all.slice(0, LIBRARY_SEARCH_BOUND);
    return searchPage(
      loaded,
      filter.q,
      (row) => ({ primary: row.title, secondary: row.displayName }),
      filter.page,
      PAGE_SIZE,
      all.length <= LIBRARY_SEARCH_BOUND,
    );
  }
  const result = await db.query(`${select} LIMIT $1 OFFSET $2`, [
    PAGE_SIZE + 1,
    (Math.max(1, filter.page) - 1) * PAGE_SIZE,
  ]);
  const rows = result.rows.map((row) => ({ ...mapAsset(row), usedBy: row.used_by as number }));
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, truncated: false };
}

export async function usedByCount(db: Db, id: string): Promise<number> {
  const result = await db.query(
    'SELECT count(DISTINCT item_id)::int AS n FROM media_references WHERE asset_id = $1',
    [id],
  );
  return result.rows[0].n as number;
}

async function audit(
  db: Db,
  ctx: MediaCtx,
  action: AuditAction,
  asset: { id: string; displayName: string },
  extra: Record<string, unknown> = {},
): Promise<void> {
  const ok = await writeAudit(db, {
    actor: ctx.actor,
    action,
    entity: 'media',
    entityId: asset.id,
    ip: ctx.ip,
    metadata: { name: asset.displayName, ...extra },
  });
  if (!ok) throw new Error('Audit event could not be written');
}

export interface NewAsset {
  hash: string;
  displayName: string;
  title: string;
  width: number;
  height: number;
  dominant: string;
  totalBytes: number;
  createdBy: string;
  purpose?: 'library' | 'avatar';
}

/** Step one of storing: the row exists in the uploading state. */
export async function insertUploading(db: Db, input: NewAsset): Promise<AssetRow> {
  const result = await db.query(
    `INSERT INTO media_assets
       (state, content_hash, display_name, title, width, height, dominant_color, total_bytes, created_by, purpose)
     VALUES ('uploading', $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [
      input.hash,
      input.displayName,
      input.title,
      input.width,
      input.height,
      input.dominant,
      input.totalBytes,
      input.createdBy,
      input.purpose ?? 'library',
    ],
  );
  return mapAsset(result.rows[0]);
}

/** Final step: variants recorded and the asset becomes ready, in one transaction. */
export async function markReady(
  pool: pg.Pool,
  ctx: MediaCtx,
  asset: AssetRow,
  variants: VariantRow[],
): Promise<AssetRow> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const v of variants) {
      await client.query(
        `INSERT INTO media_variants (asset_id, name, storage_key, width, height, byte_size)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [asset.id, v.name, v.key, v.width, v.height, v.byteSize],
      );
    }
    const updated = await client.query(
      "UPDATE media_assets SET state = 'ready', updated_at = now() WHERE id = $1 AND state = 'uploading' RETURNING *",
      [asset.id],
    );
    if (updated.rows.length === 0) throw new Error('Asset is no longer uploading');
    if (asset.purpose === 'library') {
      await audit(client, ctx, 'media.uploaded', asset, { bytes: asset.totalBytes });
    }
    await client.query('COMMIT');
    return mapAsset(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function removeRow(db: Db, id: string): Promise<void> {
  await db.query('DELETE FROM media_assets WHERE id = $1', [id]);
}

/** Every key this asset could have, whether or not its rows were written. */
export function possibleKeys(id: string): string[] {
  return VARIANT_NAMES.map((name) => variantKey(id, name));
}

export type MetaResult =
  | { ok: true; asset: AssetRow; bumped: boolean }
  | { ok: false; kind: 'missing' | 'invalid'; message: string };

/** Edits title and alt text. Published content that uses the image changes with it. */
export async function updateMeta(
  pool: pg.Pool,
  ctx: MediaCtx,
  id: string,
  input: { title: string; alt: string; decorative: boolean },
): Promise<MetaResult> {
  const title = input.title.replace(/\s+/g, ' ').trim();
  const alt = input.alt.replace(/\s+/g, ' ').trim();
  if (title.length > 200)
    return { ok: false, kind: 'invalid', message: 'Use at most 200 characters for the title.' };
  if (alt.length > 200)
    return { ok: false, kind: 'invalid', message: 'Use at most 200 characters for the alt text.' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      "SELECT * FROM media_assets WHERE id = $1 AND state = 'ready' FOR UPDATE",
      [id],
    );
    if (!found.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, kind: 'missing', message: 'That image no longer exists.' };
    }
    const before = mapAsset(found.rows[0]);
    const changed =
      before.title !== title || before.alt !== alt || before.decorative !== input.decorative;
    if (!changed) {
      await client.query('ROLLBACK');
      return { ok: true, asset: before, bumped: false };
    }
    const updated = await client.query(
      'UPDATE media_assets SET title = $2, alt_text = $3, decorative = $4, updated_at = now() WHERE id = $1 RETURNING *',
      [id, title, alt, input.decorative],
    );
    const published = await client.query(
      "SELECT 1 FROM media_references WHERE asset_id = $1 AND scope = 'published' LIMIT 1",
      [id],
    );
    const bumped = published.rows.length > 0;
    if (bumped) await bumpRevision(client);
    const asset = mapAsset(updated.rows[0]);
    await audit(client, ctx, 'media.updated', asset);
    await client.query('COMMIT');
    return { ok: true, asset, bumped };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export type DeleteStart =
  { ok: true; asset: AssetRow } | { ok: false; kind: 'missing' | 'in_use'; message: string };

/** Marks the asset as deleting, but only when nothing uses it. */
export async function beginDelete(pool: pg.Pool, id: string): Promise<DeleteStart> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      "SELECT * FROM media_assets WHERE id = $1 AND state = 'ready' FOR UPDATE",
      [id],
    );
    if (!found.rows[0]) {
      await client.query('ROLLBACK');
      return { ok: false, kind: 'missing', message: 'That image no longer exists.' };
    }
    const used = await client.query('SELECT 1 FROM media_references WHERE asset_id = $1 LIMIT 1', [
      id,
    ]);
    if (used.rows.length > 0) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        kind: 'in_use',
        message: 'This image is used by content. Remove it from that content first.',
      };
    }
    const updated = await client.query(
      "UPDATE media_assets SET state = 'deleting', updated_at = now() WHERE id = $1 RETURNING *",
      [id],
    );
    await client.query('COMMIT');
    return { ok: true, asset: mapAsset(updated.rows[0]) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function auditDeleted(db: Db, ctx: MediaCtx, asset: AssetRow): Promise<void> {
  await audit(db, ctx, 'media.deleted', asset);
}

/**
 * Claims assets stuck in uploading or deleting for over an hour. Claiming touches the
 * update time under a row lock that skips rows other instances hold, so instances never
 * work on the same asset and each run does a bounded amount of work.
 */
export async function claimStuck(
  pool: pg.Pool,
  limit: number,
  olderThanMs = 3_600_000,
): Promise<Array<{ id: string; state: 'uploading' | 'deleting' }>> {
  const result = await pool.query(
    `UPDATE media_assets SET updated_at = now()
     WHERE id IN (
       SELECT id FROM media_assets
       WHERE state IN ('uploading', 'deleting') AND updated_at < now() - ($2::bigint * interval '1 millisecond')
       ORDER BY updated_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, state`,
    [limit, olderThanMs],
  );
  return result.rows as Array<{ id: string; state: 'uploading' | 'deleting' }>;
}
