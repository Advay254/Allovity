import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { home } from '../src/content/definitions/home.js';
import { getPublishedSingleton } from '../src/content/read.js';
import { seedContent, upgradeHomeSplit } from '../src/content/seed.js';
import { createItem } from '../src/content/store.js';
import { ensureSchema } from '../src/db/schema.js';
import {
  resetMaintenanceCache,
  retryAfterSeconds,
  saveMaintenance,
} from '../src/public/maintenance.js';
import { buildTestApp, captureLogger } from './helpers/app.js';
import { createTestDatabase, type TestDatabase } from './helpers/db.js';

const SYSTEM = { actor: 'system', ip: null, maxVersions: 50 } as never;
const databases: TestDatabase[] = [];
const pools: pg.Pool[] = [];

async function fresh(): Promise<pg.Pool> {
  const db = await createTestDatabase();
  databases.push(db);
  const pool = new pg.Pool({ connectionString: db.url, max: 4 });
  pools.push(pool);
  await ensureSchema(pool, { logger: captureLogger().logger });
  return pool;
}

afterAll(async () => {
  await Promise.all(pools.map((p) => p.end()));
  await Promise.all(databases.map((d) => d.drop()));
});

describe('home page split (v2.2.0 upgrade)', () => {
  it('moves what the owner wrote into the new pages and loses nothing', async () => {
    const pool = await fresh();
    const { logger } = captureLogger();
    // A home page as v2.1 stored it, with the owner's own wording.
    const old = home.seed?.()[0]?.values ?? {};
    const oldFields = [
      'servicesHeading',
      'servicesLead',
      'processHeading',
      'processSteps',
      'whyHeading',
      'proofPoints',
    ].map((name) => ({ name, label: name, kind: 'textarea' as const, maxLength: 1200 }));
    const oldHome = { ...home, fields: [...home.fields, ...oldFields] };
    const created = await createItem(
      pool,
      oldHome,
      SYSTEM,
      {
        values: {
          ...old,
          servicesHeading: 'Our craft',
          servicesLead: 'Custom services intro.',
          processHeading: 'Our way',
          processSteps: 'One | First thing\nTwo | Second thing',
          whyHeading: 'Why us',
          proofPoints: 'Fast | Really fast',
        },
        slug: 'home',
        note: 'v2.1',
      },
      { published: true, sortOrder: 0 },
    );
    expect(created.ok, JSON.stringify(created)).toBe(true);

    await upgradeHomeSplit(pool, logger);
    await seedContent(pool, logger);

    const how = (await getPublishedSingleton(pool, 'how-we-work'))?.data as Record<string, string>;
    expect(how.processHeading).toBe('Our way');
    expect(how.processSteps).toBe('One | First thing\nTwo | Second thing');
    expect(how.proofPoints).toBe('Fast | Really fast');
    const intros = (await getPublishedSingleton(pool, 'page-intros'))?.data as Record<
      string,
      string
    >;
    expect(intros.servicesLead).toBe('Custom services intro.');
    expect(intros.servicesHeading).toBe('Our craft');

    const h = (await getPublishedSingleton(pool, 'home'))?.data as Record<string, string>;
    for (const gone of [
      'servicesHeading',
      'servicesLead',
      'processHeading',
      'processSteps',
      'whyHeading',
      'proofPoints',
    ]) {
      expect(h[gone], gone).toBeUndefined();
    }
    expect(h.exploreServices).toBeTruthy();
    expect(h.heroTitle).toBe(old.heroTitle);

    // Running again changes nothing.
    const before = (await pool.query('SELECT count(*)::int AS n FROM content_versions')).rows[0].n;
    await upgradeHomeSplit(pool, logger);
    await seedContent(pool, logger);
    expect((await pool.query('SELECT count(*)::int AS n FROM content_versions')).rows[0].n).toBe(
      before,
    );
  });

  it('does nothing on a new site, which seeds the new shape directly', async () => {
    const pool = await fresh();
    const { logger } = captureLogger();
    await upgradeHomeSplit(pool, logger);
    expect(
      (await pool.query("SELECT count(*)::int AS n FROM content_items WHERE type = 'how-we-work'"))
        .rows[0].n,
    ).toBe(0);
    await seedContent(pool, logger);
    const h = (await getPublishedSingleton(pool, 'home'))?.data as Record<string, string>;
    expect(h.exploreHeading).toBe('Explore');
    expect(h.processSteps).toBeUndefined();
    expect(await getPublishedSingleton(pool, 'how-we-work')).toBeTruthy();
  });
});

describe('maintenance mode', () => {
  it('shows a 503 with the message and a Retry-After from the return time, but keeps health and the admin up', async () => {
    const pool = await fresh();
    const { lines } = captureLogger();
    await seedContent(pool, captureLogger().logger);
    const built = buildTestApp({ pool });
    resetMaintenanceCache();
    const returnAt = new Date(Date.now() + 90 * 60_000).toISOString();
    await saveMaintenance(pool, { on: true, message: 'Upgrading the database.', returnAt });

    const page = await request(built.app).get('/services');
    expect(page.status).toBe(503);
    expect(page.text).toContain('Upgrading the database.');
    expect(Number(page.headers['retry-after'])).toBeGreaterThan(5000);
    expect(Number(page.headers['retry-after'])).toBeLessThanOrEqual(5400);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.text).not.toContain('sa-launch');

    for (const path of ['/health', '/ping', '/healthz', '/robots.txt']) {
      expect((await request(built.app).get(path)).status, path).toBe(200);
    }
    // A deliberate 503 is not an error in the logs.
    expect(
      built.lines.some((l) => l.includes('"level":"error"') && l.includes('"status":503')),
    ).toBe(false);
    void lines;
  });

  it('clamps the Retry-After header', () => {
    expect(retryAfterSeconds({ on: true, message: '', returnAt: null })).toBe(3600);
    expect(
      retryAfterSeconds({
        on: true,
        message: '',
        returnAt: new Date(Date.now() + 5000).toISOString(),
      }),
    ).toBe(60);
    expect(
      retryAfterSeconds({
        on: true,
        message: '',
        returnAt: new Date(Date.now() + 9e9).toISOString(),
      }),
    ).toBe(86_400);
  });
});
