/**
 * The one place that defines roles, permissions and who may act on whom. Access is denied
 * unless a role is explicitly granted a permission. Code checks permission names, never
 * role names. The hierarchy rules below are the single decision point for user management.
 */
export const ROLES = ['owner', 'admin', 'editor'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'account.self',
  'users.manage',
  'audit.view',
  'settings.manage',
  'content.edit',
  'content.submit',
  'content.publish',
  'content.delete',
  'review.decide',
  'media.upload',
  'media.delete',
  'storage.manage',
  'team.settings',
  'inbox.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * Sending work for review is only for people who cannot publish. The owner and admins
 * publish directly, so they never get a "submit" action (it used to show on the owner's
 * phone instead of Publish, which put the owner's own changes on hold).
 */
const OWNER_GRANTS: readonly Permission[] = PERMISSIONS.filter((p) => p !== 'content.submit');

const GRANTS: Record<Role, readonly Permission[]> = {
  owner: OWNER_GRANTS,
  admin: [
    'account.self',
    'users.manage',
    'audit.view',
    'settings.manage',
    'content.edit',
    'content.publish',
    'content.delete',
    'review.decide',
    'media.upload',
    'media.delete',
    'inbox.manage',
  ],
  editor: ['account.self', 'content.edit', 'content.submit', 'media.upload'],
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role]?.includes(permission) ?? false;
}

export function permissionsOf(role: Role): readonly Permission[] {
  return GRANTS[role] ?? [];
}

export type UserAction =
  | 'edit'
  | 'change-role'
  | 'reassign'
  | 'reset-password'
  | 'reset-two-step'
  | 'sections'
  | 'deactivate'
  | 'reactivate'
  | 'delete';

export interface Actor {
  id: string;
  role: Role;
}

export interface Target {
  id: string;
  role: Role;
  /** The account that manages the target. Null for the owner. */
  managerId: string | null;
}

/** Roles a person may create. The owner role is never created, only handed over. */
export function assignableRoles(actor: Role): Role[] {
  if (!can(actor, 'users.manage')) return [];
  return actor === 'owner' ? ['admin', 'editor'] : ['editor'];
}

/** Whether a person may create an account with this role. */
export function canAssignRole(actor: Role, newRole: Role): boolean {
  return assignableRoles(actor).includes(newRole);
}

/** Actions an admin may take on an editor they manage. Role and manager changes are owner only. */
const ADMIN_ON_OWN_EDITOR: ReadonlySet<UserAction> = new Set([
  'edit',
  'reset-password',
  'reset-two-step',
  'sections',
  'deactivate',
  'reactivate',
  'delete',
]);

/**
 * Whether an actor may perform an action on another account.
 * The owner manages every admin and editor, never themselves and never another owner.
 * An admin manages only the editors they manage and cannot change any role.
 * Nobody else manages anyone.
 */
export function canManageUser(actor: Actor, target: Target, action: UserAction): boolean {
  if (!can(actor.role, 'users.manage')) return false;
  if (actor.id === target.id) return false;
  if (target.role === 'owner') return false;
  if (actor.role === 'owner') return true;
  if (actor.role === 'admin') {
    return (
      target.role === 'editor' && target.managerId === actor.id && ADMIN_ON_OWN_EDITOR.has(action)
    );
  }
  return false;
}

/** Roles the owner may move an account to: promote an editor or demote an admin. */
export function canChangeRoleTo(actor: Actor, target: Target, newRole: Role): boolean {
  if (!canManageUser(actor, target, 'change-role')) return false;
  if (newRole === 'owner' || newRole === target.role) return false;
  return newRole === 'admin' || newRole === 'editor';
}

/** Whether a reviewer may decide on a submission under the current review policy. */
export type ReviewPolicy = 'any-admin' | 'managing-admin';

export function canDecideSubmission(
  reviewer: Actor,
  submitter: { actor: string; managerId: string | null },
  policy: ReviewPolicy,
): boolean {
  if (!can(reviewer.role, 'review.decide')) return false;
  if (submitter.actor === `user:${reviewer.id}`) return false;
  if (reviewer.role === 'owner') return true;
  return policy === 'any-admin' || submitter.managerId === reviewer.id;
}

/** Ownership can only be handed to an active admin who has a second step set up. */
export function canReceiveOwnership(target: {
  role: Role;
  active: boolean;
  twoStepEnabled: boolean;
}): boolean {
  return target.role === 'admin' && target.active && target.twoStepEnabled;
}
