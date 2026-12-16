import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { keepAliveStatus, startKeepAlive } from '../src/services/keepalive.js';

const BASE = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost/db',
  PUBLIC_SITE_URL: 'https://www.example.com',
  ADMIN_PATH_SLUG: 'k3x9Qm7vT2pLw8Zr4NbY',
};

const keep = (extra: Record<string, string>) => loadConfig({ ...BASE, ...extra }).config.keepAlive;

function recorder() {
  const lines: string[] = [];
  const logger = {
    info: (m: string) => lines.push(`info: ${m}`),
    warn: (m: string) => lines.push(`warn: ${m}`),
    error: () => undefined,
    debug: () => undefined,
  } as never;
  return { lines, logger };
}

afterEach(() => vi.useRealTimers());

describe('keep-alive settings', () => {
  it('is on by default, every 3 minutes, using the host address first', () => {
    const c = keep({ RENDER_EXTERNAL_URL: 'https://app.onrender.com' });
    expect(c).toMatchObject({
      enabled: true,
      intervalSeconds: 180,
      url: 'https://app.onrender.com',
      source: 'RENDER_EXTERNAL_URL',
    });
  });

  it('prefers an explicit address, then falls back to the site address', () => {
    expect(keep({ SELF_PING_URL: 'https://ping.example.com/x' }).url).toBe(
      'https://ping.example.com',
    );
    expect(keep({}).source).toBe('PUBLIC_SITE_URL');
    expect(keep({ PUBLIC_BASE_URL: 'https://base.example.com' }).source).toBe('PUBLIC_BASE_URL');
  });

  it('can be switched off and keeps the interval inside 60 to 600 seconds', () => {
    expect(keep({ SELF_PING: 'off' }).enabled).toBe(false);
    expect(keep({ SELF_PING_INTERVAL_SECONDS: '30' }).intervalSeconds).toBe(180);
    expect(keep({ SELF_PING_INTERVAL_SECONDS: '240' }).intervalSeconds).toBe(240);
  });
});

describe('keep-alive timer', () => {
  it('stays off with one info line when no address is known', () => {
    const { lines, logger } = recorder();
    startKeepAlive({
      config: { enabled: true, intervalSeconds: 180, url: null, source: null },
      logger,
    });
    expect(lines).toHaveLength(1);
    expect(keepAliveStatus().state).toBe('idle');
  });

  it('pings soon after start, then on the interval, with a plain request', async () => {
    vi.useFakeTimers();
    const { logger } = recorder();
    const fetcher = vi.fn(async () => new Response('pong', { status: 200 }));
    const handle = startKeepAlive({
      config: {
        enabled: true,
        intervalSeconds: 180,
        url: 'https://x.example',
        source: 'SELF_PING_URL',
      },
      logger,
      fetcher: fetcher as never,
      firstDelayMs: 10_000,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://x.example/ping');
    expect(init.redirect).toBeUndefined();
    expect(init.headers).toBeUndefined();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(keepAliveStatus()).toMatchObject({ lastOk: true, total: 2 });
    handle.stop();
  });

  it('logs the first failure once and the recovery once', async () => {
    vi.useFakeTimers();
    const { lines, logger } = recorder();
    let up = false;
    const handle = startKeepAlive({
      config: { enabled: true, intervalSeconds: 60, url: 'https://x.example', source: null },
      logger,
      fetcher: (async () => {
        if (!up) throw new Error('refused');
        return new Response('pong');
      }) as never,
      firstDelayMs: 1000,
    });
    await vi.advanceTimersByTimeAsync(1000 + 60_000 * 4);
    expect(lines.filter((l) => l.startsWith('warn'))).toHaveLength(1);
    up = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines.filter((l) => l.includes('recovered'))).toHaveLength(1);
    handle.stop();
  });
});
