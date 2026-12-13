import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT_DIR } from '../lib/paths.js';

/** The only animation files the site will serve, one per page. */
export const ANIMATIONS = ['maintenance', 'not-found'] as const;
export type AnimationName = (typeof ANIMATIONS)[number];

export const ANIMATIONS_DIR = join(ROOT_DIR, 'public', 'animations');
const CACHE_MS = 30_000;
const MAX_BYTES = 1024 * 1024;

const seen = new Map<string, { at: number; found: boolean }>();

export const isAnimationName = (value: string): value is AnimationName =>
  (ANIMATIONS as readonly string[]).includes(value);

/** The address of the owner's Lottie file for a page, or null when none was added. */
export async function animationUrl(name: AnimationName, now = Date.now()): Promise<string | null> {
  const hit = seen.get(name);
  if (hit && now - hit.at < CACHE_MS) return hit.found ? `/animations/${name}.json` : null;
  let found = false;
  try {
    const info = await stat(join(ANIMATIONS_DIR, `${name}.json`));
    found = info.isFile() && info.size > 0 && info.size <= MAX_BYTES;
  } catch {
    found = false;
  }
  seen.set(name, { at: now, found });
  return found ? `/animations/${name}.json` : null;
}
