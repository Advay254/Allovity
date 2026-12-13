import type { Request, RequestHandler } from 'express';
import type pg from 'pg';
import type { Logger } from '../lib/logger.js';

/** Known crawlers, most specific first. The first match names the crawler. */
const CRAWLERS: Array<[RegExp, string]> = [
  [/GPTBot/i, 'GPTBot'],
  [/OAI-SearchBot/i, 'OAI-SearchBot'],
  [/ChatGPT-User/i, 'ChatGPT-User'],
  [/ClaudeBot/i, 'ClaudeBot'],
  [/Claude-SearchBot/i, 'Claude-SearchBot'],
  [/Claude-User/i, 'Claude-User'],
  [/anthropic-ai/i, 'anthropic-ai'],
  [/PerplexityBot/i, 'PerplexityBot'],
  [/Perplexity-User/i, 'Perplexity-User'],
  [/Google-Extended/i, 'Google-Extended'],
  [
    /Googlebot|Google-InspectionTool|GoogleOther|AdsBot-Google|Storebot-Google|Mediapartners-Google/i,
    'Googlebot',
  ],
  [/bingbot|BingPreview|msnbot/i, 'Bingbot'],
  [/DuckAssistBot/i, 'DuckAssistBot'],
  [/DuckDuckBot/i, 'DuckDuckBot'],
  [/Applebot/i, 'Applebot'],
  [/Baiduspider/i, 'Baiduspider'],
  [/YandexBot|YandexImages/i, 'YandexBot'],
  [/Bytespider/i, 'Bytespider'],
  [/CCBot/i, 'CCBot'],
  [/Amazonbot/i, 'Amazonbot'],
  [/meta-externalagent|FacebookBot|facebookexternalhit/i, 'Meta'],
  [/cohere-ai/i, 'cohere-ai'],
  [/MistralAI-User/i, 'MistralAI-User'],
  [/YouBot/i, 'YouBot'],
  [/Diffbot/i, 'Diffbot'],
  [/Slurp/i, 'Yahoo Slurp'],
];
const GENERIC = /bot\b|crawl|spider|slurp/i;
/** Our own keep-alive request is not a visitor of any kind. */
const OWN = /Allovity-KeepAlive/i;

/** The crawler's name, or null for anything that is not a known crawler. */
export function crawlerName(userAgent: string | undefined): string | null {
  if (!userAgent || OWN.test(userAgent)) return null;
  for (const [pattern, name] of CRAWLERS) if (pattern.test(userAgent)) return name;
  return GENERIC.test(userAgent) ? 'Other crawler' : null;
}

export const isCrawler = (req: Pick<Request, 'headers'>): boolean =>
  crawlerName(req.headers['user-agent']) !== null;

const FIRST_SEGMENT_GROUPS: Record<string, string> = {
  services: 'services',
  products: 'products',
  'open-source': 'open source',
  about: 'about',
  updates: 'updates',
  contact: 'contact',
  legal: 'legal',
  'robots.txt': 'site files',
  'sitemap.xml': 'site files',
  'llms.txt': 'site files',
};

/** A coarse group for a path, so the table stays small and holds no full addresses. */
export function pageGroup(path: string, status: number): string {
  if (status === 404) return 'not found';
  if (path === '/' || path === '') return 'home';
  const first = (path.split('/')[1] ?? '').toLowerCase();
  return FIRST_SEGMENT_GROUPS[first] ?? 'other';
}

export const RETENTION_DAYS = 400;
const MAX_KEYS = 2000;
const FLUSH_MS = 30_000;

type Db = Pick<pg.Pool, 'query'>;

/**
 * Counts visits by search and AI crawlers: a daily total per crawler name and page group.
 * No address, user agent string or path is kept. Counts are gathered in memory and written
 * every half minute, so a busy crawler costs one small write, not one per request.
 */
export class CrawlerCounter {
  private counts = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private flushing: Promise<void> = Promise.resolve();

  constructor(
    private readonly db: Db,
    private readonly logger: Logger,
    /** Paths that are not pages (static files, the admin area, health checks). */
    private readonly skip: (path: string) => boolean,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  /** Middleware: records the request when it finishes, so the status is known. */
  middleware(): RequestHandler {
    return (req, res, next) => {
      const name = crawlerName(req.headers['user-agent']);
      if (name && (req.method === 'GET' || req.method === 'HEAD')) {
        res.on('finish', () => {
          const path = req.path;
          if (this.skip(path)) return;
          this.add(name, pageGroup(path, res.statusCode));
        });
      }
      next();
    };
  }

  add(crawler: string, group: string, now = new Date()): void {
    const key = `${now.toISOString().slice(0, 10)}|${crawler}|${group}`;
    if (!this.counts.has(key) && this.counts.size >= MAX_KEYS) return;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      if (this.counts.size === 0) return;
      const batch = this.counts;
      this.counts = new Map();
      const days: string[] = [];
      const crawlers: string[] = [];
      const groups: string[] = [];
      const hits: number[] = [];
      for (const [key, count] of batch) {
        const [day, crawler, group] = key.split('|') as [string, string, string];
        days.push(day);
        crawlers.push(crawler);
        groups.push(group);
        hits.push(count);
      }
      try {
        await this.db.query(
          `INSERT INTO crawler_hits (day, crawler, page_group, hits)
           SELECT * FROM unnest($1::date[], $2::text[], $3::text[], $4::int[])
           ON CONFLICT (day, crawler, page_group)
           DO UPDATE SET hits = crawler_hits.hits + EXCLUDED.hits`,
          [days, crawlers, groups, hits],
        );
      } catch (error) {
        // Put the counts back so a short database outage loses nothing.
        for (const [key, count] of batch) {
          if (this.counts.size < MAX_KEYS || this.counts.has(key)) {
            this.counts.set(key, (this.counts.get(key) ?? 0) + count);
          }
        }
        this.logger.warn('Crawler counts could not be saved', { err: error });
      }
    });
    return this.flushing;
  }

  async prune(): Promise<void> {
    await this.db.query(`DELETE FROM crawler_hits WHERE day < (CURRENT_DATE - $1::int)`, [
      RETENTION_DAYS,
    ]);
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  /** Totals per crawler for a date range, and the page groups they asked for. */
  async summary(
    from: string,
    to: string,
  ): Promise<{
    total: number;
    rows: Array<{ name: string; hits: number }>;
    groups: Array<{ name: string; hits: number }>;
  }> {
    const [byCrawler, byGroup] = await Promise.all([
      this.db.query(
        `SELECT crawler AS name, SUM(hits)::int AS hits FROM crawler_hits
         WHERE day BETWEEN $1::date AND $2::date GROUP BY crawler ORDER BY hits DESC, name LIMIT 20`,
        [from, to],
      ),
      this.db.query(
        `SELECT page_group AS name, SUM(hits)::int AS hits FROM crawler_hits
         WHERE day BETWEEN $1::date AND $2::date GROUP BY page_group ORDER BY hits DESC, name LIMIT 10`,
        [from, to],
      ),
    ]);
    const rows = byCrawler.rows as Array<{ name: string; hits: number }>;
    return {
      total: rows.reduce((sum, row) => sum + row.hits, 0),
      rows,
      groups: byGroup.rows as Array<{ name: string; hits: number }>,
    };
  }
}
