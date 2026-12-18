import type pg from 'pg';

export type Metric =
  | 'conversations'
  | 'messages'
  | 'tool_calls'
  | 'failures'
  | 'pages_opened'
  | 'tokens'
  | 'fallbacks';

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
    const out: Record<Metric, number> = {
      conversations: 0,
      messages: 0,
      tool_calls: 0,
      failures: 0,
      pages_opened: 0,
      tokens: 0,
      fallbacks: 0,
    };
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
