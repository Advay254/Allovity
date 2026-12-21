/**
 * Small process facts for the logs: memory, uptime and how many chat streams are open. Numbers
 * only. Nothing here ever holds a visitor's text or a secret.
 */
export const runtimeHooks: { streams: () => number } = { streams: () => 0 };

export interface Snapshot {
  uptimeS: number;
  rssMb: number;
  heapMb: number;
  chatStreams: number;
}

const mb = (n: number): number => Math.round((n / 1_048_576) * 10) / 10;

export function snapshot(): Snapshot {
  const m = process.memoryUsage();
  return {
    uptimeS: Math.round(process.uptime()),
    rssMb: mb(m.rss),
    heapMb: mb(m.heapUsed),
    chatStreams: runtimeHooks.streams(),
  };
}

/** One short line for a crash: the error's name and first message line, with secrets removed. */
export function redactedError(reason: unknown): string {
  const raw =
    reason instanceof Error
      ? `${reason.name}: ${reason.message}`
      : typeof reason === 'string'
        ? reason
        : 'non-error value';
  return (
    (raw.split('\n')[0] ?? '')
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1[redacted]@')
      .replace(/\b(?:sk|pk|key|tok|ghp|xox[a-z])[-_][A-Za-z0-9_-]{8,}/g, '[redacted]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
      .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]')
      .slice(0, 200)
  );
}
