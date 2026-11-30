/**
 * Limits how many images are processed at once, with a small waiting line. When the line
 * is full, callers are turned away so a burst cannot exhaust memory on a small host.
 */
export class ProcessingGate {
  private admitted = 0;
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(
    private readonly concurrency: number,
    private readonly maxWaiting: number,
  ) {}

  /** Reserves a place in line, or returns null when the line is full. */
  enter(): Ticket | null {
    if (this.admitted >= this.concurrency + this.maxWaiting) return null;
    this.admitted += 1;
    return new Ticket(this);
  }

  /** @internal */
  _acquire(onQueued: (resolver: () => void) => void): Promise<void> {
    if (this.active < this.concurrency) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(resolve);
      onQueued(resolve);
    });
  }

  /** @internal */
  _dequeue(resolver: () => void): void {
    const index = this.queue.indexOf(resolver);
    if (index !== -1) this.queue.splice(index, 1);
  }

  /** @internal */
  _release(wasActive: boolean): void {
    this.admitted -= 1;
    if (!wasActive) return;
    const next = this.queue.shift();
    if (next) next();
    else this.active -= 1;
  }

  get busy(): number {
    return this.active;
  }
  get inLine(): number {
    return this.admitted;
  }
}

export class Ticket {
  private state: 'reserved' | 'waiting' | 'active' | 'released' = 'reserved';
  private resolver: (() => void) | undefined;

  constructor(private readonly gate: ProcessingGate) {}

  /** Waits for a turn to process. */
  async wait(): Promise<void> {
    if (this.state === 'released') throw new Error('Ticket already released');
    this.state = 'waiting';
    await this.gate._acquire((resolver) => {
      this.resolver = resolver;
    });
    // release() may have run while waiting.
    if ((this.state as string) === 'released') return;
    this.state = 'active';
  }

  release(): void {
    if (this.state === 'released') return;
    const wasActive = this.state === 'active';
    if (this.state === 'waiting' && this.resolver) this.gate._dequeue(this.resolver);
    this.state = 'released';
    this.gate._release(wasActive);
  }
}
