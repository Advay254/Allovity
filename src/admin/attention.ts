import type { IconName } from '../lib/icons.js';

/**
 * "Needs attention": a short, prioritised list built from real figures. It is a pure function of
 * the numbers passed in, so each rule can be tested at its threshold. Rules appear in the order
 * below and the list is cut at MAX_ATTENTION.
 */
export const MAX_ATTENTION = 5;
export const STORAGE_WARN_PERCENT = 80;

export interface AttentionItem {
  id: string;
  tone: 'warning' | 'danger' | 'info';
  icon: IconName;
  text: string;
  action: { label: string; href: string };
}

export interface AttentionInput {
  /** The admin base path, for example "/secret". */
  base: string;
  now: Date;
  /** Owner and admins: submissions that have waited more than 24 hours. */
  staleSubmissions?: number;
  /** Editors: items sent back with changes requested. */
  changesRequested?: Array<{ href: string; title: string; note: string }>;
  unread: number;
  /** Owner only. */
  storage?: {
    enabled: boolean;
    configured: boolean;
    usedBytes: number;
    limitBytes: number;
    imagesExpected: boolean;
  };
  /** Owner and admins: accounts with no second step, and whether one is required. */
  withoutTwoStep?: number;
  twoStepRequired: boolean;
  /** Owner only. */
  adminLimit?: { admins: number; max: number };
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** A short, plain duration such as "5 hours" or "2 days". Never shorter than an hour. */
export function ageText(from: Date, now: Date): string {
  const hours = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 3_600_000));
  if (hours < 1) return 'under an hour';
  if (hours < 48) return `${hours} ${plural(hours, 'hour', 'hours')}`;
  const days = Math.floor(hours / 24);
  return `${days} ${plural(days, 'day', 'days')}`;
}

export function percentOf(used: number, limit: number): number {
  if (!(limit > 0) || !(used > 0)) return 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

export function computeAttention(input: AttentionInput): AttentionItem[] {
  const { base } = input;
  const items: AttentionItem[] = [];

  for (const change of input.changesRequested ?? []) {
    const note = change.note ? ` Reviewer note: ${change.note}` : '';
    items.push({
      id: `changes:${change.href}`,
      tone: 'warning',
      icon: 'circle-alert',
      text: `A reviewer asked for changes to ${change.title || 'an item'}.${note}`,
      action: { label: 'Continue editing', href: change.href },
    });
  }

  const stale = input.staleSubmissions ?? 0;
  if (stale > 0) {
    items.push({
      id: 'stale-submissions',
      tone: 'warning',
      icon: 'clock',
      text:
        stale === 1
          ? 'One submission has been waiting for review for more than a day.'
          : `${stale} submissions have been waiting for review for more than a day.`,
      action: { label: 'Review now', href: `${base}/review` },
    });
  }

  const storage = input.storage;
  if (storage?.enabled && storage.configured) {
    const percent = percentOf(storage.usedBytes, storage.limitBytes);
    if (percent >= STORAGE_WARN_PERCENT) {
      items.push({
        id: 'storage-high',
        tone: percent >= 100 ? 'danger' : 'warning',
        icon: 'image',
        text:
          percent >= 100
            ? 'Media storage is full. New images cannot be added.'
            : `Media storage is ${percent} percent full.`,
        action: { label: 'Open storage settings', href: `${base}/settings/media-storage` },
      });
    }
  }

  if (input.adminLimit && input.adminLimit.admins >= input.adminLimit.max) {
    items.push({
      id: 'admin-limit',
      tone: 'info',
      icon: 'users',
      text: `You have reached your limit of ${input.adminLimit.max} ${plural(input.adminLimit.max, 'admin', 'admins')}.`,
      action: { label: 'Change team policy', href: `${base}/settings/team` },
    });
  }

  if (storage && storage.imagesExpected && !(storage.enabled && storage.configured)) {
    items.push({
      id: 'storage-missing',
      tone: 'warning',
      icon: 'image',
      text: 'Media storage is not connected, so images cannot be uploaded yet.',
      action: { label: 'Connect storage', href: `${base}/settings/media-storage` },
    });
  }

  const noTwoStep = input.withoutTwoStep ?? 0;
  if (noTwoStep > 0 && !input.twoStepRequired) {
    items.push({
      id: 'no-two-step',
      tone: 'info',
      icon: 'shield-check',
      text:
        noTwoStep === 1
          ? 'One account has no two-step verification.'
          : `${noTwoStep} accounts have no two-step verification.`,
      action: { label: 'Open team', href: `${base}/users` },
    });
  }

  if (input.unread > 0) {
    items.push({
      id: 'unread',
      tone: 'info',
      icon: 'bell',
      text:
        input.unread === 1
          ? 'You have one unread notification.'
          : `You have ${input.unread} unread notifications.`,
      action: { label: 'Open notifications', href: `${base}/notifications` },
    });
  }

  return items.slice(0, MAX_ATTENTION);
}
