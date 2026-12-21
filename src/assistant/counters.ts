import type pg from 'pg';

export type Metric =
  | 'conversations'
  | 'messages'
  | 'tool_calls'
  | 'failures'
  | 'pages_opened'
  | 'tokens'
  | 'fallbacks'
  | 'turns'
  | 'model_calls'
  | 'tool_rounds'
  | 'prompt_tokens'
  | 'completion_tokens'
  | 'retrieval_chars'
  | 'cache_hits'
  | 'gated'
  | 'strike_stops';

export const METRICS: Metric[] = [
  'conversations',
  'messages',
  'tool_calls',
  'failures',
  'pages_opened',
  'tokens',
  'fallbacks',
  'turns',
  'model_calls',
  'tool_rounds',
  'prompt_tokens',
  'completion_tokens',
  'retrieval_chars',
  'cache_hits',
  'gated',
  'strike_stops',
];

/** Averages per turn that reached a model, from counts only. Null when there is nothing yet. */
export function averages(c: Record<Metric, number>): {
  turns: number;
  modelCalls: number;
  toolRounds: number;
  promptTokens: number;
  completionTokens: number;
  retrievalChars: number;
} | null {
  const modelTurns = Math.max(0, c.turns - c.cache_hits - c.gated);
  if (modelTurns === 0) return null;
  const avg = (n: number): number => Math.round((n / modelTurns) * 10) / 10;
  return {
    turns: c.turns,
    modelCalls: avg(c.model_calls),
    toolRounds: avg(c.tool_rounds),
    promptTokens: Math.round(c.prompt_tokens / modelTurns),
    completionTokens: Math.round(c.completion_tokens / modelTurns),
    retrievalChars: Math.round(c.retrieval_chars / modelTurns),
  };
}

type Db = Pick<pg.Pool, 'query'>;

/** Daily totals only. No visitor, no text. */
export class AssistantCounters {
  constructor(private readonly db: Db) {}

  bump(metric: Metric, by = 1): void {
    this.db
      .query(
        `INSERT INTO assistant_counters (day, metric, count) VALUES (CURRENT_DATE, $1, $2)
         ON CONFLICT (day, metric) DO UPDATE SET count = assistant_counters.count + EXCLUDED.count`,
        [metric, by],
      )
      .catch(() => undefined);
  }

  async today(metric: Metric): Promise<number> {
    try {
      const result = await this.db.query(
        'SELECT count FROM assistant_counters WHERE day = CURRENT_DATE AND metric = $1',
        [metric],
      );
      return Number(result.rows[0]?.count ?? 0);
    } catch {
      return 0;
    }
  }

  async summary(from: string, to: string): Promise<Record<Metric, number>> {
    const out = Object.fromEntries(METRICS.map((m) => [m, 0])) as Record<Metric, number>;
    try {
      const result = await this.db.query(
        `SELECT metric, SUM(count)::int AS total FROM assistant_counters
         WHERE day BETWEEN $1::date AND $2::date GROUP BY metric`,
        [from, to],
      );
      for (const row of result.rows as Array<{ metric: Metric; total: number }>) {
        if (row.metric in out) out[row.metric] = row.total;
      }
    } catch {
      // Zeros are an honest answer when the counts cannot be read.
    }
    return out;
  }

  async prune(days: number): Promise<void> {
    await this.db.query('DELETE FROM assistant_counters WHERE day < (CURRENT_DATE - $1::int)', [
      days,
    ]);
  }
}
