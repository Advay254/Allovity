import { FIELD_KINDS, type ContentDefinition } from './types.js';
import { ICON_NAMES, maxLengthOf } from './validate.js';
import { about } from './definitions/about.js';
import { home } from './definitions/home.js';
import { howWeWork } from './definitions/how-we-work.js';
import { pageIntros } from './definitions/page-intros.js';
import { legal } from './definitions/legal.js';
import { openSource } from './definitions/open-source.js';
import { products } from './definitions/products.js';
import { services } from './definitions/services.js';
import { siteSettings } from './definitions/site-settings.js';
import { updates } from './definitions/updates.js';

const ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const FIELD_PATTERN = /^[a-z][A-Za-z0-9]{0,39}$/;

/** Throws at startup when a definition is malformed, so mistakes never reach production. */
export function checkDefinition(def: ContentDefinition): void {
  const fail = (message: string): never => {
    throw new Error(`Content definition "${def.id}": ${message}`);
  };
  if (!ID_PATTERN.test(def.id)) fail('id must be lowercase letters, digits and hyphens');
  if (def.fields.length === 0) fail('needs at least one field');
  const seen = new Set<string>();
  for (const field of def.fields) {
    if (!FIELD_PATTERN.test(field.name)) fail(`field name "${field.name}" is not allowed`);
    if (field.name === 'slug' || field.name === 'note' || field.name.startsWith('_')) {
      fail(`field name "${field.name}" is reserved`);
    }
    if (seen.has(field.name)) fail(`field "${field.name}" is declared twice`);
    seen.add(field.name);
    if (!(FIELD_KINDS as readonly string[]).includes(field.kind)) {
      fail(`field "${field.name}" has an unknown kind`);
    }
    if (field.kind === 'select' && !(field.options && field.options.length > 0)) {
      fail(`select field "${field.name}" needs options`);
    }
    if (field.kind === 'icon' && field.options) {
      for (const option of field.options) {
        if (!ICON_NAMES.includes(option.value))
          fail(`icon option "${option.value}" does not exist`);
      }
    }
    if (field.kind !== 'boolean' && field.kind !== 'number' && maxLengthOf(field) < 1) {
      fail(`field "${field.name}" has no usable length`);
    }
  }
  const title = def.fields.find((field) => field.name === def.titleField);
  if (!title) fail('titleField does not match a field');
  else if (!title.required || !['text', 'textarea'].includes(title.kind)) {
    fail('the title field must be a required text field');
  }
}

const DEFINITIONS: readonly ContentDefinition[] = [
  home,
  howWeWork,
  services,
  products,
  openSource,
  about,
  updates,
  legal,
  pageIntros,
  siteSettings,
];
for (const def of DEFINITIONS) checkDefinition(def);

/** Every content type. Adding a type means adding its definition file and listing it here. */
export function allDefinitions(): readonly ContentDefinition[] {
  return DEFINITIONS;
}

export function getDefinition(id: string): ContentDefinition | undefined {
  return DEFINITIONS.find((def) => def.id === id);
}
