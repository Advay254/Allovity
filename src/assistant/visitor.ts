/**
 * Per-visitor assistant state kept on the server: off-topic strikes. It is keyed on the same
 * visitor identifier as the message limits, never on anything the browser sends, so clearing
 * or starting a new chat in the browser cannot reset it. Bounded, and entries expire.
 */
const MAX_KEYS = 5000;
export const STRIKE_LIMIT = 2;
export const STRIKE_WINDOW_MS = 30 * 60_000;

export class VisitorStrikes {
  private readonly map = new Map<string, { n: number; at: number }>();

  count(key: string, now = Date.now()): number {
    const s = this.map.get(key);
    if (!s) return 0;
    if (now - s.at > STRIKE_WINDOW_MS) {
      this.map.delete(key);
      return 0;
    }
    return s.n;
  }

  add(key: string, now = Date.now()): number {
    const n = this.count(key, now) + 1;
    this.map.delete(key);
    if (this.map.size >= MAX_KEYS) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { n, at: now });
    return n;
  }

  get size(): number {
    return this.map.size;
  }
}

/** Caps how many chat streams run at once, so a burst cannot exhaust a small server. */
export class StreamGate {
  private active = 0;
  constructor(private readonly max = 6) {}
  tryEnter(): boolean {
    if (this.active >= this.max) return false;
    this.active += 1;
    return true;
  }
  leave(): void {
    this.active = Math.max(0, this.active - 1);
  }
  get running(): number {
    return this.active;
  }
}
