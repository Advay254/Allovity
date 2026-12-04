import type { IconName } from '../lib/icons.js';
import { allDefinitions } from '../content/registry.js';
import { can, type Permission, type Role } from '../security/permissions.js';
import { allows, type SectionAccess } from './sections.js';

export const NAV_GROUPS = [
  { id: 'overview', label: 'Overview' },
  { id: 'content', label: 'Content' },
  { id: 'workflow', label: 'Workflow' },
  { id: 'library', label: 'Library' },
  { id: 'team', label: 'Team' },
  { id: 'system', label: 'System' },
] as const;
export type NavGroupId = (typeof NAV_GROUPS)[number]['id'];

export interface AdminNavItem {
  id: string;
  /** Which heading the item sits under in the side navigation and the drawer. */
  group: NavGroupId;
  /** Position inside the group. Lower comes first. */
  order: number;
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
  group: 'content' as const,
  order: 10,
}));

/**
 * The single list that drives admin navigation. A later version adds a section by
 * adding one entry here and mounting its route. Items are filtered by permission, and
 * content entries also by the sections a person has.
 */
export const ADMIN_NAV: readonly AdminNavItem[] = [
  {
    id: 'dashboard',
    group: 'overview',
    order: 1,
    label: 'Dashboard',
    path: '/',
    icon: 'house',
    permission: 'account.self',
  },
  {
    id: 'content',
    group: 'content',
    order: 1,
    label: 'Content hub',
    path: '/content',
    icon: 'layout-grid',
    permission: 'content.edit',
  },
  ...CONTENT_NAV,
  {
    id: 'review',
    group: 'workflow',
    order: 1,
    label: 'Review queue',
    path: '/review',
    icon: 'clipboard-check',
    permission: 'review.decide',
    badge: 'review',
  },
  {
    id: 'submissions',
    group: 'workflow',
    order: 2,
    label: 'My submissions',
    path: '/submissions',
    icon: 'inbox',
    permission: 'content.submit',
  },
  {
    id: 'media',
    group: 'library',
    order: 1,
    label: 'Media',
    path: '/media',
    icon: 'image',
    permission: 'media.upload',
  },
  {
    id: 'users',
    group: 'team',
    order: 1,
    label: 'Team',
    path: '/users',
    icon: 'users',
    permission: 'users.manage',
  },
  {
    id: 'settings',
    group: 'system',
    order: 1,
    label: 'Settings',
    path: '/settings',
    icon: 'settings',
    permission: 'storage.manage',
  },
  {
    id: 'audit',
    group: 'system',
    order: 99,
    label: 'Audit log',
    path: '/audit',
    icon: 'scroll-text',
    permission: 'audit.view',
  },
];

export interface NavEntry extends AdminNavItem {
  count: number;
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  items: NavEntry[];
}

/** Groups in their fixed order, items in their order, and only groups with something to show. */
export function groupNav(entries: readonly NavEntry[]): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    items: entries.filter((entry) => entry.group === group.id).sort((a, b) => a.order - b.order),
  })).filter((group) => group.items.length > 0);
}

/**
 * The phone bottom bar: Dashboard, Content, Review (or My submissions for people who cannot
 * review) and Media, limited to what the person may open. "More" is added by the layout.
 */
export function tabsFor(entries: readonly NavEntry[]): NavEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const picks = [
    byId.get('dashboard'),
    byId.get('content'),
    byId.get('review') ?? byId.get('submissions'),
    byId.get('media'),
  ];
  return picks.filter((entry): entry is NavEntry => entry !== undefined);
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
