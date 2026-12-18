import type pg from 'pg';
import net from 'node:net';
import { SECRET_KEY_PATTERN } from '../lib/logger.js';

export type AuditAction =
  | 'auth.sign_in'
  | 'auth.sign_in_failed'
  | 'auth.throttled'
  | 'auth.sign_out'
  | 'auth.two_step_failed'
  | 'session.revoked'
  | 'session.revoked_all'
  | 'password.changed'
  | 'password.forced_change'
  | 'two_step.enrolled'
  | 'two_step.disabled'
  | 'two_step.reset'
  | 'recovery_code.used'
  | 'recovery_code.regenerated'
  | 'user.created'
  | 'user.role_changed'
  | 'user.deactivated'
  | 'user.reactivated'
  | 'user.password_reset'
  | 'content.created'
  | 'content.saved'
  | 'content.published'
  | 'content.unpublished'
  | 'content.archived'
  | 'content.restored'
  | 'content.version_restored'
  | 'content.reordered'
  | 'content.deleted'
  | 'media.uploaded'
  | 'media.updated'
  | 'media.deleted'
  | 'media.upload_rejected'
  | 'storage.settings_updated'
  | 'storage.connection_tested'
  | 'storage.credentials_removed'
  | 'system.first_owner_created'
  | 'user.updated'
  | 'user.deleted'
  | 'user.sections_changed'
  | 'user.manager_changed'
  | 'ownership.transferred'
  | 'team.policy_changed'
  | 'review.submitted'
  | 'review.withdrawn'
  | 'review.approved'
  | 'review.changes_requested'
  | 'review.rejected'
  | 'passkey.added'
  | 'passkey.removed'
  | 'system.emergency_recovery'
  | 'profile.updated'
  | 'profile.picture_changed'
  | 'profile.picture_removed'
  | 'enquiry.received'
  | 'enquiry.updated'
  | 'enquiry.deleted'
  | 'enquiry.exported'
  | 'site.maintenance_changed'
  | 'analytics.settings_updated'
  | 'analytics.connection_tested'
  | 'assistant.settings_updated'
  | 'assistant.connection_tested'
  | 'assistant.provider_changed';

export const AUDIT_ACTIONS: readonly AuditAction[] = [
  'auth.sign_in',
  'auth.sign_in_failed',
  'auth.throttled',
  'auth.sign_out',
  'auth.two_step_failed',
  'session.revoked',
  'session.revoked_all',
  'password.changed',
  'password.forced_change',
  'two_step.enrolled',
  'two_step.disabled',
  'two_step.reset',
  'recovery_code.used',
  'recovery_code.regenerated',
  'user.created',
  'user.role_changed',
  'user.deactivated',
  'user.reactivated',
  'user.password_reset',
  'content.created',
  'content.saved',
  'content.published',
  'content.unpublished',
  'content.archived',
  'content.restored',
  'content.version_restored',
  'content.reordered',
  'content.deleted',
  'media.uploaded',
  'media.updated',
  'media.deleted',
  'media.upload_rejected',
  'storage.settings_updated',
  'storage.connection_tested',
  'storage.credentials_removed',
  'system.first_owner_created',
  'user.updated',
  'user.deleted',
  'user.sections_changed',
  'user.manager_changed',
  'ownership.transferred',
  'team.policy_changed',
  'review.submitted',
  'review.withdrawn',
  'review.approved',
  'review.changes_requested',
  'review.rejected',
  'passkey.added',
  'passkey.removed',
  'system.emergency_recovery',
  'profile.updated',
  'profile.picture_changed',
  'profile.picture_removed',
  'enquiry.received',
  'enquiry.updated',
  'enquiry.deleted',
  'enquiry.exported',
  'site.maintenance_changed',
  'analytics.settings_updated',
  'analytics.connection_tested',
  'assistant.settings_updated',
  'assistant.connection_tested',
  'assistant.provider_changed',
];

