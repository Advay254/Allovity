import type pg from 'pg';
import type { Logger } from '../lib/logger.js';
import { allDefinitions } from './registry.js';
import { createItem, type Ctx } from './store.js';

const SYSTEM: Ctx = { actor: 'system', ip: null, maxVersions: 50 };

/**
 * Creates the starting content for each type once. A marker row is written the first time
 * a type is seeded, so content that someone later deletes is never brought back. A failure
 * is logged as a warning and never stops the server.
 */
export async function seedContent(pool: pg.Pool, logger: Logger): Promise<void> {
  for (const def of allDefinitions()) {
    if (!def.seed) continue;
    const marker = `content_seeded:${def.id}`;
    try {
      const seeded = await pool.query('SELECT 1 FROM site_settings WHERE key = $1', [marker]);
      if (seeded.rows.length > 0) continue;
      const items = def.seed();
      for (const [index, item] of items.entries()) {
        const result = await createItem(
          pool,
          def,
          SYSTEM,
          { values: item.values, slug: item.slug ?? '', note: 'Initial content' },
          { published: true, sortOrder: (index + 1) * 10 },
        );
        if (!result.ok) {
          // A slug already taken means someone created content first: leave it alone.
          if (result.kind === 'invalid' && result.errors?.slug) continue;
          throw new Error(`${result.message} ${JSON.stringify(result.errors ?? {})}`);
        }
      }
      await pool.query(
        `INSERT INTO site_settings (key, value) VALUES ($1, '{"seeded": true}'::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [marker],
      );
      logger.info('Content seeded', { type: def.id });
    } catch (error) {
      logger.warn('Content seeding failed', { type: def.id, err: error });
    }
  }
}
