import type pg from 'pg';
import {
  getContentRevision,
  getPublishedSingleton,
  listPublished,
  type PublishedItem,
} from '../content/read.js';
import { allDefinitions } from '../content/registry.js';
import type { ContentDefinition } from '../content/types.js';
import { publicUrl } from '../public/urls.js';

/**
 * The assistant's search index: published content only, cut into small sections. Nothing
 * here reads drafts. Every read in this file also joins back to content_items and checks that
 * the indexed version is still the published one, so an unpublished page can never be
 * returned even in the moment before the index catches up.
 */
type Db = Pick<pg.Pool, 'query'>;

const SKIP = new Set(['site-settings']);
export const CHUNK_TARGET = 1800; // about 450 tokens
export const CHUNK_MAX = 2400; // about 600 tokens
export const SNIPPET_MAX = 350;
const REVISION_KEY = 'assistant_index_revision';

/** Markdown to plain text: enough for a model to read, nothing a page could run. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>~]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface Section {
  heading: string;
  body: string;
}

/** Splits one block of text on paragraph breaks so no piece is longer than `max`. */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let current = '';
  for (const para of text.split(/\n{2,}|\n/)) {
    if ((current + '\n' + para).length > max && current) {
      out.push(current);
      current = '';
    }
    if (para.length > max) {
      for (let i = 0; i < para.length; i += max) out.push(para.slice(i, i + max));
    } else {
      current = current ? `${current}\n${para}` : para;
    }
  }
  if (current) out.push(current);
  return out;
}

/** Turns one published item into sections of roughly 300 to 600 tokens, split by headings. */
export function chunkItem(def: ContentDefinition, item: PublishedItem): Section[] {
  const raw: Section[] = [];
  const short: string[] = [];
  for (const field of def.fields) {
    if (field.sensitive || field.group === 'seo') continue;
    if (['image', 'icon', 'slug', 'boolean'].includes(field.kind)) continue;
    const value = item.data[field.name];
    if (value === null || value === undefined || value === '') continue;
    if (field.kind === 'markdown' && typeof value === 'string') {
      let heading = field.label;
      let lines: string[] = [];
      const flush = (): void => {
        const body = plainText(lines.join('\n'));
        if (body) raw.push({ heading, body });
        lines = [];
      };
      for (const line of value.split('\n')) {
        const m = /^#{1,4}\s+(.*)$/.exec(line);
        if (m) {
          flush();
          heading = plainText(m[1] ?? '') || field.label;
        } else lines.push(line);
      }
      flush();
      continue;
    }
    const text = typeof value === 'string' ? plainText(value) : String(value);
    if (!text) continue;
    if (text.length > 400) raw.push({ heading: field.label, body: text });
    else short.push(`${field.label}: ${text}`);
  }
  const sections: Section[] = [];
  if (short.length) raw.unshift({ heading: item.title || def.singular, body: short.join('\n') });
  // Merge small neighbours up to the target, then split anything too long.
  let pending: Section | null = null;
  for (const s of raw) {
    if (
      pending &&
      pending.body.length + s.body.length < CHUNK_TARGET &&
      pending.body.length < CHUNK_TARGET / 2
    ) {
      pending = { heading: pending.heading, body: `${pending.body}\n${s.heading}: ${s.body}` };
    } else {
      if (pending) sections.push(pending);
      pending = s;
    }
  }
  if (pending) sections.push(pending);
  return sections.flatMap((s) =>
    splitLong(s.body, CHUNK_MAX).map((body) => ({ heading: s.heading, body })),
  );
}

