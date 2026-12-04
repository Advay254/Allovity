import { createHash } from 'node:crypto';
import {
  findByHash,
  insertUploading,
  libraryTotals,
  markReady,
  removeRow,
  type AssetRow,
  type MediaCtx,
  type VariantRow,
} from './assets.js';
import { ImageError, inspect, MESSAGES, processAvatar, sniff } from './images.js';
import { possibleKeysFor } from './keys.js';
import type { Ticket } from './limiter.js';
import type { MediaServices } from './services.js';
import type { MediaSettings } from './types.js';
import {
  fail,
  PROCESS_TIMEOUT_MS,
  withTimeout,
  type ReceivedFile,
  type UploadFailure,
} from './upload.js';

export type AvatarResult = { ok: true; asset: AssetRow; unchanged: boolean } | UploadFailure;

/** Removes an avatar asset and its objects. Whatever cannot be removed now is left for the sweeper. */
export async function retireAvatarAsset(media: MediaServices, id: string): Promise<void> {
  const marked = await media.pool.query(
    "UPDATE media_assets SET state = 'deleting', updated_at = now() WHERE id = $1 AND purpose = 'avatar' RETURNING id",
    [id],
  );
  if ((marked.rowCount ?? 0) === 0) return;
  const storage = media.storage();
  if (!storage) return;
  let clean = true;
  for (const key of possibleKeysFor(id)) {
    try {
      await storage.delete(key);
    } catch (error) {
      clean = false;
      media.logger.warn('Avatar object delete failed', { err: error });
    }
  }
  media.memory.clear();
  if (clean) await removeRow(media.pool, id);
}

/**
 * Stores a profile picture with the same checks as a library upload: the type is read from the
 * first bytes, the header is inspected before any decode, and only freshly encoded WebP files made
 * here are kept. The picture is cropped to a square in two small sizes and flagged as an avatar.
 */
export async function storeAvatar(
  media: MediaServices,
  settings: MediaSettings,
  file: ReceivedFile,
  ctx: MediaCtx,
  ticket: Ticket,
  userId: string,
): Promise<AvatarResult> {
  const { pool, config } = media;
  if (file.bytes.length === 0) return fail(422, 'empty', MESSAGES.empty);
  if (sniff(file.bytes) === null) return fail(415, 'unsupported', MESSAGES.unsupported);
  try {
    await inspect(file.bytes, config.media.maxPixels);
  } catch (error) {
    if (error instanceof ImageError) return fail(422, error.code, error.message);
    throw error;
  }

  // The hash is tied to the person and to the purpose, so a picture never collides with a library image.
  const hash = createHash('sha256')
    .update(`avatar:${userId}:`)
    .update(createHash('sha256').update(file.bytes).digest())
    .digest('hex');
  const existing = await findByHash(pool, hash);
  if (existing) {
    const current = await pool.query(
      'SELECT 1 FROM admin_users WHERE id = $1 AND avatar_asset_id = $2',
      [userId, existing.id],
    );
    if (existing.state === 'ready' && (current.rowCount ?? 0) > 0) {
      return { ok: true, asset: existing, unchanged: true };
    }
    return fail(
      409,
      'in_progress',
      'That picture is already being processed. Try again in a moment.',
    );
  }

  await ticket.wait();
  let processed;
  try {
    processed = await withTimeout(
      processAvatar(file.bytes, config.media.maxPixels),
      PROCESS_TIMEOUT_MS,
    );
  } catch (error) {
    if (error instanceof ImageError) return fail(422, error.code, error.message);
    return fail(503, 'timeout', 'Processing the picture took too long. Try a smaller image.', 10);
  }
  const totalBytes = processed.variants.reduce((sum, v) => sum + v.bytes.length, 0);
  const totals = await libraryTotals(pool);
  if (totals.bytes + totalBytes > settings.totalMb * 1024 * 1024) {
    return fail(
      409,
      'storage_full',
      'The storage limit has been reached, so the picture cannot be saved.',
    );
  }
  const storage = media.storage();
  if (!storage) return fail(409, 'storage_not_configured', 'Media storage is not set up.');

  let row: AssetRow;
  try {
    row = await insertUploading(pool, {
      hash,
      displayName: 'profile picture',
      title: 'Profile picture',
      width: 192,
      height: 192,
      dominant: processed.dominant,
      totalBytes,
      createdBy: ctx.actor,
      purpose: 'avatar',
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      return fail(
        409,
        'in_progress',
        'That picture is already being processed. Try again in a moment.',
      );
    }
    throw error;
  }

  const attempted: string[] = [];
  try {
    const variants: VariantRow[] = [];
    for (const variant of processed.variants) {
      const key = `allovity-media/${row.id}/${variant.name}.webp`;
      attempted.push(key);
      await storage.put(key, variant.bytes, 'image/webp', 'public, max-age=31536000, immutable');
      variants.push({
        name: variant.name,
        key,
        width: variant.width,
        height: variant.height,
        byteSize: variant.bytes.length,
      });
    }
    const ready = await markReady(pool, ctx, row, variants);
    return { ok: true, asset: ready, unchanged: false };
  } catch (error) {
    media.logger.warn('Avatar upload failed after the row was created', { err: error });
    for (const key of attempted) await storage.delete(key).catch(() => undefined);
    await removeRow(pool, row.id).catch(() => undefined);
    return fail(
      502,
      'storage_failed',
      'The picture could not be saved to storage. Try again later.',
    );
  }
}

/** Points the account at the new picture and removes the one it replaces. */
export async function attachAvatar(
  media: MediaServices,
  userId: string,
  assetId: string,
): Promise<void> {
  const result = await media.pool.query(
    `WITH old AS (SELECT avatar_asset_id FROM admin_users WHERE id = $2 FOR UPDATE)
     UPDATE admin_users SET avatar_asset_id = $1, updated_at = now()
     FROM old WHERE admin_users.id = $2 RETURNING old.avatar_asset_id AS previous`,
    [assetId, userId],
  );
  const previous = (result.rows[0]?.previous as string | null | undefined) ?? null;
  if (previous && previous !== assetId) await retireAvatarAsset(media, previous);
}

/** Clears the picture of an account and removes its files. Returns false when there was none. */
export async function detachAvatar(media: MediaServices, userId: string): Promise<boolean> {
  const result = await media.pool.query(
    `WITH old AS (SELECT avatar_asset_id FROM admin_users WHERE id = $1 FOR UPDATE)
     UPDATE admin_users SET avatar_asset_id = NULL, updated_at = now()
     FROM old WHERE admin_users.id = $1 RETURNING old.avatar_asset_id AS previous`,
    [userId],
  );
  const previous = (result.rows[0]?.previous as string | null | undefined) ?? null;
  if (!previous) return false;
  await retireAvatarAsset(media, previous);
  return true;
}
