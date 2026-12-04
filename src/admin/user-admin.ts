import { retireAvatarAsset } from '../media/avatar.js';
import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { writeAudit, type AuditAction } from './audit.js';
import type { RequestInfo } from './auth.js';
import { notify } from './notifications.js';
import { cleanSectionIds, isSectionLimited } from './sections.js';
import { revokeUserSessions } from './sessions.js';
import type { AdminServices } from './services.js';
import { getTeamPolicy } from './team.js';
import {
  clearSecondStep,
  findOwner,
  findUserById,
  insertUser,
  isValidEmail,
  normalizeEmail,
  setActive,
  setPassword,
  type AdminUserRecord,
} from './users.js';
import { passwordProblem } from '../security/password.js';
import {
  can,
  canAssignRole,
  canChangeRoleTo,
  canManageUser,
  canReceiveOwnership,
  isRole,
  type Role,
  type UserAction,
} from '../security/permissions.js';

type Status = 400 | 403 | 404 | 409;
export type UserOpResult<T = void> =
  { ok: true; value: T } | { ok: false; status: Status; message: string; field?: string };

const fail = (status: Status, message: string, field?: string): UserOpResult<never> => ({
  ok: false,
  status,
  message,
  ...(field ? { field } : {}),
});

/** Raised inside a transaction to roll it back with a failure. */
class Stop extends Error {
  constructor(readonly failure: UserOpResult<never>) {
    super('stopped');
  }
}

/** A readable temporary password with no look-alike characters, for the "must change" flow. */
export function generateTemporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = () => alphabet[randomInt(alphabet.length)] as string;
  const group = () => Array.from({ length: 5 }, pick).join('');
  return `${group()}-${group()}-${group()}`;
}

/**
 * Every change to the team structure runs in one transaction under one advisory lock.
 * Two simultaneous requests therefore run one after the other, so limits cannot be
 * exceeded and there can never be two owners or none.
 */
async function structural<T>(
  svc: AdminServices,
  work: (db: pg.PoolClient) => Promise<T>,
): Promise<UserOpResult<T>> {
  const client = await svc.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('team-structure'))");
    const value = await work(client);
    await client.query('COMMIT');
    return { ok: true, value };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof Stop) return error.failure;
    throw error;
  } finally {
    client.release();
  }
}

async function record(
  db: pg.PoolClient,
  actor: AdminUserRecord | null,
  action: AuditAction,
  entityId: string,
  info: RequestInfo,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const ok = await writeAudit(db, {
    actor: actor ? `user:${actor.id}` : 'system',
    action,
    entity: 'admin_user',
    entityId,
    metadata,
    ip: info.ip,
  });
  if (!ok) throw new Error('Audit event could not be written');
}

/** Reads and locks the target, then applies the hierarchy rule. */
async function lockTarget(
  db: pg.PoolClient,
  actor: AdminUserRecord,
  targetId: string,
  action: UserAction,
): Promise<AdminUserRecord> {
  if (!/^[0-9a-f-]{36}$/i.test(targetId)) throw new Stop(fail(404, 'That account does not exist.'));
  await db.query('SELECT id FROM admin_users WHERE id = $1 FOR UPDATE', [targetId]);
  const target = await findUserById(db, targetId);
  if (!target) throw new Stop(fail(404, 'That account does not exist.'));
  if (!canManageUser(actor, target, action)) {
    throw new Stop(fail(403, 'You do not have permission to do that to this account.'));
  }
  return target;
}

/** Moves every editor an admin manages to the owner, with an audit event and a notice for each. */
async function handOverEditors(
  db: pg.PoolClient,
  actor: AdminUserRecord | null,
  fromId: string,
  info: RequestInfo,
  reason: string,
): Promise<number> {
  const owner = await findOwner(db);
  if (!owner) throw new Error('No owner exists');
  const moved = await db.query(
    'UPDATE admin_users SET manager_id = $2, updated_at = now() WHERE manager_id = $1 RETURNING id',
    [fromId, owner.id],
  );
  for (const row of moved.rows) {
    const id = row.id as string;
    await record(db, actor, 'user.manager_changed', id, info, {
      from: fromId,
      to: owner.id,
      reason,
    });
    await notify(db, {
      userId: id,
      kind: 'team.manager_changed',
      title: 'Your manager changed',
      body: 'You now report to the owner.',
      link: '/account',
    });
  }
  return moved.rowCount ?? 0;
}

