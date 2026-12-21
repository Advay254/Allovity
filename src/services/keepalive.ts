import type { KeepAliveConfig } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import { snapshot } from '../lib/runtime.js';

export interface KeepAliveStatus {
  /** off: switched off. idle: on but no public address is known. running: pinging. */
  state: 'off' | 'idle' | 'running';
  intervalSeconds: number;
  target: string | null;
  /** Which setting the address came from. */
  source: string | null;
  lastAt: Date | null;
  lastOk: boolean | null;
  lastDetail: string;
  total: number;
  failed: number;
}

const PING_TIMEOUT_MS = 15_000;
const FIRST_PING_MS = 10_000;
const LOG_EACH_FIRST = 5;
const SUMMARY_MS = 3_600_000;

const blank = (): KeepAliveStatus => ({
  state: 'off',
  intervalSeconds: 180,
  target: null,
  source: null,
  lastAt: null,
  lastOk: null,
  lastDetail: '',
  total: 0,
  failed: 0,
});

let current: KeepAliveStatus = blank();

/** Read-only status for the admin Settings page. */
export const keepAliveStatus = (): KeepAliveStatus => ({ ...current });

export interface KeepAlive {
  stop(): void;
}

export interface KeepAliveOptions {
  config: KeepAliveConfig;
  logger: Logger;
  /** Test hooks. */
  fetcher?: typeof fetch;
  firstDelayMs?: number;
  summaryMs?: number;
}

/**
 * Requests this site's own public /ping on a timer, so a host that sleeps an idle app sees
 * traffic. It is a plain GET with default headers, redirects followed and a 15 second limit,
 * so the request looks like any visitor's. The first ping is sent shortly after start.
 *
 * It cannot wake a sleeping app: once the host has stopped the process, nothing here runs. An
 * outside monitor is the dependable backup, and Settings says so.
 *
 * Logging: each of the first five results at info level, then one summary line an hour, plus
 * a line on the first failure and another on recovery.
 */
export function startKeepAlive(options: KeepAliveOptions): KeepAlive {
  const { config, logger } = options;
  const fetcher = options.fetcher ?? fetch;
  const firstDelay = options.firstDelayMs ?? FIRST_PING_MS;
  const summaryEvery = options.summaryMs ?? SUMMARY_MS;

  current = { ...blank(), intervalSeconds: config.intervalSeconds, source: config.source };

  if (!config.enabled) {
    logger.info('Self ping is off (SELF_PING=off)');
    return { stop: () => undefined };
  }
  if (!config.url) {
    current.state = 'idle';
    logger.info(
      'Self ping stays off: no public address is known. Set SELF_PING_URL or PUBLIC_BASE_URL.',
    );
    return { stop: () => undefined };
  }

  const target = `${config.url}/ping`;
  current.state = 'running';
  current.target = target;
  logger.info('Self ping started', {
    target,
    source: config.source,
    everySeconds: config.intervalSeconds,
    firstInSeconds: Math.round(firstDelay / 1000),
  });

  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let failing = false;
  let sinceSummary = { ok: 0, failed: 0, last: '' };

  const ping = async (): Promise<void> => {
    let ok = false;
    let detail = '';
    try {
      const response = await fetcher(target, { signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
      await response.arrayBuffer().catch(() => undefined);
      ok = response.ok;
      detail = `status ${response.status}`;
    } catch (error) {
      detail = error instanceof Error ? error.message.slice(0, 120) : 'unknown error';
    }
    current.total += 1;
    current.lastAt = new Date();
    current.lastOk = ok;
    current.lastDetail = ok ? 'OK' : detail;
    if (ok) sinceSummary.ok += 1;
    else {
      sinceSummary.failed += 1;
      current.failed += 1;
    }
    sinceSummary.last = detail;

    if (ok && failing) {
      failing = false;
      logger.info('Self ping recovered', { target, result: detail });
    } else if (!ok && !failing) {
      failing = true;
      logger.warn('Self ping failed', { target, result: detail });
    } else if (current.total <= LOG_EACH_FIRST) {
      logger.info('Self ping', {
        n: current.total,
        ok,
        result: detail,
      });
    }
  };

  const schedule = (delay: number): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void ping().finally(() => schedule(config.intervalSeconds * 1000));
    }, delay);
  };
  schedule(firstDelay);

  const summary = setInterval(() => {
    logger.info('Self ping summary, last hour', {
      ok: sinceSummary.ok,
      failed: sinceSummary.failed,
      lastResult: sinceSummary.last || 'none yet',
      ...snapshot(),
    });
    sinceSummary = { ok: 0, failed: 0, last: sinceSummary.last };
  }, summaryEvery);

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      clearInterval(summary);
      current = { ...current, state: 'off' };
    },
  };
}
