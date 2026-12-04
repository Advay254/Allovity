import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import busboy from 'busboy';
import type pg from 'pg';
import {
  cleanFileName,
  findByHash,
  getVariants,
  insertUploading,
  libraryTotals,
  markReady,
  removeRow,
  titleFromName,
  type AssetRow,
  type MediaCtx,
  type VariantRow,
} from './assets.js';
import { ImageError, inspect, MESSAGES, processImage, sniff } from './images.js';
import type { Ticket } from './limiter.js';
import type { MediaServices } from './services.js';
import { possibleKeysFor } from './keys.js';
import type { MediaSettings } from './types.js';

export type UploadFailure = {
  ok: false;
  status: number;
  code: string;
  message: string;
  retryAfter?: number;
};

export const fail = (
  status: number,
  code: string,
  message: string,
  retryAfter?: number,
): UploadFailure => ({ ok: false, status, code, message, ...(retryAfter ? { retryAfter } : {}) });

/** Room for the multipart framing around the file. */
export const MULTIPART_OVERHEAD = 64 * 1024;
export const READ_TIMEOUT_MS = 60_000;
export const PROCESS_TIMEOUT_MS = 30_000;

export interface ReadOptions {
  maxBytes: number;
  /** True when the forgery token already arrived in a header. */
  tokenInHeader: boolean;
  /** Decides whether the token sent in the form is valid. */
  checkFormToken: (value: unknown) => boolean;
}

export interface ReceivedFile {
  bytes: Buffer;
  filename: string;
}

/**
 * Reads the multipart body. The forgery token must be the first part of the form unless a
 * valid header token was sent. The token is checked the moment it arrives and the request
 * is refused on the spot if it is wrong, or if a file part arrives before a valid token:
 * no file is buffered for a request that has not proved itself.
 */
export function readMultipart(
  req: IncomingMessage,
  options: ReadOptions,
): Promise<ReceivedFile | UploadFailure> {
  return new Promise((resolve) => {
    let settled = false;
    let authorized = options.tokenInHeader;
    let received: ReceivedFile | null = null;
    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: req.headers,
        limits: {
          // The parser reports a limit when the count is reached, so each limit is one more than
          // is allowed: a token and a file are fine, anything beyond them is refused.
          files: 2,
          fields: 2,
          parts: 3,
          fileSize: options.maxBytes,
          fieldSize: 2048,
          fieldNameSize: 32,
          headerPairs: 20,
        },
      });
    } catch {
      resolve(fail(400, 'bad_request', 'The upload was not sent as a form.'));
      return;
    }

    const timer = setTimeout(
      () => finish(fail(408, 'timeout', 'The upload took too long. Try again.')),
      READ_TIMEOUT_MS,
    );

    const finish = (result: ReceivedFile | UploadFailure): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.unpipe(parser);
      // Drain what is left without keeping it, so the connection can finish cleanly.
      req.resume();
      resolve(result);
    };

    parser.on('field', (name, value) => {
      if (name !== '_csrf') {
        finish(fail(400, 'unexpected_field', 'The upload contained a field that is not allowed.'));
        return;
      }
      if (!options.checkFormToken(value)) {
        finish(fail(403, 'csrf', 'The request was refused. Reload the page and try again.'));
        return;
      }
      authorized = true;
    });

    parser.on('file', (name, stream, info) => {
      if (settled) {
        stream.resume();
        return;
      }
      if (!authorized) {
        stream.resume();
        finish(fail(403, 'csrf', 'The request was refused. Reload the page and try again.'));
        return;
      }
      if (name !== 'file') {
        stream.resume();
        finish(fail(400, 'unexpected_field', 'The upload contained a field that is not allowed.'));
        return;
      }
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => {
        if (!settled) chunks.push(chunk);
      });
      stream.on('limit', () => {
        chunks.length = 0;
        finish(fail(413, 'too_large', 'That file is larger than the allowed size.'));
      });
      stream.on('end', () => {
        if (!settled) received = { bytes: Buffer.concat(chunks), filename: info.filename ?? '' };
      });
    });

    parser.on('filesLimit', () =>
      finish(fail(400, 'too_many_files', 'Upload one file at a time.')),
    );
    parser.on('fieldsLimit', () =>
      finish(fail(400, 'unexpected_field', 'The upload contained a field that is not allowed.')),
    );
    parser.on('partsLimit', () =>
      finish(fail(400, 'unexpected_field', 'The upload contained more parts than allowed.')),
    );
    parser.on('error', () => finish(fail(400, 'bad_request', 'The upload could not be read.')));
    parser.on('close', () => {
      if (settled) return;
      if (!authorized)
        finish(fail(403, 'csrf', 'The request was refused. Reload the page and try again.'));
      else if (!received) finish(fail(400, 'no_file', 'Choose a file to upload.'));
      else finish(received);
    });
    req.on('aborted', () => finish(fail(400, 'aborted', 'The upload was interrupted.')));
    req.pipe(parser);
  });
}