async function withdrawPending(db: pg.PoolClient, userId: string): Promise<void> {
  await db.query(
    `UPDATE content_submissions SET status = 'withdrawn', updated_at = now()
     WHERE submitted_by = $1 AND status = 'pending'`,
    [`user:${userId}`],
  );
}

/* Create ------------------------------------------------------------------------------- */

export interface CreateUserInput {
  email: string;
  displayName: string;
  role: string;
  password: string;
  /** Owner only: who manages a new editor. Defaults to the person creating it. */
  managerId?: string;
  sectionMode?: 'all' | 'selected';
  sections?: string[];
}

export async function createManagedUser(
  svc: AdminServices,
  actor: AdminUserRecord,
  input: CreateUserInput,
  info: RequestInfo,
): Promise<UserOpResult<AdminUserRecord>> {
  const email = normalizeEmail(input.email);
  const displayName = input.displayName.trim();
  if (!isValidEmail(email)) return fail(400, 'Enter a valid email address.', 'email');
  if (displayName.length < 1 || displayName.length > 80) {
    return fail(400, 'Enter a name of 1 to 80 characters.', 'displayName');
  }
  if (!isRole(input.role) || !canAssignRole(actor.role, input.role)) {
    return fail(403, 'You cannot give that role.', 'role');
  }
  const role = input.role;
  const problem = passwordProblem(input.password, { email, displayName });
  if (problem) return fail(400, problem, 'password');
  const passwordHash = await svc.hasher.hash(input.password);

  return structural(svc, async (db) => {
    const policy = await getTeamPolicy(db);
    const limited = isSectionLimited(role);
    const count = await db.query('SELECT count(*)::int AS n FROM admin_users WHERE role = $1', [
      role,
    ]);
    const n = count.rows[0].n as number;
    if (!limited && n >= policy.maxAdmins) {
      throw new Stop(
        fail(
          409,
          `The admin limit of ${policy.maxAdmins} is reached. The owner can raise it in Team policy.`,
          'role',
        ),
      );
    }
    if (limited && policy.maxEditors !== null && n >= policy.maxEditors) {
      throw new Stop(
        fail(
          409,
          `The editor limit of ${policy.maxEditors} is reached. The owner can raise it in Team policy.`,
          'role',
        ),
      );
    }

    let managerId = actor.id;
    if (limited && input.managerId && input.managerId !== actor.id) {
      const manager = await findUserById(db, input.managerId);
      if (
        !manager ||
        !manager.active ||
        !can(manager.role, 'users.manage') ||
        !canManageUser(actor, { id: 'new', role, managerId: manager.id }, 'edit')
      ) {
        throw new Stop(fail(400, 'Choose an active admin or yourself.', 'managerId'));
      }
      managerId = manager.id;
    }
    const sectionMode = limited && input.sectionMode === 'all' ? 'all' : 'selected';
    const created = await insertUser(db, {
      email,
      displayName,
      passwordHash,
      role,
      mustChangePassword: true,
      managerId,
      sectionMode,
    });
    if (!created) throw new Stop(fail(409, 'An account with that email already exists.', 'email'));

    const sections =
      limited && sectionMode === 'selected' ? cleanSectionIds(input.sections ?? []) : [];
    for (const id of sections) {
      await db.query('INSERT INTO admin_user_sections (user_id, content_type) VALUES ($1, $2)', [
        created.id,
        id,
      ]);
    }
    await record(db, actor, 'user.created', created.id, info, {
      role,
      manager: managerId,
      ...(limited ? { section_mode: sectionMode, sections: sections.join(',') } : {}),
    });
    await notify(db, {
      userId: created.id,
      kind: 'account.created',
      title: 'Your account was created',
      body: limited
        ? 'Welcome. You can edit the sections you were given, and your changes are reviewed before they go live.'
        : 'Welcome. You can manage editors and review their changes.',
      link: '/',
    });
    return created;
  });
}

