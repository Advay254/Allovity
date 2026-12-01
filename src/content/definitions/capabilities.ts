import { capabilities as current } from '../../config/nav.js';
import { slugify } from '../slug.js';
import type { ContentDefinition } from '../types.js';

const ICON_CHOICES = [
  'messages-square',
  'hexagon-box',
  'layers',
  'heart',
  'workflow',
  'server',
  'app-window',
  'lock',
  'shield-check',
  'key-round',
  'users',
  'house',
].map((value) => ({ value, label: value.replace(/-/g, ' ') }));

export const capabilities: ContentDefinition = {
  id: 'capabilities',
  singular: 'Capability',
  plural: 'Capabilities',
  icon: 'workflow',
  singleton: false,
  titleField: 'label',
  slug: { kind: 'title' },
  order: 'manual',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'label', label: 'Label', kind: 'text', required: true, maxLength: 60 },
    {
      name: 'icon',
      label: 'Icon',
      kind: 'icon',
      required: true,
      options: ICON_CHOICES,
    },
    { name: 'summary', label: 'Short summary', kind: 'textarea', maxLength: 240 },
  ],
  seed: () =>
    current.map((item) => ({
      slug: slugify(item.label),
      values: { label: item.label, icon: item.icon, summary: '' },
    })),
};
