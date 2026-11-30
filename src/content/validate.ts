import { ICON_BODIES } from '../lib/icon-data.js';
import { checkSlug, slugify } from './slug.js';
import type {
  ContentDefinition,
  FieldDefinition,
  FieldKind,
  FieldValue,
  FieldValues,
} from './types.js';

export const DEFAULT_MAX_LENGTH: Record<FieldKind, number> = {
  text: 200,
  textarea: 2000,
  markdown: 20_000,
  url: 2048,
  email: 254,
  slug: 80,
  select: 100,
  icon: 60,
  boolean: 5,
  number: 20,
  date: 10,
  image: 36,
};
/** Hard ceiling no definition can exceed. */
export const MAX_LENGTH_CEILING = 100_000;
export const NOTE_MAX = 200;
export const VERSION_DATA_MAX_BYTES = 262_144;

export const ICON_NAMES = Object.keys(ICON_BODIES);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@.][^\s@]*\.[^\s@.]+$/;

export function maxLengthOf(field: FieldDefinition): number {
  return Math.min(field.maxLength ?? DEFAULT_MAX_LENGTH[field.kind], MAX_LENGTH_CEILING);
}

/** Normalises line endings and Unicode form and strips control characters. */
export function cleanText(raw: string, multiline: boolean): string {
  let text = raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '');
  text = multiline ? text.trim() : text.replace(/\s+/g, ' ').trim();
  return text;
}

export function isMultiline(kind: FieldKind): boolean {
  return kind === 'textarea' || kind === 'markdown';
}

export function emptyValue(field: FieldDefinition): FieldValue {
  if (field.kind === 'boolean') return false;
  if (field.kind === 'number') return null;
  return '';
}

export interface FieldCheck {
  value: FieldValue;
  error: string | null;
}

function checkUrl(text: string): string | null {
  if (/\s/.test(text)) return 'Enter a full web address without spaces.';
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return 'Use an address that starts with http:// or https://.';
    }
    if (url.username || url.password) return 'Remove the user name or password from the address.';
    if (!url.hostname) return 'Enter a full web address.';
  } catch {
    return 'Enter a full web address such as https://example.com.';
  }
  return null;
}

/** Validates one field value taken from untrusted input. */
export function checkField(field: FieldDefinition, input: unknown): FieldCheck {
  const label = field.label;

  if (field.kind === 'boolean') {
    const on = input === true || input === 'on' || input === 'true' || input === '1';
    return { value: on, error: null };
  }

  if (field.kind === 'number') {
    const text = typeof input === 'number' ? String(input) : cleanText(String(input ?? ''), false);
    if (text === '') {
      return {
        value: null,
        error: field.required ? `${label} is required.` : null,
      };
    }
    if (!/^-?\d+(\.\d+)?$/.test(text)) return { value: null, error: 'Enter a number.' };
    const n = Number(text);
    if (!Number.isFinite(n)) return { value: null, error: 'Enter a number.' };
    if (field.integer && !Number.isInteger(n)) return { value: n, error: 'Enter a whole number.' };
    if (field.min !== undefined && n < field.min) {
      return { value: n, error: `Enter a number of ${field.min} or more.` };
    }
    if (field.max !== undefined && n > field.max) {
      return { value: n, error: `Enter a number of ${field.max} or less.` };
    }
    return { value: n, error: null };
  }

  if (input !== undefined && input !== null && typeof input !== 'string') {
    return { value: '', error: `${label} is not valid.` };
  }
  const max = maxLengthOf(field);
  const text = cleanText(typeof input === 'string' ? input : '', isMultiline(field.kind));
  if (text === '') {
    return { value: '', error: field.required ? `${label} is required.` : null };
  }
  if (text.length > max) {
    return { value: text, error: `Use at most ${max} characters. This is ${text.length}.` };
  }

  switch (field.kind) {
    case 'url': {
      const problem = checkUrl(text);
      return { value: text, error: problem };
    }
    case 'email':
      return {
        value: text,
        error: EMAIL_PATTERN.test(text) ? null : 'Enter a valid email address.',
      };
    case 'slug':
      return { value: text, error: checkSlug(text) };
    case 'select': {
      const allowed = (field.options ?? []).some((option) => option.value === text);
      return { value: text, error: allowed ? null : 'Choose one of the listed options.' };
    }
    case 'icon': {
      const allowedList = field.options ? field.options.map((o) => o.value) : ICON_NAMES;
      return {
        value: text,
        error:
          allowedList.includes(text) && text in ICON_BODIES
            ? null
            : 'Choose an icon from the list.',
      };
    }
    case 'image':
      return {
        value: text,
        error: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(text)
          ? null
          : 'Choose an image from the library.',
      };
    case 'date': {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
      const date = match ? new Date(`${text}T00:00:00Z`) : null;
      const real =
        match &&
        date &&
        !Number.isNaN(date.getTime()) &&
        date.getUTCFullYear() === Number(match[1]) &&
        date.getUTCMonth() + 1 === Number(match[2]) &&
        date.getUTCDate() === Number(match[3]);
      return {
        value: text,
        error: real ? null : 'Enter a date as year-month-day, for example 2026-03-14.',
      };
    }
    default:
      return { value: text, error: null };
  }
}

