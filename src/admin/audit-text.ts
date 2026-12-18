import type { IconName } from '../lib/icons.js';
import { AUDIT_ACTIONS, type AuditAction } from './audit.js';

/**
 * One table from every audit action to its category, icon and plain-language sentence. A test
 * fails when an action in AUDIT_ACTIONS has no entry, so a new action cannot ship without a
 * readable sentence. Sentences use names only, never field contents, notes or secrets.
 */
export const AUDIT_CATEGORIES = [
  { id: 'signins', label: 'Sign-ins' },
  { id: 'security', label: 'Security' },
  { id: 'team', label: 'Team' },
  { id: 'content', label: 'Content' },
  { id: 'review', label: 'Review' },
  { id: 'media', label: 'Media' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'settings', label: 'Settings' },
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number]['id'];

export interface SentenceInput {
  /** Name of the person who did it, or "Someone" when not signed in. */
  actor: string;
  /** Name of the account it affected, when it affected one. */
  target: string;
  /** What it affected, for example "Capabilities: Automation" or an image name. */
  item: string;
  meta: Record<string, unknown>;
}

interface Entry {
  category: AuditCategory;
  icon: IconName;
  sentence: (input: SentenceInput) => string;
}

export const AUDIT_MAP: Record<AuditAction, Entry> = {
  'auth.sign_in': { category: 'signins', icon: 'log-out', sentence: (i) => `${i.actor} signed in` },
  'auth.sign_in_failed': {
    category: 'signins',
    icon: 'triangle-alert',
    sentence: () => 'Someone failed to sign in',
  },
  'auth.throttled': {
    category: 'signins',
    icon: 'clock',
    sentence: () => 'Sign-in attempts were paused after too many tries',
  },
  'auth.sign_out': {
    category: 'signins',
    icon: 'log-out',
    sentence: (i) => `${i.actor} signed out`,
  },
  'auth.two_step_failed': {
    category: 'signins',
    icon: 'triangle-alert',
    sentence: (i) => `${i.actor} entered a wrong two-step code`,
  },
  'session.revoked': {
    category: 'security',
    icon: 'monitor-smartphone',
    sentence: (i) => `${i.actor} signed out a device`,
  },
  'session.revoked_all': {
    category: 'security',
    icon: 'monitor-smartphone',
    sentence: (i) => `${i.actor} signed out all other devices`,
  },
  'password.changed': {
    category: 'security',
    icon: 'key-round',
    sentence: (i) => `${i.actor} changed their password`,
  },
  'password.forced_change': {
    category: 'security',
    icon: 'key-round',
    sentence: (i) => `${i.actor} replaced a temporary password`,
  },
  'two_step.enrolled': {
    category: 'security',
    icon: 'shield-check',
    sentence: (i) => `${i.actor} turned on two-step verification`,
  },
  'two_step.disabled': {
    category: 'security',
    icon: 'shield-check',
    sentence: (i) => `${i.actor} turned off the authenticator app`,
  },
  'two_step.reset': {
    category: 'security',
    icon: 'shield-check',
    sentence: (i) => `${i.actor} reset two-step verification for ${i.target}`,
  },
  'recovery_code.used': {
    category: 'security',
    icon: 'key-round',
    sentence: (i) => `${i.actor} used a recovery code`,
  },
  'recovery_code.regenerated': {
    category: 'security',
    icon: 'key-round',
    sentence: (i) => `${i.actor} created new recovery codes`,
  },
  'passkey.added': {
    category: 'security',
    icon: 'fingerprint',
    sentence: (i) => `${i.actor} added a passkey`,
  },
  'passkey.removed': {
    category: 'security',
    icon: 'fingerprint',
    sentence: (i) => `${i.actor} removed a passkey`,
  },
  'user.created': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `${i.actor} created the account for ${i.target}`,
  },
  'user.updated': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `${i.actor} updated the account of ${i.target}`,
  },
  'user.role_changed': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `${i.actor} changed the role of ${i.target}`,
  },
  'user.deactivated': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `${i.actor} deactivated ${i.target}`,
  },
  'user.reactivated': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `${i.actor} reactivated ${i.target}`,
  },
  'user.password_reset': {
    category: 'team',
    icon: 'key-round',
    sentence: (i) => `${i.actor} reset the password of ${i.target}`,
  },
  'user.deleted': {
    category: 'team',
    icon: 'trash-2',
    sentence: (i) => `${i.actor} deleted an account`,
  },
  'user.sections_changed': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `${i.actor} changed the sections of ${i.target}`,
  },
  'user.manager_changed': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `${i.actor} changed who manages ${i.target}`,
  },
  'ownership.transferred': {
    category: 'team',
    icon: 'users',
    sentence: (i) => `Ownership moved to ${i.target}`,
  },
  'profile.updated': {
    category: 'team',
    icon: 'user-round',
    sentence: (i) => `${i.actor} updated their profile`,
  },
  'profile.picture_changed': {
    category: 'team',
    icon: 'camera',
    sentence: (i) => `${i.actor} changed their profile picture`,
  },
  'profile.picture_removed': {
    category: 'team',
    icon: 'camera',
    sentence: (i) => `${i.actor} removed their profile picture`,
  },
  'content.created': {
    category: 'content',
    icon: 'file-text',
    sentence: (i) => `${i.actor} created ${i.item}`,
  },
  'content.saved': {
    category: 'content',
    icon: 'pencil',
    sentence: (i) => `${i.actor} saved a draft of ${i.item}`,
  },
  'content.published': {
    category: 'content',
    icon: 'send',
    sentence: (i) => `${i.actor} published ${i.item}`,
  },
  'content.unpublished': {
    category: 'content',
    icon: 'refresh-cw',
    sentence: (i) => `${i.actor} unpublished ${i.item}`,
  },
  'content.archived': {
    category: 'content',
    icon: 'archive',
    sentence: (i) => `${i.actor} archived ${i.item}`,
  },
  'content.restored': {
    category: 'content',
    icon: 'archive',
    sentence: (i) => `${i.actor} restored ${i.item} from the archive`,
  },
  'content.version_restored': {
    category: 'content',
    icon: 'history',
    sentence: (i) => `${i.actor} restored an earlier version of ${i.item}`,
  },
  'content.reordered': {
    category: 'content',
    icon: 'arrow-up',
    sentence: (i) => `${i.actor} changed the order of ${i.item}`,
  },
  'content.deleted': {
    category: 'content',
    icon: 'trash-2',
    sentence: (i) => `${i.actor} deleted ${i.item}`,
  },
  'review.submitted': {
    category: 'review',
    icon: 'send',
    sentence: (i) => `${i.actor} submitted ${i.item} for review`,
  },
  'review.withdrawn': {
    category: 'review',
    icon: 'inbox',
    sentence: (i) => `${i.actor} withdrew ${i.item} from review`,
  },
  'review.approved': {
    category: 'review',
    icon: 'clipboard-check',
    sentence: (i) => `${i.actor} approved ${i.item}`,
  },
  'review.changes_requested': {
    category: 'review',
    icon: 'clipboard-check',
    sentence: (i) => `${i.actor} asked for changes to ${i.item}`,
  },
  'review.rejected': {
    category: 'review',
    icon: 'clipboard-check',
    sentence: (i) => `${i.actor} rejected ${i.item}`,
  },
  'media.uploaded': {
    category: 'media',
    icon: 'upload',
    sentence: (i) => (i.item ? `${i.actor} uploaded ${i.item}` : 'An image was uploaded'),
  },
  'media.updated': {
    category: 'media',
    icon: 'image',
    sentence: (i) => `${i.actor} edited the details of ${i.item || 'an image'}`,
  },
  'media.deleted': {
    category: 'media',
    icon: 'trash-2',
    sentence: (i) => `${i.actor} deleted ${i.item || 'an image'}`,
  },
  'media.upload_rejected': {
    category: 'media',
    icon: 'triangle-alert',
    sentence: (i) => `An image from ${i.actor} was not accepted`,
  },
  'storage.settings_updated': {
    category: 'settings',
    icon: 'settings',
    sentence: (i) => `${i.actor} changed the media storage settings`,
  },
  'storage.connection_tested': {
    category: 'settings',
    icon: 'refresh-cw',
    sentence: (i) => `${i.actor} tested the media storage connection`,
  },
  'storage.credentials_removed': {
    category: 'settings',
    icon: 'settings',
    sentence: (i) => `${i.actor} removed the saved storage keys`,
  },
  'team.policy_changed': {
    category: 'settings',
    icon: 'sliders-horizontal',
    sentence: (i) => `${i.actor} changed the team policy`,
  },
  'system.first_owner_created': {
    category: 'settings',
    icon: 'users',
    sentence: () => 'The first owner account was created',
  },
  'enquiry.received': {
    category: 'inbox',
    icon: 'inbox',
    sentence: () => 'A new enquiry arrived from the contact form',
  },
  'enquiry.updated': {
    category: 'inbox',
    icon: 'inbox',
    sentence: (i) => `${i.actor} changed the status of an enquiry`,
  },
  'enquiry.deleted': {
    category: 'inbox',
    icon: 'trash-2',
    sentence: (i) => `${i.actor} deleted an enquiry`,
  },
  'enquiry.exported': {
    category: 'inbox',
    icon: 'download',
    sentence: (i) => `${i.actor} exported the enquiries`,
  },
  'site.maintenance_changed': {
    category: 'settings',
    icon: 'settings',
    sentence: (i) => `${i.actor} changed maintenance mode`,
  },
  'analytics.settings_updated': {
    category: 'settings',
    icon: 'chart-no-axes-column',
    sentence: (i) => `${i.actor} changed the visit counting settings`,
  },
  'analytics.connection_tested': {
    category: 'settings',
    icon: 'refresh-cw',
    sentence: (i) => `${i.actor} tested the connection to the visit statistics`,
  },
  'assistant.settings_updated': {
    category: 'settings',
    icon: 'message-circle',
    sentence: (i) => `${i.actor} changed the AI assistant settings`,
  },
  'assistant.connection_tested': {
    category: 'settings',
    icon: 'refresh-cw',
    sentence: (i) => `${i.actor} tested the connection to the AI assistant`,
  },
  'assistant.provider_changed': {
    category: 'settings',
    icon: 'message-circle',
    sentence: (i) => `${i.actor} changed an AI assistant provider`,
  },
  'system.emergency_recovery': {
    category: 'security',
    icon: 'shield-check',
    sentence: () => 'An emergency access recovery was used',
  },
};

