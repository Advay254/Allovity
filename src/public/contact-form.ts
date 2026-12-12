import { hmacHex, safeEqual } from '../security/crypto.js';

const MIN_AGE_MS = 2_500;
const MAX_AGE_MS = 4 * 60 * 60_000;

/**
 * A signed, time-stamped form token. The public site sets no cookies, so the contact form
 * cannot use a cookie-bound token. This one proves the form came from this site recently,
 * and a minimum age turns away bots that submit instantly. Same-origin checks add the rest.
 */
export function issueFormToken(key: Buffer, now = Date.now()): string {
  return `${now}.${hmacHex(key, `contact|${now}`)}`;
}

export function checkFormToken(key: Buffer, token: unknown, now = Date.now()): boolean {
  if (typeof token !== 'string') return false;
  const [stamp, mac] = token.split('.');
  const issued = Number(stamp);
  if (!mac || !Number.isFinite(issued)) return false;
  const age = now - issued;
  if (age < MIN_AGE_MS || age > MAX_AGE_MS) return false;
  return safeEqual(mac, hmacHex(key, `contact|${issued}`));
}
