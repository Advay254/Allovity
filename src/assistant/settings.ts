import type pg from 'pg';
import { decryptText, encryptText } from '../security/crypto.js';
import { isPublicHostname } from '../analytics/settings.js';
import { DEFAULT_SCOPE_MESSAGE, DEFAULT_TOPICS } from './scope.js';

export const ASSISTANT_KEY = 'assistant';

/** What is saved for the assistant as a whole. Providers live in their own table. */
interface Stored {
  enabled?: boolean;
  name?: string;
  intro?: string;
  systemPrompt?: string;
  keyFacts?: string;
  richReplies?: boolean;
  maxReplyChars?: number;
  temperature?: number;
  maxMessageChars?: number;
  perHour?: number;
  dailyCap?: number;
  scopeMessage?: string;
  topics?: string;
}

export interface AssistantConfig {
  /** On, and at least one provider is complete. */
  active: boolean;
  enabled: boolean;
  name: string;
  intro: string;
  systemPrompt: string;
  keyFacts: string;
  richReplies: boolean;
  maxReplyChars: number;
  temperature: number;
  maxMessageChars: number;
  perHour: number;
  dailyCap: number;
  scopeMessage: string;
  /** Up to four suggested questions for the welcome screen. */
  topics: string[];
}

export interface AssistantForm {
  enabled: boolean;
  name: string;
  intro: string;
  systemPrompt: string;
  keyFacts: string;
  richReplies: boolean;
  maxReplyChars: string;
  temperature: string;
  maxMessageChars: string;
  perHour: string;
  dailyCap: string;
  scopeMessage: string;
  topics: string;
}

export const LIMITS = {
  name: 40,
  intro: 300,
  systemPrompt: 8000,
  keyFacts: 1500,
  maxReplyChars: { min: 200, max: 4000, def: 450 },
  temperature: { min: 0, max: 2, def: 0.2 },
  maxMessageChars: { min: 100, max: 2000, def: 300 },
  perHour: { min: 5, max: 300, def: 15 },
  dailyCap: { min: 10, max: 100_000, def: 300 },
  scopeMessage: 500,
  topic: 60,
  providerName: 40,
  model: 200,
} as const;

export const DEFAULT_INTRO = 'Hello. Ask us about our services, products or how to get started.';

/**
 * Any model id a provider uses: printable characters, no spaces, no control characters, up to
 * 200 long, any first character. So `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, `models/x`,
 * `org/name:tag` and `name@version` are all fine. The id is only ever sent as a JSON string.
 */
// eslint-disable-next-line no-control-regex
const MODEL_RE = /^[^\s\u0000-\u001F\u007F-\u009F]{1,200}$/u;

export function isValidModel(model: string): boolean {
  return MODEL_RE.test(model);
}

/** The owner's address up to and including any version path, without a trailing slash. */
export function parseBaseUrl(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: false, error: 'Provider address is required.' };
  if (text.length > 300) return { ok: false, error: 'Provider address is too long.' };
  if (!/^https:\/\//i.test(text))
    return { ok: false, error: 'Provider address must start with https://' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'Provider address is not a valid web address.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Provider address must not contain a username or password.' };
  }
  if (url.search || url.hash) {
    return { ok: false, error: 'Provider address must not include a query string or a # part.' };
  }
  if (!isPublicHostname(url.hostname)) {
    return {
      ok: false,
      error:
        'Provider address must use a normal public host name, not an IP address, localhost or an internal name.',
    };
  }
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(url.pathname)) {
    return { ok: false, error: 'Provider address contains characters that are not allowed.' };
  }
  const path = url.pathname.replace(/\/+$/, '');
  return { ok: true, value: `${url.origin}${path}` };
}

function numberIn(
  raw: string,
  range: { min: number; max: number; def: number },
  label: string,
  whole: boolean,
): { ok: true; value: number } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: true, value: range.def };
  const n = Number(text);
  if (!Number.isFinite(n) || (whole && !Number.isInteger(n))) {
    return { ok: false, error: `${label} must be ${whole ? 'a whole number' : 'a number'}.` };
  }
  if (n < range.min || n > range.max) {
    return { ok: false, error: `${label} must be from ${range.min} to ${range.max}.` };
  }
  return { ok: true, value: n };
}

