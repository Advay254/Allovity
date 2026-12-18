/**
 * A short running memory of an older conversation, made without calling any model, so it costs
 * nothing and cannot fail. It keeps what a person tends to say once: contact details, a budget,
 * a timeline, what they are trying to do. The browser holds it and sends it back with each message.
 */
export const SUMMARY_MAX = 600;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function cleanSummary(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(CONTROL, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SUMMARY_MAX + 100);
}

const PATTERNS: Array<[string, RegExp]> = [
  ['Email', /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i],
  ['Phone', /\+?\d[\d\s().-]{7,}\d/],
  [
    'Budget',
    /(?:[$£€]\s?\d[\d,.]*\s?[kKmM]?|\b\d[\d,.]*\s?(?:usd|eur|gbp|kes|dollars|euros|pounds)\b)/i,
  ],
  [
    'Timeline',
    /\b(?:by|before|within|in)\s+(?:\d+\s+)?(?:days?|weeks?|months?|january|february|march|april|may|june|july|august|september|october|november|december|next\s+\w+|q[1-4])\b/i,
  ],
  [
    'Name',
    /\b(?:[Mm]y name is|[Ii] am|[Ii]'m|[Tt]his is)\s+([A-Z][a-z]{1,20}(?:\s[A-Z][a-z]{1,20})?)/,
  ],
];

/** Folds older messages into the summary, newest details last, trimmed to the limit. */
export function updateSummary(
  previous: string,
  older: Array<{ role: string; content: string | null }>,
): string {
  const lines = previous ? previous.split(' | ').filter(Boolean) : [];
  for (const m of older) {
    if (m.role !== 'user') continue;
    const text = (m.content ?? '').replace(/\s+/g, ' ').trim();
    for (const [label, re] of PATTERNS) {
      const hit = re.exec(text);
      if (hit) lines.push(`${label}: ${(hit[1] ?? hit[0]).trim().slice(0, 60)}`);
    }
    if (text.length > 20)
      lines.push(`Asked: ${text.slice(0, 110)}${text.length > 110 ? '...' : ''}`);
  }
  const seen = new Set<string>();
  const unique = lines.filter((l) => (seen.has(l) ? false : (seen.add(l), true)));
  let out = unique.join(' | ');
  while (out.length > SUMMARY_MAX && unique.length > 1) {
    unique.shift();
    out = unique.join(' | ');
  }
  return out.slice(-SUMMARY_MAX);
}
