import type { IconName } from '../lib/icons.js';
import { allDefinitions } from '../content/registry.js';
import { can, type Permission, type Role } from '../security/permissions.js';
import { allows, type SectionAccess } from './sections.js';

export interface AdminNavItem {
  id: string;
  label: string;
  /** Path below the admin base, for example "/users". */
  path: string;
  icon: IconName;
  permission: Permission;
  /** Content entries only show for people who have that section. */
  section?: string;
  /** Entries that show a count next to the label. */
  badge?: 'notifications' | 'review';
}

export interface NavState {
  sections: SectionAccess;
  badges: { notifications: number; review: number };
}

/** One entry per content type, generated from the definitions. */
const CONTENT_NAV: readonly AdminNavItem[] = allDefinitions().map((def) => ({
  id: `content-${def.id}`,
  label: def.plural,
  path: `/content/${def.id}`,
  icon: def.icon,
  permission: def.permissions.edit,
  section: def.id,
}));

/**
 * The single list that drives admin navigation. A later version adds a section by
 * adding one entry here and mounting its route. Items are filtered by permission, and
 * content entries also by the sections a person has.
 */
export const ADMIN_NAV: readonly AdminNavItem[] = [
  { id: 'dashboard', label: 'Dashboard', path: '/', icon: 'house', permission: 'account.self' },
  {
    id: 'notifications',
    label: 'Notifications',
    path: '/notifications',
    icon: 'bell',
    permission: 'account.self',
    badge: 'notifications',
  },
  {
    id: 'review',
    label: 'Review queue',
    path: '/review',
    icon: 'clipboard-check',
    permission: 'review.decide',
    badge: 'review',
  },
  {
    id: 'submissions',
    label: 'My submissions',
    path: '/submissions',
    icon: 'inbox',
    permission: 'content.submit',
  },
  ...CONTENT_NAV,
  { id: 'media', label: 'Media', path: '/media', icon: 'image', permission: 'media.upload' },
  { id: 'users', label: 'Team', path: '/users', icon: 'users', permission: 'users.manage' },
  {
    id: 'settings',
    label: 'Settings',
    path: '/settings',
    icon: 'settings',
    permission: 'storage.manage',
  },
  {
    id: 'audit',
    label: 'Audit log',
    path: '/audit',
    icon: 'scroll-text',
    permission: 'audit.view',
  },
  { id: 'account', label: 'Account', path: '/account', icon: 'user', permission: 'account.self' },
];

export interface NavEntry extends AdminNavItem {
  count: number;
}

export function navFor(role: Role, state?: NavState): NavEntry[] {
  return ADMIN_NAV.filter(
    (item) =>
      can(role, item.permission) &&
      (!item.section || !state || allows(state.sections, item.section)),
  ).map((item) => ({
    ...item,
    count: item.badge && state ? state.badges[item.badge] : 0,
  }));
}
