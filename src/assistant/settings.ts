import type pg from 'pg';
import { decryptText, encryptText } from '../security/crypto.js';
import { isPublicHostname } from '../analytics/settings.js';

export const ASSISTANT_KEY = 'assistant';

interface Stored {
  enabled?: boolean;
  name?: string;
  systemPrompt?: string;
  baseUrl?: string;
  apiKeyEnc?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  maxMessageChars?: number;
  perHour?: number;
  dailyCap?: number;
}

export interface AssistantConfig {
  /** On, and complete enough to answer. */
  active: boolean;
  enabled: boolean;
  name: string;
  systemPrompt: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  maxTokens: number;
  temperature: number;
  maxMessageChars: number;
  perHour: number;
  dailyCap: number;
}

export interface AssistantForm {
  enabled: boolean;
  name: string;
  systemPrompt: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: string;
  temperature: string;
  maxMessageChars: string;
  perHour: string;
  dailyCap: string;
}

export const LIMITS = {
  name: 40,
  systemPrompt: 8000,
  model: 120,
  maxTokens: { min: 50, max: 4000, def: 600 },
  temperature: { min: 0, max: 2, def: 0.3 },
  maxMessageChars: { min: 100, max: 2000, def: 600 },
  perHour: { min: 1, max: 200, def: 20 },
  dailyCap: { min: 10, max: 100_000, def: 500 },
} as const;

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/;

