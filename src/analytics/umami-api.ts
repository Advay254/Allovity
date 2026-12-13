import type { Logger } from '../lib/logger.js';
import { BROWSER_EVENTS, SERVER_EVENTS } from './events.js';
import type { AnalyticsConfig, AnalyticsSettings } from './settings.js';

const DAY = 86_400_000;
const TIMEOUT_MS = 8000;
const MAX_BODY = 2 * 1024 * 1024;
const CACHE_MS = 60_000;
const TOKEN_MS = 25 * 60_000;

export type RangeKey = 'today' | '7d' | '30d' | 'custom';

export interface Range {
  key: RangeKey;
  label: string;
  from: number;
  to: number;
  prevFrom: number;
  prevTo: number;
  unit: 'hour' | 'day' | 'month';
}

const startOfDay = (ms: number): number => Math.floor(ms / DAY) * DAY;

/** Works out the window and the window before it. Dates are UTC days. */
export function resolveRange(
  input: { range?: string; from?: string; to?: string },
  now = Date.now(),
): Range {
  const key = input.range;
  if (key === 'today') {
    const from = startOfDay(now);
    return {
      key: 'today',
      label: 'Today',
      from,
      to: now,
      prevFrom: from - DAY,
      prevTo: now - DAY,
      unit: 'hour',
    };
  }
  if (key === 'custom') {
    const parse = (value: string | undefined): number | null => {
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
      const ms = Date.parse(`${value}T00:00:00Z`);
      return Number.isFinite(ms) ? ms : null;
    };
    const a = parse(input.from);
    const b = parse(input.to);
    if (a !== null && b !== null && b >= a && b - a <= 365 * DAY) {
      const to = Math.min(b + DAY - 1, now);
      const from = a;
      const length = to - from;
      return {
        key: 'custom',
        label: `${input.from} to ${input.to}`,
        from,
        to,
        prevFrom: from - length - 1,
        prevTo: from - 1,
        unit: length > 92 * DAY ? 'month' : 'day',
      };
    }
  }
  const days = key === '30d' ? 30 : 7;
  const from = startOfDay(now) - (days - 1) * DAY;
  const length = now - from;
  return {
    key: key === '30d' ? '30d' : '7d',
    label: days === 30 ? 'Last 30 days' : 'Last 7 days',
    from,
    to: now,
    prevFrom: from - length - 1,
    prevTo: from - 1,
    unit: 'day',
  };
}

export interface Change {
  value: number;
  prev: number;
  /** Percent change, or null when there is nothing to compare with. */
  change: number | null;
}

export interface Row {
  label: string;
  value: number;
  share: number;
}

export type FailureKind = 'not_configured' | 'login_failed' | 'unreachable';

export interface Overview {
  state: 'ok';
  range: { key: RangeKey; label: string; from: string; to: string; unit: string };
  visitors: Change;
  visits: Change;
  pageviews: Change;
  live: number | null;
  series: Array<{ t: string; views: number; visitors: number }>;
  pages: Row[];
  referrers: Row[];
  countries: Row[];
  devices: Row[];
  browsers: Row[];
  systems: Row[];
  events: Array<{ name: string; value: number; server: boolean }>;
  funnel: { seen: number; started: number; sent: number; abandoned: number };
  notFound: Array<{ path: string; value: number }>;
  speed: Array<{ label: string; value: string; note: string }> | null;
  partial: string[];
  fetchedAt: string;
}

class UmamiFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;

const num = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object') {
    const inner = (value as Json).value;
    if (typeof inner === 'number' && Number.isFinite(inner)) return inner;
  }
  return 0;
};

const change = (value: number, prev: number): Change => ({
  value,
  prev,
  change: prev > 0 ? Math.round(((value - prev) / prev) * 1000) / 10 : null,
});

function rows(list: unknown, label: (raw: string) => string, limit = 8): Row[] {
  if (!Array.isArray(list)) return [];
  const items = list
    .map((item) => {
      const entry = item as Json;
      const raw =
        typeof entry.x === 'string' ? entry.x : typeof entry.value === 'string' ? entry.value : '';
      return { raw, value: num(entry.y ?? entry.total ?? entry.count) };
    })
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
  const total = items.reduce((sum, item) => sum + item.value, 0) || 1;
  return items.map((item) => ({
    label: label(item.raw) || 'Unknown',
    value: item.value,
    share: Math.round((item.value / total) * 100),
  }));
}

