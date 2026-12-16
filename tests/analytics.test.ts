import { describe, expect, it } from 'vitest';
import { crawlerName, pageGroup } from '../src/analytics/crawlers.js';
import {
  BROWSER_EVENTS,
  cleanEventData,
  cleanUrl,
  SERVER_EVENTS,
  isTrackablePath,
} from '../src/analytics/events.js';
import { TrackerProxy } from '../src/analytics/proxy.js';
import {
  AnalyticsSettings,
  parseDomains,
  parsePath,
  parseSecureAddress,
  parseWebsiteId,
} from '../src/analytics/settings.js';
import { resolveRange } from '../src/analytics/umami-api.js';
import { captureLogger } from './helpers/app.js';

const ID = '3f0b2c1e-8a4d-4c55-9a77-1b2c3d4e5f60';

describe('analytics settings validation', () => {
  it('accepts only a plain https script address on a public host', () => {
    expect(parseSecureAddress('https://u.example.org/script.js', 'x')).toMatchObject({ ok: true });
    for (const bad of [
      'http://u.example.org/script.js',
      'https://127.0.0.1/script.js',
      'https://10.0.0.5/script.js',
      'https://localhost/script.js',
      'https://intranet.local/script.js',
      'https://u.example.org:8443/script.js',
      'https://user:pw@u.example.org/script.js',
      'https://u.example.org/script.js?x=1',
      'https://u.example.org/',
      'javascript:alert(1)',
    ]) {
      expect(parseSecureAddress(bad, 'x').ok, bad).toBe(false);
    }
  });

  it('checks the website id, domains and path names', () => {
    expect(parseWebsiteId(ID).ok).toBe(true);
    expect(parseWebsiteId('not-an-id').ok).toBe(false);
    expect(parseDomains('a.example.org, b.example.org').ok).toBe(true);
    expect(parseDomains('127.0.0.1').ok).toBe(false);
    expect(parsePath('/lib/p.js', 'p', 'file', 'secret-admin').ok).toBe(true);
    for (const bad of [
      '/lib/analytics.js',
      '/lib/umami.js',
      '/lib/track.js',
      '/static/x.js',
      '/secret-admin/x.js',
      '/x//y.js',
      '/lib/../x.js',
      '/lib/p.txt',
    ]) {
      expect(parsePath(bad, 'p', 'file', 'secret-admin').ok, bad).toBe(false);
    }
    expect(parsePath('/lib/c', 'c', 'base', 'a').ok).toBe(true);
    expect(parsePath('/lib/c/', 'c', 'base', 'a').ok).toBe(false);
  });

  it('is off by default and never reads as enabled with half a setup', () => {
    expect(AnalyticsSettings.hydrate({}).enabled).toBe(false);
    expect(
      AnalyticsSettings.hydrate({ enabled: true, scriptUrl: 'https://u.example.org/script.js' })
        .enabled,
    ).toBe(false);
    const on = AnalyticsSettings.hydrate({
      enabled: true,
      scriptUrl: 'https://u.example.org/script.js',
      websiteId: ID,
    });
    expect(on.enabled).toBe(true);
    expect(on.collectBase).toBe('https://u.example.org');
    expect(on.proxy).toBe(true);
  });
});

