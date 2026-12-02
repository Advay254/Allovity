import type { Queryable } from './audit.js';
import { allDefinitions, getDefinition } from '../content/registry.js';
import type { ContentDefinition } from '../content/types.js';
import { can, type Role } from '../security/permissions.js';

/**
 * Section access: the one central check. A section is a content type. People who can
 * review (the owner and admins) always have every section. Editors have either all
 * sections, including ones added later, or an explicit list. New editors start with an
 * empty list, so they can edit nothing until a section is granted.
 *
 * Nothing is cached in a session: every request reads the current rows, so a change to
 * someone's sections or role takes effect on their very next request.
 */
export interface SectionAccess {
  all: boolean;
  ids: ReadonlySet<string>;
}

export interface SectionSubject {
  id: string;
  role: Role;
  sectionMode: 'all' | 'selected';
}

const EVERYTHING: SectionAccess = { all: true, ids: new Set() };

/** Whether the role is limited to granted sections at all. Roles that publish are not. */
export function isSectionLimited(role: Role): boolean {
  return !can(role, 'content.publish');
}

export async function sectionAccessFor(
  db: Queryable,
  user: SectionSubject,
): Promise<SectionAccess> {
  if (!isSectionLimited(user.role) || user.sectionMode === 'all') return EVERYTHING;
  const result = await db.query('SELECT content_type FROM admin_user_sections WHERE user_id = $1', [
    user.id,
  ]);
  return { all: false, ids: new Set(result.rows.map((row) => row.content_type as string)) };
}

export function allows(access: SectionAccess, typeId: string): boolean {
  return access.all || access.ids.has(typeId);
}

/** Sections a role could ever edit, whatever has been granted. Admin-only sections are left out. */
export function grantableSections(role: Role): ContentDefinition[] {
  return allDefinitions().filter((def) => can(role, def.permissions.edit));
}

/** The content definitions a person may open, for navigation, lists and dashboards. */
export function visibleSections(access: SectionAccess, role: Role): ContentDefinition[] {
  return allDefinitions().filter(
    (def) => can(role, def.permissions.edit) && allows(access, def.id),
  );
}

/** Keeps only real content types that an editor could use. Used when saving a checklist. */
export function cleanSectionIds(ids: readonly string[]): string[] {
  const valid = new Set(grantableSections('editor').map((def) => def.id));
  return [...new Set(ids)].filter((id) => valid.has(id) && getDefinition(id) !== undefined);
}

export function sectionsSummary(
  access: SectionAccess,
  role: Role,
): { text: string; labels: string[] } {
  const labels = visibleSections(access, role).map((def) => def.plural);
  if (access.all) return { text: 'All sections', labels };
  return { text: labels.length ? labels.join(', ') : 'No sections yet', labels };
}

/** The ids on an editor's explicit list, for the section screens. */
export async function selectedSectionIds(db: Queryable, userId: string): Promise<string[]> {
  const result = await db.query(
    'SELECT content_type FROM admin_user_sections WHERE user_id = $1 ORDER BY content_type',
    [userId],
  );
  return result.rows.map((row) => row.content_type as string);
}
