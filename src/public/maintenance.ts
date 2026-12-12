import type pg from 'pg';

const KEY = 'maintenance_mode';
const CACHE_MS = 5000;

let cached: { on: boolean; at: number } | null = null;

/** Whether the public site is switched to its maintenance notice. Cached for a few seconds. */
export async function isMaintenance(db: Pick<pg.Pool, 'query'>, now = Date.now()): Promise<boolean> {
  if (cached && now - cached.at < CACHE_MS) return cached.on;
  let on = false;
  try {
    const result = await db.query('SELECT value FROM site_settings WHERE key = $1', [KEY]);
    on = result.rows[0]?.value?.on === true;
  } catch {
    // The notice is only a courtesy: if the database cannot answer, show the site.
  }
  cached = { on, at: now };
  return on;
}

export async function setMaintenance(db: Pick<pg.Pool, 'query'>, on: boolean): Promise<void> {
  await db.query(
    `INSERT INTO site_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [KEY, JSON.stringify({ on })],
  );
  cached = { on, at: Date.now() };
}

/** For tests: forget the cached value. */
export function resetMaintenanceCache(): void {
  cached = null;
}
