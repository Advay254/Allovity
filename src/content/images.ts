import type pg from 'pg';
import type { ContentDefinition, FieldValues } from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const imageFields = (def: ContentDefinition): string[] =>
  def.fields.filter((field) => field.kind === 'image').map((field) => field.name);

/**
 * Checks that every image a value points to exists, is ready, and has alt text or is marked
 * decorative. The asset rows are locked in share mode, so the image cannot be deleted
 * between this check and the end of the transaction.
 */
export async function checkImages(
  client: Pick<pg.PoolClient, 'query'>,
  def: ContentDefinition,
  values: FieldValues,
): Promise<Record<string, string>> {
  const names = imageFields(def);
  if (names.length === 0) return {};
  const wanted = names
    .map((name) => [name, values[name]] as const)
    .filter(
      (entry): entry is readonly [string, string] =>
        typeof entry[1] === 'string' && UUID.test(entry[1]),
    );
  if (wanted.length === 0) return {};
  const result = await client.query(
    'SELECT id, state, alt_text, decorative, purpose FROM media_assets WHERE id = ANY($1::uuid[]) FOR SHARE',
    [wanted.map(([, id]) => id)],
  );
  const byId = new Map(
    result.rows.map((row) => [
      row.id as string,
      row as { state: string; alt_text: string; decorative: boolean; purpose: string },
    ]),
  );
  const errors: Record<string, string> = {};
  for (const [name, id] of wanted) {
    const asset = byId.get(id);
    if (!asset || asset.state !== 'ready' || asset.purpose !== 'library') {
      errors[name] = 'Choose an image from the library.';
    } else if (asset.alt_text === '' && !asset.decorative) {
      errors[name] =
        'This image has no alt text. Add alt text, or mark it as decorative, in the media library first.';
    }
  }
  return errors;
}

/**
 * Rewrites where an item uses images: one set of rows for its current version and one for its
 * published version (only while it is published). Runs in the same transaction as every
 * content write, so the picture of what is in use is never stale.
 */
export async function syncReferences(
  client: Pick<pg.PoolClient, 'query'>,
  def: ContentDefinition,
  itemId: string,
): Promise<void> {
  const names = imageFields(def);
  if (names.length === 0) return;
  await client.query('DELETE FROM media_references WHERE item_id = $1', [itemId]);
  const item = await client.query(
    'SELECT status, current_version, published_version FROM content_items WHERE id = $1',
    [itemId],
  );
  const row = item.rows[0] as
    { status: string; current_version: number; published_version: number | null } | undefined;
  if (!row) return;
  const scopes: Array<['current' | 'published', number]> = [['current', row.current_version]];
  if (row.status === 'published' && row.published_version !== null) {
    scopes.push(['published', row.published_version]);
  }
  for (const [scope, version] of scopes) {
    const data = await client.query(
      'SELECT data FROM content_versions WHERE item_id = $1 AND version = $2',
      [itemId, version],
    );
    const values = (data.rows[0]?.data ?? {}) as Record<string, unknown>;
    for (const name of names) {
      const id = values[name];
      if (typeof id !== 'string' || !UUID.test(id)) continue;
      await client.query(
        `INSERT INTO media_references (asset_id, item_id, field_name, scope)
         SELECT id, $2, $3, $4 FROM media_assets WHERE id = $1
         ON CONFLICT DO NOTHING`,
        [id, itemId, name, scope],
      );
    }
  }
}

export type { FieldValues };