/** One suggestion per line, at most four, trimmed. */
export function parseTopics(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split('\n')
    .map((l) => l.trim().slice(0, LIMITS.topic))
    .filter(Boolean)
    .slice(0, 4);
}

type Db = Pick<pg.Pool, 'query'>;

export class AssistantSettings {
  private cache: { at: number; config: AssistantConfig } | null = null;

  constructor(
    private readonly db: Db,
    readonly providers: ProviderStore,
  ) {}

  invalidate(): void {
    this.cache = null;
    this.providers.invalidate();
  }

  private async stored(): Promise<Stored> {
    const result = await this.db.query('SELECT value FROM site_settings WHERE key = $1', [
      ASSISTANT_KEY,
    ]);
    return (result.rows[0]?.value ?? {}) as Stored;
  }

  static hydrate(s: Stored, anyReady: boolean): AssistantConfig {
    const enabled = s.enabled === true;
    return {
      enabled,
      active: enabled && anyReady,
      name: (s.name ?? '').trim().slice(0, LIMITS.name) || 'Assistant',
      intro: (s.intro ?? '').trim().slice(0, LIMITS.intro) || DEFAULT_INTRO,
      systemPrompt: (s.systemPrompt ?? '').slice(0, LIMITS.systemPrompt),
      keyFacts: (s.keyFacts ?? '').slice(0, LIMITS.keyFacts),
      richReplies: s.richReplies !== false,
      maxReplyChars: s.maxReplyChars ?? LIMITS.maxReplyChars.def,
      temperature: s.temperature ?? LIMITS.temperature.def,
      maxMessageChars: s.maxMessageChars ?? LIMITS.maxMessageChars.def,
      perHour: s.perHour ?? LIMITS.perHour.def,
      dailyCap: s.dailyCap ?? LIMITS.dailyCap.def,
      scopeMessage: (s.scopeMessage ?? '').trim().slice(0, LIMITS.scopeMessage) || DEFAULT_SCOPE_MESSAGE,
      topics: parseTopics(s.topics).length ? parseTopics(s.topics) : [...DEFAULT_TOPICS],
    };
  }

  /** Cached for a few seconds. A database problem reads as "off". */
  async config(now = Date.now()): Promise<AssistantConfig> {
    if (this.cache && now - this.cache.at < 5000) return this.cache.config;
    try {
      const [stored, ready] = await Promise.all([this.stored(), this.providers.anyReady()]);
      const config = AssistantSettings.hydrate(stored, ready);
      this.cache = { at: now, config };
      return config;
    } catch {
      return this.cache?.config ?? AssistantSettings.hydrate({}, false);
    }
  }

  /** What the settings form shows. */
  async form(): Promise<AssistantForm> {
    const s = await this.stored();
    return {
      enabled: s.enabled === true,
      name: s.name ?? '',
      intro: s.intro ?? '',
      systemPrompt: s.systemPrompt ?? '',
      keyFacts: s.keyFacts ?? '',
      richReplies: s.richReplies !== false,
      maxReplyChars: s.maxReplyChars === undefined ? '' : String(s.maxReplyChars),
      temperature: s.temperature === undefined ? '' : String(s.temperature),
      maxMessageChars: s.maxMessageChars === undefined ? '' : String(s.maxMessageChars),
      perHour: s.perHour === undefined ? '' : String(s.perHour),
      dailyCap: s.dailyCap === undefined ? '' : String(s.dailyCap),
      scopeMessage: s.scopeMessage ?? '',
      topics: s.topics ?? '',
    };
  }

