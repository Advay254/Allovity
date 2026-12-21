import type { Readable } from 'node:stream';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type pg from 'pg';
import { cleanRequest, MESSAGES, runChat, type ChatEvent } from '../assistant/chat.js';
import { getPublishedSingleton } from '../content/read.js';
import type { Assistant } from '../assistant/service.js';
import type { AppConfig } from '../config/env.js';
import { getClientIp, rateLimitKey } from '../lib/client-ip.js';
import type { RateLimitStore } from '../security/rate-limit-store.js';

export interface AssistantRouterDeps {
  config: Pick<AppConfig, 'publicSiteUrl'>;
  pool: pg.Pool;
  assistant: Assistant;
  store: RateLimitStore;
}

const HOUR_MS = 3_600_000;

/**
 * Keeps other websites from spending this site's assistant quota through a visitor's
 * browser. A cross-site request from a browser always says so (Sec-Fetch-Site, or an Origin
 * that is not ours), and the JSON content type means it would need a permission this site
 * never gives. The route has no cookies and no private data, so a request that says nothing
 * about where it came from (a script, a tool) gains nothing it could not do by visiting.
 */
function sameSite(req: Request, publicSiteUrl: string): boolean {
  const fetchSite = req.get('sec-fetch-site');
  if (
    fetchSite &&
    fetchSite !== 'same-origin' &&
    fetchSite !== 'same-site' &&
    fetchSite !== 'none'
  ) {
    return false;
  }
  const origin = req.get('origin');
  if (!origin) return true;
  try {
    const url = new URL(origin);
    if (url.origin === new URL(publicSiteUrl).origin) return true;
    return url.host === req.get('host');
  } catch {
    return false;
  }
}

export function assistantRouter(deps: AssistantRouterDeps): Router {
  const router = Router();
  const { assistant, pool, store } = deps;

  const fail = (
    res: Response,
    status: number,
    message: string,
    extra: Record<string, unknown> = {},
  ): void => {
    res.status(status).setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.json({ error: message, ...extra });
  };

  /* Site search: the same published-content index, no AI and no tokens. Cheap, read only. */
  router.get('/search.json', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    const q = typeof req.query.q === 'string' ? req.query.q.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    if (q.length < 2) {
      res.json({ results: [] });
      return;
    }
    try {
      const hits = await assistant.index.search(q, 8);
      res.json({
        results: hits.map((h) => ({
          title: h.title,
          heading: h.heading && h.heading !== h.title ? h.heading : '',
          url: h.url,
          snippet: h.snippet.slice(0, 160),
        })),
      });
    } catch {
      res.json({ results: [] });
    }
  });

  router.post(
    '/assistant/chat',
    express.json({ limit: '16kb', type: 'application/json' }),
    (req: Request, res: Response, next: NextFunction) => {
      (async () => {
        if (!sameSite(req, deps.config.publicSiteUrl)) return fail(res, 403, 'Not allowed.');
        const cfg = await assistant.settings.config();
        if (!cfg.active) return fail(res, 404, MESSAGES.off);

        const request = cleanRequest(req.body, cfg.maxMessageChars);
        if (!request) return fail(res, 400, MESSAGES.unreadable);

        // The visitor is identified on the server, never by anything the browser sends, so
        // clearing or starting a new chat cannot reset the limits or the off-topic strikes.
        const visitor = `assistant:${rateLimitKey(getClientIp(req))}`;
        let hit;
        try {
          hit = await store.increment(visitor, HOUR_MS, Date.now());
        } catch {
          hit = { count: 0, resetMs: 0 };
        }
        if (hit.count > cfg.perHour) {
          const wait = Math.max(1, Math.ceil(hit.resetMs / 1000));
          res.setHeader('Retry-After', String(wait));
          const minutes = Math.max(1, Math.ceil(wait / 60));
          return fail(
            res,
            429,
            `You have used your ${cfg.perHour} messages for this hour. You can write again in about ${minutes} minute${minutes === 1 ? '' : 's'}, or use our contact page.`,
            { resetSeconds: wait, left: 0 },
          );
        }
        if ((await assistant.counters.today('messages')) >= cfg.dailyCap) {
          return fail(res, 429, MESSAGES.dailyCap);
        }

        if (!assistant.streams.tryEnter()) {
          res.setHeader('Retry-After', '15');
          return fail(res, 503, MESSAGES.busy);
        }
        let entered = true;
        const leave = (): void => {
          if (entered) {
            entered = false;
            assistant.streams.leave();
          }
        };
        res.on('close', leave);
        assistant.counters.bump('messages');
        if (request.firstMessage) assistant.counters.bump('conversations');

        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-transform');
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('X-Robots-Tag', 'noindex');
        res.flushHeaders();
        const holder: { stream?: Readable; closed?: boolean } = {};
        // A visitor who closes the chat aborts the upstream provider call too.
        res.on('close', () => {
          holder.closed = true;
          holder.stream?.destroy();
        });
        const emit = (event: ChatEvent): void => {
          if (res.writableEnded || holder.closed) return;
          res.write(`data: ${JSON.stringify(event)}\n\n`);
          (res as unknown as { flush?: () => void }).flush?.();
        };
        const site = await getPublishedSingleton(pool, 'site-settings').catch(() => null);
        const brand = await assistant.brand();
        const contactEmail =
          typeof site?.data.contactEmail === 'string' ? site.data.contactEmail : '';
        // Keeps the connection open through slow model calls so proxies do not close it.
        const beat = setInterval(() => {
          if (!res.writableEnded && !holder.closed) res.write(': keep-alive\n\n');
        }, 15_000);
        try {
          await runChat(request, {
            index: assistant.index,
            providers: assistant.providers,
            counters: assistant.counters,
            breaker: assistant.breaker,
            cfg,
            blockContext: { contactUrl: '/contact', contactEmail },
            emit,
            holder,
            visitor,
            strikes: assistant.strikes,
            cache: assistant.cache,
            brand,
          });
          const left = Math.max(0, cfg.perHour - hit.count);
          emit({ t: 'quota', left, resetSeconds: Math.max(1, Math.ceil(hit.resetMs / 1000)) });
        } finally {
          clearInterval(beat);
          leave();
        }
        if (!res.writableEnded) res.end();
      })().catch((error: unknown) => {
        if (res.headersSent) {
          res.end();
          return;
        }
        next(error);
      });
    },
  );

  return router;
}
