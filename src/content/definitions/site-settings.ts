import { site } from '../../config/site.js';
import type { ContentDefinition } from '../types.js';

export const siteSettings: ContentDefinition = {
  id: 'site-settings',
  singular: 'Site settings',
  plural: 'Site settings',
  icon: 'app-window',
  singleton: true,
  titleField: 'siteName',
  slug: { kind: 'fixed', value: 'site-settings' },
  order: 'newest',
  permissions: { edit: 'settings.manage', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'siteName', label: 'Site name', kind: 'text', required: true, maxLength: 80 },
    { name: 'descriptor', label: 'Descriptor', kind: 'text', required: true, maxLength: 120 },
    { name: 'tagline', label: 'Tagline', kind: 'text', required: true, maxLength: 160 },
    {
      name: 'metaDescription',
      label: 'Meta description',
      kind: 'textarea',
      required: true,
      maxLength: 300,
      help: 'Shown by search engines and link previews.',
    },
    {
      name: 'studioIntro',
      label: 'Studio introduction',
      kind: 'markdown',
      maxLength: 2000,
    },
    { name: 'contactEmail', label: 'Public contact email', kind: 'email' },
    {
      name: 'defaultShareImage',
      label: 'Default share image',
      kind: 'image',
      help: 'Shown when a page is shared and has no image of its own.',
    },
    { name: 'githubUrl', label: 'GitHub link', kind: 'url' },
    { name: 'linkedinUrl', label: 'LinkedIn link', kind: 'url' },
    { name: 'xUrl', label: 'X link', kind: 'url' },
    { name: 'youtubeUrl', label: 'YouTube link', kind: 'url' },
  ],
  seed: () => [
    {
      slug: 'site-settings',
      values: {
        siteName: site.name,
        descriptor: site.descriptor,
        tagline: site.tagline,
        metaDescription: site.description,
        studioIntro: 'Independent products. Thoughtful engineering. Real-world solutions.',
      },
    },
  ],
};
