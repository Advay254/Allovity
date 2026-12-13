import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Request, RequestHandler, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import { getClientIp, rateLimitKey } from '../lib/client-ip.js';
import type { AssetResolver } from '../lib/assets.js';
import type { Logger } from '../lib/logger.js';
import { STATIC_DIR } from '../lib/paths.js';
import { isCrawler } from './crawlers.js';
import { BROWSER_EVENTS, cleanEventData, cleanUrl } from './events.js';
import type { AnalyticsConfig, AnalyticsSettings } from './settings.js';

const LOADER_CACHE = 'public, max-age=3600, stale-while-revalidate=86400';
const SCRIPT_CACHE = 'public, max-age=300, stale-while-revalidate=86400, stale-if-error=86400';
const SCRIPT_TTL_MS = 10 * 60 * 1000;
const SCRIPT_MAX_BYTES = 512 * 1024;
const BODY_MAX_BYTES = 16 * 1024;
const SEND_TIMEOUT_MS = 3000;
const PERF_LIMITS: Record<string, number> = {
  lcp: 60000,
  inp: 60000,
  fcp: 60000,
  ttfb: 60000,
  cls: 100,
};

/** The hosts the tracker may report for: the saved list, or the site's own host. */
export function effectiveDomains(
  cfg: AnalyticsConfig,
  config: Pick<AppConfig, 'publicSiteUrl'>,
): string[] {
  if (cfg.domains.length) return cfg.domains;
  try {
    return [new URL(config.publicSiteUrl).hostname.toLowerCase()];
  } catch {
    return [];
  }
}

/** A small per-network counter. Many visitors can share one address, so the limit is generous. */
class Limiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  take(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (this.hits.size > 5000) {
        for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
        if (this.hits.size > 5000) return false;
      }
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.max;
  }
}

export class TrackerProxy {
  private script: { url: string; body: Buffer | null; at: number } = { url: '', body: null, at: 0 };
  private inflight: { url: string; promise: Promise<Buffer | null> } | null = null;
  private loaderFile: Buffer | null = null;
  private readonly limiter = new Limiter(240, 60_000);
  private warnedAt = 0;

  constructor(
    private readonly settings: AnalyticsSettings,
    private readonly config: Pick<AppConfig, 'publicSiteUrl'>,
    private readonly asset: AssetResolver,
    private readonly logger: Logger,
  ) {}

  /** Forget the cached tracker script, for example after the address changes. */
  clearScript(): void {
    this.script = { url: '', body: null, at: 0 };
  }

