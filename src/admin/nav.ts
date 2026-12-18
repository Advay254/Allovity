import type { IconName } from '../lib/icons.js';
import { allDefinitions } from '../content/registry.js';
import { can, type Permission, type Role } from '../security/permissions.js';
import { allows, type SectionAccess } from './sections.js';

export const NAV_GROUPS = [
  { id: 'overview', label: 'Overview' },
  { id: 'content', label: 'Pages and sections' },
  { id: 'library', label: 'Library' },
  { id: 'team', label: 'Team' },
  { id: 'system', label: 'Site and account' },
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
  badge?: 'notifications' | 'review' | 'inbox';
  /** Team screens stay out of the way until there is a team or something waiting for review. */
  teamOnly?: boolean;
  /** When set, the entry sits inside this parent in the navigation tree. */
  parent?: 'content' | 'team' | 'settings';
}

export interface NavState {
  sections: SectionAccess;
  badges: { notifications: number; review: number; inbox: number };
  /** True when there is more than one active account or a submission waiting. */
  teamActive: boolean;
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
  parent: 'content' as const,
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
    parent: 'content',
  },
  ...CONTENT_NAV,
  {
    id: 'inbox',
    group: 'overview',
    order: 2,
    label: 'Inbox',
    path: '/inbox',
    icon: 'inbox',
    permission: 'inbox.manage',
    badge: 'inbox',
  },
  {
    id: 'analytics',
    group: 'overview',
    order: 3,
    label: 'Analytics',
    path: '/analytics',
    icon: 'chart-no-axes-column',
    permission: 'settings.manage',
  },
  {
    id: 'review',
    group: 'team',
    order: 2,
    teamOnly: true,
    label: 'Review queue',
    path: '/review',
    icon: 'clipboard-check',
    permission: 'review.decide',
    badge: 'review',
    parent: 'team',
  },
  {
    id: 'submissions',
    group: 'team',
    order: 3,
    teamOnly: true,
    label: 'My submissions',
    path: '/submissions',
    icon: 'inbox',
    permission: 'content.submit',
    parent: 'team',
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
    teamOnly: true,
    label: 'People',
    path: '/users',
    icon: 'users',
    permission: 'users.manage',
    parent: 'team',
  },
  {
    id: 'settings',
    group: 'system',
    order: 1,
    label: 'Settings',
    path: '/settings',
    icon: 'settings',
    permission: 'storage.manage',
    parent: 'settings',
  },
  {
    id: 'settings-assistant',
    group: 'system',
    order: 2,
    label: 'AI assistant',
    path: '/settings/assistant',
    icon: 'message-circle',
    permission: 'storage.manage',
    parent: 'settings',
  },
  {
    id: 'settings-analytics',
    group: 'system',
    order: 3,
    label: 'Analytics settings',
    path: '/settings/analytics',
    icon: 'chart-no-axes-column',
    permission: 'storage.manage',
    parent: 'settings',
  },
  {
    id: 'settings-media',
    group: 'system',
    order: 4,
    label: 'Media storage',
    path: '/settings/media-storage',
    icon: 'image',
    permission: 'storage.manage',
    parent: 'settings',
  },
  {
    id: 'audit',
    group: 'system',
    order: 90,
    label: 'Activity',
    path: '/audit',
    icon: 'scroll-text',
    permission: 'audit.view',
    parent: 'settings',
  },
  {
    id: 'account',
    group: 'system',
    order: 99,
    label: 'Account',
    path: '/account',
    icon: 'user-round',
    permission: 'account.self',
    parent: 'settings',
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

export interface NavNode {
  id: string;
  label: string;
  icon: IconName;
  /** A plain link when there are no children. */
  path: string | null;
  badge?: NavEntry['badge'];
  count: number;
  children: NavEntry[];
}

const PARENTS: Record<NonNullable<AdminNavItem['parent']>, { label: string; icon: IconName }> = {
  content: { label: 'Content', icon: 'layout-grid' },
  team: { label: 'Team', icon: 'users' },
  settings: { label: 'Settings', icon: 'settings' },
};

/** The order top level entries appear in. Parents are placed where their id appears. */
const TREE_ORDER = ['dashboard', 'inbox', 'content', 'media', 'analytics', 'team', 'settings'];

/**
 * Two levels: plain links, and parents (Content, Team, Settings) that hold their pages.
 * A parent with a single child, or none, is not shown as a parent.
 */
export function treeNav(entries: readonly NavEntry[]): NavNode[] {
  const nodes: NavNode[] = [];
  const put = (order: string, node: NavNode): void => {
    (node as NavNode & { order?: string }).order = order;
    nodes.push(node);
  };
  for (const entry of entries) {
    if (entry.parent) continue;
    put(entry.id, {
      id: entry.id,
      label: entry.label,
      icon: entry.icon,
      path: entry.path,
      ...(entry.badge ? { badge: entry.badge } : {}),
      count: entry.count,
      children: [],
    });
  }
  for (const [id, meta] of Object.entries(PARENTS)) {
    const children = entries
      .filter((e) => e.parent === id)
      .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    if (children.length === 0) continue;
    const count = children.reduce((n, c) => n + c.count, 0);
    if (children.length === 1) {
      const only = children[0] as NavEntry;
      put(id, {
        id,
        label: id === 'settings' ? only.label : meta.label,
        icon: meta.icon,
        path: only.path,
        count: only.count,
        children: [],
      });
      continue;
    }
    put(id, {
      id,
      label: meta.label,
      icon: meta.icon,
      path: null,
      count,
      children: children.map((c) => (c.id === 'settings' ? { ...c, label: 'Overview' } : c)),
    });
  }
  const rank = (node: NavNode): number => {
    const at = TREE_ORDER.indexOf((node as NavNode & { order?: string }).order ?? node.id);
    return at === -1 ? 50 : at;
  };
  return nodes.sort((a, b) => rank(a) - rank(b));
}

/**
 * The phone bottom bar: Dashboard, Content, Inbox (or Review, or My submissions for people
 * without inbox access) and Media, limited to what the person may open. "More" is added by the layout.
 */
export function tabsFor(entries: readonly NavEntry[]): NavEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const picks = [
    byId.get('dashboard'),
    byId.get('content'),
    byId.get('inbox') ?? byId.get('review') ?? byId.get('submissions'),
    byId.get('media'),
  ];
  return picks.filter((entry): entry is NavEntry => entry !== undefined);
}

export function navFor(role: Role, state?: NavState): NavEntry[] {
  return ADMIN_NAV.filter(
    (item) =>
      can(role, item.permission) &&
      (!item.section || !state || allows(state.sections, item.section)) &&
      (!item.teamOnly || !state || state.teamActive),
  ).map((item) => ({
    ...item,
    count: item.badge && state ? state.badges[item.badge] : 0,
  }));
}
