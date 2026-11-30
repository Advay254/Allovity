import { VARIANT_NAMES, variantKey } from './types.js';

/** Every key an asset could have, whether or not its rows were written. */
export function possibleKeysFor(id: string): string[] {
  return VARIANT_NAMES.map((name) => variantKey(id, name));
}