  async save(
    input: AssistantForm,
  ): Promise<{ ok: boolean; errors: Record<string, string>; changed: string[] }> {
    const errors: Record<string, string> = {};
    const current = await this.stored();
    const name = input.name.trim();
    if (name.length > LIMITS.name) errors.name = `Keep the name under ${LIMITS.name} characters.`;
    if (input.intro.length > LIMITS.intro)
      errors.intro = `Keep the first message under ${LIMITS.intro} characters.`;
    if (input.systemPrompt.length > LIMITS.systemPrompt) {
      errors.systemPrompt = `Keep the instructions under ${LIMITS.systemPrompt} characters.`;
    }
    if (input.keyFacts.length > LIMITS.keyFacts) {
      errors.keyFacts = `Keep the key facts under ${LIMITS.keyFacts} characters.`;
    }
    const maxReplyChars = numberIn(
      input.maxReplyChars,
      LIMITS.maxReplyChars,
      'Longest reply',
      true,
    );
    const temperature = numberIn(input.temperature, LIMITS.temperature, 'Creativity', false);
    const maxMessageChars = numberIn(
      input.maxMessageChars,
      LIMITS.maxMessageChars,
      'Longest visitor message',
      true,
    );
    const perHour = numberIn(input.perHour, LIMITS.perHour, 'Messages per visitor per hour', true);
    const dailyCap = numberIn(input.dailyCap, LIMITS.dailyCap, 'Messages per day', true);
    if (input.scopeMessage.length > LIMITS.scopeMessage)
      errors.scopeMessage = `Keep the message under ${LIMITS.scopeMessage} characters.`;
    const topicLines = parseTopics(input.topics);
    if (input.topics.split('\n').some((l) => l.trim().length > LIMITS.topic))
      errors.topics = `Keep each suggestion under ${LIMITS.topic} characters.`;
    if (!maxReplyChars.ok) errors.maxReplyChars = maxReplyChars.error;
    if (!temperature.ok) errors.temperature = temperature.error;
    if (!maxMessageChars.ok) errors.maxMessageChars = maxMessageChars.error;
    if (!perHour.ok) errors.perHour = perHour.error;
    if (!dailyCap.ok) errors.dailyCap = dailyCap.error;
    if (input.enabled && !(await this.providers.anyReady())) {
      errors.enabled = 'Add and turn on a provider before showing the assistant.';
    }
    if (Object.keys(errors).length > 0) return { ok: false, errors, changed: [] };

    const next: Stored = {
      enabled: input.enabled,
      name,
      intro: input.intro.trim(),
      systemPrompt: input.systemPrompt,
      keyFacts: input.keyFacts,
      richReplies: input.richReplies,
      maxReplyChars: (maxReplyChars as { value: number }).value,
      temperature: (temperature as { value: number }).value,
      maxMessageChars: (maxMessageChars as { value: number }).value,
      perHour: (perHour as { value: number }).value,
      dailyCap: (dailyCap as { value: number }).value,
      scopeMessage: input.scopeMessage.trim(),
      topics: topicLines.join('\n'),
    };
    // Merge so the migration marker and any other stored value survive.
    await this.db.query(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = site_settings.value || EXCLUDED.value, updated_at = now()`,
      [ASSISTANT_KEY, JSON.stringify(next)],
    );
    this.invalidate();
    const changed: string[] = [];
    if ((current.enabled === true) !== next.enabled) changed.push('switch');
    if ((current.name ?? '') !== name) changed.push('name');
    if ((current.intro ?? '') !== next.intro) changed.push('first message');
    if ((current.systemPrompt ?? '') !== input.systemPrompt) changed.push('instructions');
    if ((current.keyFacts ?? '') !== input.keyFacts) changed.push('key facts');
    if ((current.richReplies !== false) !== next.richReplies) changed.push('rich replies');
    if ((current.maxReplyChars ?? LIMITS.maxReplyChars.def) !== next.maxReplyChars)
      changed.push('reply length');
    return { ok: true, errors: {}, changed };
  }
}

/* Providers --------------------------------------------------------------------------------- */

export type HealthKind =
  | 'auth'
  | 'rate'
  | 'unsupported_tools'
  | 'bad_request'
  | 'unavailable'
  | 'timeout'
  | 'empty'
  | 'model'
  | '';

export interface ProviderRow {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  enabled: boolean;
  fallback: boolean;
  position: number;
  hasKey: boolean;
  lastOkAt: Date | null;
  lastErrorAt: Date | null;
  lastError: HealthKind;
  failStreak: number;
}

/** What the model call needs. The key is decrypted only here, on the server. */
export interface ProviderTarget {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  fallback: boolean;
}

export interface ProviderInput {
  name: string;
  baseUrl: string;
  /** Empty keeps the saved key. Only sent when the owner chooses to replace it. */
  apiKey: string;
  model: string;
  enabled: boolean;
  fallback: boolean;
}

export type ProviderResult =
  { ok: true; id: string; changed: string[] } | { ok: false; errors: Record<string, string> };

const MAX_PROVIDERS = 12;

function mapRow(row: Record<string, unknown>): ProviderRow {
  return {
    id: row.id as string,
    name: row.name as string,
    baseUrl: row.base_url as string,
    model: row.model as string,
    enabled: row.enabled === true,
    fallback: row.fallback === true,
    position: Number(row.position),
    hasKey: Boolean(row.api_key_enc),
    lastOkAt: (row.last_ok_at as Date | null) ?? null,
    lastErrorAt: (row.last_error_at as Date | null) ?? null,
    lastError: ((row.last_error as string) || '') as HealthKind,
    failStreak: Number(row.fail_streak),
  };
}

const COLUMNS =
  'id, name, base_url, api_key_enc, model, enabled, fallback, position, last_ok_at, last_error_at, last_error, fail_streak';

/** A provider is complete when it has an address, a key and a model. */
export const isComplete = (row: Pick<ProviderRow, 'baseUrl' | 'hasKey' | 'model'>): boolean =>
  Boolean(row.baseUrl) && row.hasKey && isValidModel(row.model);

export class ProviderStore {
  private readyCache: { at: number; value: boolean } | null = null;

  constructor(
    private readonly db: Db,
    private readonly key: Buffer | null,
  ) {}

  invalidate(): void {
    this.readyCache = null;
  }

  async list(): Promise<ProviderRow[]> {
    const result = await this.db.query(
      `SELECT ${COLUMNS} FROM assistant_providers ORDER BY position, created_at, id`,
    );
    return result.rows.map(mapRow);
  }

  async get(id: string): Promise<ProviderRow | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const result = await this.db.query(`SELECT ${COLUMNS} FROM assistant_providers WHERE id = $1`, [
      id,
    ]);
    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  async anyReady(): Promise<boolean> {
    const now = Date.now();
    if (this.readyCache && now - this.readyCache.at < 5000) return this.readyCache.value;
    const rows = await this.list();
    const value = rows.some((r) => r.enabled && isComplete(r));
    this.readyCache = { at: now, value };
    return value;
  }

  /** The saved key for one provider, decrypted. Server side only. */
  async apiKey(id: string): Promise<string | null> {
    if (!this.key || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    const result = await this.db.query(
      'SELECT api_key_enc FROM assistant_providers WHERE id = $1',
      [id],
    );
    const enc = result.rows[0]?.api_key_enc as string | undefined;
    return enc ? decryptText(this.key, enc) : null;
  }

  /**
   * The providers to try, in order: regular ones first (top to bottom), then the ones marked as
   * fallback. Only enabled, complete providers with a readable key are included.
   */
  async chain(): Promise<ProviderTarget[]> {
    const rows = (await this.list()).filter((r) => r.enabled && isComplete(r));
    const ordered = [...rows.filter((r) => !r.fallback), ...rows.filter((r) => r.fallback)];
    const out: ProviderTarget[] = [];
    for (const row of ordered) {
      const apiKey = await this.apiKey(row.id);
      if (!apiKey) continue;
      out.push({
        id: row.id,
        name: row.name,
        baseUrl: row.baseUrl,
        model: row.model,
        apiKey,
        fallback: row.fallback,
      });
    }
    return out;
  }

  private validate(
    input: ProviderInput,
    others: ProviderRow[],
    existing: ProviderRow | null,
  ): { errors: Record<string, string>; baseUrl: string } {
    const errors: Record<string, string> = {};
    const name = input.name.trim();
    if (!name) errors.name = 'Give this provider a name, for example Main or Backup 1.';
    else if (name.length > LIMITS.providerName)
      errors.name = `Keep the name under ${LIMITS.providerName} characters.`;
    else if (others.some((o) => o.name.toLowerCase() === name.toLowerCase())) {
      errors.name = 'Another provider already has this name. Names must be different.';
    }
    const base = parseBaseUrl(input.baseUrl);
    if (!base.ok) errors.baseUrl = base.error;
    const model = input.model.trim();
    if (!model) errors.model = 'Choose a model, or type its name.';
    else if (!isValidModel(model)) {
      errors.model =
        'A model name cannot contain spaces or control characters, and must be 200 characters or fewer.';
    }
    if (input.apiKey && !this.key)
      errors.apiKey =
        'A key cannot be saved right now. Ask whoever set up the site to check the secret key.';
    if (input.apiKey.length > 500) errors.apiKey = 'That key is too long.';
    if (!existing && !input.apiKey) errors.apiKey = 'Add the API key.';
    if (existing && base.ok && base.value !== existing.baseUrl && !input.apiKey) {
      errors.apiKey = 'You changed the address, so enter the key for the new address.';
    }
    return { errors, baseUrl: base.ok ? base.value : '' };
  }

  async create(input: ProviderInput): Promise<ProviderResult> {
    const rows = await this.list();
    if (rows.length >= MAX_PROVIDERS) {
      return { ok: false, errors: { name: `You can have up to ${MAX_PROVIDERS} providers.` } };
    }
    const { errors, baseUrl } = this.validate(input, rows, null);
    if (Object.keys(errors).length > 0) return { ok: false, errors };
    const enc = this.key ? encryptText(this.key, input.apiKey) : '';
    const position = rows.length ? Math.max(...rows.map((r) => r.position)) + 1 : 0;
    const result = await this.db.query(
      `INSERT INTO assistant_providers (name, base_url, api_key_enc, model, enabled, fallback, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        input.name.trim(),
        baseUrl,
        enc,
        input.model.trim(),
        input.enabled,
        input.fallback,
        position,
      ],
    );
    this.invalidate();
    return { ok: true, id: result.rows[0].id as string, changed: ['added'] };
  }

