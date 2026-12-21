import { describe, expect, it } from 'vitest';
import { checkField } from '../src/content/validate.js';
import {
  createIconSet,
  FALLBACK_ICON,
  ICON_CHOICES,
  isKnownIcon,
  librarySprite,
  PH_LIBRARY,
  resolveFeature,
} from '../src/lib/phosphor.js';
import { PH_DUOTONE, PH_LEGACY } from '../src/lib/phosphor-data.js';

describe('icon library', () => {
  it('has at least 120 distinct, searchable icons, each with a drawing', () => {
    const names = PH_LIBRARY.map((i) => i.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThanOrEqual(120);
    for (const i of PH_LIBRARY) {
      expect(PH_DUOTONE[i.name], i.name).toBeTruthy();
      expect(i.label.length).toBeGreaterThan(0);
      expect(i.keywords.length).toBeGreaterThan(1);
    }
  });

  it('keeps every old saved icon name working through the mapping', () => {
    for (const [old, target] of Object.entries(PH_LEGACY)) {
      expect(isKnownIcon(old), old).toBe(true);
      // A feature icon resolves to a drawing that exists, or to the neutral fallback.
      expect(PH_DUOTONE[resolveFeature(old)], `${old} -> ${target}`).toBeTruthy();
    }
    expect(resolveFeature('workflow')).toBe('flow-arrow');
    expect(resolveFeature('zap')).toBe('lightning');
    expect(resolveFeature('no-such-icon')).toBe(FALLBACK_ICON);
    expect(PH_DUOTONE[FALLBACK_ICON]).toBeTruthy();
  });

  it('accepts new and old names in the admin field and rejects anything else', () => {
    const field = { name: 'icon', label: 'Icon', kind: 'icon', required: true } as never;
    expect(checkField(field, 'rocket-launch').error).toBeNull();
    expect(checkField(field, 'workflow').error).toBeNull();
    expect(checkField(field, '<script>').error).not.toBeNull();
    expect(checkField(field, 'nope').error).not.toBeNull();
    expect(ICON_CHOICES.length).toBeGreaterThanOrEqual(PH_LIBRARY.length);
  });
});

describe('page sprite', () => {
  it('carries only the symbols a page used, as a CSP-safe reference', () => {
    const set = createIconSet();
    const markup = set.pico('rocket-launch', 'h-6 w-6') + set.pui('arrow-right', 'h-5 w-5');
    expect(markup).toContain('<use href="#ph-rocket-launch"/>');
    expect(markup).toContain('#phb-arrow-right');
    expect(markup).not.toMatch(/\bstyle=|<script|onload|javascript:/i);
    const sprite = set.sprite();
    expect(sprite.match(/<symbol /g)).toHaveLength(2);
    expect(sprite).toContain('hidden');
    expect(createIconSet().sprite()).toBe('');
  });

  it('cleans a class name and never prints an unknown icon name', () => {
    const set = createIconSet();
    const out = set.pico('"><img src=x onerror=alert(1)>', 'a"b<c');
    expect(out).not.toContain('<img');
    expect(out).toContain(`#ph-${FALLBACK_ICON}`);
    expect(out).not.toContain('"b<c');
  });

  it('keeps the whole-library sprite for the admin picker only', () => {
    expect(librarySprite().match(/<symbol /g)).toHaveLength(PH_LIBRARY.length);
    expect(createIconSet().sprite().length).toBeLessThan(10);
  });
});
