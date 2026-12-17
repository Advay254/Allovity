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
          '## How we count visits',
          'We count visits to understand which pages are useful. The count uses no cookies and builds no profile of you. It records the pages you view, where you came from (the referring site and any campaign tags in the address), your country, your device type, browser and operating system, how far you scroll, which buttons and links you select, whether you start or send the contact form, and how fast pages load. It does not record your name, your email address, anything you type, or your full IP address, and it does not follow you to other sites.',
          'Your browser may send a Do Not Track signal. This count does not act on it, because it holds no personal data.',
          'We also keep a daily total of visits by search engine and AI crawlers, by crawler name and section of the site. It holds no addresses.',
          '## Chat assistant',
          'If a chat assistant is shown on this site, the messages you type are sent to the AI service we use in order to write an answer. We do not store the text of your messages. Please do not include personal or confidential details in a chat.',
          '## What we do not do',
          'We do not run advertising scripts. We do not sell or share your details with advertisers.',
          '## How long we keep it',
          'We keep enquiries for as long as we need them to deal with your request and any work that follows. You can ask us to delete yours at any time. Crawler totals are kept for 400 days.',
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
          'This website does not set tracking cookies and does not use advertising cookies. Our visit count is cookieless.',
          'The only cookies we may set are strictly necessary ones. For example, the secure cookie that keeps the site owner signed in to the private admin area. Visitors to the public pages receive none of these.',
          'Because we set no tracking cookies, there is no cookie banner to accept or decline.',
        ].join('\n\n'),
      },
    },
  ],
};