export interface ValidationResult {
  ok: boolean;
  values: FieldValues;
  errors: Record<string, string>;
}

/**
 * Builds the stored values from untrusted input using only the declared fields.
 * Any key that is not declared is refused, so a request can never write a value the
 * definition did not define.
 */
export function validateValues(
  def: ContentDefinition,
  input: Record<string, unknown>,
): ValidationResult {
  const errors: Record<string, string> = {};
  const values: FieldValues = {};
  const declared = new Set(def.fields.map((field) => field.name));

  for (const key of Object.keys(input)) {
    if (!declared.has(key)) {
      errors._form = 'The form contained a value that is not part of this content type.';
    }
  }
  for (const field of def.fields) {
    const check = checkField(
      field,
      Object.prototype.hasOwnProperty.call(input, field.name) ? input[field.name] : undefined,
    );
    values[field.name] = check.value;
    if (check.error) errors[field.name] = check.error;
  }
  if (Object.keys(errors).length === 0) {
    const size = Buffer.byteLength(JSON.stringify(values), 'utf8');
    if (size > VERSION_DATA_MAX_BYTES) {
      errors._form = 'The content is too large to save. Shorten the longest fields.';
    }
  }
  return { ok: Object.keys(errors).length === 0, values, errors };
}

export function titleOf(def: ContentDefinition, values: FieldValues): string {
  const raw = values[def.titleField];
  return typeof raw === 'string' ? raw.slice(0, 300) : '';
}

/** The slug a new item gets when the person left the address empty. */
export function defaultSlug(def: ContentDefinition, values: FieldValues): string {
  if (def.slug.kind === 'fixed') return def.slug.value;
  return slugify(titleOf(def, values));
}

/** Keeps only declared, non-sensitive fields: used wherever stored data leaves the engine. */
export function publicValues(def: ContentDefinition, data: Record<string, unknown>): FieldValues {
  const out: FieldValues = {};
  for (const field of def.fields) {
    if (field.sensitive) continue;
    const raw = data[field.name];
    if (field.kind === 'boolean') out[field.name] = raw === true;
    else if (field.kind === 'number') out[field.name] = typeof raw === 'number' ? raw : null;
    else out[field.name] = typeof raw === 'string' ? raw : '';
  }
  return out;
}

export function changedFields(
  def: ContentDefinition,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): string[] {
  // A field that did not exist yet, or is empty, counts the same as an empty value, so adding
  // a field to a definition does not make every untouched save look like a change.
  const normal = (kind: string, value: unknown): unknown => {
    if (kind === 'boolean') return value === true;
    return value === undefined || value === null || value === '' ? null : value;
  };
  const names: string[] = [];
  for (const field of def.fields) {
    const a = normal(field.kind, before ? before[field.name] : undefined);
    const b = normal(field.kind, after[field.name]);
    if (JSON.stringify(a) !== JSON.stringify(b)) names.push(field.label);
  }
  return names;
}