export interface StoredUpload {
  ok: true;
  asset: AssetRow;
  duplicate: boolean;
  variants: VariantRow[];
}

export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Identifies, inspects, deduplicates, processes and stores one upload. The original bytes
 * are never stored: only freshly encoded WebP variants made here.
 */
export async function storeUpload(
  media: MediaServices,
  settings: MediaSettings,
  file: ReceivedFile,
  ctx: MediaCtx,
  ticket: Ticket,
): Promise<StoredUpload | UploadFailure> {
  const { pool, config } = media;
  if (file.bytes.length === 0) return fail(422, 'empty', MESSAGES.empty);
  // 4. Identify by the first bytes, never by name or claimed type.
  if (sniff(file.bytes) === null) return fail(415, 'unsupported', MESSAGES.unsupported);

  // 5. Dimensions from the header only, before any full decode.
  try {
    await inspect(file.bytes, config.media.maxPixels);
  } catch (error) {
    if (error instanceof ImageError) return fail(422, error.code, error.message);
    throw error;
  }

  // 6. The same image is stored once.
  const hash = createHash('sha256').update(file.bytes).digest('hex');
  const existing = await findByHash(pool, hash);
  if (existing) {
    if (existing.state === 'ready') {
      return {
        ok: true,
        asset: existing,
        duplicate: true,
        variants: await getVariants(pool, existing.id),
      };
    }
    return fail(
      409,
      'in_progress',
      'That image is already being processed. Try again in a moment.',
    );
  }

  // 7 and 8. Process, one at a time, with a time limit.
  await ticket.wait();
  let processed;
  try {
    processed = await withTimeout(
      processImage(file.bytes, config.media.maxPixels),
      PROCESS_TIMEOUT_MS,
    );
  } catch (error) {
    if (error instanceof ImageError) return fail(422, error.code, error.message);
    return fail(503, 'timeout', 'Processing the image took too long. Try a smaller image.', 10);
  }
  const totalBytes = processed.variants.reduce((sum, v) => sum + v.bytes.length, 0);

  const totals = await libraryTotals(pool);
  if (totals.bytes + totalBytes > settings.totalMb * 1024 * 1024) {
    return fail(
      409,
      'storage_full',
      'The library is full. Delete unused images or raise the space limit.',
    );
  }

  const storage = media.storage();
  if (!storage) return fail(409, 'storage_not_configured', 'Media storage is not set up.');

  // 9. Two steps: a row in the uploading state, the objects, then ready.
  const displayName = cleanFileName(file.filename);
  let row: AssetRow;
  try {
    row = await insertUploading(pool, {
      hash,
      displayName,
      title: titleFromName(displayName),
      width: processed.width,
      height: processed.height,
      dominant: processed.dominant,
      totalBytes,
      createdBy: ctx.actor,
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      return fail(
        409,
        'in_progress',
        'That image is already being processed. Try again in a moment.',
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
    return { ok: true, asset: ready, duplicate: false, variants };
  } catch (error) {
    media.logger.warn('Media upload failed after the row was created', { err: error });
    await cleanup(media, row.id, attempted);
    return fail(
      502,
      'storage_failed',
      'The image could not be saved to storage. Check the storage settings and try again.',
    );
  }
}

async function cleanup(media: MediaServices, id: string, attempted: string[]): Promise<void> {
  const storage = media.storage();
  if (storage) {
    for (const key of attempted.length ? attempted : possibleKeysFor(id)) {
      await storage.delete(key).catch(() => undefined);
    }
  }
  await removeRow(media.pool, id).catch(() => undefined);
}

export type { pg };
