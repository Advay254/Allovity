import type { ContentDefinition } from '../types.js';
import { seoFields } from './shared.js';

export const products: ContentDefinition = {
  id: 'products',
  singular: 'Product',
  plural: 'Products',
  icon: 'package',
  singleton: false,
  titleField: 'name',
  slug: { kind: 'title' },
  order: 'manual',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'name', label: 'Name', kind: 'text', required: true, maxLength: 80 },
    {
      name: 'pitch',
      label: 'One-line pitch',
      kind: 'text',
      required: true,
      maxLength: 160,
      help: 'Shown on cards and in search results.',
    },
    {
      name: 'status',
      label: 'Status',
      kind: 'select',
      required: true,
      options: [
        { value: 'live', label: 'Live' },
        { value: 'beta', label: 'Beta' },
        { value: 'in-development', label: 'In development' },
        { value: 'coming-soon', label: 'Coming soon' },
      ],
    },
    { name: 'image', label: 'Image', kind: 'image' },
    { name: 'description', label: 'Description', kind: 'markdown', maxLength: 8000 },
    {
      name: 'features',
      label: 'Features',
      kind: 'textarea',
      maxLength: 1500,
      help: 'One feature per line.',
    },
    { name: 'websiteUrl', label: 'Website link', kind: 'url' },
    { name: 'repoUrl', label: 'Repository link', kind: 'url' },
    ...seoFields,
  ],
};
