import type { ContentDefinition } from '../types.js';
import { seoFields } from './shared.js';

export const home: ContentDefinition = {
  id: 'home',
  singular: 'Home page',
  plural: 'Home',
  icon: 'house',
  singleton: true,
  titleField: 'heroTitle',
  slug: { kind: 'fixed', value: 'home' },
  order: 'newest',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'heroTitle', label: 'Headline', kind: 'text', required: true, maxLength: 80 },
    { name: 'heroLead', label: 'Introduction', kind: 'textarea', maxLength: 260 },
    { name: 'primaryCtaLabel', label: 'Main button', kind: 'text', maxLength: 40 },
    { name: 'secondaryCtaLabel', label: 'Second button', kind: 'text', maxLength: 40 },
    { name: 'servicesHeading', label: 'Services heading', kind: 'text', maxLength: 90 },
    { name: 'servicesLead', label: 'Services introduction', kind: 'textarea', maxLength: 260 },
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
    { name: 'ctaHeading', label: 'Closing heading', kind: 'text', maxLength: 90 },
    { name: 'ctaText', label: 'Closing text', kind: 'textarea', maxLength: 240 },
    { name: 'ctaLabel', label: 'Closing button', kind: 'text', maxLength: 40 },
    ...seoFields,
  ],
  seed: () => [
    {
      slug: 'home',
      values: {
        heroTitle: "Engineering what's next.",
        heroLead:
          'Allovity is an independent software engineering studio. We design, build and look after web applications, automation and AI systems that do real work for the people who use them.',
        primaryCtaLabel: 'Start a project',
        secondaryCtaLabel: 'See what we do',
        servicesHeading: 'What we build',
        servicesLead:
          'Five kinds of work, each with a clear outcome. If your project sits between two of them, that is usually fine.',
        processHeading: 'How we work',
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
        ctaHeading: 'Have something to build?',
        ctaText:
          'Tell us what you need. We reply with honest questions and a clear next step, not a sales script.',
        ctaLabel: 'Start a project',
      },
    },
  ],
};
