import type { ContentDefinition } from '../types.js';
import { seoFields } from './shared.js';

export const updates: ContentDefinition = {
  id: 'updates',
  singular: 'Update',
  plural: 'Updates',
  icon: 'newspaper',
  singleton: false,
  titleField: 'title',
  slug: { kind: 'title' },
  order: 'newest',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'title', label: 'Title', kind: 'text', required: true, maxLength: 120 },
    {
      name: 'summary',
      label: 'Summary',
      kind: 'textarea',
      required: true,
      maxLength: 280,
      help: 'Shown in the list and used as the search description.',
    },
    {
      name: 'kind',
      label: 'Type',
      kind: 'select',
      required: true,
      options: [
        { value: 'update', label: 'Update' },
        { value: 'release', label: 'Release note' },
      ],
    },
    {
      name: 'publishDate',
      label: 'Publish date',
      kind: 'date',
      help: 'Shown on the update. A date in the future keeps it hidden until that day, even after you publish it.',
    },
    { name: 'image', label: 'Image', kind: 'image' },
    { name: 'body', label: 'Article', kind: 'markdown', maxLength: 30000 },
    ...seoFields,
  ],
};
