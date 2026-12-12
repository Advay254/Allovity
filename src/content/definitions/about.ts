import type { ContentDefinition } from '../types.js';
import { seoFields } from './shared.js';

export const about: ContentDefinition = {
  id: 'about',
  singular: 'About page',
  plural: 'About',
  icon: 'users',
  singleton: true,
  titleField: 'heading',
  slug: { kind: 'fixed', value: 'about' },
  order: 'newest',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'heading', label: 'Headline', kind: 'text', required: true, maxLength: 100 },
    { name: 'story', label: 'Company story', kind: 'markdown', maxLength: 6000 },
    { name: 'founderName', label: 'Founder name', kind: 'text', maxLength: 80 },
    { name: 'founderRole', label: 'Founder role', kind: 'text', maxLength: 80 },
    { name: 'founderBio', label: 'Founder note', kind: 'markdown', maxLength: 3000 },
    { name: 'founderImage', label: 'Founder photo', kind: 'image' },
    {
      name: 'values',
      label: 'Values',
      kind: 'textarea',
      maxLength: 1500,
      help: 'One value per line, written as: Title | Description.',
    },
    { name: 'location', label: 'Where we work from', kind: 'textarea', maxLength: 400 },
    ...seoFields,
  ],
  seed: () => [
    {
      slug: 'about',
      values: {
        heading: 'A small studio that takes the work seriously.',
        story:
          'Allovity is an independent software engineering studio. We started it because good software is still harder to get than it should be: projects drift, costs surprise people and the people who built the thing disappear after launch.\n\nWe work differently. The studio is small on purpose, so the person you talk to is the person who builds. We write down what we agree, ship in small steps you can try, and stay around afterwards.',
        founderName: 'Advay',
        founderRole: 'Founder and engineer',
        founderBio:
          'Advay founded Allovity and designs and builds the systems the studio delivers. He works across the whole stack, from the interface to the database and the servers underneath.',
        values: [
          'Plain language | We explain choices in words you can use to decide, not in jargon.',
          'Honest estimates | We tell you what we know, what we do not and what could change the plan.',
          'Built to last | We choose simple, well-understood tools and leave clear documentation behind.',
        ].join('\n'),
        location:
          'We work from Chuka, Kenya, and work with clients worldwide. Most of our conversations happen by message and video call, and we plan our days around overlap with yours.',
      },
    },
  ],
};
