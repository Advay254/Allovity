import { createHash } from 'node:crypto';

/**
 * Answers to identical first-turn questions. The key is a hash of the normalised question and
 * the content version; only the hash and the answer text are kept, never the question.
 * Held in memory, capped, expires after 24 hours, and is cleared on any publish.
 */
const TTL_MS = 24 * 3_600_000;
const MAX_ENTRIES = 300;

export class AnswerCache {
  private readonly map = new Map<string, { text: string; at: number }>();
  private version = '';

  static key(question: string, version: string | number): string {
    const normal = question
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return createHash('sha256').update(`${version}\n${normal}`).digest('hex');
  }

  /** A new content version empties the cache. */
  setVersion(version: string | number): void {
    const v = String(version);
    if (v !== this.version) {
      this.version = v;
      this.map.clear();
    }
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string, now = Date.now()): string | null {
    const hit = this.map.get(key);
    if (!hit) return null;
    if (now - hit.at > TTL_MS) {
      this.map.delete(key);
      return null;
    }
    return hit.text;
  }

  set(key: string, text: string, now = Date.now()): void {
    if (this.map.size >= MAX_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { text, at: now });
  }

  clear(): void {
    this.map.clear();
  }
}
