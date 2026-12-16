import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { ensureSchema, SchemaError, SCHEMA } from '../src/db/schema.js';
import { captureLogger } from './helpers/app.js';
import { createTestDatabase, type TestDatabase } from './helpers/db.js';

const { logger } = captureLogger();
const pools: pg.Pool[] = [];
const databases: TestDatabase[] = [];

async function fresh(): Promise<pg.Pool> {
  const db = await createTestDatabase();
  databases.push(db);
  const pool = new pg.Pool({ connectionString: db.url, max: 4 });
  pools.push(pool);
  return pool;
}

const tables = async (pool: pg.Pool): Promise<string[]> =>
  (
    await pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    )
  ).rows.map((row) => row.tablename);

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await Promise.all(databases.map((db) => db.drop()));
});

describe('database schema', () => {
  it('creates everything the app needs on an empty database', async () => {
    const pool = await fresh();
    expect(await tables(pool)).toEqual([]);
    const result = await ensureSchema(pool, { logger });
    expect(result.entries).toBe(SCHEMA.length);
    const names = await tables(pool);
    for (const table of [
      'admin_users',
      'admin_sessions',
      'audit_log',
      'content_items',
      'content_versions',
      'site_settings',
      'rate_limit_hits',
      'contact_enquiries',
      'crawler_hits',
      'assistant_counters',
    ]) {
      expect(names).toContain(table);
    }
  });

  it('is safe to run again and keeps existing rows', async () => {
    const pool = await fresh();
    await ensureSchema(pool, { logger });
    await pool.query(`INSERT INTO site_settings (key, value) VALUES ('probe', '{"a":1}'::jsonb)`);
    await ensureSchema(pool, { logger });
    const row = await pool.query("SELECT value FROM site_settings WHERE key = 'probe'");
    expect(row.rows[0]?.value).toEqual({ a: 1 });
  });

  it('two instances starting together do not clash', async () => {
    const pool = await fresh();
    await Promise.all([ensureSchema(pool, { logger }), ensureSchema(pool, { logger })]);
    expect(await tables(pool)).toContain('admin_users');
  });

  it('rolls everything back when a step fails, and says which step', async () => {
    const pool = await fresh();
    const broken = [
      { name: 'good step', sql: 'CREATE TABLE good_step (id int)' },
      { name: 'bad step', sql: 'CREATE TABLE this is not sql' },
    ];
    await expect(ensureSchema(pool, { logger, schema: broken })).rejects.toThrow(SchemaError);
    await expect(ensureSchema(pool, { logger, schema: broken })).rejects.toThrow(/bad step/);
    expect(await tables(pool)).toEqual([]);
  });
});
