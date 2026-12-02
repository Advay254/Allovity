import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Queryable } from './audit.js';
import type { AdminServices } from './services.js';
import type { LoadedSession } from './sessions.js';

/**
 * Passkeys are an alternative second step to an authenticator code. They are always
 * used after the password, never instead of it, and user verification (a screen lock,
 * fingerprint or security key PIN) is required, so a passkey proves both "something you
 * have" and "something you are or know". Verification uses the maintained
 * @simplewebauthn/server library; this module only stores credentials and one-time
 * challenges and applies the site's rules.
 */
const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;
export const MAX_RESPONSE_CHARS = 8000;

export type PasskeyPurpose = 'register' | 'sign-in' | 'confirm';

export interface PasskeyRow {
  id: string;
  name: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** The relying party is the public site's host. Passkeys only work on that address. */
export function relyingParty(svc: AdminServices): { id: string; name: string; origin: string } {
  const url = new URL(svc.config.publicSiteUrl);
  return { id: url.hostname, name: 'Allovity Admin', origin: url.origin };
}

export async function listPasskeys(db: Queryable, userId: string): Promise<PasskeyRow[]> {
  const result = await db.query(
    `SELECT id, name, device_type, backed_up, created_at, last_used_at
     FROM admin_passkeys WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    deviceType: row.device_type as string,
    backedUp: row.backed_up as boolean,
    createdAt: row.created_at as Date,
    lastUsedAt: (row.last_used_at as Date | null) ?? null,
  }));
}

export async function deletePasskey(db: Queryable, userId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const result = await db.query('DELETE FROM admin_passkeys WHERE id = $1 AND user_id = $2', [
    id,
    userId,
  ]);
  return (result.rowCount ?? 0) === 1;
}

export async function pruneChallenges(db: Queryable): Promise<number> {
  const result = await db.query('DELETE FROM admin_webauthn_challenges WHERE expires_at < now()');
  return result.rowCount ?? 0;
}

async function saveChallenge(
  db: Queryable,
  loaded: LoadedSession,
  purpose: PasskeyPurpose,
  challenge: string,
  now: number,
): Promise<void> {
  await db.query('DELETE FROM admin_webauthn_challenges WHERE session_id = $1 AND purpose = $2', [
    loaded.session.id,
    purpose,
  ]);
  await db.query(
    `INSERT INTO admin_webauthn_challenges (user_id, session_id, purpose, challenge, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [loaded.user.id, loaded.session.id, purpose, challenge, new Date(now + CHALLENGE_TTL_MS)],
  );
}

/** A challenge works once, for the session that asked for it, and only while it is fresh. */
async function takeChallenge(
  db: Queryable,
  loaded: LoadedSession,
  purpose: PasskeyPurpose,
  now: number,
): Promise<string | null> {
  const result = await db.query(
    `DELETE FROM admin_webauthn_challenges
     WHERE session_id = $1 AND user_id = $2 AND purpose = $3 AND expires_at > $4
     RETURNING challenge`,
    [loaded.session.id, loaded.user.id, purpose, new Date(now)],
  );
  return (result.rows[0]?.challenge as string | undefined) ?? null;
}

/** Parses the JSON a form carried. Anything unexpected returns null. */
function parseResponse(raw: string): Record<string, unknown> | null {
  if (!raw || raw.length > MAX_RESPONSE_CHARS) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    return typeof record.id === 'string' && record.type === 'public-key' ? record : null;
  } catch {
    return null;
  }
}

/* Registration -------------------------------------------------------------------------- */

export async function startRegistration(
  svc: AdminServices,
  loaded: LoadedSession,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const rp = relyingParty(svc);
  const existing = await svc.pool.query(
    'SELECT credential_id, transports FROM admin_passkeys WHERE user_id = $1',
    [loaded.user.id],
  );
  const options = await generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: loaded.user.email,
    userDisplayName: loaded.user.displayName,
    userID: new TextEncoder().encode(loaded.user.id),
    attestationType: 'none',
    excludeCredentials: existing.rows.map((row) => ({
      id: row.credential_id as string,
      transports: (row.transports as string) ? (row.transports as string).split(',') : undefined,
    })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
  });
  await saveChallenge(svc.pool, loaded, 'register', options.challenge, svc.now());
  return options;
}

export type RegisterResult =
  { ok: true; passkey: { id: string; name: string } } | { ok: false; message: string };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F]/g;

