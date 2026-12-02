import type { Queryable } from './audit.js';
import type { ReviewPolicy } from '../security/permissions.js';

/** Team rules live in the site settings table under one fixed key. */
export const TEAM_SETTINGS_KEY = 'team_settings';

export interface TeamPolicy {
  /** How many accounts may hold the admin role at once. */
  maxAdmins: number;
  /** How many editors may exist, or null for no limit. */
  maxEditors: number | null;
  reviewPolicy: ReviewPolicy;
}

export const DEFAULT_TEAM_POLICY: TeamPolicy = {
  maxAdmins: 3,
  maxEditors: null,
  reviewPolicy: 'any-admin',
};

export const MAX_ADMINS_RANGE = { min: 1, max: 20 } as const;
export const MAX_EDITORS_RANGE = { min: 1, max: 5000 } as const;

export const REVIEW_POLICY_LABELS: Record<ReviewPolicy, string> = {
  'any-admin': 'Any admin can review',
  'managing-admin': 'Only the managing admin can review',
};

function clampInt(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

/** Reads the policy, falling back to the defaults for anything missing or out of range. */
export function parsePolicy(raw: unknown): TeamPolicy {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const maxAdmins =
    clampInt(value.maxAdmins, MAX_ADMINS_RANGE.min, MAX_ADMINS_RANGE.max) ??
    DEFAULT_TEAM_POLICY.maxAdmins;
  const maxEditors = clampInt(value.maxEditors, MAX_EDITORS_RANGE.min, MAX_EDITORS_RANGE.max);
  const reviewPolicy: ReviewPolicy =
    value.reviewPolicy === 'managing-admin' ? 'managing-admin' : 'any-admin';
  return { maxAdmins, maxEditors, reviewPolicy };
}

export async function getTeamPolicy(db: Queryable): Promise<TeamPolicy> {
  const result = await db.query('SELECT value FROM site_settings WHERE key = $1', [
    TEAM_SETTINGS_KEY,
  ]);
  return parsePolicy(result.rows[0]?.value);
}

export async function saveTeamPolicy(db: Queryable, policy: TeamPolicy): Promise<void> {
  await db.query(
    `INSERT INTO site_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [TEAM_SETTINGS_KEY, JSON.stringify(policy)],
  );
}

export interface TeamCounts {
  owners: number;
  admins: number;
  editors: number;
  inactive: number;
}

export async function countTeam(db: Queryable): Promise<TeamCounts> {
  const result = await db.query(
    `SELECT count(*) FILTER (WHERE role = 'owner')::int AS owners,
            count(*) FILTER (WHERE role = 'admin')::int AS admins,
            count(*) FILTER (WHERE role = 'editor')::int AS editors,
            count(*) FILTER (WHERE NOT active)::int AS inactive
     FROM admin_users`,
  );
  const row = result.rows[0] as TeamCounts;
  return { owners: row.owners, admins: row.admins, editors: row.editors, inactive: row.inactive };
}
