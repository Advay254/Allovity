import type { Request, RequestHandler } from 'express';
import type pg from 'pg';
import type { AppConfig } from '../config/env.js';
import type { AssetResolver } from '../lib/assets.js';
import type { Logger } from '../lib/logger.js';
import { deriveKey } from '../security/crypto.js';
import { CrawlerCounter } from './crawlers.js';
import { isTrackablePath } from './events.js';
import { effectiveDomains, TrackerProxy } from './proxy.js';
import { ServerEvents } from './server-events.js';
import { AnalyticsSettings, type AnalyticsConfig } from './settings.js';
import { UmamiReader } from './umami-api.js';

/** What the public layout needs to add the loader to a page. */
export interface PageTag {
  loader: string;
  src: string;
  id: string;
  domains: string;
  /** The first-party data path when "serve through this site" is on, otherwise empty. */
  host: string;
}

/** Everything about visit measurement, built once and shared by the public site and the admin. */
export class Analytics {
  readonly settings: AnalyticsSettings;
  readonly proxy: TrackerProxy;
  readonly events: ServerEvents;
  readonly crawlers: CrawlerCounter;
  readonly reader: UmamiReader;
  private readonly adminSlug: string;

  constructor(
    pool: pg.Pool,
    private readonly config: AppConfig,
    asset: AssetResolver,
    logger: Logger,
  ) {
    this.adminSlug = config.adminPathSlug;
    const key = config.admin.secretKey
      ? deriveKey(config.admin.secretKey, 'analytics-secret')
      : null;
    this.settings = new AnalyticsSettings(pool, key, this.adminSlug);
    this.proxy = new TrackerProxy(this.settings, config, asset, logger);
    this.events = new ServerEvents(this.settings, config, logger);
    this.reader = new UmamiReader(this.settings, logger);
    const slug = this.adminSlug;
    this.crawlers = new CrawlerCounter(pool, logger, (path) => {
      return (
        path.startsWith('/static/') ||
        path.startsWith('/media/') ||
        path.startsWith('/animations/') ||
        path.startsWith('/lib/') ||
        path === '/favicon.ico' ||
        path === '/health' ||
        path === '/healthz' ||
        path === '/readyz' ||
        path === `/${slug}` ||
        path.startsWith(`/${slug}/`)
      );
    });
  }

  /** The tag for one page, or null when analytics is off or the page must never be measured. */
  async tagFor(req: Pick<Request, 'path'>): Promise<PageTag | null> {
    const cfg: AnalyticsConfig = await this.settings.config();
    if (!cfg.enabled || !isTrackablePath(req.path, this.adminSlug)) return null;
    return {
      loader: cfg.paths.loader,
      src: cfg.proxy ? cfg.paths.script : cfg.scriptUrl,
      id: cfg.websiteId,
      domains: effectiveDomains(cfg, this.config).join(','),
      host: cfg.proxy ? cfg.paths.collect : '',
    };
  }

  /** The Umami address that must be allowed in the page policy when the tracker is not served here. */
  async directOrigin(): Promise<string | null> {
    const cfg = await this.settings.config();
    return cfg.enabled && !cfg.proxy && cfg.origin ? cfg.origin : null;
  }

  /** Synchronous view of the last read settings, for response headers. */
  directOriginSync(): string | null {
    return this.lastDirect;
  }
  private lastDirect: string | null = null;

  /** Keeps the synchronous origin fresh. Cheap: the settings are cached for a few seconds. */
  refreshHeaders(): RequestHandler {
    return (_req, _res, next) => {
      this.directOrigin()
        .then((origin) => {
          this.lastDirect = origin;
        })
        .catch(() => undefined)
        .finally(next);
    };
  }
}
