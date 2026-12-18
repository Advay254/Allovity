import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { decryptText, encryptText } from '../security/crypto.js';

export const ANALYTICS_KEY = 'analytics';

export const DEFAULT_PATHS = {
  loader: '/lib/p.js',
  script: '/lib/t.js',
  collect: '/lib/c',
} as const;

/** What is saved. The Umami password exists only in encrypted form. */
interface Stored {
  enabled?: boolean;
  scriptUrl?: string;
  websiteId?: string;
  domains?: string;
  proxy?: boolean;
  paths?: { loader?: string; script?: string; collect?: string };
  apiUser?: string;
  apiPassEnc?: string;
}

export interface AnalyticsConfig {
  enabled: boolean;
  scriptUrl: string;
  websiteId: string;
  /** Hosts the tracker may run on. Empty means "the site's own host". */
  domains: string[];
  proxy: boolean;
  paths: { loader: string; script: string; collect: string };
  /** https origin of the Umami server, or empty. */
  origin: string;
  /** Script address with the file name removed. Umami's collect address is this plus /api/send. */
  collectBase: string;
  hasLogin: boolean;
}

/** The form values, as strings, with the password never included. */
export interface AnalyticsForm {
  enabled: boolean;
  scriptUrl: string;
  websiteId: string;
  domains: string;
  apiUser: string;
  apiPassword: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const PATH_RE = /^\/[A-Za-z0-9._~\-/]*$/;
const BLOCKED_SUFFIXES = [
  'local',
  'localhost',
  'internal',
  'localdomain',
  'lan',
  'home',
  'corp',
  'intranet',
  'private',
  'test',
  'invalid',
  'example',
  'onion',
  'arpa',
];
/** First path segments the site already uses. A tracker path may not take them over. */
const RESERVED_FIRST = new Set([
  'static',
  'media',
  'animations',
  'health',
  'healthz',
  'readyz',
  'services',
  'products',
  'open-source',
  'about',
  'updates',
  'contact',
  'legal',
  'robots.txt',
  'sitemap.xml',
  'llms.txt',
  'favicon.ico',
]);
/** Words a content blocker looks for in an address. */
const GIVEAWAY = /(analytic|track|umami|stats|telemetry|metric)/i;

/** A normal public host name: not an IP address, not localhost, not an internal name. */
export function isPublicHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h.length < 4 || h.length > 253) return false;
  if (h.includes(':') || h.startsWith('[')) return false;
  if (/^[0-9.]+$/.test(h)) return false;
  const labels = h.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((l) => LABEL_RE.test(l))) return false;
  const tld = labels[labels.length - 1] as string;
  if (!TLD_RE.test(tld)) return false;
  return !BLOCKED_SUFFIXES.includes(tld);
}

type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseSecureAddress(raw: string, label: string): Checked<string> {
  const text = raw.trim();
  if (!text) return { ok: false, error: `${label} is required.` };
  if (text.length > 500) return { ok: false, error: `${label} is too long.` };
  if (!/^https:\/\//i.test(text)) return { ok: false, error: `${label} must start with https://` };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: `${label} is not a valid web address.` };
  }
  if (url.username || url.password) {
    return { ok: false, error: `${label} must not contain a username or password.` };
  }
  if (url.port && url.port !== '443') {
    return { ok: false, error: `${label} must not include a port number.` };
  }
  if (!isPublicHostname(url.hostname)) {
    return {
      ok: false,
      error: `${label} must use a normal public host name, not an IP address, localhost or an internal name.`,
    };
  }
  if (url.search || url.hash) {
    return { ok: false, error: `${label} must not include a query string or a # part.` };
  }
  if (!PATH_RE.test(url.pathname)) {
    return { ok: false, error: `${label} contains characters that are not allowed in the path.` };
  }
  if (url.pathname === '/' || url.pathname.endsWith('/')) {
    return {
      ok: false,
      error: `${label} must end with the script file name, exactly as Umami shows it in its tracking code.`,
    };
  }
  return { ok: true, value: url.origin + url.pathname };
}

export function parseWebsiteId(raw: string): Checked<string> {
  const text = raw.trim();
  if (!text) return { ok: false, error: 'Website ID is required.' };
  if (!UUID_RE.test(text)) {
    return {
      ok: false,
      error: 'Website ID must be the long ID with dashes that Umami shows for this website.',
    };
  }
  return { ok: true, value: text.toLowerCase() };
}