const countryNames = ((): Intl.DisplayNames | null => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

const countryLabel = (code: string): string => {
  if (!/^[A-Za-z]{2}$/.test(code)) return code;
  try {
    return countryNames?.of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
};

const titleCase = (value: string): string =>
  value ? value[0]?.toUpperCase() + value.slice(1) : value;

/** Reads figures from the owner's Umami with a read-only login. Server side only. */
export class UmamiReader {
  private token: { value: string; base: string; at: number } | null = null;
  private cache = new Map<string, { at: number; promise: Promise<Overview> }>();
  private pathType: 'path' | 'url' = 'path';

  constructor(
    private readonly settings: AnalyticsSettings,
    private readonly logger: Logger,
  ) {}

  clear(): void {
    this.token = null;
    this.cache.clear();
  }

  openUrl(cfg: AnalyticsConfig): string {
    return cfg.origin && cfg.websiteId ? `${cfg.origin}/websites/${cfg.websiteId}` : '';
  }

  private async fetchJson(
    url: string,
    init: RequestInit,
  ): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new UmamiFailure('unreachable', 'Umami did not answer.');
    }
    const text = await response.text();
    if (text.length > MAX_BODY) throw new UmamiFailure('unreachable', 'Umami sent too much data.');
    let body: unknown = null;
    try {
      body = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }

  private async login(cfg: AnalyticsConfig): Promise<string> {
    const creds = await this.settings.login();
    if (!creds || !cfg.collectBase || !cfg.websiteId) {
      throw new UmamiFailure('not_configured', 'No read-only login is saved.');
    }
    const base = `${cfg.collectBase}/api`;
    const { status, body } = await this.fetchJson(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username: creds.user, password: creds.password }),
    });
    const token = (body as Json | null)?.token;
    if (status === 401 || status === 403 || (status === 200 && typeof token !== 'string')) {
      throw new UmamiFailure('login_failed', 'Umami refused the saved login.');
    }
    if (status >= 300 || typeof token !== 'string') {
      throw new UmamiFailure('unreachable', `Umami answered with status ${status}.`);
    }
    this.token = { value: token, base, at: Date.now() };
    return token;
  }

  private async get(
    cfg: AnalyticsConfig,
    path: string,
    params: Record<string, string | number>,
  ): Promise<unknown> {
    const base = `${cfg.collectBase}/api`;
    const query = new URLSearchParams(
      Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]),
    );
    const call = async (token: string): Promise<{ status: number; body: unknown }> =>
      this.fetchJson(`${base}${path}?${query.toString()}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
    let token =
      this.token && this.token.base === base && Date.now() - this.token.at < TOKEN_MS
        ? this.token.value
        : await this.login(cfg);
    let result = await call(token);
    if (result.status === 401) {
      token = await this.login(cfg);
      result = await call(token);
    }
    if (result.status === 401 || result.status === 403) {
      throw new UmamiFailure('login_failed', 'Umami refused the saved login.');
    }
    if (result.status >= 500) throw new UmamiFailure('unreachable', 'Umami had a problem.');
    if (result.status >= 400) throw new Error(`HTTP ${result.status}`);
    return result.body;
  }

  /** The login works and the website can be read. Used by the test button. */
  async test(): Promise<{ ok: boolean; message: string }> {
    const cfg = await this.settings.config();
    try {
      this.token = null;
      const now = Date.now();
      await this.get(cfg, `/websites/${cfg.websiteId}/stats`, { startAt: now - DAY, endAt: now });
      return { ok: true, message: 'Connected. The website can be read with the saved login.' };
    } catch (error) {
      return {
        ok: false,
        message: failureText(error instanceof UmamiFailure ? error.kind : 'unreachable'),
      };
    }
  }

  overview(range: Range): Promise<Overview> {
    const key = `${range.key}|${Math.floor(range.from / 60_000)}|${Math.floor(range.to / (range.key === 'custom' ? DAY : 60_000))}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
    const promise = this.build(range);
    this.cache.set(key, { at: Date.now(), promise });
    // A failure is not kept for a minute: the next request tries again.
    promise.catch(() => {
      if (this.cache.get(key)?.promise === promise) this.cache.delete(key);
    });
    if (this.cache.size > 24) {
      const oldest = [...this.cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) this.cache.delete(oldest[0]);
    }
    return promise;
  }

  private async build(range: Range): Promise<Overview> {
    const cfg = await this.settings.config();
    if (!cfg.scriptUrl || !cfg.websiteId) throw new UmamiFailure('not_configured', 'Not set up.');
    const id = cfg.websiteId;
    const window = { startAt: range.from, endAt: range.to };
    // One login first, so the parallel calls below do not each log in.
    if (!this.token || Date.now() - this.token.at >= TOKEN_MS) await this.login(cfg);

    const partial: string[] = [];
    const soft = async <T>(name: string, run: () => Promise<T>, otherwise: T): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        if (error instanceof UmamiFailure && error.kind !== 'unreachable') throw error;
        partial.push(name);
        return otherwise;
      }
    };
    const metric = (type: string, limit = 10): Promise<unknown> =>
      this.get(cfg, `/websites/${id}/metrics`, { ...window, type, limit });
    const pagesMetric = async (): Promise<unknown> => {
      try {
        return await metric(this.pathType, 10);
      } catch (error) {
        if (error instanceof UmamiFailure) throw error;
        this.pathType = this.pathType === 'path' ? 'url' : 'path';
        return metric(this.pathType, 10);
      }
    };

    const [
      cur,
      prev,
      series,
      live,
      pages,
      referrers,
      countries,
      devices,
      browsers,
      systems,
      events,
      notFound,
      speed,
    ] = await Promise.all([
      this.get(cfg, `/websites/${id}/stats`, window) as Promise<Json>,
      soft(
        'previous period',
        () =>
          this.get(cfg, `/websites/${id}/stats`, {
            startAt: range.prevFrom,
            endAt: range.prevTo,
          }) as Promise<Json>,
        {} as Json,
      ),
      soft(
        'chart',
        () =>
          this.get(cfg, `/websites/${id}/pageviews`, {
            ...window,
            unit: range.unit,
            timezone: 'UTC',
          }),
        null as unknown,
      ),
      soft('live visitors', () => this.get(cfg, `/websites/${id}/active`, {}), null as unknown),
      soft('pages', pagesMetric, [] as unknown),
      soft('referrers', () => metric('referrer'), [] as unknown),
      soft('countries', () => metric('country'), [] as unknown),
      soft('devices', () => metric('device'), [] as unknown),
      soft('browsers', () => metric('browser'), [] as unknown),
      soft('systems', () => metric('os'), [] as unknown),
      soft('events', () => metric('event', 50), [] as unknown),
      soft(
        'missing pages',
        () =>
          this.get(cfg, `/websites/${id}/event-data/values`, {
            ...window,
            event: 'not_found',
            propertyName: 'path',
          }),
        [] as unknown,
      ),
      soft('page speed', () => this.speed(cfg, range), null as Overview['speed']),
    ]);

    const visitors = change(num(cur.visitors), num(prev.visitors));
    const visits = change(num(cur.visits), num(prev.visits));
    const pageviews = change(num(cur.pageviews), num(prev.pageviews));

    const eventRows = rows(events, (raw) => raw, 50);
    const eventValue = (name: string): number =>
      eventRows.find((r) => r.label === name)?.value ?? 0;
    const names = [...Object.keys(BROWSER_EVENTS), ...Object.keys(SERVER_EVENTS)];

    const unitLabel = (ms: number): string => new Date(ms).toISOString();
    const buckets = new Map<number, { views: number; visitors: number }>();
    const step = range.unit === 'hour' ? 3_600_000 : DAY;
    if (range.unit !== 'month') {
      for (let t = Math.floor(range.from / step) * step; t <= range.to; t += step) {
        buckets.set(t, { views: 0, visitors: 0 });
      }
    }
    const add = (list: unknown, field: 'views' | 'visitors'): void => {
      if (!Array.isArray(list)) return;
      for (const item of list as Json[]) {
        const raw = String(item.x ?? '');
        const ms = Date.parse(
          /[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`,
        );
        if (!Number.isFinite(ms)) continue;
        const bucketKey =
          range.unit === 'month'
            ? Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), 1)
            : Math.floor(ms / step) * step;
        const entry = buckets.get(bucketKey) ?? { views: 0, visitors: 0 };
        entry[field] += num(item.y);
        buckets.set(bucketKey, entry);
      }
    };
    const seriesJson = (series ?? {}) as Json;
    add(seriesJson.pageviews, 'views');
    add(seriesJson.sessions, 'visitors');

    const activeJson = (live ?? {}) as Json;
    const liveCount =
      live === null ? null : num(activeJson.visitors ?? activeJson.x ?? activeJson.y);

    return {
      state: 'ok',
      range: {
        key: range.key,
        label: range.label,
        from: unitLabel(range.from),
        to: unitLabel(range.to),
        unit: range.unit,
      },
      visitors,
      visits,
      pageviews,
      live: liveCount,
      series: [...buckets.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([t, v]) => ({ t: unitLabel(t), views: v.views, visitors: v.visitors })),
      pages: rows(pages, (raw) => raw || '/'),
      referrers: rows(referrers, (raw) => raw || 'Direct'),
      countries: rows(countries, countryLabel),
      devices: rows(devices, titleCase),
      browsers: rows(browsers, titleCase),
      systems: rows(systems, (raw) => raw),
      events: names.map((name) => ({
        name,
        value: eventValue(name),
        server: name in SERVER_EVENTS,
      })),
      funnel: {
        seen: eventValue('contact_form_seen'),
        started: eventValue('contact_form_started'),
        sent: eventValue('contact_form_submitted'),
        abandoned: eventValue('contact_form_abandoned'),
      },
      notFound: rows(notFound, (raw) => raw, 15).map((r) => ({ path: r.label, value: r.value })),
      speed: speed as Overview['speed'],
      partial,
      fetchedAt: new Date().toISOString(),
    };
  }

  /** Umami's page speed summary, when this version offers it. Shape differs by version, so read loosely. */
  private async speed(cfg: AnalyticsConfig, range: Range): Promise<Overview['speed']> {
    const body = await this.get(cfg, `/websites/${cfg.websiteId}/performance`, {
      startAt: range.from,
      endAt: range.to,
      unit: 'day',
      timezone: 'UTC',
    });
    const found: Record<string, number[]> = {};
    const visit = (value: unknown, depth: number): void => {
      if (depth > 3 || value === null || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        for (const item of value.slice(0, 400)) visit(item, depth + 1);
        return;
      }
      for (const [key, inner] of Object.entries(value as Json)) {
        const k = key.toLowerCase();
        if (['lcp', 'inp', 'cls', 'fcp', 'ttfb'].includes(k)) {
          const n = num(inner);
          if (n > 0 || k === 'cls') (found[k] ??= []).push(n);
        } else visit(inner, depth + 1);
      }
    };
    visit(body, 0);
    const labels: Array<[string, string, string]> = [
      ['lcp', 'Largest content paint', 'ms'],
      ['inp', 'Interaction delay', 'ms'],
      ['cls', 'Layout shift', ''],
      ['fcp', 'First content paint', 'ms'],
      ['ttfb', 'Server response', 'ms'],
    ];
    const out = labels
      .filter(([key]) => (found[key]?.length ?? 0) > 0)
      .map(([key, label, unit]) => {
        const list = found[key] as number[];
        const avg = list.reduce((a, b) => a + b, 0) / list.length;
        return {
          label,
          value: unit === 'ms' ? `${Math.round(avg)} ms` : avg.toFixed(2),
          note: 'average',
        };
      });
    return out.length > 0 ? out : null;
  }
}

export function failureText(kind: FailureKind): string {
  if (kind === 'not_configured')
    return 'Add the read-only Umami login in Settings to see figures here.';
  if (kind === 'login_failed')
    return 'Umami refused the saved login. Check the username and password in Settings.';
  return 'Umami could not be reached just now. Try again in a moment.';
}

export function classify(error: unknown, logger: Logger): FailureKind {
  if (error instanceof UmamiFailure) return error.kind;
  logger.warn('Analytics figures could not be read', {
    reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown',
  });
  return 'unreachable';
}