  async update(id: string, input: ProviderInput): Promise<ProviderResult> {
    const rows = await this.list();
    const existing = rows.find((r) => r.id === id) ?? null;
    if (!existing) return { ok: false, errors: { name: 'That provider no longer exists.' } };
    const { errors, baseUrl } = this.validate(
      input,
      rows.filter((r) => r.id !== id),
      existing,
    );
    if (Object.keys(errors).length > 0) return { ok: false, errors };
    const enc = input.apiKey && this.key ? encryptText(this.key, input.apiKey) : null;
    await this.db.query(
      `UPDATE assistant_providers SET name = $2, base_url = $3, model = $4, enabled = $5, fallback = $6,
         api_key_enc = COALESCE($7, api_key_enc), updated_at = now(),
         fail_streak = CASE WHEN $3 <> base_url OR $4 <> model OR $7::text IS NOT NULL THEN 0 ELSE fail_streak END
       WHERE id = $1`,
      [id, input.name.trim(), baseUrl, input.model.trim(), input.enabled, input.fallback, enc],
    );
    this.invalidate();
    const changed: string[] = [];
    if (existing.name !== input.name.trim()) changed.push('name');
    if (existing.baseUrl !== baseUrl) changed.push('address');
    if (existing.model !== input.model.trim()) changed.push('model');
    if (enc) changed.push('key');
    if (existing.enabled !== input.enabled) changed.push('switch');
    if (existing.fallback !== input.fallback) changed.push('fallback');
    return { ok: true, id, changed };
  }