const cleanName = (raw: string): string =>
  raw.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

export async function finishRegistration(
  svc: AdminServices,
  loaded: LoadedSession,
  rawResponse: string,
  rawName: string,
): Promise<RegisterResult> {
  const name = cleanName(rawName) || 'Passkey';
  const response = parseResponse(rawResponse);
  if (!response)
    return { ok: false, message: 'The passkey response was not understood. Try again.' };
  if (loaded.user.passkeyCount >= MAX_PASSKEYS) {
    return {
      ok: false,
      message: `You can register up to ${MAX_PASSKEYS} passkeys. Remove one first.`,
    };
  }
  const challenge = await takeChallenge(svc.pool, loaded, 'register', svc.now());
  if (!challenge) return { ok: false, message: 'That request expired. Start again.' };
  const rp = relyingParty(svc);
  try {
    const verified = await verifyRegistrationResponse({
      response: response as unknown as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
    if (!verified.verified) return { ok: false, message: 'The passkey could not be verified.' };
    const { credential, credentialDeviceType, credentialBackedUp } = verified.registrationInfo;
    const inserted = await svc.pool.query(
      `INSERT INTO admin_passkeys
         (user_id, credential_id, public_key, counter, transports, device_type, backed_up, name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (credential_id) DO NOTHING
       RETURNING id`,
      [
        loaded.user.id,
        credential.id,
        Buffer.from(credential.publicKey),
        credential.counter,
        (credential.transports ?? []).join(','),
        credentialDeviceType,
        credentialBackedUp,
        name,
      ],
    );
    if (!inserted.rows[0]) return { ok: false, message: 'That passkey is already registered.' };
    return { ok: true, passkey: { id: inserted.rows[0].id as string, name } };
  } catch {
    return {
      ok: false,
      message:
        'The passkey could not be verified. Use the site address that is set as the public site, then try again.',
    };
  }
}

/* Using a passkey ----------------------------------------------------------------------- */

export async function startAuthentication(
  svc: AdminServices,
  loaded: LoadedSession,
  purpose: 'sign-in' | 'confirm',
): Promise<PublicKeyCredentialRequestOptionsJSON | null> {
  const rows = await svc.pool.query(
    'SELECT credential_id, transports FROM admin_passkeys WHERE user_id = $1',
    [loaded.user.id],
  );
  if (rows.rows.length === 0) return null;
  const options = await generateAuthenticationOptions({
    rpID: relyingParty(svc).id,
    userVerification: 'required',
    allowCredentials: rows.rows.map((row) => ({
      id: row.credential_id as string,
      transports: (row.transports as string) ? (row.transports as string).split(',') : undefined,
    })),
  });
  await saveChallenge(svc.pool, loaded, purpose, options.challenge, svc.now());
  return options;
}

/** True only when a fresh challenge for this session was signed by one of the person's own passkeys. */
export async function finishAuthentication(
  svc: AdminServices,
  loaded: LoadedSession,
  purpose: 'sign-in' | 'confirm',
  rawResponse: string,
): Promise<boolean> {
  const response = parseResponse(rawResponse);
  if (!response) return false;
  const challenge = await takeChallenge(svc.pool, loaded, purpose, svc.now());
  if (!challenge) return false;
  const row = await svc.pool.query(
    `SELECT id, credential_id, public_key, counter, transports FROM admin_passkeys
     WHERE user_id = $1 AND credential_id = $2`,
    [loaded.user.id, response.id as string],
  );
  const stored = row.rows[0];
  if (!stored) return false;
  const rp = relyingParty(svc);
  try {
    const verified = await verifyAuthenticationResponse({
      response: response as unknown as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
      credential: {
        id: stored.credential_id as string,
        publicKey: new Uint8Array(stored.public_key as Buffer),
        counter: Number(stored.counter),
        transports: (stored.transports as string)
          ? ((stored.transports as string).split(',') as never)
          : undefined,
      },
    });
    if (!verified.verified) return false;
    // The counter only ever moves forward, so a cloned authenticator that replays is noticed.
    const updated = await svc.pool.query(
      `UPDATE admin_passkeys SET counter = $3, last_used_at = now()
       WHERE id = $1 AND user_id = $2 AND counter <= $3`,
      [stored.id, loaded.user.id, verified.authenticationInfo.newCounter],
    );
    return (updated.rowCount ?? 0) === 1;
  } catch {
    return false;
  }
}
