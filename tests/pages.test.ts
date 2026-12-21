import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedContent } from '../src/content/seed.js';
import { ensureSchema } from '../src/db/schema.js';
import { footerGroups, headerCta, primaryNav } from '../src/config/nav.js';
import { buildTestApp, captureLogger, SITE_URL } from './helpers/app.js';
import { createTestDatabase, type TestDatabase } from './helpers/db.js';

const FLAGS = { products: false, openSource: false, updates: false };

// Real pages need real content, so these tests run against a seeded database.
let db: TestDatabase;
let pool: pg.Pool;
let app: Express;

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.url, max: 4 });
  const { logger } = captureLogger();
  await ensureSchema(pool, { logger });
  await seedContent(pool, logger);
  app = buildTestApp({ pool }).app;
});

afterAll(async () => {
  await pool.end();
  await db.drop();
});

describe('home page', () => {
  it('is short: a hero, two teasers, the explore cards and a closing call to action', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    const html = res.text;
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toMatch(/Engineering what(’|'|&#39;)s next\./);
    expect(html).toContain('<main id="main"');
    expect(html).toContain('<header');
    expect(html).toContain('<footer');
    expect(html).toMatch(/class="skip-link" href="#main"/);
    expect(html).toContain('data-page="home"');
    expect(html).toContain(`&copy; <span class="tabular-nums">${new Date().getFullYear()}</span>`);
    // The long page is gone: no services list, process or "why us" sections on the home page.
    expect(html).not.toContain('id="services"');
    expect(html).not.toContain('id="process"');
    // Hero, the services and process teasers (added in 2.3.0), the explore cards and the closing call.
    expect(html.match(/<section/g)?.length ?? 0).toBeLessThanOrEqual(5);
    // Explore cards lead to real pages.
    for (const href of ['/services', '/how-we-work', '/about', '/contact']) {
      expect(html, href).toContain(`href="${href}"`);
    }
  });

  it('has unique metadata with absolute canonical and social tags', async () => {
    const html = (await request(app).get('/')).text;
    expect(html).toContain('<title>Allovity | Software Engineering Studio</title>');
    expect(html).toContain(`<link rel="canonical" href="${SITE_URL}/">`);
    expect(html).toContain('name="description"');
    expect(html).toContain('property="og:title"');
    expect(html).toContain(`property="og:url" content="${SITE_URL}/"`);
    expect(html).toMatch(
      new RegExp(`property="og:image" content="${SITE_URL}/static/og-image\\.[0-9a-f]{10}\\.png"`),
    );
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html.match(/name="theme-color"/g)).toHaveLength(1);
    expect(html).toMatch(/name="theme-color" content="#[0-9A-Fa-f]{6}"/);
    expect(html).toContain('name="color-scheme" content="only light"');
    expect(html).toContain('page-init.');
    expect(html).not.toContain('theme-init');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).not.toContain('noindex');
  });

  it('only links to places that exist', async () => {
    const entries = [
      ...primaryNav(FLAGS),
      headerCta,
      ...footerGroups(FLAGS).flatMap((g) => g.items),
    ];
    expect(entries.length).toBeGreaterThan(4);
    for (const entry of entries) {
      const res = await request(app).get(entry.href.split('#')[0] as string);
      expect(res.status, entry.href).toBe(200);
    }
    // The old in-page anchors are not used any more.
    const html = (await request(app).get('/')).text;
    expect(html).not.toMatch(/href="#(studio|services|process)"/);
  });

  it('hero buttons go to real pages', async () => {
    const html = (await request(app).get('/')).text;
    expect(html).toMatch(/<a class="btn btn-primary btn-lg" href="\/contact"/);
    expect(html).toMatch(/<a class="btn btn-secondary btn-lg" href="\/services"/);
    expect(html).not.toMatch(/loading="lazy"/);
  });

  it('serves hashed static files with long-lived caching and short HTML caching', async () => {
    const page = await request(app).get('/');
    expect(page.headers['cache-control']).toMatch(/^public, max-age=\d+/);
    const css = /href="(\/static\/public\.[0-9a-f]{10}\.css)"/.exec(page.text)?.[1] as string;
    const res = await request(app).get(css);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const font = /rel="preload" href="(\/static\/inter[^"]+)"/.exec(page.text)?.[1] as string;
    expect((await request(app).get(font)).status).toBe(200);
    expect(page.text).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
  });

  it('serves favicon.ico and the social image as real image files', async () => {
    const ico = await request(app).get('/favicon.ico');
    expect(ico.status).toBe(200);
    expect(ico.headers['content-type']).toMatch(/icon/);
    const page = (await request(app).get('/')).text;
    const og = /property="og:image" content="https:\/\/allovity\.test(\/static\/[^"]+)"/.exec(
      page,
    )?.[1] as string;
    const img = await request(app)
      .get(og)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(img.status).toBe(200);
    expect((img.body as Buffer).subarray(1, 4).toString()).toBe('PNG');
    expect((img.body as Buffer).readUInt32BE(16)).toBe(1200);
    expect((img.body as Buffer).readUInt32BE(20)).toBe(630);
  });
});

describe('section pages', () => {
  it('serves how we work and the services pages with breadcrumbs', async () => {
    for (const path of ['/how-we-work', '/services']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(200);
      expect(res.text.match(/<h1[\s>]/g), path).toHaveLength(1);
      expect(res.text, path).toContain('aria-label="Breadcrumb"');
      expect(res.text, path).toContain(`<link rel="canonical" href="${SITE_URL}${path}">`);
      expect(res.text, path).toContain('BreadcrumbList');
    }
  });

  it('serves a page for each service and 404s an unknown one', async () => {
    const list = (await request(app).get('/services')).text;
    const first = /href="(\/services\/[a-z0-9-]+)"/.exec(list)?.[1];
    expect(first).toBeTruthy();
    const detail = await request(app).get(first as string);
    expect(detail.status).toBe(200);
    expect(detail.text).toContain('aria-label="Breadcrumb"');
    expect((await request(app).get('/services/not-a-service')).status).toBe(404);
  });

  it('lists the new pages in the sitemap and keeps private paths out', async () => {
    const xml = (await request(app).get('/sitemap.xml')).text;
    expect(xml).toContain(`${SITE_URL}/how-we-work`);
    expect(xml).toMatch(/\/services\/[a-z0-9-]+</);
    expect(xml).not.toContain('/assistant');
    expect(xml).not.toContain('/lib/');
  });

  it('answers the keep-awake addresses without caching or logging noise', async () => {
    const ping = await request(app).get('/ping');
    expect(ping.status).toBe(200);
    expect(ping.text).toBe('pong');
    expect(ping.headers['cache-control']).toBe('no-store');
    const health = await request(app).get('/health');
    expect(health.body).toEqual({ ok: true });
  });
});
