import { z } from 'zod';
import type { SearchIndex } from './index.js';
import { parseSectionId } from './tools.js';

/**
 * Rich replies. The model may end an answer with one line, `@@ui` followed by a JSON list.
 * That line is never shown. It is checked against a strict list of block types here, turned
 * into plain data the page draws itself, and anything that does not fit is dropped.
 */
export const UI_MARKER = '@@ui';

const short = (n: number) => z.string().trim().min(1).max(n);

const schema = z.array(
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('option_chips'), items: z.array(short(60)).min(1).max(4) }).strict(),
    z.object({ type: z.literal('link_card'), page: short(120) }).strict(),
    z
      .object({
        type: z.literal('steps'),
        title: short(60).optional(),
        items: z.array(short(140)).min(2).max(6),
      })
      .strict(),
    z
      .object({
        type: z.literal('facts_list'),
        title: short(60).optional(),
        items: z
          .array(z.object({ label: short(40), value: short(100) }).strict())
          .min(2)
          .max(6),
      })
      .strict(),
    z.object({ type: z.literal('contact_cta'), label: short(40).optional() }).strict(),
    z.object({ type: z.literal('content_cards'), ids: z.array(short(120)).min(1).max(3) }).strict(),
  ]),
);

export type Block =
  | { type: 'option_chips'; items: string[] }
  | { type: 'link_card'; title: string; summary: string; url: string }
  | { type: 'steps'; title?: string; items: string[] }
  | { type: 'facts_list'; title?: string; items: Array<{ label: string; value: string }> }
  | { type: 'contact_cta'; label: string; url: string; email?: string }
  | { type: 'content_cards'; cards: Array<{ title: string; summary: string; url: string }> };

export const MAX_BLOCKS = 3;

/** Splits a finished reply into its visible text and the raw block line. */
export function splitUi(full: string): { text: string; raw: string } {
  const at = full.indexOf(UI_MARKER);
  if (at === -1) return { text: full, raw: '' };
  return { text: full.slice(0, at).trimEnd(), raw: full.slice(at + UI_MARKER.length).trim() };
}

export interface BlockContext {
  index: SearchIndex;
  contactUrl: string;
  contactEmail: string;
}

/** Validated blocks with all links and text filled in from the site, never from the model. */
export async function resolveBlocks(raw: string, ctx: BlockContext): Promise<Block[]> {
  if (!raw) return [];
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^```(?:json)?|```$/g, '').trim());
  } catch {
    return [];
  }
  const wrapped = Array.isArray(json)
    ? json
    : ((json as { b?: unknown; blocks?: unknown } | null)?.blocks ??
      (json as { b?: unknown } | null)?.b);
  const parsed = schema.safeParse(wrapped);
  if (!parsed.success) return [];
  const out: Block[] = [];
  for (const b of parsed.data.slice(0, MAX_BLOCKS)) {
    if (b.type === 'option_chips' || b.type === 'steps' || b.type === 'facts_list') {
      out.push(b as Block);
    } else if (b.type === 'contact_cta') {
      out.push({
        type: 'contact_cta',
        label: b.label ?? 'Contact us',
        url: ctx.contactUrl,
        ...(ctx.contactEmail ? { email: ctx.contactEmail } : {}),
      });
    } else if (b.type === 'link_card') {
      const page = await ctx.index.page(b.page);
      if (page)
        out.push({ type: 'link_card', title: page.title, summary: page.summary, url: page.url });
    } else if (b.type === 'content_cards') {
      const cards: Array<{ title: string; summary: string; url: string }> = [];
      for (const id of b.ids) {
        const sectionId = parseSectionId(id);
        if (sectionId !== null) {
          const s = await ctx.index.section(sectionId);
          if (s)
            cards.push({
              title: s.heading || s.title,
              summary: s.body.replace(/\s+/g, ' ').slice(0, 140),
              url: s.url,
            });
          continue;
        }
        const page = await ctx.index.page(id);
        if (page) cards.push({ title: page.title, summary: page.summary, url: page.url });
      }
      if (cards.length) out.push({ type: 'content_cards', cards: cards.slice(0, 3) });
    }
  }
  return out;
}
