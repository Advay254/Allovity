import type { FieldDefinition } from '../types.js';

/** Search and sharing fields every public page type carries. Shown in a collapsible block. */
export const seoFields: readonly FieldDefinition[] = [
  {
    name: 'seoTitle',
    label: 'Search title',
    kind: 'text',
    maxLength: 70,
    group: 'seo',
    help: 'Leave empty to use the page title. Around 50 to 60 characters reads best.',
  },
  {
    name: 'seoDescription',
    label: 'Search description',
    kind: 'textarea',
    maxLength: 170,
    group: 'seo',
    help: 'One or two plain sentences. Around 140 to 160 characters reads best.',
  },
  {
    name: 'shareImage',
    label: 'Share image',
    kind: 'image',
    group: 'seo',
    help: 'Shown when the page is shared. Leave empty to use the site image.',
  },
];

export const SERVICE_ICONS = [
  'app-window',
  'workflow',
  'plug',
  'bot',
  'wrench',
  'server',
  'database',
  'shield-check',
  'zap',
  'code-xml',
  'globe',
  'rocket',
].map((value) => ({ value, label: value.replace(/-/g, ' ') }));