/** The owner's address up to and including any version path, without a trailing slash. */
export function parseBaseUrl(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: false, error: 'Provider address is required.' };
  if (text.length > 300) return { ok: false, error: 'Provider address is too long.' };
  if (!/^https:\/\//i.test(text)) return { ok: false, error: 'Provider address must start with https://' };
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
      error: 'Provider address must use a normal public host name, not an IP address, localhost or an internal name.',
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

type Db = Pick<pg.Pool, 'query'>;

export class AssistantSettings {
  private cache: { at: number; config: AssistantConfig } | null = null;

  constructor(
    private readonly db: Db,
    private readonly key: Buffer | null,
  ) {}

  invalidate(): void {
    this.cache = null;
  }

  private async stored(): Promise<Stored> {
    const result = await this.db.query('SELECT value FROM site_settings WHERE key = $1', [
      ASSISTANT_KEY,
    ]);
    return (result.rows[0]?.value ?? {}) as Stored;
  }

  static hydrate(s: Stored): AssistantConfig {
    const base = parseBaseUrl(s.baseUrl ?? '');
    const hasKey = Boolean(s.apiKeyEnc);
    const model = (s.model ?? '').trim();
    const enabled = s.enabled === true;
    return {
      enabled,
      active: enabled && base.ok && hasKey && MODEL_RE.test(model),
      name: (s.name ?? '').trim().slice(0, LIMITS.name) || 'Assistant',
      systemPrompt: (s.systemPrompt ?? '').slice(0, LIMITS.systemPrompt),
      baseUrl: base.ok ? base.value : '',
      model,
      hasKey,
      maxTokens: s.maxTokens ?? LIMITS.maxTokens.def,
      temperature: s.temperature ?? LIMITS.temperature.def,
      maxMessageChars: s.maxMessageChars ?? LIMITS.maxMessageChars.def,
      perHour: s.perHour ?? LIMITS.perHour.def,
      dailyCap: s.dailyCap ?? LIMITS.dailyCap.def,
    };
  }

  /** Cached for a few seconds. A database problem reads as "off". */
  async config(now = Date.now()): Promise<AssistantConfig> {
    if (this.cache && now - this.cache.at < 5000) return this.cache.config;
    try {
      const config = AssistantSettings.hydrate(await this.stored());
      this.cache = { at: now, config };
      return config;
    } catch {
      return this.cache?.config ?? AssistantSettings.hydrate({});
    }
  }

  /** What the settings form shows. The key is never included, only whether one is saved. */
  async form(): Promise<AssistantForm & { hasKey: boolean }> {
    const s = await this.stored();
    return {
      enabled: s.enabled === true,
      name: s.name ?? '',
      systemPrompt: s.systemPrompt ?? '',
      baseUrl: s.baseUrl ?? '',
      apiKey: '',
      model: s.model ?? '',
      maxTokens: s.maxTokens === undefined ? '' : String(s.maxTokens),
      temperature: s.temperature === undefined ? '' : String(s.temperature),
      maxMessageChars: s.maxMessageChars === undefined ? '' : String(s.maxMessageChars),
      perHour: s.perHour === undefined ? '' : String(s.perHour),
      dailyCap: s.dailyCap === undefined ? '' : String(s.dailyCap),
      hasKey: Boolean(s.apiKeyEnc),
    };
  }

  /** The saved key, decrypted. Server side only. */
  async apiKey(): Promise<string | null> {
    if (!this.key) return null;
    const s = await this.stored();
    return s.apiKeyEnc ? decryptText(this.key, s.apiKeyEnc) : null;
  }

  async save(
    input: AssistantForm,
  ): Promise<{ ok: boolean; errors: Record<string, string>; changed: string[] }> {
    const errors: Record<string, string> = {};
    const current = await this.stored();
    const base = input.baseUrl.trim() ? parseBaseUrl(input.baseUrl) : null;
    if (base && !base.ok) errors.baseUrl = base.error;
    const name = input.name.trim();
    if (name.length > LIMITS.name) errors.name = `Keep the name under ${LIMITS.name} characters.`;
    if (input.systemPrompt.length > LIMITS.systemPrompt) {
      errors.systemPrompt = `Keep the instructions under ${LIMITS.systemPrompt} characters.`;
    }
    const model = input.model.trim();
    if (model && !MODEL_RE.test(model)) {
      errors.model = 'The model name has characters that are not allowed.';
    }
    const maxTokens = numberIn(input.maxTokens, LIMITS.maxTokens, 'Reply length', true);
    const temperature = numberIn(input.temperature, LIMITS.temperature, 'Temperature', false);
    const maxMessageChars = numberIn(input.maxMessageChars, LIMITS.maxMessageChars, 'Message length', true);
    const perHour = numberIn(input.perHour, LIMITS.perHour, 'Messages per visitor per hour', true);
    const dailyCap = numberIn(input.dailyCap, LIMITS.dailyCap, 'Daily limit', true);
    if (!maxTokens.ok) errors.maxTokens = maxTokens.error;
    if (!temperature.ok) errors.temperature = temperature.error;
    if (!maxMessageChars.ok) errors.maxMessageChars = maxMessageChars.error;
    if (!perHour.ok) errors.perHour = perHour.error;
    if (!dailyCap.ok) errors.dailyCap = dailyCap.error;
    if (input.apiKey && !this.key) errors.apiKey = 'The admin secret key is not usable, so a key cannot be saved.';
    if (input.apiKey.length > 500) errors.apiKey = 'That key is too long.';
    const willHaveKey = Boolean(input.apiKey) || Boolean(current.apiKeyEnc);
    if (input.enabled) {
      if (!base) errors.baseUrl = 'Add the provider address before turning the assistant on.';
      if (!willHaveKey) errors.apiKey = 'Add the API key before turning the assistant on.';
      if (!model) errors.model = 'Choose or type a model before turning the assistant on.';
    }
    if (Object.keys(errors).length > 0) return { ok: false, errors, changed: [] };

    const next: Stored = {
      enabled: input.enabled,
      name,
      systemPrompt: input.systemPrompt,
      baseUrl: base && base.ok ? base.value : '',
      model,
      maxTokens: (maxTokens as { value: number }).value,
      temperature: (temperature as { value: number }).value,
      maxMessageChars: (maxMessageChars as { value: number }).value,
      perHour: (perHour as { value: number }).value,
      dailyCap: (dailyCap as { value: number }).value,
    };
    if (input.apiKey && this.key) next.apiKeyEnc = encryptText(this.key, input.apiKey);
    else if (current.apiKeyEnc) next.apiKeyEnc = current.apiKeyEnc;

    await this.db.query(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [ASSISTANT_KEY, JSON.stringify(next)],
    );
    this.invalidate();
    const changed: string[] = [];
    if ((current.enabled === true) !== next.enabled) changed.push('switch');
    if ((current.name ?? '') !== name) changed.push('name');
    if ((current.systemPrompt ?? '') !== input.systemPrompt) changed.push('instructions');
    if ((current.baseUrl ?? '') !== next.baseUrl) changed.push('provider address');
    if ((current.model ?? '') !== model) changed.push('model');
    if (input.apiKey) changed.push('key');
    return { ok: true, errors: {}, changed };
  }
}
