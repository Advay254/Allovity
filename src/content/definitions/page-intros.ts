import type { ContentDefinition } from '../types.js';

export const pageIntros: ContentDefinition = {
  id: 'page-intros',
  singular: 'Section page headings',
  plural: 'Section headings',
  icon: 'layers',
  singleton: true,
  titleField: 'servicesHeading',
  slug: { kind: 'fixed', value: 'page-intros' },
  order: 'newest',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    {
      name: 'servicesHeading',
      label: 'Services page heading',
      kind: 'text',
      required: true,
      maxLength: 90,
    },
    { name: 'servicesLead', label: 'Services page introduction', kind: 'textarea', maxLength: 260 },
    { name: 'productsHeading', label: 'Products page heading', kind: 'text', maxLength: 90 },
    { name: 'productsLead', label: 'Products page introduction', kind: 'textarea', maxLength: 260 },
    { name: 'openSourceHeading', label: 'Open source page heading', kind: 'text', maxLength: 90 },
    {
      name: 'openSourceLead',
      label: 'Open source page introduction',
      kind: 'textarea',
      maxLength: 260,
    },
    { name: 'updatesHeading', label: 'Updates page heading', kind: 'text', maxLength: 90 },
    { name: 'updatesLead', label: 'Updates page introduction', kind: 'textarea', maxLength: 260 },
  ],
  seed: () => [
    {
      slug: 'page-intros',
      values: {
        servicesHeading: 'What we build, and what you get.',
        servicesLead:
          'Five kinds of work, each with a clear outcome. If your project sits between two of them, that is usually fine.',
        productsHeading: 'Software we build and run.',
        productsLead: '',
        openSourceHeading: 'Code we share.',
        openSourceLead: '',
        updatesHeading: 'News and release notes.',
        updatesLead: '',
      },
    },
  ],
};
