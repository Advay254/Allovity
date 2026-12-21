import { PH_BOLD, PH_DUOTONE, PH_LEGACY, PH_LIBRARY, type LibraryIcon } from './phosphor-data.js';

export type { LibraryIcon };
export { PH_LIBRARY };

/** Shown when a saved icon name is unknown: a plain, neutral glyph, never an error page. */
export const FALLBACK_ICON = 'squares-four';

/** Names an editor may save: the whole library plus every old name, which maps onto it. */
export const ICON_CHOICES: readonly string[] = [
  ...new Set([...PH_LIBRARY.map((i) => i.name), ...Object.keys(PH_LEGACY)]),
];

export function isKnownIcon(name: string): boolean {
  return name in PH_DUOTONE || name in PH_LEGACY;
}

/** A saved name (new or old) to a duotone symbol id. Unknown names get the fallback. */
export function resolveFeature(name: string): string {
  if (name in PH_DUOTONE) return name;
  const mapped = PH_LEGACY[name];
  if (mapped && mapped in PH_DUOTONE) return mapped;
  return FALLBACK_ICON;
}

function resolveUi(name: string): { weight: 'bold' | 'duotone'; key: string } {
  const mapped = PH_LEGACY[name] ?? name;
  if (mapped in PH_BOLD) return { weight: 'bold', key: mapped };
  if (name in PH_BOLD) return { weight: 'bold', key: name };
  return { weight: 'duotone', key: resolveFeature(name) };
}

const clean = (cls: string): string => cls.replace(/[^A-Za-z0-9 _:./[\]-]/g, '');
const svg = (id: string, cls: string): string =>
  `<svg viewBox="0 0 256 256" fill="currentColor" class="ph ${clean(cls)}" aria-hidden="true" focusable="false"><use href="#${id}"/></svg>`;

export interface IconSet {
  /** A feature, service or step icon, duotone. */
  pico: (name: string, className?: string) => string;
  /** A control glyph such as an arrow or a close mark, bold. */
  pui: (name: string, className?: string) => string;
  /** The sprite holding exactly the symbols this page used, or an empty string. */
  sprite: () => string;
}

/** One per request: it remembers which icons the page used, so the sprite carries only those. */
export function createIconSet(): IconSet {
  const duo = new Set<string>();
  const bold = new Set<string>();
  return {
    pico(name, className = '') {
      const key = resolveFeature(name);
      duo.add(key);
      return svg(`ph-${key}`, className);
    },
    pui(name, className = '') {
      const r = resolveUi(name);
      (r.weight === 'bold' ? bold : duo).add(r.key);
      return svg(r.weight === 'bold' ? `phb-${r.key}` : `ph-${r.key}`, className);
    },
    sprite() {
      if (duo.size === 0 && bold.size === 0) return '';
      const parts: string[] = [];
      for (const k of duo) parts.push(`<symbol id="ph-${k}" viewBox="0 0 256 256">${PH_DUOTONE[k]}</symbol>`);
      for (const k of bold) parts.push(`<symbol id="phb-${k}" viewBox="0 0 256 256">${PH_BOLD[k]}</symbol>`);
      return `<svg class="ph-sprite" hidden aria-hidden="true" width="0" height="0">${parts.join('')}</svg>`;
    },
  };
}

/** The whole library as a sprite, for the admin icon picker only. */
export function librarySprite(): string {
  const parts = PH_LIBRARY.map(
    (i) => `<symbol id="ph-${i.name}" viewBox="0 0 256 256">${PH_DUOTONE[i.name]}</symbol>`,
  );
  return `<svg class="ph-sprite" hidden aria-hidden="true" width="0" height="0">${parts.join('')}</svg>`;
}