export const categoryOf = (action: string): AuditCategory | null =>
  (AUDIT_MAP as Record<string, Entry>)[action]?.category ?? null;

export const actionsIn = (category: string): AuditAction[] =>
  AUDIT_ACTIONS.filter((action) => AUDIT_MAP[action].category === category);

/** Unknown codes still read as words: "some.thing_done" becomes "Some thing done". */
export function readableCode(code: string): string {
  const text = code.replace(/[._]+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Unknown event';
}

export function describe(
  action: string,
  input: SentenceInput,
): { sentence: string; icon: IconName; category: AuditCategory | null } {
  const entry = (AUDIT_MAP as Record<string, Entry | undefined>)[action];
  if (!entry) return { sentence: readableCode(action), icon: 'scroll-text', category: null };
  return { sentence: entry.sentence(input), icon: entry.icon, category: entry.category };
}

/** Detail fields shown when an entry is open: friendly labels, short values, no codes. */
const DETAIL_LABELS: Record<string, string> = {
  role: 'Role',
  fields: 'What changed',
  count: 'How many',
  bytes: 'Size in bytes',
  reason: 'Reason',
  version: 'Version',
  direction: 'Direction',
  name: 'Name',
  type: 'Section',
  slug: 'Address segment',
  reason_code: 'Reason',
};

export function detailRows(meta: Record<string, unknown>): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [];
  for (const [key, value] of Object.entries(meta)) {
    if (key === 'scope' || key === 'account') continue;
    const text = typeof value === 'string' ? value : String(value);
    if (!text) continue;
    rows.push({
      label: DETAIL_LABELS[key] ?? readableCode(key),
      value: text.length > 120 ? `${text.slice(0, 117)}...` : text,
    });
  }
  return rows.slice(0, 12);
}