export function parseDomains(raw: string): Checked<string> {
  const parts = raw
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const host = (
      part
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .split(/[/?#]/)[0] ?? ''
    ).replace(/:\d+$/, '');
    if (!isPublicHostname(host)) {
      return {
        ok: false,
        error: `"${part.slice(0, 60)}" is not a valid domain name. Use plain domain names separated by commas.`,
      };
    }
    if (!out.includes(host)) out.push(host);
  }
  if (out.length > 10) return { ok: false, error: 'Add at most 10 allowed domains.' };
  return { ok: true, value: out.join(',') };
}

export function parsePath(
  raw: string,
  label: string,
  kind: 'file' | 'base',
  adminSlug: string,
): Checked<string> {
  const text = raw.trim();
  if (!text) return { ok: false, error: `${label} is required.` };
  if (text.length > 60) return { ok: false, error: `${label} is too long.` };
  if (!PATH_RE.test(text) || text.includes('//') || text.includes('..')) {
    return {
      ok: false,
      error: `${label} must start with / and use only letters, numbers, dots, dashes and underscores.`,
    };
  }
  const first = (text.split('/')[1] ?? '').toLowerCase();
  if (RESERVED_FIRST.has(first) || first === adminSlug.toLowerCase()) {
    return { ok: false, error: `${label} starts with a name this site already uses.` };
  }
  if (GIVEAWAY.test(text)) {
    return {
      ok: false,
      error: `${label} should not contain words that content blockers look for, such as analytics, track, umami or stats.`,
    };
  }
  if (kind === 'file' && !text.endsWith('.js'))
    return { ok: false, error: `${label} must end in .js` };
  if (kind === 'base' && (text.endsWith('/') || text === '/')) {
    return { ok: false, error: `${label} must not end with a slash.` };
  }
  if (kind === 'base' && /\.[A-Za-z0-9]+$/.test(text)) {
    return { ok: false, error: `${label} must be a folder-style path without a file extension.` };
  }
  return { ok: true, value: text };
}

/** True when the stored paths are missing or are the old fixed defaults. */
function needsNewPaths(paths: Stored['paths']): boolean {
  return (
    !paths ||
    !paths.loader ||
    !paths.script ||
    !paths.collect ||
    paths.loader === DEFAULT_PATHS.loader ||
    paths.script === DEFAULT_PATHS.script ||
    paths.collect === DEFAULT_PATHS.collect
  );
}

/**
 * Neutral, non-guessable addresses for the counting script. They are made once, stored, and
 * never shown to the owner. Random letters and digits only, so none of the words that content
 * blockers look for can appear, and the three never sit inside one another.
 */
export function generatePaths(adminSlug: string): {
  loader: string;
  script: string;
  collect: string;
} {
  const word = (): string => randomBytes(6).toString('hex');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const dir = `/${randomBytes(3).toString('hex')}`;
    const paths = {
      loader: `${dir}/${word()}.js`,
      script: `${dir}/${word()}.js`,
      collect: `${dir}/${word()}`,
    };
    const ok =
      parsePath(paths.loader, 'Loader path', 'file', adminSlug).ok &&
      parsePath(paths.script, 'Script path', 'file', adminSlug).ok &&
      parsePath(paths.collect, 'Data path', 'base', adminSlug).ok;
    if (ok) return paths;
  }
  throw new Error('Could not make neutral paths');
}

function keepOrMakePaths(
  paths: Stored['paths'],
  adminSlug: string,
): { loader: string; script: string; collect: string } {
  if (!needsNewPaths(paths) && paths) {
    return {
      loader: paths.loader as string,
      script: paths.script as string,
      collect: paths.collect as string,
    };
  }
  return generatePaths(adminSlug);
}

export interface SaveOutcome {
  ok: boolean;
  errors: Record<string, string>;
}

type Db = Pick<pg.Pool, 'query'>;

/** Reads and writes the analytics settings. A short cache keeps public requests off the database. */
export class AnalyticsSettings {
  private cache: { at: number; config: AnalyticsConfig } | null = null;
  private static readonly TTL_MS = 5000;

  constructor(
    private readonly db: Db,
    /** Null when the admin secret key is unusable: login details then cannot be stored or read. */
    private readonly key: Buffer | null,
    private readonly adminSlug: string,
  ) {}

  invalidate(): void {
    this.cache = null;
  }

  private async stored(): Promise<Stored> {
    const result = await this.db.query('SELECT value FROM site_settings WHERE key = $1', [
      ANALYTICS_KEY,
    ]);
    return (result.rows[0]?.value ?? {}) as Stored;
  }

  static hydrate(stored: Stored): AnalyticsConfig {
    const script = parseSecureAddress(stored.scriptUrl ?? '', 'Script address');
    const id = parseWebsiteId(stored.websiteId ?? '');
    const domains = (stored.domains ?? '').split(',').filter(Boolean);
    let origin = '';
    let collectBase = '';
    if (script.ok) {
      const url = new URL(script.value);
      origin = url.origin;
      collectBase = origin + url.pathname.replace(/\/[^/]*$/, '');
    }
    const paths = {
      loader: stored.paths?.loader || DEFAULT_PATHS.loader,
      script: stored.paths?.script || DEFAULT_PATHS.script,
      collect: stored.paths?.collect || DEFAULT_PATHS.collect,
    };
    return {
      enabled: stored.enabled === true && script.ok && id.ok,
      scriptUrl: script.ok ? script.value : '',
      websiteId: id.ok ? id.value : '',
      domains,
      proxy: stored.proxy !== false,
      paths,
      origin,
      collectBase,
      hasLogin: Boolean(stored.apiUser && stored.apiPassEnc),
    };
  }

