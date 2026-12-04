/**
 * Typo-forgiving search used by every searchable admin list. It runs in application code so it
 * works on any host with no database extension.
 *
 * How a candidate is scored, per word of the query (every word must match something):
 *   exact word 100, word prefix 92, substring 85, then, only for words of 4 or more letters,
 *   a close word: edit distance of 1 (words up to 6 letters) or 2 (7 or more letters), where a
 *   swap of two neighbouring letters counts as one edit, or a trigram similarity of 0.5 or more.
 * Words under 4 letters never match fuzzily, so "cat" does not match everything.
 * Results are returned in rank order; ties keep the order the candidates came in.
 */

export const MIN_FUZZY_LENGTH = 4;
/** Candidates loaded per search. Lists tell the person when a section has more than this. */
export const SEARCH_BOUNDS = { content: 1000, team: 500, media: 2000 } as const;

/** Lower case, accents removed, anything that is not a letter or digit becomes a space. */
export function normalise(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Edit distance where swapping two neighbouring letters is a single edit. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i += 1) (d[i] as number[])[0] = i;
  for (let j = 0; j < cols; j += 1) (d[0] as number[])[j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        (d[i - 1] as number[])[j]! + 1,
        (d[i] as number[])[j - 1]! + 1,
        (d[i - 1] as number[])[j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, (d[i - 2] as number[])[j - 2]! + 1);
      }
      (d[i] as number[])[j] = best;
    }
  }
  return (d[a.length] as number[])[b.length] as number;
}

function trigrams(word: string): Set<string> {
  const padded = `  ${word} `;
  const set = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i += 1) set.add(padded.slice(i, i + 3));
  return set;
}

export function trigramSimilarity(a: string, b: string): number {
  const x = trigrams(a);
  const y = trigrams(b);
  let shared = 0;
  for (const gram of x) if (y.has(gram)) shared += 1;
  const union = x.size + y.size - shared;
  return union === 0 ? 0 : shared / union;
}

const allowedEdits = (length: number): number => (length >= 7 ? 2 : 1);

/** Score of one query word against one candidate word, 0 when it does not match. */
function wordScore(token: string, word: string): number {
  if (word === token) return 100;
  if (word.startsWith(token)) return 92;
  if (word.includes(token)) return 85;
  if (token.length < MIN_FUZZY_LENGTH) return 0;
  const limit = allowedEdits(token.length);
  if (Math.abs(word.length - token.length) <= limit) {
    const distance = editDistance(token, word);
    if (distance <= limit) return 70 - distance * 8;
  }
  // A typo inside a word the person has only half typed.
  if (word.length > token.length) {
    const head = word.slice(0, token.length);
    const distance = editDistance(token, head);
    if (distance <= limit) return 60 - distance * 8;
  }
  if (Math.abs(word.length - token.length) <= 3 && trigramSimilarity(token, word) >= 0.5) {
    return 50;
  }
  return 0;
}

export interface Searchable {
  /** The main text, usually the title. Matches here rank above the others. */
  primary: string;
  /** More text to search, such as an address segment or an email. */
  secondary?: string;
}

export type MatchKind = 'exact' | 'prefix' | 'close';

export interface Ranked<T> {
  item: T;
  score: number;
  kind: MatchKind;
}

export function rankMatches<T>(
  items: readonly T[],
  query: string,
  pick: (item: T) => Searchable,
): Array<Ranked<T>> {
  const tokens = normalise(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return items.map((item) => ({ item, score: 0, kind: 'exact' as const }));
  const joinedQuery = tokens.join(' ');
  const ranked: Array<Ranked<T> & { order: number }> = [];
  items.forEach((item, order) => {
    const fields = pick(item);
    const primary = normalise(fields.primary);
    const secondary = normalise(fields.secondary ?? '');
    const primaryWords = primary.split(' ').filter(Boolean);
    const secondaryWords = secondary.split(' ').filter(Boolean);
    let total = 0;
    let weakest = 100;
    for (const token of tokens) {
      let best = 0;
      for (const word of primaryWords) {
        const found = wordScore(token, word);
        if (found > 0) best = Math.max(best, found + 2);
      }
      for (const word of secondaryWords) best = Math.max(best, wordScore(token, word));
      if (best === 0) return;
      total += best;
      weakest = Math.min(weakest, best);
    }
    let score = total / tokens.length;
    if (primary === joinedQuery) score += 30;
    else if (primary.startsWith(joinedQuery)) score += 12;
    const kind: MatchKind = weakest >= 100 ? 'exact' : weakest >= 85 ? 'prefix' : 'close';
    ranked.push({ item, score, kind, order });
  });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.map(({ item, score, kind }) => ({ item, score, kind }));
}

export interface SearchPage<T> {
  rows: T[];
  hasMore: boolean;
  /** True when the section had more candidates than the bound, so some were not searched. */
  truncated: boolean;
}

/** Ranks first, then paginates. `loadedAll` is false when the candidate list was cut at its bound. */
export function searchPage<T>(
  candidates: readonly T[],
  query: string,
  pick: (item: T) => Searchable,
  page: number,
  pageSize: number,
  loadedAll: boolean,
): SearchPage<T> {
  const ranked = rankMatches(candidates, query, pick).map((entry) => entry.item);
  const start = (Math.max(1, page) - 1) * pageSize;
  return {
    rows: ranked.slice(start, start + pageSize),
    hasMore: ranked.length > start + pageSize,
    truncated: !loadedAll,
  };
}
