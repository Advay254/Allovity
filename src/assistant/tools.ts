import type { SearchIndex } from './index.js';

/**
 * What the model can look up. Every result is capped, so the cost of a lookup is known:
 * a search is at most about 1,000 tokens, a section about 600, a page outline about 400.
 */
export const SEARCH_CAP = 3800;
export const SECTION_CAP = 2400;
export const OUTLINE_CAP = 1600;

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'search_site',
      description:
        'Search the published website. Returns up to 4 short matches, each with a section id, page and a snippet. Use it first for any question about the business.',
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
      description: 'Read one section in full, by the id from search_site or get_page.',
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
      name: 'get_page',
      description:
        'Get the outline of one page by its key from the site map. Pass a section id to read that section.',
      parameters: {
        type: 'object',
        properties: {
          page: { type: 'string', description: 'A page key from the site map.' },
          section: { type: 'string', description: 'Optional section id such as s12.' },
        },
        required: ['page'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'navigate',
      description:
        'Offer the visitor a link to a page of this website. Pass a page key from the site map.',
      parameters: {
        type: 'object',
        properties: { page: { type: 'string', description: 'A page key from the site map.' } },
        required: ['page'],
        additionalProperties: false,
      },
    },
  },
] as const;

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
    const hits = await index.search(query, 4);
    if (!hits.length)
      return {
        text: 'No match on the website. Say you do not know and point to the contact page.',
      };
    const text = hits
      .map(
        (h) =>
          `[s${h.id}] ${h.title}${h.heading && h.heading !== h.title ? ` > ${h.heading}` : ''} (page: ${h.pageKey})\n${h.snippet}`,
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
  if (name === 'get_page') {
    const page = await index.page(str(args.page, 120));
    if (!page) return { text: 'That page is not on the website. Use search_site.' };
    const wanted = args.section === undefined ? null : parseSectionId(args.section);
    if (wanted !== null) {
      const section = await index.section(wanted);
      if (section && section.pageKey === page.key) {
        return { text: cap(`${page.title} > ${section.heading}\n${section.body}`, SECTION_CAP) };
      }
    }
    const outline = page.sections
      .map((s) => `[s${s.id}] ${s.heading} (${s.size} characters)`)
      .join('\n');
    return {
      text: cap(
        `${page.title}: ${page.summary}\nSections:\n${outline}\nUse get_section for the full text.`,
        OUTLINE_CAP,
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