/* Edit, reset ---------------------------------------------------------------------------- */

export async function updateUserProfile(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  input: { displayName: string; email: string },
  info: RequestInfo,
): Promise<UserOpResult> {
  const email = normalizeEmail(input.email);
  const displayName = input.displayName.trim();
  if (!isValidEmail(email)) return fail(400, 'Enter a valid email address.', 'email');
  if (displayName.length < 1 || displayName.length > 80) {
    return fail(400, 'Enter a name of 1 to 80 characters.', 'displayName');
  }
  return structural(svc, async (db) => {
    const target = await lockTarget(db, actor, targetId, 'edit');
    const changed = [
      ...(target.displayName !== displayName ? ['name'] : []),
      ...(target.email !== email ? ['email'] : []),
    ];
    if (changed.length === 0) return;
    try {
      await db.query(
        'UPDATE admin_users SET display_name = $2, email = $3, updated_at = now() WHERE id = $1',
        [target.id, displayName, email],
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new Stop(fail(409, 'An account with that email already exists.', 'email'));
      }
      throw error;
    }
    await record(db, actor, 'user.updated', target.id, info, { fields: changed.join(',') });
  });
}

export async function resetUserPassword(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  password: string,
  info: RequestInfo,
): Promise<UserOpResult> {
  const target = await findUserById(svc.pool, targetId);
  if (!target) return fail(404, 'That account does not exist.');
  if (!canManageUser(actor, target, 'reset-password')) {
    return fail(403, 'You do not have permission to do that to this account.');
  }
  const problem = passwordProblem(password, {
    email: target.email,
    displayName: target.displayName,
  });
  if (problem) return fail(400, problem, 'password');
  const hash = await svc.hasher.hash(password);
  return structural(svc, async (db) => {
    const locked = await lockTarget(db, actor, targetId, 'reset-password');
    await setPassword(db, locked.id, hash, true);
    await revokeUserSessions(db, locked.id);
    await record(db, actor, 'user.password_reset', locked.id, info);
  });
}

export async function resetUserTwoStep(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  info: RequestInfo,
): Promise<UserOpResult> {
  return structural(svc, async (db) => {
    const target = await lockTarget(db, actor, targetId, 'reset-two-step');
    await clearSecondStep(db, target.id);
    await revokeUserSessions(db, target.id);
    await record(db, actor, 'two_step.reset', target.id, info);
  });
}

/* Sections and manager ---------------------------------------------------------------------- */

export async function setUserSections(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  input: { mode: string; sections: string[] },
  info: RequestInfo,
): Promise<UserOpResult> {
  const mode = input.mode === 'all' ? 'all' : 'selected';
  return structural(svc, async (db) => {
    const target = await lockTarget(db, actor, targetId, 'sections');
    if (!isSectionLimited(target.role)) {
      throw new Stop(fail(400, 'Only editors have a list of sections.'));
    }
    const ids = mode === 'selected' ? cleanSectionIds(input.sections) : [];
    await db.query('UPDATE admin_users SET section_mode = $2, updated_at = now() WHERE id = $1', [
      target.id,
      mode,
    ]);
    await db.query('DELETE FROM admin_user_sections WHERE user_id = $1', [target.id]);
    for (const id of ids) {
      await db.query('INSERT INTO admin_user_sections (user_id, content_type) VALUES ($1, $2)', [
        target.id,
        id,
      ]);
    }
    await record(db, actor, 'user.sections_changed', target.id, info, {
      mode,
      sections: ids.join(','),
    });
    await notify(db, {
      userId: target.id,
      kind: 'team.sections_changed',
      title: 'Your sections changed',
      body:
        mode === 'all'
          ? 'You can now edit all sections.'
          : `You can edit ${ids.length} section${ids.length === 1 ? '' : 's'}.`,
      link: '/',
    });
  });
}

