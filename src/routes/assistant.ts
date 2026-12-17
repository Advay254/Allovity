import type { Readable } from 'node:stream';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type pg from 'pg';
import { cleanHistory, runChat, type ChatEvent, FRIENDLY_ERROR } from '../assistant/chat.js';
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

  const fail = (res: Response, status: number, message: string): void => {
    res.status(status).setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.json({ error: message });
  };

  router.post(
    '/assistant/chat',
    express.json({ limit: '16kb', type: 'application/json' }),
    (req: Request, res: Response, next: NextFunction) => {
      (async () => {
        if (!sameSite(req, deps.config.publicSiteUrl)) return fail(res, 403, 'Not allowed.');
        const cfg = await assistant.settings.config();
        if (!cfg.active) return fail(res, 404, 'The assistant is off.');
        const key = await assistant.settings.apiKey();
        if (!key) return fail(res, 503, FRIENDLY_ERROR);

        const history = cleanHistory(
          (req.body as { messages?: unknown } | undefined)?.messages,
          cfg.maxMessageChars,
        );
        if (!history) return fail(res, 400, 'That message could not be read.');

        let hit;
        try {
          hit = await store.increment(
            `assistant:${rateLimitKey(getClientIp(req))}`,
            HOUR_MS,
            Date.now(),
          );
        } catch {
          hit = { count: 0, resetMs: 0 };
        }
        if (hit.count > cfg.perHour) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil(hit.resetMs / 1000))));
          return fail(
            res,
            429,
            'You have sent a lot of messages. Please try again a little later.',
          );
        }
        if ((await assistant.counters.today('messages')) >= cfg.dailyCap) {
          return fail(
            res,
            429,
            'The assistant has reached its limit for today. Please use the contact page.',
          );
        }

        assistant.counters.bump('messages');
        if (history.length === 1) assistant.counters.bump('conversations');

        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-transform');
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('X-Robots-Tag', 'noindex');
        res.flushHeaders();
        const holder: { stream?: Readable; closed?: boolean } = {};
        res.on('close', () => {
          holder.closed = true;
          holder.stream?.destroy();
        });
        const emit = (event: ChatEvent): void => {
          if (res.writableEnded || holder.closed) return;
          res.write(`data: ${JSON.stringify(event)}\n\n`);
          (res as unknown as { flush?: () => void }).flush?.();
        };
        await runChat(history, {
          db: pool,
          counters: assistant.counters,
          cfg,
          apiKey: key,
          emit,
          holder,
        });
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
