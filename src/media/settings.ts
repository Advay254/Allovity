import type pg from 'pg';
import type { AppConfig } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import { decryptText, encryptText } from '../security/crypto.js';
import { parseEndpoint } from './net-guard.js';
import {
  DEFAULT_SETTINGS,
  isConfigured,
  type MediaSettings,
  type MediaSettingsView,
} from './types.js';

export const SETTINGS_KEY = 'media_storage';

/** What is stored in the database. The secret exists only in encrypted form. */
interface StoredSettings {
  enabled?: boolean;
  endpoint?: string;
  accessKeyId?: string;
  secretEnc?: string;
  bucket?: string;
  region?: string;
  publicUrl?: string;
  pathStyle?: boolean;
  maxFileMb?: number;
  totalMb?: number;
}

type Db = Pick<pg.Pool, 'query'>;

async function readStored(db: Db): Promise<StoredSettings> {
  const result = await db.query('SELECT value FROM site_settings WHERE key = $1', [SETTINGS_KEY]);
  return (result.rows[0]?.value ?? {}) as StoredSettings;
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export function hydrate(stored: StoredSettings, key: Buffer): MediaSettings {
  const secret = stored.secretEnc ? decryptText(key, stored.secretEnc) : null;
  return {
    enabled: stored.enabled === true,
    endpoint: stored.endpoint ?? '',
    accessKeyId: stored.accessKeyId ?? '',
    secretKey: secret,
    hasSecret: secret !== null,
    bucket: stored.bucket ?? '',
    region: stored.region ?? DEFAULT_SETTINGS.region,
    publicUrl: stored.publicUrl ?? '',
    pathStyle: stored.pathStyle === true,
    maxFileMb: num(stored.maxFileMb, DEFAULT_SETTINGS.maxFileMb, 1, 100),
    totalMb: num(stored.totalMb, DEFAULT_SETTINGS.totalMb, 10, 100_000),
  };
}

/** The view that templates may receive: never contains the secret. */
export function viewOf(settings: MediaSettings): MediaSettingsView {
  return {
    enabled: settings.enabled,
    endpoint: settings.endpoint,
    accessKeyId: settings.accessKeyId,
    hasSecret: settings.hasSecret,
    bucket: settings.bucket,
    region: settings.region,
    publicUrl: settings.publicUrl,
    pathStyle: settings.pathStyle,
    maxFileMb: settings.maxFileMb,
    totalMb: settings.totalMb,
  };
}

export function originOf(publicUrl: string): string | null {
  try {
    const url = new URL(publicUrl);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * A small copy of the settings kept in memory. It is refreshed at once after a save and
 * on a short timer, so other instances catch up. The security headers read the public
 * origin from here on every request, so it must be synchronous.
 */
export class MediaSettingsCache {
  private current: MediaSettings = { ...DEFAULT_SETTINGS };
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly pool: pg.Pool,
    private readonly key: Buffer,
    private readonly logger: Logger,
    private readonly refreshMs = 10_000,
  ) {}

  get(): MediaSettings {
    return this.current;
  }

  /** The origin to allow for images, or null. Only ever the configured public address. */
  publicOrigin(): string | null {
    const settings = this.current;
    return settings.publicUrl ? originOf(settings.publicUrl) : null;
  }

  async refresh(): Promise<void> {
    try {
      this.current = hydrate(await readStored(this.pool), this.key);
    } catch (error) {
      this.logger.warn('Media settings refresh failed', { err: error });
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.refresh(), this.refreshMs);
    this.timer.unref();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}

export async function readSettings(db: Db, key: Buffer): Promise<MediaSettings> {
  return hydrate(await readStored(db), key);
}

export async function saveStored(
  db: Db,
  next: MediaSettings,
  key: Buffer,
  secretOverride: string | null | undefined,
): Promise<void> {
  const current = await readStored(db);
  let secretEnc = current.secretEnc;
  if (secretOverride === null) secretEnc = undefined;
  else if (typeof secretOverride === 'string') secretEnc = encryptText(key, secretOverride);
  const value: StoredSettings = {
    enabled: next.enabled,
    endpoint: next.endpoint,
    accessKeyId: next.accessKeyId,
    ...(secretEnc ? { secretEnc } : {}),
    bucket: next.bucket,
    region: next.region,
    publicUrl: next.publicUrl,
    pathStyle: next.pathStyle,
    maxFileMb: next.maxFileMb,
    totalMb: next.totalMb,
  };
  await db.query(
    `INSERT INTO site_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [SETTINGS_KEY, JSON.stringify(value)],
  );
}

export interface SettingsForm {
  enabled: boolean;
  endpoint: string;
  accessKeyId: string;
  secretKey: string;
  bucket: string;
  region: string;
  publicUrl: string;
  pathStyle: boolean;
  maxFileMb: string;
  totalMb: string;
}

export interface SettingsCheck {
  settings: MediaSettings;
  /** A new secret to encrypt, or undefined to keep the saved one. */
  newSecret: string | undefined;
  errors: Record<string, string>;
}

/** Validates the owner's form. Locked fields keep their saved values when files exist. */
export function checkSettingsForm(
  form: SettingsForm,
  current: MediaSettings,
  options: { allowPrivate: boolean; hardMaxMb: number; locked: boolean },
): SettingsCheck {
  const errors: Record<string, string> = {};
  const next: MediaSettings = { ...current };

  next.enabled = form.enabled;
  next.pathStyle = form.pathStyle;

  if (options.locked) {
    next.endpoint = current.endpoint;
    next.bucket = current.bucket;
    next.region = current.region;
  } else {
    const endpoint = form.endpoint.trim();
    if (endpoint === '') {
      next.endpoint = '';
    } else {
      const parsed = parseEndpoint(endpoint, options.allowPrivate);
      if (typeof parsed === 'string') errors.endpoint = parsed;
      next.endpoint = endpoint;
    }
    const bucket = form.bucket.trim();
    if (bucket !== '' && !/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/.test(bucket)) {
      errors.bucket = 'Use 3 to 63 letters, digits, dots, hyphens or underscores.';
    }
    next.bucket = bucket;
    const region = form.region.trim() || 'auto';
    if (!/^[A-Za-z0-9-]{1,40}$/.test(region))
      errors.region = 'Use letters, digits and hyphens, for example auto or us-east-1.';
    next.region = region;
  }

  const accessKey = form.accessKeyId.trim();
  if (accessKey !== '' && !/^[A-Za-z0-9/+=_.@:-]{3,128}$/.test(accessKey)) {
    errors.accessKeyId = 'That access key ID is not valid.';
  }
  next.accessKeyId = accessKey;

  let newSecret: string | undefined;
  if (form.secretKey !== '') {
    if (!/^[\x21-\x7E]{8,256}$/.test(form.secretKey)) {
      errors.secretKey = 'The secret access key must be 8 to 256 characters with no spaces.';
    } else {
      newSecret = form.secretKey;
    }
  }

  const publicUrl = form.publicUrl.trim();
  if (publicUrl === '') {
    next.publicUrl = '';
  } else {
    try {
      const url = new URL(publicUrl);
      const okScheme =
        url.protocol === 'https:' || (options.allowPrivate && url.protocol === 'http:');
      if (!okScheme || url.username || url.password || url.search || url.hash) {
        errors.publicUrl = 'Use a plain https address, with no credentials or query.';
      }
      next.publicUrl = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    } catch {
      errors.publicUrl = 'Enter a full address such as https://media.example.com.';
    }
  }

  const maxFile = Number(form.maxFileMb);
  if (!Number.isInteger(maxFile) || maxFile < 1 || maxFile > options.hardMaxMb) {
    errors.maxFileMb = `Enter a whole number from 1 to ${options.hardMaxMb}.`;
  } else next.maxFileMb = maxFile;
  const total = Number(form.totalMb);
  if (!Number.isInteger(total) || total < 10 || total > 100_000) {
    errors.totalMb = 'Enter a whole number from 10 to 100000.';
  } else next.totalMb = total;

  const willHaveSecret = newSecret !== undefined || current.secretKey !== null;
  next.hasSecret = willHaveSecret;
  next.secretKey = newSecret ?? current.secretKey;
  if (next.enabled && !errors.endpoint && !errors.bucket) {
    const complete = isConfigured({ ...next, secretKey: willHaveSecret ? 'x' : null });
    if (!complete)
      errors.enabled =
        'Fill in the endpoint, access key, secret key and bucket before turning storage on.';
  }
  return { settings: next, newSecret, errors };
}

export type { AppConfig };
