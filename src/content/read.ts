import type pg from 'pg';
import { getDefinition } from './registry.js';
import { REVISION_KEY } from './store.js';
import { publicValues } from './validate.js';
import type { FieldValues } from './types.js';

/**
 * The only module public code may use to read content. It returns published versions
 * only: never drafts, never archived items, never fields marked sensitive. Nothing else
 * may query the content tables for public output.
 */
export interface PublishedItem {
  slug: string;
  title: string;
  data: FieldValues;
  /** When the published version was saved. Never changes when a later draft is saved. */
  updatedAt: Date;
  publishedAt: Date;
}

type Db = Pick<pg.Pool, 'query'>;

const BASE = `
  SELECT i.slug, v.title, v.data, v.created_at AS updated_at, i.published_at
  FROM content_items i
  JOIN content_versions v ON v.item_id = i.id AND v.version = i.published_version
  WHERE i.type = $1 AND i.status = 'published' AND i.published_version IS NOT NULL`;

function shape(type: string, row: Record<string, unknown>): PublishedItem | null {
  const def = getDefinition(type);
  if (!def) return null;
  return {
    slug: row.slug as string,
    title: row.title as string,
    data: publicValues(def, row.data as Record<string, unknown>),
    updatedAt: row.updated_at as Date,
    publishedAt: row.published_at as Date,
  };
}

export async function getPublishedSingleton(db: Db, type: string): Promise<PublishedItem | null> {
  const def = getDefinition(type);
  if (!def || !def.singleton) return null;
  const result = await db.query(`${BASE} ORDER BY i.created_at LIMIT 1`, [type]);
  return result.rows[0] ? shape(type, result.rows[0]) : null;
}

export async function listPublished(db: Db, type: string): Promise<PublishedItem[]> {
  const def = getDefinition(type);
  if (!def) return [];
  const order =
    def.order === 'manual'
      ? 'i.sort_order ASC, i.created_at ASC, i.id ASC'
      : 'i.created_at DESC, i.id DESC';
  const result = await db.query(`${BASE} ORDER BY ${order}`, [type]);
  return result.rows.flatMap((row) => {
    const item = shape(type, row);
    return item ? [item] : [];
  });
}

export async function getPublishedBySlug(
  db: Db,
  type: string,
  slug: string,
): Promise<PublishedItem | null> {
  if (!getDefinition(type)) return null;
  const result = await db.query(`${BASE} AND i.slug = $2 LIMIT 1`, [type, slug]);
  return result.rows[0] ? shape(type, result.rows[0]) : null;
}

/** One cheap number that goes up whenever public output would change. */
export async function getContentRevision(db: Db): Promise<number> {
  const result = await db.query('SELECT value FROM site_settings WHERE key = $1', [REVISION_KEY]);
  const n = Number(result.rows[0]?.value?.n ?? 0);
  return Number.isFinite(n) ? n : 0;
}
