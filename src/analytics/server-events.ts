import type { Request } from 'express';
import type { AppConfig } from '../config/env.js';
import { getClientIp } from '../lib/client-ip.js';
import type { Logger } from '../lib/logger.js';
import { isCrawler } from './crawlers.js';
import { cleanEventData, cleanUrl, SERVER_EVENTS } from './events.js';
import type { AnalyticsConfig, AnalyticsSettings } from './settings.js';

const SEND_TIMEOUT_MS = 3000;
const MAX_IN_FLIGHT = 20;
const MAX_PER_MINUTE = 600;

export interface ServerEvent {
  name: string;
  data?: Record<string, unknown>;
  /** The clean page path the event belongs to. */
  url: string;
}

/**
 * Events only the server can know about: a missing page, the maintenance notice, a sent
 * contact form. They go to Umami's collect address with the visitor's browser string and
 * address passed along so Umami can group visits. Nothing is stored here. Known crawlers are
 * skipped, and a failure never reaches the page.
 */
export class ServerEvents {
  private inFlight = 0;
  private windowStart = 0;
  private windowCount = 0;
  private warnedAt = 0;

  constructor(
    private readonly settings: AnalyticsSettings,
    private readonly config: Pick<AppConfig, 'publicSiteUrl'>,
    private readonly logger: Logger,
  ) {}

  private hostFor(cfg: AnalyticsConfig): string {
    if (cfg.domains[0]) return cfg.domains[0];
    try {
      return new URL(this.config.publicSiteUrl).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  private allow(now: number): boolean {
    if (this.inFlight >= MAX_IN_FLIGHT) return false;
    if (now - this.windowStart > 60_000) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    this.windowCount += 1;
    return this.windowCount <= MAX_PER_MINUTE;
  }

  /** Fire and forget. Safe to call anywhere: it cannot throw and it never waits. */
  fire(req: Request, event: ServerEvent): void {
    this.send(req, event).catch(() => undefined);
  }

  async send(req: Request, event: ServerEvent): Promise<boolean> {
    try {
      if (isCrawler(req)) return false;
      const cfg = await this.settings.config();
      if (!cfg.enabled) return false;
      const data = cleanEventData(SERVER_EVENTS, event.name, event.data);
      if (data === null) return false;
      const hostname = this.hostFor(cfg);
      const url = cleanUrl(event.url);
      if (!hostname || url === undefined) return false;
      if (!this.allow(Date.now())) return false;

      const userAgent =
        String(req.headers['user-agent'] ?? '').slice(0, 500) ||
        `Mozilla/5.0 (compatible; ${hostname})`;
      const ip = getClientIp(req);
      const language = String(req.headers['accept-language'] ?? '')
        .split(',')[0]
        ?.trim()
        .slice(0, 35);
      const payload: Record<string, unknown> = {
        website: cfg.websiteId,
        hostname,
        url,
        name: event.name,
        userAgent,
      };
      if (data) payload.data = data;
      if (language) payload.language = language;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': userAgent,
      };
      if (ip !== 'unknown') {
        payload.ip = ip;
        headers['X-Forwarded-For'] = ip;
      }

      this.inFlight += 1;
      try {
        const response = await fetch(`${cfg.collectBase}/api/send`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ type: 'event', payload }),
          redirect: 'manual',
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        return response.ok;
      } finally {
        this.inFlight -= 1;
      }
    } catch (error) {
      const now = Date.now();
      if (now - this.warnedAt > 3_600_000) {
        this.warnedAt = now;
        this.logger.warn('A server-side event could not be sent', {
          reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown',
        });
      }
      return false;
    }
  }
}
