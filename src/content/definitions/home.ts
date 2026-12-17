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
    { name: 'exploreHeading', label: 'Explore heading', kind: 'text', maxLength: 60 },
    { name: 'exploreServices', label: 'Services card text', kind: 'text', maxLength: 90 },
    { name: 'exploreProducts', label: 'Products card text', kind: 'text', maxLength: 90 },
    { name: 'exploreOpenSource', label: 'Open source card text', kind: 'text', maxLength: 90 },
    { name: 'exploreProcess', label: 'How we work card text', kind: 'text', maxLength: 90 },
    { name: 'exploreAbout', label: 'About card text', kind: 'text', maxLength: 90 },
    { name: 'exploreUpdates', label: 'Updates card text', kind: 'text', maxLength: 90 },
    { name: 'exploreContact', label: 'Contact card text', kind: 'text', maxLength: 90 },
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
        exploreHeading: 'Explore',
        exploreServices: 'Five kinds of work, each with a clear outcome.',
        exploreProducts: 'Software we build and run ourselves.',
        exploreOpenSource: 'Code we maintain in the open.',
        exploreProcess: 'Listen, design, build, then look after it.',
        exploreAbout: 'Who we are and how we think.',
        exploreUpdates: 'News, releases and notes from the studio.',
        exploreContact: 'Tell us what you need to build.',
        ctaHeading: 'Have something to build?',
        ctaText:
          'Tell us what you need. We reply with honest questions and a clear next step, not a sales script.',
        ctaLabel: 'Start a project',
      },
    },
  ],
};
