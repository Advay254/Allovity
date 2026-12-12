import { site } from '../../config/site.js';
import type { ContentDefinition } from '../types.js';

export const siteSettings: ContentDefinition = {
  id: 'site-settings',
  singular: 'Site settings',
  plural: 'Brand and footer',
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
      label: 'Default search description',
      kind: 'textarea',
      required: true,
      maxLength: 300,
      help: 'Used by search engines and link previews when a page has no description of its own.',
    },
    {
      name: 'studioIntro',
      label: 'Footer introduction',
      kind: 'textarea',
      maxLength: 300,
      help: 'A short line about the studio, shown in the footer.',
    },
    { name: 'footerText', label: 'Footer note', kind: 'text', maxLength: 160 },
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
    {
      name: 'showProducts',
      label: 'Show the Products section on the site',
      kind: 'boolean',
      help: 'Off until you have something to show. The home page only features products that exist.',
    },
    {
      name: 'showOpenSource',
      label: 'Show the Open source section on the site',
      kind: 'boolean',
    },
  ],
  seed: () => [
    {
      slug: 'site-settings',
      values: {
        siteName: site.name,
        descriptor: site.descriptor,
        tagline: site.tagline,
        metaDescription: site.description,
        studioIntro:
          'An independent software engineering studio. We build web applications, automation and AI systems for clients around the world.',
        footerText: 'Built and run from Chuka, Kenya.',
        showProducts: false,
        showOpenSource: false,
      },
    },
  ],
};
