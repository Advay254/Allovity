import type { IconName } from '../lib/icons.js';
import { can, canManageUser, type Role } from '../security/permissions.js';
import type { Queryable } from './audit.js';
import { groupNav, type NavEntry } from './nav.js';
import { rankMatches, SEARCH_BOUNDS } from './search.js';
import { visibleSections, type SectionAccess } from './sections.js';

/**
 * Quick find: one search over pages, content, people and media. Each group applies exactly the
 * rule the matching screen applies, inside the query, so something out of scope is never loaded
 * and cannot be told apart from "no match". Candidate loading is bounded by SEARCH_BOUNDS and
 * matching uses the shared typo-forgiving utility. Nothing here writes an audit entry.
 */
export const FIND_MAX_QUERY = 80;
export const FIND_GROUP_SIZE = 5;
/** Per person, in the shared admin limit store. */
export const FIND_LIMIT = { max: 30, windowMs: 15_000 } as const;

export type FindKind = 'page' | 'content' | 'person' | 'media';
export interface FindItem {
  id: string;
  title: string;
  secondary: string;
  href: string;
  kind: FindKind;
}
export interface FindGroup {
  id: 'goto' | 'content' | 'people' | 'media';
  label: string;
  items: FindItem[];
}

export interface FindViewer {
  id: string;
  role: Role;
  sections: SectionAccess;
  nav: readonly NavEntry[];
  base: string;
}

export function cleanQuery(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 32 || code === 127 ? ' ' : char;
  }
  return out.trim().slice(0, FIND_MAX_QUERY);
}

function destinations(viewer: FindViewer): FindItem[] {
  const { base, role } = viewer;
  const items: FindItem[] = [];
  for (const group of groupNav(viewer.nav)) {
    for (const entry of group.items) {
      items.push({
        id: `nav:${entry.id}`,
        title: entry.label,
        secondary: group.label,
        href: `${base}${entry.path === '/' ? '/' : entry.path}`,
        kind: 'page',
      });
    }
  }
  const extra = (id: string, title: string, secondary: string, path: string): void => {
    items.push({ id: `page:${id}`, title, secondary, href: `${base}${path}`, kind: 'page' });
  };
  extra('notifications', 'Notifications', 'Account', '/notifications');
  extra('profile', 'Profile', 'Account', '/account/profile');
  extra('security', 'Security', 'Account', '/account/security');
  extra('sessions', 'Sessions', 'Account', '/account/sessions');
  extra('passkeys', 'Passkeys', 'Account', '/account/passkeys');
  if (can(role, 'team.settings')) extra('team-policy', 'Team policy', 'Settings', '/settings/team');
  if (can(role, 'storage.manage')) {
    extra('media-storage', 'Media storage', 'Settings', '/settings/media-storage');
  }
  if (can(role, 'users.manage')) extra('users-new', 'Add team member', 'Team', '/users/new');
  return items;
}

async function contentItems(db: Queryable, viewer: FindViewer, q: string): Promise<FindItem[]> {
  const defs = visibleSections(viewer.sections, viewer.role);
  if (defs.length === 0) return [];
  const bound = SEARCH_BOUNDS.content;
  const result = await db.query(
    `SELECT id, type, title, slug FROM content_items
     WHERE type = ANY($1::text[]) AND status <> 'archived'
     ORDER BY updated_at DESC, id DESC LIMIT $2`,
    [defs.map((def) => def.id), bound],
  );
  const byId = new Map(defs.map((def) => [def.id, def]));
  const rows = result.rows.map((row) => ({
    id: row.id as string,
    type: row.type as string,
    title: row.title as string,
    slug: row.slug as string,
  }));
  return rankMatches(rows, q, (row) => ({ primary: row.title, secondary: row.slug }))
    .slice(0, FIND_GROUP_SIZE)
    .map(({ item }): FindItem => {
      const def = byId.get(item.type);
      return {
        id: `content:${item.id}`,
        title: item.title || def?.singular || 'Untitled',
        secondary: def?.plural ?? item.type,
        href: def?.singleton
          ? `${viewer.base}/content/${item.type}`
          : `${viewer.base}/content/${item.type}/${item.id}`,
        kind: 'content',
      };
    });
}

async function people(db: Queryable, viewer: FindViewer, q: string): Promise<FindItem[]> {
  if (!can(viewer.role, 'users.manage')) return [];
  const seesAll = can(viewer.role, 'team.settings');
  const result = await db.query(
    `SELECT id, display_name, email, role, manager_id FROM admin_users
     WHERE ${seesAll ? 'true' : 'id = $1::uuid OR manager_id = $1::uuid'}
     ORDER BY lower(display_name), email LIMIT ${SEARCH_BOUNDS.team}`,
    seesAll ? [] : [viewer.id],
  );
  const rows = result.rows.map((row) => ({
    id: row.id as string,
    name: row.display_name as string,
    email: row.email as string,
    role: row.role as Role,
    managerId: (row.manager_id as string | null) ?? null,
  }));
  return rankMatches(rows, q, (row) => ({ primary: row.name, secondary: row.email }))
    .slice(0, FIND_GROUP_SIZE)
    .map(({ item }): FindItem => {
      const manage = canManageUser(
        { id: viewer.id, role: viewer.role },
        { id: item.id, role: item.role, managerId: item.managerId },
        'edit',
      );
      return {
        id: `person:${item.id}`,
        title: item.name,
        secondary: item.role.charAt(0).toUpperCase() + item.role.slice(1),
        href: manage
          ? `${viewer.base}/users/${item.id}/edit`
          : item.id === viewer.id
            ? `${viewer.base}/account/profile`
            : `${viewer.base}/users`,
        kind: 'person',
      };
    });
}

async function media(db: Queryable, viewer: FindViewer, q: string): Promise<FindItem[]> {
  if (!can(viewer.role, 'media.upload')) return [];
  const result = await db.query(
    `SELECT id, title, display_name FROM media_assets
     WHERE state = 'ready' AND purpose = 'library'
     ORDER BY created_at DESC, id DESC LIMIT ${SEARCH_BOUNDS.media}`,
  );
  const rows = result.rows.map((row) => ({
    id: row.id as string,
    title: (row.title as string) || (row.display_name as string),
    file: row.display_name as string,
  }));
  return rankMatches(rows, q, (row) => ({ primary: row.title, secondary: row.file }))
    .slice(0, FIND_GROUP_SIZE)
    .map(({ item }): FindItem => ({
      id: `media:${item.id}`,
      title: item.title || 'Untitled image',
      secondary: 'Image',
      href: `${viewer.base}/media/${item.id}`,
      kind: 'media',
    }));
}

/** Groups with no match are left out, so a hidden group looks the same as an empty one. */
export async function quickFind(
  db: Queryable,
  viewer: FindViewer,
  q: string,
): Promise<FindGroup[]> {
  if (q === '') return [];
  const [content, folks, images] = await Promise.all([
    contentItems(db, viewer, q),
    people(db, viewer, q),
    media(db, viewer, q),
  ]);
  const go = rankMatches(destinations(viewer), q, (item) => ({
    primary: item.title,
    secondary: item.secondary,
  }))
    .slice(0, FIND_GROUP_SIZE)
    .map((entry) => entry.item);
  const groups: FindGroup[] = [
    { id: 'goto', label: 'Go to', items: go },
    { id: 'content', label: 'Content', items: content },
    { id: 'people', label: 'People', items: folks },
    { id: 'media', label: 'Media', items: images },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export const KIND_ICON: Record<FindKind, IconName> = {
  page: 'arrow-right',
  content: 'file-text',
  person: 'user-round',
  media: 'image',
};
