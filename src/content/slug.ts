export const SLUG_MAX = 80;
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Words that must never be used as a slug because they collide with routes or actions. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'new',
  'edit',
  'delete',
  'preview',
  'history',
  'static',
  'assets',
  'login',
  'logout',
  'account',
  'users',
  'audit',
  'sitemap',
  'robots',
  'healthz',
  'readyz',
  'favicon',
  'index',
  'null',
  'undefined',
]);

/** Turns a title into a slug: lowercase ASCII letters and digits with single hyphens. */
export function slugify(text: string): string {
  const base = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base.slice(0, SLUG_MAX).replace(/-+$/g, '');
}

export function checkSlug(slug: string): string | null {
  if (slug === '') return 'Enter an address segment.';
  if (slug.length > SLUG_MAX) return `Use at most ${SLUG_MAX} characters.`;
  if (!SLUG_PATTERN.test(slug)) {
    return 'Use lowercase letters, digits and single hyphens only.';
  }
  if (RESERVED_SLUGS.has(slug)) return 'That word is reserved. Choose another.';
  return null;
}
