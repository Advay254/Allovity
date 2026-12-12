import type { IconName } from '../lib/icons.js';
import type { Permission } from '../security/permissions.js';

export const FIELD_KINDS = [
  'text',
  'textarea',
  'markdown',
  'url',
  'email',
  'slug',
  'select',
  'icon',
  'boolean',
  'number',
  'date',
  'image',
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export type FieldValue = string | number | boolean | null;
export type FieldValues = Record<string, FieldValue>;

export interface SelectOption {
  value: string;
  label: string;
}

export interface FieldDefinition {
  /** Key in the stored data and in the form. Letters and digits, starting with a letter. */
  name: string;
  label: string;
  kind: FieldKind;
  help?: string;
  required?: boolean;
  /** Sensitive fields are never shown in version history. */
  sensitive?: boolean;
  /** Text kinds: maximum characters. A sensible default applies per kind. */
  maxLength?: number;
  /** Number kind: allowed range. */
  min?: number;
  max?: number;
  /** Select kind: required. Icon kind: optional subset of the icon set. */
  options?: readonly SelectOption[];
  /** Number kind: whole numbers only. */
  integer?: boolean;
  /** Fields in the "seo" group are shown together in a collapsible block in the editor. */
  group?: 'seo';
}

export type SlugSource = { kind: 'title' } | { kind: 'fixed'; value: string };

export interface SeedItem {
  slug?: string;
  values: Record<string, FieldValue>;
}

export interface ContentDefinition {
  /** URL and storage identifier: lowercase letters, digits and hyphens. */
  id: string;
  singular: string;
  plural: string;
  icon: IconName;
  singleton: boolean;
  /** Field that provides the item title. Must be a required text field. */
  titleField: string;
  slug: SlugSource;
  order: 'manual' | 'newest';
  permissions: { edit: Permission; publish: Permission; delete: Permission };
  /** Allow the slug to change after the first publish. Off by default to protect public links. */
  slugEditableAfterPublish?: boolean;
  fields: readonly FieldDefinition[];
  /** Initial content, created once and published. */
  seed?: () => SeedItem[];
}

export type ItemStatus = 'draft' | 'published' | 'archived';
export type DisplayStatus = 'draft' | 'published' | 'changed' | 'archived';
