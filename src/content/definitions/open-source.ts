import type { ContentDefinition } from '../types.js';

export const openSource: ContentDefinition = {
  id: 'open-source',
  singular: 'Open source project',
  plural: 'Open source',
  icon: 'git-branch',
  singleton: false,
  titleField: 'name',
  slug: { kind: 'title' },
  order: 'manual',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'name', label: 'Name', kind: 'text', required: true, maxLength: 80 },
    { name: 'description', label: 'Description', kind: 'textarea', required: true, maxLength: 300 },
    { name: 'language', label: 'Main language', kind: 'text', maxLength: 40 },
    { name: 'repoUrl', label: 'Repository link', kind: 'url', required: true },
  ],
};
