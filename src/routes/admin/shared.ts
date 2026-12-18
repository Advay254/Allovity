import type { Request, Response } from 'express';
import { describeWait } from '../../admin/limits.js';
import type { ReauthResult } from '../../admin/auth.js';

/** Reads a form field as a bounded string. Anything that is not a string becomes empty. */
export function field(req: Request, name: string, max = 500): string {
  const value = (req.body as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value.slice(0, max) : '';
}

export interface FormState {
  values: Record<string, string>;
  errors: Record<string, string>;
}

export const emptyForm = (): FormState => ({ values: {}, errors: {} });

export function throttleMessage(seconds: number): string {
  return `Too many attempts. Try again in ${describeWait(seconds)}.`;
}

/** Turns a failed re-entry of the password into a status code and a field error. */
export function reauthFailure(
  res: Response,
  result: Exclude<ReauthResult, { kind: 'ok' }>,
): { status: number; message: string } {
  if (result.kind === 'throttled') {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
    return { status: 429, message: throttleMessage(result.retryAfterSeconds) };
  }
  return { status: 401, message: 'That password is not correct.' };
}

const FLASH: Record<string, string> = {
  password: 'Your password was changed. Your other sessions were signed out.',
  'two-step-disabled': 'The authenticator app was turned off.',
  'passkey-added': 'Passkey added. You can choose it at the second step when you sign in.',
  'passkey-removed': 'The passkey was removed.',
  'session-revoked': 'That session was signed out.',
  'others-revoked': 'Your other sessions were signed out.',
  'profile-saved': 'Your profile was updated.',
  'picture-changed': 'Your profile picture was updated.',
  'picture-removed': 'Your profile picture was removed.',
  created: 'The account was created. They must change the temporary password at first sign-in.',
  role: 'The role was changed. Their sessions were signed out.',
  deactivated: 'The account was deactivated and its sessions were signed out.',
  reactivated: 'The account was reactivated.',
  'two-step-reset': 'Two-step verification was reset. Their sessions were signed out.',
  'content-created': 'Saved as a draft. It is not on the public site until it is published.',
  'content-saved': 'Draft saved. The public site has not changed.',
  'content-unchanged': 'Nothing changed, so no new version was saved.',
  'content-published': 'Published. The public site can now use this version.',
  'content-already-published': 'This version was already published.',
  'content-unpublished': 'Unpublished. It is a draft again.',
  'content-archived': 'Archived.',
  'content-restored': 'Restored from the archive.',
  'content-version-restored': 'Version restored as a new draft version.',
  'content-moved': 'Order updated.',
  'content-deleted': 'Deleted permanently.',
  'media-saved': 'Image details saved.',
  'media-deleted': 'The image was deleted.',
  'media-delete-pending':
    'The image was removed from the library. Its files will be cleared from storage shortly.',
  updated: 'The account was updated.',
  'password-reset':
    'The password was reset. They must choose a new one at next sign-in, and their sessions were signed out.',
  manager: 'The manager was changed.',
  sections: 'Sections updated. The change applies on their next request.',
  'user-deleted': 'The account was deleted permanently.',
  submitted: 'Submitted for review.',
  'team-policy': 'Team policy saved.',
  'settings-saved': 'Storage settings saved.',
  'analytics-saved': 'Analytics settings saved.',
  'assistant-saved': 'AI assistant settings saved.',
  'provider-saved': 'Provider saved.',
  'provider-removed': 'Provider removed.',
  'provider-duplicated': 'Provider copied. The copy is off until you turn it on.',
  'maintenance-saved': 'The maintenance notice was updated.',
  'enquiry-updated': 'The enquiry was updated.',
  'enquiry-deleted': 'The enquiry was deleted.',
  'maintenance-on': 'Maintenance mode is on. Visitors see a short notice instead of the site.',
  'maintenance-off': 'Maintenance mode is off. The site is live again.',
  'settings-credentials-removed': 'The saved keys were removed and storage is off.',
};

/** Success messages come from a fixed list, never from the query string itself. */
export function flashFrom(req: Request): string | null {
  const key = typeof req.query.done === 'string' ? req.query.done : '';
  return FLASH[key] ?? null;
}
