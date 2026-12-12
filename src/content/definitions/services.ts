import { slugify } from '../slug.js';
import type { ContentDefinition } from '../types.js';
import { SERVICE_ICONS } from './shared.js';

const list = (lines: string[]): string => lines.join('\n');

export const services: ContentDefinition = {
  id: 'services',
  singular: 'Service',
  plural: 'Services',
  icon: 'wrench',
  singleton: false,
  titleField: 'title',
  slug: { kind: 'title' },
  order: 'manual',
  permissions: { edit: 'content.edit', publish: 'content.publish', delete: 'content.delete' },
  fields: [
    { name: 'title', label: 'Name', kind: 'text', required: true, maxLength: 60 },
    { name: 'icon', label: 'Icon', kind: 'icon', required: true, options: SERVICE_ICONS },
    {
      name: 'outcome',
      label: 'Outcome',
      kind: 'textarea',
      required: true,
      maxLength: 260,
      help: 'What the client ends up with, in one or two sentences.',
    },
    {
      name: 'included',
      label: 'What is included',
      kind: 'textarea',
      maxLength: 900,
      help: 'One item per line.',
    },
  ],
  seed: () =>
    [
      {
        title: 'Web applications',
        icon: 'app-window',
        outcome:
          'A fast, secure web application that your team and your customers can rely on every day.',
        included: list([
          'Product planning and interface design',
          'Server and database engineering',
          'Sign-in, roles and permissions',
          'Admin tools so you can run it without us',
          'Deployment and monitoring',
        ]),
      },
      {
        title: 'Automation and integrations',
        icon: 'workflow',
        outcome:
          'Repetitive work handled by software, and your tools talking to each other instead of to you.',
        included: list([
          'Workflow mapping and automation design',
          'Connections between your existing services',
          'Scheduled jobs and event-driven flows',
          'Error handling and alerts that make sense',
        ]),
      },
      {
        title: 'APIs and gateways',
        icon: 'plug',
        outcome:
          'Clean, documented interfaces that let other software use yours safely and predictably.',
        included: list([
          'API design and documentation',
          'Authentication, rate limits and usage controls',
          'Gateways that combine or protect several services',
          'Versioning that does not break your users',
        ]),
      },
      {
        title: 'AI and chat systems',
        icon: 'bot',
        outcome:
          'Assistants and AI features that are useful, bounded and cheap enough to run for real.',
        included: list([
          'Chat and assistant products for your site or team',
          'Connecting models to your own data and tools',
          'Cost, rate and abuse controls',
          'Testing of answers before and after launch',
        ]),
      },
      {
        title: 'Maintenance',
        icon: 'shield-check',
        outcome:
          'Software that stays secure, current and working after launch, with someone who knows it.',
        included: list([
          'Dependency and security updates',
          'Monitoring, backups and recovery checks',
          'Small improvements and fixes each month',
          'A named person to ask when something looks wrong',
        ]),
      },
    ].map((item) => ({ slug: slugify(item.title), values: item })),
};
