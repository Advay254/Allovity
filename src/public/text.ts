/** Helpers for the plain-text list fields the content editor offers. */

export interface Pair {
  title: string;
  text: string;
}

/** One entry per line, written as "Title | Description". Lines without a bar become a title. */
export function parsePairs(source: unknown): Pair[] {
  if (typeof source !== 'string') return [];
  return source
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const bar = line.indexOf('|');
      if (bar === -1) return { title: line, text: '' };
      return { title: line.slice(0, bar).trim(), text: line.slice(bar + 1).trim() };
    })
    .filter((pair) => pair.title !== '');
}

/** One entry per line. */
export function parseLines(source: unknown): string[] {
  if (typeof source !== 'string') return [];
  return source
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** A Date-or-null from a stored year-month-day string. */
export function dayOf(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function shorten(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[.,;:!?-]+$/, '')}.`;
}

/** Plain text from the safe HTML the markdown renderer produces. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\/(p|li|h[1-6]|ul|ol|blockquote|pre)>/g, '\n')
    .replace(/<li>/g, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
