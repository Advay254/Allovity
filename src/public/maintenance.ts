import type pg from 'pg';

const KEY = 'maintenance_mode';
const CACHE_MS = 5000;
export const MESSAGE_MAX = 300;

export interface MaintenanceState {
  on: boolean;
  /** Plain text shown under the heading. Empty means the standard line. */
  message: string;
  /** ISO time the site is expected back, or null. */
  returnAt: string | null;
}

const OFF: MaintenanceState = { on: false, message: '', returnAt: null };

let cached: { state: MaintenanceState; at: number } | null = null;

function fromStored(value: unknown): MaintenanceState {
  const v = (value ?? {}) as { on?: unknown; message?: unknown; returnAt?: unknown };
  const returnAt =
    typeof v.returnAt === 'string' && Number.isFinite(Date.parse(v.returnAt)) ? v.returnAt : null;
  return {
    on: v.on === true,
    message: typeof v.message === 'string' ? v.message.slice(0, MESSAGE_MAX) : '',
    returnAt,
  };
}

/**
 * The maintenance state, cached for a few seconds. If the database cannot answer, the last
 * known state is kept, so a site switched to maintenance stays on its notice while the
 * database is down, which is when a notice is most needed.
 */
export async function readMaintenance(
  db: Pick<pg.Pool, 'query'>,
  now = Date.now(),
): Promise<MaintenanceState> {
  if (cached && now - cached.at < CACHE_MS) return cached.state;
  let state = cached?.state ?? OFF;
  try {
    const result = await db.query('SELECT value FROM site_settings WHERE key = $1', [KEY]);
    state = fromStored(result.rows[0]?.value);
  } catch {
    // Keep the last known state.
  }
  cached = { state, at: now };
  return state;
}

/** Whether the public site is switched to its maintenance notice. Cached for a few seconds. */
export async function isMaintenance(
  db: Pick<pg.Pool, 'query'>,
  now = Date.now(),
): Promise<boolean> {
  return (await readMaintenance(db, now)).on;
}

export async function saveMaintenance(
  db: Pick<pg.Pool, 'query'>,
  state: MaintenanceState,
): Promise<void> {
  const clean: MaintenanceState = {
    on: state.on,
    message: state.message.slice(0, MESSAGE_MAX),
    returnAt: state.returnAt,
  };
  await db.query(
    `INSERT INTO site_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [KEY, JSON.stringify(clean)],
  );
  cached = { state: clean, at: Date.now() };
}

/** Switches the notice on or off and keeps the saved message and return time. */
export async function setMaintenance(db: Pick<pg.Pool, 'query'>, on: boolean): Promise<void> {
  const current = await readMaintenance(db, 0);
  await saveMaintenance(db, { ...current, on });
}

/** How long a returning visitor or crawler should wait, in seconds. */
export function retryAfterSeconds(state: MaintenanceState, now = Date.now()): number {
  if (!state.returnAt) return 3600;
  const seconds = Math.ceil((Date.parse(state.returnAt) - now) / 1000);
  return Math.min(86_400, Math.max(60, Number.isFinite(seconds) ? seconds : 3600));
}

/** For tests: forget the cached value. */
export function resetMaintenanceCache(): void {
  cached = null;
}
