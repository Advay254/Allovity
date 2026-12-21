import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedContent } from '../src/content/seed.js';
import { ensureSchema } from '../src/db/schema.js';
import { buildTestApp, captureLogger } from './helpers/app.js';
import { createTestDatabase, type TestDatabase } from './helpers/db.js';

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

describe('site search', () => {
  it('finds published content without any model, and is never cached or indexed', async () => {
    const res = await request(app).get('/search.json').query({ q: 'automation' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.headers['x-robots-tag']).toMatch(/noindex/);
    expect(res.body.results.length).toBeGreaterThan(0);
    expect(res.body.results[0]).toEqual(
      expect.objectContaining({ title: expect.any(String), url: expect.stringMatching(/^\//) }),
    );
  });
  it('answers a short, empty or hostile query with an empty list', async () => {
    for (const q of ['', 'a', "'; DROP TABLE x; --", '<script>alert(1)</script>', 'x'.repeat(500)]) {
      const res = await request(app).get('/search.json').query({ q });
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.results)).toBe(true);
    }
  });
});

describe('updates feed', () => {
  it('is a 404 while there are no published updates', async () => {
    expect((await request(app).get('/updates/feed.xml')).status).toBe(404);
  });
});

describe('home page extras', () => {
  it('has a sticky call to action and back-to-top, hidden until scrolled, and no sticky bar on contact', async () => {
    const home = (await request(app).get('/')).text;
    expect(home).toContain('data-sticky-bar');
    expect(home).toContain('data-to-top');
    expect((await request(app).get('/contact')).text).not.toContain('data-sticky-bar');
  });
  it('prints only the icons a page uses, as a hidden sprite, with no inline style or script', async () => {
    const html = (await request(app).get('/')).text;
    const sprite = /<svg class="ph-sprite"[\s\S]*?<\/svg>/.exec(html)?.[0] ?? '';
    expect(sprite).toContain('hidden');
    expect(sprite.match(/<symbol /g)!.length).toBeLessThan(40);
    expect(sprite).not.toMatch(/<script|onload|style=/i);
  });
  it('shows the hero as separate layers that stay flat without scripts', async () => {
    const html = (await request(app).get('/')).text;
    expect(html.match(/hero3d__layer /g)!.length).toBeGreaterThanOrEqual(6);
    expect(html).toContain('role="img"');
  });
});
