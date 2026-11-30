import { Router, type Response } from 'express';
import { pipeline } from 'node:stream/promises';
import type { Logger } from '../lib/logger.js';
import { isAssetId, isVariantName } from './types.js';
import type { MediaServices } from './services.js';

const NOT_FOUND = 'Not found.';
const ONE_YEAR = 'public, max-age=31536000, immutable';

function plain(res: Response, status: number, text: string): void {
  res.status(status);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type('text/plain; charset=utf-8').send(text);
}

function imageHeaders(res: Response): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  // This route returns an image and nothing else: a policy that allows nothing.
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', ONE_YEAR);
}

/**
 * Serves images from the bucket when no public address is set. Only ready images and the
 * four known variant names are served, from addresses made of an id and a name: no path
 * or key from the visitor ever reaches storage.
 */
export function mediaRouter(media: MediaServices, logger: Logger): Router {
  const router = Router();

  router.get('/media/:id/:file', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      const match = /^([a-z0-9]+)\.webp$/.exec(String(req.params.file ?? ''));
      const variant = match ? (match[1] as string) : '';
      if (!isAssetId(id) || !isVariantName(variant)) {
        plain(res, 404, NOT_FOUND);
        return;
      }
      const row = await media.pool.query(
        `SELECT v.storage_key, v.byte_size, a.content_hash
         FROM media_variants v JOIN media_assets a ON a.id = v.asset_id
         WHERE a.id = $1 AND v.name = $2 AND a.state = 'ready'`,
        [id, variant],
      );
      const found = row.rows[0] as
        { storage_key: string; byte_size: string; content_hash: string } | undefined;
      if (!found) {
        plain(res, 404, NOT_FOUND);
        return;
      }
      const storage = media.storage();
      if (!storage) {
        plain(res, 404, NOT_FOUND);
        return;
      }

      // The address never changes what it shows, so the hash and variant make a fine ETag.
      const etag = `"${found.content_hash.slice(0, 16)}-${variant}"`;
      imageHeaders(res);
      res.setHeader('ETag', etag);
      res.setHeader('Content-Type', 'image/webp');
      const size = Number(found.byte_size);
      if (req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }
      res.setHeader('Content-Length', String(size));
      if (req.method === 'HEAD') {
        res.status(200).end();
        return;
      }

      const cacheKey = found.storage_key;
      const cached = media.memory.get(cacheKey);
      if (cached) {
        res.status(200).end(cached.bytes);
        return;
      }

      let object;
      try {
        object = await storage.get(found.storage_key);
      } catch (error) {
        logger.warn('Media object could not be fetched', { err: error });
        res.removeHeader('ETag');
        res.removeHeader('Content-Length');
        res.removeHeader('Content-Disposition');
        res.removeHeader('Content-Security-Policy');
        plain(res, 502, 'Image unavailable.');
        return;
      }

      if (media.memory.enabled && size <= (media.config.media.cacheMb * 1024 * 1024) / 4) {
        const chunks: Buffer[] = [];
        for await (const chunk of object.stream as AsyncIterable<Buffer>)
          chunks.push(chunk as Buffer);
        const bytes = Buffer.concat(chunks);
        media.memory.set(cacheKey, { bytes, contentType: 'image/webp' });
        res.status(200).end(bytes);
        return;
      }
      res.status(200);
      await pipeline(object.stream, res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      next(error);
    }
  });

  return router;
}
