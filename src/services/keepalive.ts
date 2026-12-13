import type { KeepAliveConfig } from '../config/env.js';
import type { Logger } from '../lib/logger.js';

export interface KeepAliveStatus {
  /** off: switched off. idle: on but no public address is known. running: pinging. */
  state: 'off' | 'idle' | 'running';
  intervalSeconds: number;
  target: string | null;
  lastAt: Date | null;
  lastOk: boolean | null;
  lastDetail: string;
}

const PING_TIMEOUT_MS = 10_000;
const WARN_EVERY_MS = 3_600_000;

let current: KeepAliveStatus = {
  state: 'off',
  intervalSeconds: 300,
  target: null,
  lastAt: null,
  lastOk: null,
  lastDetail: '',
};

/** Read-only status for the admin Settings page. */
export const keepAliveStatus = (): KeepAliveStatus => ({ ...current });

export interface KeepAlive {
  stop(): void;
}

export interface KeepAliveOptions {
  config: KeepAliveConfig;
  logger: Logger;
  /** Test hook. Defaults to the platform fetch. */
  fetcher?: typeof fetch;
  /** Test hook for the random delay. Returns milliseconds from 0 to 20000. */
  jitter?: () => number;
}

/**
 * Requests this site's own public /health on a timer, so a host that sleeps an idle app has
 * traffic to see. Plain fetch, no redirects followed, a ten second limit. Failures are logged
 * once, then at most once an hour, and one line says when it recovers. The timer is unref'd,
 * so it never keeps the process alive.
 */
export function startKeepAlive(options: KeepAliveOptions): KeepAlive {
  const { config, logger } = options;
  const fetcher = options.fetcher ?? fetch;
  const jitter = options.jitter ?? ((): number => Math.floor(Math.random() * 20_001));

  current = {
    state: 'off',
    intervalSeconds: config.intervalSeconds,
    target: null,
    lastAt: null,
    lastOk: null,
    lastDetail: '',
  };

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

  const target = `${config.url}/health`;
  current.state = 'running';
  current.target = target;
  logger.info('Self ping started', { target, everySeconds: config.intervalSeconds });

  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let failing = false;
  let lastWarnAt = 0;

  const record = (ok: boolean, detail: string): void => {
    current.lastAt = new Date();
    current.lastOk = ok;
    current.lastDetail = detail;
  };

  const ping = async (): Promise<void> => {
    try {
      const response = await fetcher(target, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': 'Allovity-KeepAlive/1' },
        signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      });
      await response.arrayBuffer().catch(() => undefined);
      if (response.status !== 200) throw new Error(`status ${response.status}`);
      record(true, 'OK');
      if (failing) {
        failing = false;
        logger.info('Self ping recovered');
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 120) : 'unknown';
      record(false, reason);
      const now = Date.now();
      if (!failing || now - lastWarnAt >= WARN_EVERY_MS) {
        logger.warn('Self ping failed', { target, reason });
        lastWarnAt = now;
      }
      failing = true;
    }
  };

  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(
      () => {
        void ping().finally(schedule);
      },
      config.intervalSeconds * 1000 + jitter(),
    );
    timer.unref();
  };
  schedule();

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      current = { ...current, state: 'off' };
    },
  };
}
