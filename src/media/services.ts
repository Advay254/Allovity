import type pg from 'pg';
import type { AppConfig } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import { removeRow, claimStuck, possibleKeys } from './assets.js';
import { ProcessingGate } from './limiter.js';
import { MediaSettingsCache } from './settings.js';
import { isConfigured } from './types.js';
import { S3Storage, type ObjectStorage } from './storage.js';
import { variantAddress } from './urls.js';
import { isVariantName, type VariantName } from './types.js';

/** A bounded in-memory cache of recently served image variants. */
export class ImageMemoryCache {
  private readonly entries = new Map<string, { bytes: Buffer; contentType: string }>();
  private size = 0;

  constructor(private readonly maxBytes: number) {}

  get enabled(): boolean {
    return this.maxBytes > 0;
  }

  get bytes(): number {
    return this.size;
  }

  get(key: string): { bytes: Buffer; contentType: string } | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  /** Stores an entry when it fits, evicting the least recently used until it does. */
  set(key: string, value: { bytes: Buffer; contentType: string }): void {
    if (!this.enabled || value.bytes.length > this.maxBytes / 4) return;
    const existing = this.entries.get(key);
    if (existing) {
      this.size -= existing.bytes.length;
      this.entries.delete(key);
    }
    while (this.size + value.bytes.length > this.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const evicted = this.entries.get(oldest.value);
      this.size -= evicted ? evicted.bytes.length : 0;
      this.entries.delete(oldest.value);
    }
    this.entries.set(key, value);
    this.size += value.bytes.length;
  }

  clear(): void {
    this.entries.clear();
    this.size = 0;
  }
}

export interface MediaServices {
  pool: pg.Pool;
  config: AppConfig;
  logger: Logger;
  settings: MediaSettingsCache;
  /** Purpose-specific key derived from the admin secret. Encrypts the bucket secret. */
  secretKey: Buffer;
  gate: ProcessingGate;
  memory: ImageMemoryCache;
  /** Test hook: replaces how storage clients are built. */
  storageFactory?: (settings: ReturnType<MediaSettingsCache['get']>) => ObjectStorage;
  /** Storage built from the current settings, or null when none are saved. */
  storage(): ObjectStorage | null;
  /** The address of one variant, using the current public address setting. */
  url(id: string, name: VariantName): string;
  close(): void;
}

export interface MediaDeps {
  pool: pg.Pool;
  config: AppConfig;
  logger: Logger;
  secretKey: Buffer;
  refreshMs?: number;
}

export function createMediaServices(deps: MediaDeps): MediaServices {
  const settings = new MediaSettingsCache(deps.pool, deps.secretKey, deps.logger, deps.refreshMs);
  const services: MediaServices = {
    pool: deps.pool,
    config: deps.config,
    logger: deps.logger,
    settings,
    secretKey: deps.secretKey,
    gate: new ProcessingGate(deps.config.media.concurrency, 4),
    memory: new ImageMemoryCache(deps.config.media.cacheMb * 1024 * 1024),
    storage() {
      const current = settings.get();
      if (!isConfigured(current)) return null;
      return services.storageFactory
        ? services.storageFactory(current)
        : new S3Storage(current, { allowPrivate: deps.config.media.allowPrivateEndpoints });
    },
    url(id, name) {
      return variantAddress(settings.get().publicUrl, id, name);
    },
    close() {
      settings.close();
    },
  };
  settings.start();
  return services;
}

/**
 * Finishes assets that have been stuck in uploading or deleting for over an hour, so a crash
 * never leaves orphaned files or rows for long. Bounded work per run and safe on several
 * instances: rows are claimed with a lock that skips rows another instance holds.
 */
export async function sweepMedia(media: MediaServices, limit = 20): Promise<number> {
  await media.settings.refresh();
  const storage = media.storage();
  if (!storage) return 0;
  const stuck = await claimStuck(media.pool, limit);
  let finished = 0;
  for (const asset of stuck) {
    try {
      for (const key of possibleKeys(asset.id)) await storage.delete(key);
      await removeRow(media.pool, asset.id);
      finished += 1;
      media.logger.info('Media sweeper finished an asset', { state: asset.state });
    } catch (error) {
      media.logger.warn('Media sweeper could not finish an asset', { err: error });
    }
  }
  return finished;
}

export { isVariantName };