  /** Makes and saves the neutral paths the first time they are needed. Safe across instances. */
  private async persistPaths(stored: Stored): Promise<Stored> {
    const fresh = generatePaths(this.adminSlug);
    const result = await this.db.query(
      `INSERT INTO site_settings (key, value, updated_at)
       VALUES ($1, jsonb_build_object('paths', $2::jsonb), now())
       ON CONFLICT (key) DO UPDATE SET
         value = CASE
           WHEN site_settings.value->'paths' IS NULL
             OR site_settings.value->'paths'->>'loader' = $3
             OR site_settings.value->'paths'->>'script' = $4
             OR site_settings.value->'paths'->>'collect' = $5
           THEN jsonb_set(site_settings.value, '{paths}', $2::jsonb)
           ELSE site_settings.value END,
         updated_at = now()
       RETURNING value`,
      [
        ANALYTICS_KEY,
        JSON.stringify(fresh),
        DEFAULT_PATHS.loader,
        DEFAULT_PATHS.script,
        DEFAULT_PATHS.collect,
      ],
    );
    return (result.rows[0]?.value ?? stored) as Stored;
  }

  /** The settings for public requests. Never throws: a database problem reads as "off". */
  async config(now = Date.now()): Promise<AnalyticsConfig> {
    if (this.cache && now - this.cache.at < AnalyticsSettings.TTL_MS) return this.cache.config;
    let config: AnalyticsConfig;
    try {
      let stored = await this.stored();
      if (needsNewPaths(stored.paths)) stored = await this.persistPaths(stored);
      config = AnalyticsSettings.hydrate(stored);
    } catch {
      return this.cache?.config ?? AnalyticsSettings.hydrate({});
    }
    this.cache = { at: now, config };
    return config;
  }

  async form(): Promise<AnalyticsForm & { hasPassword: boolean }> {
    const stored = await this.stored();
    return {
      enabled: stored.enabled === true,
      scriptUrl: stored.scriptUrl ?? '',
      websiteId: stored.websiteId ?? '',
      domains: stored.domains ?? '',
      apiUser: stored.apiUser ?? '',
      apiPassword: '',
      hasPassword: Boolean(stored.apiPassEnc),
    };
  }

  /** The read-only Umami login, or null when it is not saved or cannot be decrypted. */
  async login(): Promise<{ user: string; password: string } | null> {
    if (!this.key) return null;
    const stored = await this.stored();
    if (!stored.apiUser || !stored.apiPassEnc) return null;
    const password = decryptText(this.key, stored.apiPassEnc);
    return password === null ? null : { user: stored.apiUser, password };
  }

  /** Validates and saves. A blank password keeps the saved one. */
  async save(input: AnalyticsForm): Promise<SaveOutcome & { changed: string[] }> {
    const errors: Record<string, string> = {};
    const current = await this.stored();
    const wantsAny =
      input.enabled || input.scriptUrl.trim() !== '' || input.websiteId.trim() !== '';

    let scriptUrl = '';
    let websiteId = '';
    if (wantsAny) {
      const script = parseSecureAddress(input.scriptUrl, 'Script address');
      if (script.ok) scriptUrl = script.value;
      else if (input.enabled || input.scriptUrl.trim()) errors.scriptUrl = script.error;
      const id = parseWebsiteId(input.websiteId);
      if (id.ok) websiteId = id.value;
      else if (input.enabled || input.websiteId.trim()) errors.websiteId = id.error;
    }
    if (input.enabled && (!scriptUrl || !websiteId) && !errors.scriptUrl && !errors.websiteId) {
      errors.scriptUrl = 'Add the script address and the website ID before turning this on.';
    }
    const domains = parseDomains(input.domains);
    if (!domains.ok) errors.domains = domains.error;

    const apiUser = input.apiUser.trim().slice(0, 120);
    const newPassword = input.apiPassword;
    if (newPassword && !this.key) {
      errors.apiPassword = 'The admin secret key is not usable, so a login cannot be stored.';
    }
    if (newPassword.length > 300) errors.apiPassword = 'That password is too long.';
    if (Object.keys(errors).length > 0) return { ok: false, errors, changed: [] };

    const next: Stored = {
      enabled: input.enabled,
      scriptUrl,
      websiteId,
      domains: domains.ok ? domains.value : '',
      proxy: true,
      paths: keepOrMakePaths(current.paths, this.adminSlug),
      apiUser,
    };
    if (newPassword && this.key) next.apiPassEnc = encryptText(this.key, newPassword);
    else if (current.apiPassEnc && apiUser) next.apiPassEnc = current.apiPassEnc;

    await this.db.query(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [ANALYTICS_KEY, JSON.stringify(next)],
    );
    this.invalidate();

    const changed: string[] = [];
    if ((current.enabled === true) !== next.enabled) changed.push('switch');
    if ((current.scriptUrl ?? '') !== scriptUrl) changed.push('script address');
    if ((current.websiteId ?? '') !== websiteId) changed.push('website ID');
    if ((current.domains ?? '') !== next.domains) changed.push('domains');
    if ((current.apiUser ?? '') !== apiUser) changed.push('read-only login name');
    if (newPassword) changed.push('read-only login password');
    return { ok: true, errors: {}, changed };
  }
}
