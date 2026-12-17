import type { ContentDefinition } from '../types.js';
import { seoFields } from './shared.js';

export const howWeWork: ContentDefinition = {
  id: 'how-we-work',
  singular: 'How we work page',
  plural: 'How we work',
  icon: 'workflow',
  singleton: true,
  titleField: 'heroTitle',
  slug: { kind: 'fixed', value: 'how-we-work' },
  order: 'newest',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'heroTitle', label: 'Page heading', kind: 'text', required: true, maxLength: 80 },
    { name: 'heroLead', label: 'Introduction', kind: 'textarea', maxLength: 260 },
    { name: 'processHeading', label: 'Process heading', kind: 'text', maxLength: 90 },
    {
      name: 'processSteps',
      label: 'Process steps',
      kind: 'textarea',
      maxLength: 1200,
      help: 'One step per line, written as: Title | Description. Four steps work best.',
    },
    { name: 'whyHeading', label: 'Why choose us heading', kind: 'text', maxLength: 90 },
    {
      name: 'proofPoints',
      label: 'Why choose us points',
      kind: 'textarea',
      maxLength: 1200,
      help: 'One point per line, written as: Title | Description. Only claims you can stand behind.',
    },
    ...seoFields,
  ],
  seed: () => [
    {
      slug: 'how-we-work',
      values: {
        heroTitle: 'How we work',
        heroLead: 'A small team, a clear plan and regular releases you can open and try.',
        processHeading: 'From first call to launch',
        processSteps: [
          'Listen | We start with your goal, your users and your limits. You get a short written plan before any work begins.',
          'Design | We agree the shape of the product, the data and the screens, and show you something real early.',
          'Build | We work in small releases you can open and try. You see progress every week, not at the end.',
          'Launch and look after | We ship, watch how it behaves, and stay available to fix and improve it.',
        ].join('\n'),
        whyHeading: 'Why Allovity',
        proofPoints: [
          'Security from the first line | Authentication, input checks and access rules are designed in at the start, not added before launch.',
          'Fast on real devices | We build for phones on ordinary connections, and we measure the result instead of guessing.',
          'You own what we build | The code, the data and the accounts are yours. Nothing is locked behind us.',
        ].join('\n'),
      },
    },
  ],
};
