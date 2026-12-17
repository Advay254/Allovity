/**
 * What the visitor's browser may send, and what only this server may send.
 * The browser loader (src/client/lib/pulse.js) repeats the browser half of this list, so a
 * change here needs the same change there.
 */

const FIELD_NAMES = ['name', 'email', 'need', 'budget', 'message'];

type Check = (value: unknown) => string | number | null;

const CHECKS: Record<string, Check> = {
  field: (v) => (typeof v === 'string' && FIELD_NAMES.includes(v) ? v : null),
  depth: (v) => {
    const n = Number(v);
    return n === 25 || n === 50 || n === 75 || n === 100 ? n : null;
  },
  label: (v) => {
    if (typeof v !== 'string') return null;
    const text = v.trim().replace(/\s+/g, ' ');
    return /^[A-Za-z0-9][A-Za-z0-9 _.,:&'/+-]{0,59}$/.test(text) ? text : null;
  },
  host: (v) => {
    if (typeof v !== 'string') return null;
    const host = v.trim().toLowerCase();
    return /^(?!-)[a-z0-9.-]{3,100}$/.test(host) && host.includes('.') ? host : null;
  },
  message: (v) => {
    if (typeof v !== 'string') return null;
    // Web addresses lose their query string and hash, and control characters go.
    const text = v
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/(https?:\/\/[^\s?#)"']+)[?#][^\s)"']*/gi, '$1')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    return text ? text : null;
  },
  need: (v) => {
    if (typeof v !== 'string') return null;
    const text = v.trim();
    return /^[A-Za-z0-9][A-Za-z0-9 &,.'/()+-]{0,79}$/.test(text) ? text : null;
  },
  path: (v) => {
    if (typeof v !== 'string') return null;
    const only = (v.split(/[?#]/)[0] ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .slice(0, 200);
    return only.startsWith('/') ? only : null;
  },
  referrer: (v) => {
    if (typeof v !== 'string' || !v) return '';
    return cleanUrl(v)?.slice(0, 200) ?? '';
  },
};

export const BROWSER_EVENTS: Record<string, string[]> = {
  contact_form_seen: [],
  contact_form_started: [],
  contact_form_abandoned: ['field'],
  scroll_depth: ['depth'],
  cta_click: ['label'],
  outbound_click: ['host'],
  js_error: ['message'],
  assistant_opened: [],
  assistant_message: [],
};

export const SERVER_EVENTS: Record<string, string[]> = {
  contact_form_submitted: ['need'],
  not_found: ['path', 'referrer'],
  maintenance_hit: ['path'],
};

/**
 * Returns the cleaned data object, `undefined` for an event with no data, or `null` to drop
 * the event. Unknown fields are removed. A missing or invalid required field drops it.
 */
export function cleanEventData(
  fields: Record<string, string[]>,
  name: string,
  data: unknown,
): Record<string, string | number> | undefined | null {
  const allowed = fields[name];
  if (!allowed) return null;
  const source = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const out: Record<string, string | number> = {};
  for (const field of allowed) {
    const check = CHECKS[field];
    const value = check ? check(source[field]) : null;
    // referrer and need may be absent on purpose.
    if (value === null) {
      if (field === 'referrer' || field === 'need') continue;
      return null;
    }
    if (value === '') continue;
    out[field] = value;
  }
  return allowed.length ? out : undefined;
}

/** Keeps only utm_ query parameters and drops the hash. Same rule as the browser loader. */
export function cleanUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 2000) return undefined;
  try {
    const absolute = /^https?:\/\//i.test(value);
    const url = new URL(value, 'https://placeholder.invalid');
    const keep = new URLSearchParams();
    url.searchParams.forEach((v, k) => {
      if (/^utm_/i.test(k)) keep.append(k.toLowerCase(), v.slice(0, 200));
    });
    const query = keep.toString();
    return (absolute ? url.origin : '') + url.pathname + (query ? `?${query}` : '');
  } catch {
    return undefined;
  }
}

/** Pages whose address can carry a secret, and this feature's own routes, never load the tracker. */
export function isTrackablePath(path: string, adminSlug: string): boolean {
  const clean = path.split('?')[0] ?? '';
  return !(clean === `/${adminSlug}` || clean.startsWith(`/${adminSlug}/`));
}