  /** Copies address, key and model on the server. The key is never read out. */
  async duplicate(id: string): Promise<{ ok: true; id: string; name: string } | { ok: false }> {
    const rows = await this.list();
    const source = rows.find((r) => r.id === id);
    if (!source || rows.length >= MAX_PROVIDERS) return { ok: false };
    let n = 2;
    let name = `${source.name} copy`.slice(0, LIMITS.providerName);
    while (rows.some((r) => r.name.toLowerCase() === name.toLowerCase())) {
      name = `${source.name.slice(0, LIMITS.providerName - 8)} copy ${n}`;
      n += 1;
    }
    const result = await this.db.query(
      `INSERT INTO assistant_providers (name, base_url, api_key_enc, model, enabled, fallback, position)
       SELECT $2, base_url, api_key_enc, model, false, fallback,
              (SELECT COALESCE(MAX(position), 0) + 1 FROM assistant_providers)
       FROM assistant_providers WHERE id = $1 RETURNING id`,
      [id, name],
    );
    this.invalidate();
    return result.rows[0] ? { ok: true, id: result.rows[0].id as string, name } : { ok: false };
  }

  async setEnabled(id: string, enabled: boolean): Promise<boolean> {
    const result = await this.db.query(
      'UPDATE assistant_providers SET enabled = $2, updated_at = now() WHERE id = $1',
      [id, enabled],
    );
    this.invalidate();
    return (result.rowCount ?? 0) === 1;
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.db.query('DELETE FROM assistant_providers WHERE id = $1', [id]);
    this.invalidate();
    return (result.rowCount ?? 0) === 1;
  }