export async function changeManager(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  newManagerId: string,
  info: RequestInfo,
): Promise<UserOpResult> {
  return structural(svc, async (db) => {
    const target = await lockTarget(db, actor, targetId, 'reassign');
    if (!isSectionLimited(target.role))
      throw new Stop(fail(400, 'Only editors have a manager to change.'));
    const manager = await findUserById(db, newManagerId);
    if (!manager || !manager.active || !can(manager.role, 'users.manage')) {
      throw new Stop(fail(400, 'Choose an active admin or the owner.', 'managerId'));
    }
    if (manager.id === target.managerId)
      throw new Stop(fail(400, 'They are already managed by that person.', 'managerId'));
    await db.query('UPDATE admin_users SET manager_id = $2, updated_at = now() WHERE id = $1', [
      target.id,
      manager.id,
    ]);
    await record(db, actor, 'user.manager_changed', target.id, info, {
      from: target.managerId,
      to: manager.id,
      reason: 'reassigned',
    });
    await notify(db, {
      userId: target.id,
      kind: 'team.manager_changed',
      title: 'Your manager changed',
      body: `You now report to ${manager.displayName}.`,
      link: '/account',
    });
    await notify(db, {
      userId: manager.id,
      kind: 'team.manager_changed',
      title: 'An editor was assigned to you',
      body: `${target.displayName} now reports to you.`,
      link: '/users',
    });
  });
}

/* Role ----------------------------------------------------------------------------------- */

export async function changeUserRole(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  newRole: string,
  info: RequestInfo,
): Promise<UserOpResult> {
  if (!isRole(newRole)) return fail(403, 'You cannot give that role.', 'role');
  const role: Role = newRole;
  return structural(svc, async (db) => {
    const target = await lockTarget(db, actor, targetId, 'change-role');
    if (!canChangeRoleTo(actor, target, role)) {
      throw new Stop(
        target.role === role
          ? fail(400, 'That account already has this role.', 'role')
          : fail(403, 'You cannot give that role.', 'role'),
      );
    }
    const policy = await getTeamPolicy(db);
    const promoting = !isSectionLimited(role);
    const count = await db.query('SELECT count(*)::int AS n FROM admin_users WHERE role = $1', [
      role,
    ]);
    const n = count.rows[0].n as number;
    if (promoting && n >= policy.maxAdmins) {
      throw new Stop(
        fail(
          409,
          `The admin limit of ${policy.maxAdmins} is reached. Raise it in Team policy first.`,
          'role',
        ),
      );
    }
    if (!promoting && policy.maxEditors !== null && n >= policy.maxEditors) {
      throw new Stop(
        fail(
          409,
          `The editor limit of ${policy.maxEditors} is reached. Raise it in Team policy first.`,
          'role',
        ),
      );
    }
    if (!promoting) await handOverEditors(db, actor, target.id, info, 'admin_demoted');
    await db.query(
      `UPDATE admin_users SET role = $2, manager_id = $3, section_mode = 'selected', updated_at = now() WHERE id = $1`,
      [target.id, role, actor.id],
    );
    await db.query('DELETE FROM admin_user_sections WHERE user_id = $1', [target.id]);
    if (promoting) await withdrawPending(db, target.id);
    await revokeUserSessions(db, target.id);
    await record(db, actor, 'user.role_changed', target.id, info, { from: target.role, to: role });
    await notify(db, {
      userId: target.id,
      kind: 'team.role_changed',
      title: promoting ? 'You are now an admin' : 'You are now an editor',
      body: promoting
        ? 'You can manage editors and review their changes. Sign in again.'
        : 'You edit the sections you are given, and your changes are reviewed. Sign in again.',
      link: '/',
    });
  });
}

/* Deactivate, reactivate, delete --------------------------------------------------------------- */

