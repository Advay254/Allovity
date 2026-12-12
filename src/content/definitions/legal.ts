import type { ContentDefinition } from '../types.js';

export const legal: ContentDefinition = {
  id: 'legal',
  singular: 'Legal page',
  plural: 'Legal',
  icon: 'scale',
  singleton: false,
  titleField: 'title',
  slug: { kind: 'title' },
  order: 'manual',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'title', label: 'Title', kind: 'text', required: true, maxLength: 80 },
    { name: 'updatedOn', label: 'Last updated', kind: 'date' },
    { name: 'body', label: 'Text', kind: 'markdown', required: true, maxLength: 30000 },
  ],
  seed: () => [
    {
      slug: 'privacy',
      values: {
        title: 'Privacy policy',
        body: [
          'This page explains what information this website collects and what we do with it.',
          '## What we collect',
          'If you use the contact form, we store the name, email address, project details and message you send. We use them to reply to you and for nothing else.',
          'When you visit, our servers keep ordinary technical logs, such as the page requested and the time. These help us keep the site secure and working.',
          '## What we do not do',
          'We do not run advertising or tracking scripts. We do not sell or share your details with advertisers.',
          '## How long we keep it',
          'We keep enquiries for as long as we need them to deal with your request and any work that follows. You can ask us to delete yours at any time.',
          '## Your choices',
          'You can ask what we hold about you, ask us to correct it, or ask us to delete it. Use the contact page to reach us.',
        ].join('\n\n'),
      },
    },
    {
      slug: 'terms',
      values: {
        title: 'Terms of use',
        body: [
          'By using this website you agree to these terms.',
          '## The website',
          'The information here describes our work and is provided in good faith. It is not an offer. Any work we do for you is agreed separately and in writing.',
          '## Our content',
          'The text, design and code of this website belong to Allovity unless stated otherwise. Please do not copy them without asking.',
          '## Acceptable use',
          'Do not attempt to disrupt the website, probe it for weaknesses without permission, or use the contact form to send unlawful or abusive content.',
          '## Changes',
          'We may update these terms. The date at the top of this page shows when they last changed.',
        ].join('\n\n'),
      },
    },
    {
      slug: 'cookies',
      values: {
        title: 'Cookie notice',
        body: [
          'This website does not set tracking cookies and does not use advertising or analytics cookies.',
          'The only cookies we may set are strictly necessary ones. For example, the secure cookie that keeps the site owner signed in to the private admin area. Visitors to the public pages receive none of these.',
          'Because we set no tracking cookies, there is no cookie banner to accept or decline.',
        ].join('\n\n'),
      },
    },
  ],
};