export interface AuditEvent {
  /** `user:<id>`, `system` or `anonymous`. */
  actor: string;
  action: AuditAction;
  entity: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

const MAX_VALUE_LENGTH = 200;

/** Drops secret-looking keys and long values so the row always fits the size limit. */
export function cleanMetadata(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(input ?? {})) {
    if (count >= 20) break;
    if (SECRET_KEY_PATTERN.test(key)) continue;
    if (typeof value === 'string') output[key] = value.slice(0, MAX_VALUE_LENGTH);
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      output[key] = value;
    } else continue;
    count += 1;
  }
  return output;
}

export interface Queryable {
  query: pg.Pool['query'];
}

/** Writes one event. A failure is returned, never thrown, so auditing cannot break a request. */
export async function writeAudit(db: Queryable, event: AuditEvent): Promise<boolean> {
  const ip = event.ip && net.isIP(event.ip) ? event.ip : null;
  try {
    await db.query(
      `INSERT INTO audit_log (actor, action, entity, entity_id, metadata, ip_address)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [
        event.actor,
        event.action,
        event.entity,
        event.entityId ?? null,
        JSON.stringify(cleanMetadata(event.metadata)),
        ip,
      ],
    );
    return true;
  } catch {
    return false;
  }
}

export interface AuditRow {
  id: string;
  actor: string;
  action: string;
  entity: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  createdAt: Date;
}

export const AUDIT_PAGE_SIZE = 25;

/** Whose events a viewer may see. The restriction is part of the query, not the view. */
export type AuditScope = { kind: 'all' } | { kind: 'team'; adminId: string };

export interface AuditFilter {
  /** Only these action codes. Built from a category by the caller. */
  actions?: readonly string[];
  actor?: string;
  /** Inclusive day range, as YYYY-MM-DD in UTC. */
  from?: string;
  to?: string;
  page: number;
  scope?: AuditScope;
}

export async function listAudit(
  db: Queryable,
  filter: AuditFilter,
): Promise<{ rows: AuditRow[]; hasMore: boolean }> {
  const where: string[] = [];
  const params: unknown[] = [];
  const scope = filter.scope ?? { kind: 'all' };
  if (scope.kind === 'team') {
    params.push(scope.adminId);
    const me = `$${params.length}`;
    // Events where the actor or the target account is the admin or one of their editors.
    where.push(
      `(actor IN (SELECT 'user:' || id::text FROM admin_users WHERE id = ${me}::uuid OR manager_id = ${me}::uuid)
        OR (entity = 'admin_user' AND entity_id IN (SELECT id::text FROM admin_users WHERE id = ${me}::uuid OR manager_id = ${me}::uuid)))`,
    );
  }
  if (filter.actions && filter.actions.length > 0) {
    params.push([...filter.actions]);
    where.push(`action = ANY($${params.length}::text[])`);
  }
  if (filter.actor) {
    params.push(filter.actor);
    where.push(`actor = $${params.length}`);
  }
  if (filter.from) {
    params.push(filter.from);
    where.push(`created_at >= $${params.length}::date`);
  }
  if (filter.to) {
    params.push(filter.to);
    where.push(`created_at < ($${params.length}::date + 1)`);
  }
  params.push(AUDIT_PAGE_SIZE + 1, (Math.max(1, filter.page) - 1) * AUDIT_PAGE_SIZE);
  const result = await db.query(
    `SELECT id::text, actor, action, entity, entity_id, metadata, host(ip_address) AS ip, created_at
     FROM audit_log
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const rows = result.rows.map((row): AuditRow => ({
    id: row.id,
    actor: row.actor,
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id,
    metadata: row.metadata,
    ip: row.ip,
    createdAt: row.created_at,
  }));
  return { rows: rows.slice(0, AUDIT_PAGE_SIZE), hasMore: rows.length > AUDIT_PAGE_SIZE };
}