  private async tracker(cfg: AnalyticsConfig): Promise<Buffer | null> {
    const now = Date.now();
    if (
      this.script.url === cfg.scriptUrl &&
      this.script.body &&
      now - this.script.at < SCRIPT_TTL_MS
    ) {
      return this.script.body;
    }
    if (this.inflight && this.inflight.url === cfg.scriptUrl) return this.inflight.promise;
    const promise = (async (): Promise<Buffer | null> => {
      try {
        const response = await fetch(cfg.scriptUrl, {
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
          headers: { Accept: 'application/javascript, text/javascript, */*;q=0.1' },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = Buffer.from(await response.arrayBuffer());
        if (body.length === 0 || body.length > SCRIPT_MAX_BYTES) throw new Error('unexpected size');
        this.script = { url: cfg.scriptUrl, body, at: Date.now() };
        return body;
      } catch (error) {
        const at = Date.now();
        if (at - this.warnedAt > 3_600_000) {
          this.warnedAt = at;
          this.logger.warn('The tracker script could not be fetched, serving the last good copy', {
            reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown',
          });
        }
        // The last good copy for the same address is better than nothing.
        return this.script.url === cfg.scriptUrl ? this.script.body : null;
      } finally {
        this.inflight = null;
      }
    })();
    this.inflight = { url: cfg.scriptUrl, promise };
    return promise;
  }

  private async loader(): Promise<Buffer | null> {
    if (this.loaderFile) return this.loaderFile;
    try {
      const url = this.asset('lib/pulse.js');
      this.loaderFile = await readFile(join(STATIC_DIR, url.replace(/^\/static\//, '')));
      return this.loaderFile;
    } catch {
      return null;
    }
  }

  /** Builds the body to forward. The target and the website ID always come from settings. */
  sanitize(body: unknown, cfg: AnalyticsConfig, visitor: { ip: string; userAgent: string } | null) {
    if (!body || typeof body !== 'object') return null;
    const top = body as { type?: unknown; payload?: unknown };
    if (top.type !== 'event' && top.type !== 'performance') return null;
    const src = top.payload;
    if (!src || typeof src !== 'object') return null;
    const p = src as Record<string, unknown>;

    const domains = effectiveDomains(cfg, this.config);
    const hostname = typeof p.hostname === 'string' ? p.hostname.toLowerCase() : '';
    if (!hostname || (domains.length > 0 && !domains.includes(hostname))) return null;

    const payload: Record<string, unknown> = { website: cfg.websiteId, hostname };
    const url = cleanUrl(p.url);
    if (p.url !== undefined && url === undefined) return null;
    if (url !== undefined) payload.url = url;
    const referrer = cleanUrl(p.referrer);
    if (referrer !== undefined) payload.referrer = referrer;
    if (typeof p.title === 'string') payload.title = p.title.slice(0, 300);
    if (typeof p.language === 'string') payload.language = p.language.slice(0, 35);
    if (typeof p.screen === 'string' && /^\d{1,5}x\d{1,5}$/.test(p.screen))
      payload.screen = p.screen;

    if (top.type === 'event' && p.name !== undefined) {
      if (typeof p.name !== 'string') return null;
      const data = cleanEventData(BROWSER_EVENTS, p.name, p.data);
      if (data === null) return null;
      payload.name = p.name;
      if (data) payload.data = data;
    }
    if (top.type === 'performance') {
      for (const [key, max] of Object.entries(PERF_LIMITS)) {
        const value = p[key];
        if (typeof value === 'number' && value >= 0 && value <= max) payload[key] = value;
      }
    }
    if (visitor) {
      payload.ip = visitor.ip;
      payload.userAgent = visitor.userAgent;
    }
    return { type: top.type, payload };
  }

  private async readBody(req: Request): Promise<unknown | undefined> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > BODY_MAX_BYTES) return undefined;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  }

  private async collect(req: Request, res: Response, cfg: AnalyticsConfig): Promise<void> {
    const quiet = (): void => {
      res.status(200).type('application/json').send('{}');
    };
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!contentType.startsWith('application/json') && !contentType.startsWith('text/plain')) {
      res.status(415).type('application/json').send('{}');
      return;
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > BODY_MAX_BYTES) {
      res.status(413).type('application/json').send('{}');
      return;
    }
    const ip = getClientIp(req);
    if (!this.limiter.take(rateLimitKey(ip))) return quiet();
    if (isCrawler(req)) return quiet();

    let parsed: unknown;
    try {
      parsed = await this.readBody(req);
    } catch {
      return quiet();
    }
    if (parsed === undefined) {
      res.status(413).type('application/json').send('{}');
      return;
    }
    const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 500);
    const visitor = userAgent && ip !== 'unknown' ? { ip, userAgent } : null;
    const clean = this.sanitize(parsed, cfg, visitor);
    if (!clean) return quiet();

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (visitor) {
        headers['User-Agent'] = visitor.userAgent;
        headers['X-Forwarded-For'] = visitor.ip;
      }
      const cache = String(req.headers['x-umami-cache'] ?? '');
      if (/^[A-Za-z0-9._-]{20,2000}$/.test(cache)) headers['x-umami-cache'] = cache;
      const response = await fetch(`${cfg.collectBase}/api/send`, {
        method: 'POST',
        headers,
        body: JSON.stringify(clean),
        redirect: 'manual',
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!response.ok) return quiet();
      const text = await response.text();
      if (text.length > 4000) return quiet();
      JSON.parse(text);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).type('application/json').send(text);
    } catch {
      quiet();
    }
  }

  /**
   * The three first-party routes. Their paths are read from settings, so the middleware
   * compares each request with the saved names. When analytics is off, or "serve through this
   * site" is off, the routes behave as if absent and the request moves on.
   */
  middleware(): RequestHandler {
    return (req, res, next) => {
      (async () => {
        if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
          next();
          return;
        }
        const cfg = await this.settings.config();
        if (!cfg.enabled) {
          next();
          return;
        }
        const path = req.path;
        if (req.method !== 'POST' && path === cfg.paths.loader) {
          const body = await this.loader();
          if (!body) {
            next();
            return;
          }
          res.setHeader('Cache-Control', LOADER_CACHE);
          res.type('application/javascript').send(body);
          return;
        }
        if (!cfg.proxy) {
          next();
          return;
        }
        if (req.method !== 'POST' && path === cfg.paths.script) {
          const body = await this.tracker(cfg);
          res.type('application/javascript');
          if (!body) {
            // Umami is unreachable and there is no earlier copy: an empty script keeps the page unaffected.
            res.setHeader('Cache-Control', 'no-store');
            res.status(200).send('/* unavailable */');
            return;
          }
          res.setHeader('Cache-Control', SCRIPT_CACHE);
          res.send(body);
          return;
        }
        if (req.method === 'POST' && path === `${cfg.paths.collect}/api/send`) {
          await this.collect(req, res, cfg);
          return;
        }
        next();
      })().catch(() => {
        if (!res.headersSent) next();
      });
    };
  }
}