export async function setUserActive(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  active: boolean,
  info: RequestInfo,
): Promise<UserOpResult> {
  return structural(svc, async (db) => {
    const target = await lockTarget(db, actor, targetId, active ? 'reactivate' : 'deactivate');
    if (target.active === active) {
      throw new Stop(
        fail(400, active ? 'That account is already active.' : 'That account is already inactive.'),
      );
    }
    if (!active) await handOverEditors(db, actor, target.id, info, 'manager_deactivated');
    await setActive(db, target.id, active);
    if (!active) await revokeUserSessions(db, target.id);
    await record(db, actor, active ? 'user.reactivated' : 'user.deactivated', target.id, info);
  });
}

/** Permanent. Allowed only after deactivation. Audit entries and authored content stay, by identifier. */
export async function deleteUser(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  info: RequestInfo,
): Promise<UserOpResult> {
  let avatarId: string | null = null;
  const outcome = await structural(svc, async (db) => {
    const target = await lockTarget(db, actor, targetId, 'delete');
    if (target.active) throw new Stop(fail(409, 'Deactivate the account before deleting it.'));
    avatarId = target.avatarAssetId;
    await handOverEditors(db, actor, target.id, info, 'manager_deleted');
    await withdrawPending(db, target.id);
    await revokeUserSessions(db, target.id);
    await db.query('DELETE FROM admin_users WHERE id = $1', [target.id]);
    await record(db, actor, 'user.deleted', target.id, info, { role: target.role });
  });
  // The picture's files go with the account.
  if (outcome.ok && avatarId) await retireAvatarAsset(svc.media, avatarId).catch(() => undefined);
  return outcome;
}

/* Ownership ------------------------------------------------------------------------------------ */

/**
 * Hands the owner role to an active admin with a second step. One transaction: the former
 * owner becomes an admin, the new owner manages every admin, each keeps their own editors,
 * and every session of both ends. The single-owner index is never violated at any moment
 * another request can see.
 */
export async function transferOwnership(
  svc: AdminServices,
  actor: AdminUserRecord,
  targetId: string,
  info: RequestInfo,
): Promise<UserOpResult> {
  return structural(svc, async (db) => {
    const owner = await findOwner(db);
    if (!owner || owner.id !== actor.id)
      throw new Stop(fail(403, 'Only the owner can hand over ownership.'));
    if (!/^[0-9a-f-]{36}$/i.test(targetId))
      throw new Stop(fail(404, 'That account does not exist.'));
    await db.query('SELECT id FROM admin_users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [
      [owner.id, targetId],
    ]);
    const target = await findUserById(db, targetId);
    if (!target || target.id === owner.id)
      throw new Stop(fail(404, 'That account does not exist.'));
    if (!canReceiveOwnership(target)) {
      throw new Stop(
        fail(409, 'Ownership can only go to an active admin who has two-step verification on.'),
      );
    }
    await db.query(
      "UPDATE admin_users SET role = 'admin', manager_id = $2, updated_at = now() WHERE id = $1",
      [owner.id, target.id],
    );
    await db.query(
      "UPDATE admin_users SET role = 'owner', manager_id = NULL, updated_at = now() WHERE id = $1",
      [target.id],
    );
    await db.query(
      "UPDATE admin_users SET manager_id = $1, updated_at = now() WHERE role = 'admin' AND id <> $2 AND id <> $1 AND manager_id IS DISTINCT FROM $1",
      [target.id, owner.id],
    );
    await revokeUserSessions(db, owner.id);
    await revokeUserSessions(db, target.id);
    await record(db, actor, 'ownership.transferred', target.id, info, {
      from: owner.id,
      to: target.id,
    });
    await notify(db, {
      userId: target.id,
      kind: 'team.ownership',
      title: 'You are now the owner',
      body: 'Ownership was handed to you. Sign in again.',
      link: '/',
    });
    await notify(db, {
      userId: owner.id,
      kind: 'team.ownership',
      title: 'You are now an admin',
      body: 'You handed over ownership. You keep your editors. Sign in again.',
      link: '/',
    });
  });
}
