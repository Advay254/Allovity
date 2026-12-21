import type { SearchIndex } from './index.js';

/**
 * What the model can look up. Every result is capped, so the cost of a lookup is known:
 * a search is at most about 1,000 tokens, a section about 600, a page outline about 400.
 */
export const SEARCH_CAP = 1500;
export const SECTION_CAP = 1800;

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'search_site',
      description:
        'Search the published website. Returns up to 3 short snippets with section id, page and URL. Only for business questions.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'A few words, for example "pricing" or "web apps".',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_section',
      description: 'Read one section in full, by the id from a search. Use only when a snippet is not enough.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'A section id such as s12.' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'navigate',
      description:
        'Offer the visitor a link to a page. Pass a page key from the site map.',
      parameters: {
        type: 'object',
        properties: { page: { type: 'string', description: 'A page key from the site map.' } },
        required: ['page'],
        additionalProperties: false,
      },
    },
  },
] as const;

/** Hits as plain text for the model: capped, with section id, page and URL. */
export function formatHits(hits: Array<{ id: number; title: string; heading: string; pageKey: string; url: string; snippet: string }>): string {
  return hits
    .slice(0, 3)
    .map(
      (h) =>
        `[s${h.id}] ${h.title}${h.heading && h.heading !== h.title ? ` > ${h.heading}` : ''} (page: ${h.pageKey}, ${h.url})\n${h.snippet}`,
    )
    .join('\n\n')
    .slice(0, SEARCH_CAP);
}

export interface ToolOutcome {
  /** What the model reads. Always plain text, always capped. */
  text: string;
  nav?: { url: string; title: string };
}

const cap = (text: string, n: number): string =>
  text.length > n ? `${text.slice(0, n)}\n[shortened]` : text;

/** Section ids look like s12. A bare number is accepted too. */
export function parseSectionId(raw: unknown): number | null {
  const m = /^s?(\d{1,9})$/i.exec(String(raw ?? '').trim());
  return m ? Number(m[1]) : null;
}

export async function runTool(
  index: SearchIndex,
  name: string,
  rawArgs: string,
): Promise<ToolOutcome> {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = rawArgs ? JSON.parse(rawArgs) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      args = parsed as Record<string, unknown>;
  } catch {
    return { text: 'The tool arguments could not be read. Answer from what you already have.' };
  }
  const str = (v: unknown, n: number): string =>
    typeof v === 'string' ? v.trim().slice(0, n) : '';

  if (name === 'search_site') {
    const query = str(args.query, 120);
    if (!query) return { text: 'Give a few words to search for.' };
    const hits = await index.search(query, 3);
    if (!hits.length)
      return {
        text: 'No match on the website. Say you do not know and point to the contact page.',
      };
    const text = hits
      .map(
        (h) =>
          `[s${h.id}] ${h.title}${h.heading && h.heading !== h.title ? ` > ${h.heading}` : ''} (page: ${h.pageKey}, ${h.url})\n${h.snippet}`,
      )
      .join('\n\n');
    return { text: cap(text, SEARCH_CAP) };
  }
  if (name === 'get_section') {
    const id = parseSectionId(args.id);
    const section = id === null ? null : await index.section(id);
    if (!section) return { text: 'That section is not on the website.' };
    return {
      text: cap(
        `${section.title} > ${section.heading} (page: ${section.pageKey})\n${section.body}`,
        SECTION_CAP,
      ),
    };
  }
  if (name === 'navigate') {
    const page = await index.page(str(args.page, 120));
    if (!page) return { text: 'That page is not on the website.' };
    return {
      text: `The visitor can now open "${page.title}".`,
      nav: { url: page.url, title: page.title },
    };
  }
  return { text: 'Unknown tool.' };
}
