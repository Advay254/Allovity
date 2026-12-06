import type { SiteFacts } from './dashboard.js';

/**
 * The getting started checklist. Every item is one entry in CHECKLIST: a label, a one-line
 * reason, who it is for, a function that decides from real data whether it is done, and where
 * the person goes to do it. Nothing is stored per person: the list is computed on every visit.
 *
 * To add an item, add one entry to CHECKLIST. If its detector needs a new fact, add that fact to
 * `ChecklistFacts` and to the query that fills it (`siteFacts` in dashboard.ts for site items, or
 * the viewer's own account for personal ones).
 */
export interface ChecklistFacts {
  /** Facts about the viewer's own account. */
  me: { twoStepEnabled: boolean; passkeyCount: number; hasPicture: boolean };
  /** Whether profile pictures can be used right now (storage connected and on). */
  storageUsable: boolean;
  /** Site-wide facts. Present for the owner only. */
  site: SiteFacts | null;
}

export interface ChecklistEntry {
  id: string;
  label: string;
  reason: string;
  audience: 'everyone' | 'owner';
  /** Optional items are shown but never block the "All set" state. */
  optional?: boolean;
  /** When this returns false the item is not shown at all. */
  appliesTo?: (facts: ChecklistFacts) => boolean;
  done: (facts: ChecklistFacts) => boolean;
  /** Path below the admin base. */
  href: string;
  action: string;
}

export const CHECKLIST: readonly ChecklistEntry[] = [
  {
    id: 'two-step',
    label: 'Turn on two-step verification',
    reason: 'It keeps your account safe even if your password leaks.',
    audience: 'everyone',
    done: (f) => f.me.twoStepEnabled,
    href: '/two-step/setup',
    action: 'Set up',
  },
  {
    id: 'passkey',
    label: 'Add a passkey',
    reason: 'Sign in with your fingerprint, face or screen lock instead of a code.',
    audience: 'everyone',
    optional: true,
    done: (f) => f.me.passkeyCount > 0,
    href: '/account/passkeys',
    action: 'Add passkey',
  },
  {
    id: 'picture',
    label: 'Add a profile picture',
    reason: 'Teammates recognise you in lists and the activity feed.',
    audience: 'everyone',
    appliesTo: (f) => f.storageUsable,
    done: (f) => f.me.hasPicture,
    href: '/account/profile',
    action: 'Add picture',
  },
  {
    id: 'storage',
    label: 'Connect media storage and run a test',
    reason: 'Images need a bucket. A passing test shows the keys work.',
    audience: 'owner',
    done: (f) => f.site?.storageTested === true && f.storageUsable,
    href: '/settings/media-storage',
    action: 'Open storage',
  },
  {
    id: 'share-image',
    label: 'Add a social sharing image',
    reason: 'It is the picture shown when a page is shared in a message or post.',
    audience: 'owner',
    done: (f) => f.site?.shareImage === true,
    href: '/content/site-settings',
    action: 'Open site settings',
  },
  {
    id: 'publish-settings',
    label: 'Review and publish the site settings',
    reason: 'The public site uses the starting text until you publish your own.',
    audience: 'owner',
    done: (f) => f.site?.settingsPublished === true,
    href: '/content/site-settings',
    action: 'Review settings',
  },
  {
    id: 'team',
    label: 'Add your first admin or editor',
    reason: 'Share the work and let someone review what you write.',
    audience: 'owner',
    done: (f) => f.site?.hasTeam === true,
    href: '/users/new',
    action: 'Add someone',
  },
  {
    id: 'review-policy',
    label: 'Confirm the review policy',
    reason: 'Decide whether any admin or only the managing admin can review.',
    audience: 'owner',
    done: (f) => f.site?.policySaved === true,
    href: '/settings/team',
    action: 'Open team policy',
  },
];

export interface ChecklistView {
  items: Array<{
    id: string;
    label: string;
    reason: string;
    optional: boolean;
    done: boolean;
    href: string;
    action: string;
  }>;
  /** Required items finished, and how many there are. Optional items are not counted. */
  done: number;
  total: number;
  percent: number;
  /** Every required item is done. */
  allSet: boolean;
}

export function buildChecklist(
  facts: ChecklistFacts,
  audience: 'everyone' | 'owner',
  base: string,
): ChecklistView {
  const shown = CHECKLIST.filter(
    (entry) =>
      (entry.audience === 'everyone' || audience === 'owner') &&
      (entry.appliesTo ? entry.appliesTo(facts) : true),
  ).map((entry) => ({
    id: entry.id,
    label: entry.label,
    reason: entry.reason,
    optional: entry.optional === true,
    done: entry.done(facts),
    href: `${base}${entry.href}`,
    action: entry.action,
  }));
  // Open items first, in the order they were declared. Finished ones follow.
  const items = [...shown.filter((item) => !item.done), ...shown.filter((item) => item.done)];
  const required = shown.filter((item) => !item.optional);
  const done = required.filter((item) => item.done).length;
  return {
    items,
    done,
    total: required.length,
    percent: required.length === 0 ? 100 : Math.round((done / required.length) * 100),
    allSet: done === required.length,
  };
}