export function summaryOf(sections: Section[]): string {
  const first = sections[0]?.body ?? '';
  const line = first.replace(/\s+/g, ' ').trim();
  if (line.length <= 110) return line;
  const cut = line.slice(0, 110);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 60))}...`;
}

interface PageToIndex {
  itemId: string;
  version: number;
  key: string;
  type: string;
  title: string;
  url: string;
  order: number;
  sections: Section[];
}

async function publishedRows(
  db: Db,
): Promise<Array<{ id: string; type: string; slug: string; version: number }>> {
  const r = await db.query(
    `SELECT id, type, slug, published_version AS version FROM content_items
     WHERE status = 'published' AND published_version IS NOT NULL`,
  );
  return r.rows as Array<{ id: string; type: string; slug: string; version: number }>;
}

export interface SearchHit {
  id: number;
  pageKey: string;
  title: string;
  heading: string;
  url: string;
  snippet: string;
}

export interface ChunkRow {
  id: number;
  pageKey: string;
  title: string;
  heading: string;
  url: string;
  body: string;
}

export interface PageRow {
  key: string;
  title: string;
  url: string;
  summary: string;
  type: string;
}

const PUBLISHED_JOIN = `
  JOIN assistant_pages p ON p.item_id = c.item_id AND p.version = c.version
  JOIN content_items i ON i.id = c.item_id AND i.status = 'published' AND i.published_version = c.version`;

/** Words from a visitor question that are safe to put in a prefix search. */
export function searchTerms(query: string): string[] {
  const words = query
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
  return [...new Set(words)].slice(0, 10);
}

export class SearchIndex {
  private lastCheck = 0;
  private running: Promise<void> | null = null;
  private mapCache: { at: number; text: string } | null = null;
  private trigram: boolean | null = null;
  /** The content revision the index last matched. Changes on every publish. */
  revision = -1;
  /** Called after the index moves to a new content revision (the answer cache listens). */
  onChange: ((revision: number) => void) | null = null;

  constructor(private readonly db: Db) {}

  /** Brings the index up to date when the content revision has moved. Cheap when nothing changed. */
  async sync(force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastCheck < 2000) return this.running ?? undefined;
    this.lastCheck = now;
    if (this.running) return this.running;
    this.running = this.run(force).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private setRevision(revision: number): void {
    if (revision === this.revision) return;
    this.revision = revision;
    this.onChange?.(revision);
  }

  /** Fire and forget, used after content changes in the admin. */
  syncSoon(): void {
    this.lastCheck = 0;
    this.sync(true).catch(() => undefined);
  }

  private async run(force: boolean): Promise<void> {
    try {
      const revision = await getContentRevision(this.db);
      const stored = await this.db.query('SELECT value FROM site_settings WHERE key = $1', [
        REVISION_KEY,
      ]);
      const seen = Number(stored.rows[0]?.value?.n ?? -1);
      if (!force && seen === revision) {
        this.setRevision(revision);
        return;
      }
      const published = await publishedRows(this.db);
      const indexed = await this.db.query('SELECT item_id, version FROM assistant_pages');
      const have = new Map<string, number>(
        indexed.rows.map((r) => [r.item_id as string, Number(r.version)]),
      );
      const live = new Set(published.map((p) => p.id));
      for (const [id] of have) {
        if (!live.has(id))
          await this.db.query('DELETE FROM assistant_pages WHERE item_id = $1', [id]);
      }
      const changed = published.filter((p) => have.get(p.id) !== p.version);
      if (changed.length > 0 || force) {
        const pages = await this.collect(
          changed.length ? new Set(changed.map((c) => c.id)) : null,
          published,
        );
        for (const page of pages) await this.write(page);
      }
      await this.db.query(
        `INSERT INTO site_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [REVISION_KEY, JSON.stringify({ n: revision })],
      );
      this.mapCache = null;
      this.setRevision(revision);
    } catch {
      // The index is a convenience. A failure here leaves the old index in place.
    }
  }

  /** Reads published content (through the one public reader) for the items that changed. */
  private async collect(
    only: Set<string> | null,
    published: Array<{ id: string; type: string; slug: string; version: number }>,
  ): Promise<PageToIndex[]> {
    const idOf = new Map(published.map((p) => [`${p.type}/${p.slug}`, p]));
    const pages: PageToIndex[] = [];
    let order = 0;
    for (const def of allDefinitions()) {
      if (SKIP.has(def.id)) continue;
      const items = def.singleton
        ? ((await getPublishedSingleton(this.db, def.id).then((i) =>
            i ? [i] : [],
          )) as PublishedItem[])
        : await listPublished(this.db, def.id);
      for (const item of items) {
        order += 1;
        const row = idOf.get(`${def.id}/${item.slug}`);
        if (!row || (only && !only.has(row.id))) continue;
        pages.push({
          itemId: row.id,
          version: row.version,
          key: def.singleton ? def.id : `${def.id}/${item.slug}`,
          type: def.id,
          title: item.title || def.singular,
          url: publicUrl(def.id, item.slug),
          order,
          sections: chunkItem(def, item),
        });
      }
    }
    return pages.slice(0, 400);
  }

  private async write(page: PageToIndex): Promise<void> {
    await this.db.query('DELETE FROM assistant_chunks WHERE item_id = $1', [page.itemId]);
    await this.db.query('DELETE FROM assistant_pages WHERE item_id = $1 OR page_key = $2', [
      page.itemId,
      page.key,
    ]);
    await this.db.query(
      `INSERT INTO assistant_pages (item_id, version, page_key, type, title, url, summary, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        page.itemId,
        page.version,
        page.key,
        page.type,
        page.title,
        page.url,
        summaryOf(page.sections),
        page.order,
      ],
    );
    let ord = 0;
    for (const s of page.sections) {
      await this.db.query(
        'INSERT INTO assistant_chunks (item_id, version, ord, heading, body) VALUES ($1, $2, $3, $4, $5)',
        [page.itemId, page.version, ord, s.heading.slice(0, 200), s.body.slice(0, 4000)],
      );
      ord += 1;
    }
  }

  private async hasTrigram(): Promise<boolean> {
    if (this.trigram !== null) return this.trigram;
    try {
      const r = await this.db.query("SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'");
      this.trigram = (r.rowCount ?? 0) > 0;
    } catch {
      this.trigram = false;
    }
    return this.trigram;
  }

  /** Top chunks for a question: full text first, then typo tolerance when that finds little. */
  async search(
    query: string,
    limit = 3,
    options: { fuzzy?: boolean } = {},
  ): Promise<SearchHit[]> {
    await this.sync();
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const tsquery = terms.map((t) => `${t}:*`).join(' | ');
    const snippet = (body: string): string => body.replace(/\s+/g, ' ').slice(0, SNIPPET_MAX);
    const hits = new Map<number, SearchHit>();
    const add = (rows: Array<Record<string, unknown>>): void => {
      for (const r of rows) {
        const id = Number(r.id);
        if (hits.size >= limit || hits.has(id)) continue;
        hits.set(id, {
          id,
          pageKey: r.page_key as string,
          title: r.title as string,
          heading: r.heading as string,
          url: r.url as string,
          snippet: snippet(r.body as string),
        });
      }
    };
    const fts = await this.db.query(
      `SELECT c.id, p.page_key, p.title, c.heading, p.url, c.body
       FROM assistant_chunks c ${PUBLISHED_JOIN}
       WHERE c.tsv @@ to_tsquery('english', $1)
       ORDER BY ts_rank_cd(c.tsv, to_tsquery('english', $1)) DESC, c.id
       LIMIT $2`,
      [tsquery, limit],
    );
    add(fts.rows);
    if (hits.size < 2 && options.fuzzy !== false) {
      const phrase = terms.join(' ');
      if (await this.hasTrigram()) {
        const fuzzy = await this.db.query(
          `SELECT c.id, p.page_key, p.title, c.heading, p.url, c.body
           FROM assistant_chunks c ${PUBLISHED_JOIN}
           WHERE similarity(lower(p.title || ' ' || c.heading), $1) > 0.18
              OR word_similarity($1, lower(c.heading || ' ' || c.body)) > 0.45
           ORDER BY greatest(similarity(lower(p.title || ' ' || c.heading), $1),
                             word_similarity($1, lower(c.heading || ' ' || c.body))) DESC, c.id
           LIMIT $2`,
          [phrase, limit],
        );
        add(fuzzy.rows);
      } else {
        const plain = await this.db.query(
          `SELECT c.id, p.page_key, p.title, c.heading, p.url, c.body
           FROM assistant_chunks c ${PUBLISHED_JOIN}
           WHERE lower(c.body || ' ' || c.heading || ' ' || p.title) LIKE ANY ($1::text[])
           ORDER BY c.id LIMIT $2`,
          [terms.map((t) => `%${t}%`), limit],
        );
        add(plain.rows);
      }
    }
    return [...hits.values()];
  }

  async section(id: number): Promise<ChunkRow | null> {
    await this.sync();
    if (!Number.isInteger(id) || id < 1) return null;
    const r = await this.db.query(
      `SELECT c.id, p.page_key, p.title, c.heading, p.url, c.body
       FROM assistant_chunks c ${PUBLISHED_JOIN} WHERE c.id = $1`,
      [id],
    );
    const row = r.rows[0];
    return row
      ? {
          id: Number(row.id),
          pageKey: row.page_key,
          title: row.title,
          heading: row.heading,
          url: row.url,
          body: row.body,
        }
      : null;
  }

  async page(
    key: string,
  ): Promise<
    (PageRow & { sections: Array<{ id: number; heading: string; size: number }> }) | null
  > {
    await this.sync();
    const r = await this.db.query(
      `SELECT p.item_id, p.page_key, p.title, p.url, p.summary, p.type
       FROM assistant_pages p JOIN content_items i ON i.id = p.item_id AND i.status = 'published'
         AND i.published_version = p.version
       WHERE p.page_key = $1`,
      [key.trim().slice(0, 120)],
    );
    const p = r.rows[0];
    if (!p) return null;
    const secs = await this.db.query(
      'SELECT id, heading, char_length(body) AS size FROM assistant_chunks WHERE item_id = $1 AND version = (SELECT version FROM assistant_pages WHERE item_id = $1) ORDER BY ord LIMIT 40',
      [p.item_id],
    );
    return {
      key: p.page_key,
      title: p.title,
      url: p.url,
      summary: p.summary,
      type: p.type,
      sections: secs.rows.map((s) => ({
        id: Number(s.id),
        heading: s.heading as string,
        size: Number(s.size),
      })),
    };
  }

  async pages(): Promise<PageRow[]> {
    await this.sync();
    const r = await this.db.query(
      `SELECT p.page_key, p.title, p.url, p.summary, p.type
       FROM assistant_pages p JOIN content_items i ON i.id = p.item_id AND i.status = 'published'
         AND i.published_version = p.version
       ORDER BY p.sort_order, p.title`,
    );
    return r.rows.map((x) => ({
      key: x.page_key,
      title: x.title,
      url: x.url,
      summary: x.summary,
      type: x.type,
    }));
  }

  /**
   * A compact map of the site for the prompt: a title and one line per page, about 300 tokens.
   * Cached until the index changes, so it costs one query per change, not per message.
   */
  async siteMap(): Promise<string> {
    await this.sync();
    if (this.mapCache && Date.now() - this.mapCache.at < 30_000) return this.mapCache.text;
    const pages = await this.pages();
    const shown = pages.slice(0, 24);
    const lines = shown.map(
      (p) => `${p.key} | ${p.title}${p.summary ? ` | ${p.summary.slice(0, 70)}` : ''}`,
    );
    let text = lines.join('\n');
    if (pages.length > shown.length)
      text += `\n(${pages.length - shown.length} more pages. Use search_site to find them.)`;
    text = text.slice(0, 1400);
    this.mapCache = { at: Date.now(), text };
    return text;
  }
}