describe('what may leave the page', () => {
  it('keeps only utm parameters and drops the hash', () => {
    expect(cleanUrl('/pricing?utm_source=News&token=secret#frag')).toBe('/pricing?utm_source=News');
    expect(cleanUrl('https://a.example.org/x?email=me@x.com')).toBe('https://a.example.org/x');
  });

  it('accepts only the named events and strips unknown fields', () => {
    expect(cleanEventData(BROWSER_EVENTS, 'scroll_depth', { depth: 50, extra: 'x' })).toEqual({
      depth: 50,
    });
    expect(cleanEventData(BROWSER_EVENTS, 'scroll_depth', { depth: 51 })).toBeNull();
    expect(cleanEventData(BROWSER_EVENTS, 'unknown_event', {})).toBeNull();
    expect(
      cleanEventData(BROWSER_EVENTS, 'contact_form_started', { email: 'a@b.c' }),
    ).toBeUndefined();
    expect(cleanEventData(BROWSER_EVENTS, 'contact_form_abandoned', { field: 'message' })).toEqual({
      field: 'message',
    });
    expect(
      cleanEventData(BROWSER_EVENTS, 'contact_form_abandoned', { field: 'password' }),
    ).toBeNull();
    expect(
      cleanEventData(BROWSER_EVENTS, 'js_error', { message: 'Boom at https://x.org/a?token=1#h' }),
    ).toEqual({
      message: 'Boom at https://x.org/a',
    });
  });

  it('does not let a browser send the events only the server may send', () => {
    for (const name of Object.keys(SERVER_EVENTS)) {
      expect(cleanEventData(BROWSER_EVENTS, name, { need: 'x', path: '/x' }), name).toBeNull();
    }
  });

  it('never measures the admin area', () => {
    expect(isTrackablePath('/secret-admin/users', 'secret-admin')).toBe(false);
    expect(isTrackablePath('/secret-admin', 'secret-admin')).toBe(false);
    expect(isTrackablePath('/services', 'secret-admin')).toBe(true);
  });
});

describe('the first-party collect route', () => {
  const { logger } = captureLogger();
  const cfg = AnalyticsSettings.hydrate({
    enabled: true,
    scriptUrl: 'https://u.example.org/script.js',
    websiteId: ID,
    domains: 'site.example.org',
  });
  const proxy = new TrackerProxy(
    {} as never,
    { publicSiteUrl: 'https://site.example.org' },
    () => '/static/x.js',
    logger,
  );
  const send = (payload: object, type = 'event') =>
    proxy.sanitize({ type, payload }, cfg, { ip: '9.9.9.9', userAgent: 'UA' });

  it('forwards a clean page view with the saved website id, not the browser one', () => {
    const out = send({
      website: 'attacker-id',
      hostname: 'site.example.org',
      url: '/a?utm_medium=m&secret=1#x',
    });
    expect(out).toMatchObject({
      type: 'event',
      payload: { website: ID, url: '/a?utm_medium=m', ip: '9.9.9.9' },
    });
  });

  it('refuses other hosts and unknown events', () => {
    expect(send({ hostname: 'evil.example.net', url: '/' })).toBeNull();
    expect(
      send({ hostname: 'site.example.org', url: '/', name: 'purchase', data: { total: 5 } }),
    ).toBeNull();
    expect(
      send({ hostname: 'site.example.org', url: '/', name: 'contact_form_submitted' }),
    ).toBeNull();
    expect(
      send({
        hostname: 'site.example.org',
        url: '/',
        name: 'cta_click',
        data: { label: 'Hero primary' },
      }),
    ).not.toBeNull();
  });
});

describe('crawler counting', () => {
  it('names known crawlers and ignores people and our own ping', () => {
    expect(crawlerName('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe('Googlebot');
    expect(crawlerName('Mozilla/5.0 (compatible; GPTBot/1.1)')).toBe('GPTBot');
    expect(crawlerName('Mozilla/5.0 AppleWebKit Chrome/131 Safari/537.36')).toBeNull();
    expect(crawlerName('Allovity-KeepAlive/1')).toBeNull();
    expect(crawlerName(undefined)).toBeNull();
  });

  it('groups paths without keeping them', () => {
    expect(pageGroup('/', 200)).toBe('home');
    expect(pageGroup('/services/web-applications', 200)).toBe('services');
    expect(pageGroup('/anything', 404)).toBe('not found');
    expect(pageGroup('/robots.txt', 200)).toBe('site files');
  });
});

describe('date ranges', () => {
  it('compares with an equally long earlier period', () => {
    const now = Date.UTC(2026, 11, 16, 12);
    const r = resolveRange({ range: '7d' }, now);
    expect(r.unit).toBe('day');
    expect(r.prevTo).toBe(r.from - 1);
    expect(resolveRange({ range: 'today' }, now).unit).toBe('hour');
    expect(resolveRange({ range: 'custom', from: '2026-01-01', to: '2025-01-01' }, now).key).toBe(
      '7d',
    );
  });
});