  /** Saves a new order. Ids not in the list keep their place after the listed ones. */
  async reorder(ids: string[]): Promise<void> {
    const rows = await this.list();
    const known = new Set(rows.map((r) => r.id));
    const wanted = ids.filter((id, i) => known.has(id) && ids.indexOf(id) === i);
    const rest = rows.map((r) => r.id).filter((id) => !wanted.includes(id));
    const all = [...wanted, ...rest];
    for (let i = 0; i < all.length; i += 1) {
      await this.db.query('UPDATE assistant_providers SET position = $2 WHERE id = $1', [
        all[i],
        i,
      ]);
    }
    this.invalidate();
  }

  async move(id: string, direction: 'up' | 'down'): Promise<void> {
    const ids = (await this.list()).map((r) => r.id);
    const at = ids.indexOf(id);
    if (at === -1) return;
    const to = direction === 'up' ? at - 1 : at + 1;
    if (to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to] as string, ids[at] as string];
    await this.reorder(ids);
  }

  /** Health for the admin cards. Written after every real or test call; failures here are ignored. */
  recordOk(id: string): void {
    this.db
      .query(
        `UPDATE assistant_providers SET last_ok_at = now(), fail_streak = 0, last_error = '' WHERE id = $1`,
        [id],
      )
      .catch(() => undefined);
  }

  recordFailure(id: string, kind: HealthKind): void {
    this.db
      .query(
        `UPDATE assistant_providers SET last_error_at = now(), last_error = $2, fail_streak = fail_streak + 1
         WHERE id = $1`,
        [id, kind],
      )
      .catch(() => undefined);
  }
}

/** Plain words for the last error on a provider card. */
export function healthText(kind: HealthKind): string {
  switch (kind) {
    case 'auth':
      return 'The provider refused the key.';
    case 'rate':
      return 'The provider was limiting requests.';
    case 'model':
      return 'The provider does not know this model.';
    case 'timeout':
      return 'The provider took too long to answer.';
    case 'empty':
      return 'The provider sent an empty answer.';
    case 'bad_request':
      return 'The provider did not accept the request.';
    case 'unsupported_tools':
      return 'This model cannot look things up, so it answers from a short extract.';
    case 'unavailable':
      return 'The provider could not be reached.';
    default:
      return '';
  }
}
