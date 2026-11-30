import { KEY_PREFIX, type VariantName } from './types.js';

/** The address of one variant. Public address when set, otherwise the site's own route. */
export function variantAddress(publicUrl: string, id: string, name: VariantName): string {
  return publicUrl ? `${publicUrl}/${KEY_PREFIX}/${id}/${name}.webp` : `/media/${id}/${name}.webp`;
}

export interface ImageView {
  id: string;
  alt: string;
  decorative: boolean;
  width: number;
  height: number;
  dominant: string;
  variants: Array<{ name: VariantName; width: number }>;
}

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface ImageTagOptions {
  /** The sizes attribute. Default is the full width of the screen. */
  sizes?: string;
  /** A priority image is not lazy loaded and gets high fetch priority. */
  priority?: boolean;
  className?: string;
}

/**
 * A responsive image tag: a srcset from the available variants, width and height to avoid
 * layout shift, the dominant colour as a placeholder (applied by media/placeholder.js), and the alt text (empty for decorative
 * images). The result is safe to print without further escaping.
 */
export function imageTag(
  publicUrl: string,
  image: ImageView,
  options: ImageTagOptions = {},
): string {
  const sorted = [...image.variants].sort((a, b) => a.width - b.width);
  const srcset = sorted
    .map((v) => `${variantAddress(publicUrl, image.id, v.name)} ${v.width}w`)
    .join(', ');
  const fallback = sorted.find((v) => v.width >= 960) ??
    sorted[sorted.length - 1] ?? { name: 'original' as const };
  const alt = image.decorative ? '' : image.alt;
  const attrs = [
    `src="${escapeHtml(variantAddress(publicUrl, image.id, fallback.name))}"`,
    srcset ? `srcset="${escapeHtml(srcset)}"` : '',
    `sizes="${escapeHtml(options.sizes ?? '100vw')}"`,
    `width="${image.width}"`,
    `height="${image.height}"`,
    `alt="${escapeHtml(alt)}"`,
    // The content security policy has no inline styles, so the placeholder colour travels as
    // data and media/placeholder.js applies it from the script file.
    `data-placeholder="${/^#[0-9a-f]{6}$/.test(image.dominant) ? image.dominant : '#e5e7eb'}"`,
    options.priority ? 'fetchpriority="high"' : 'loading="lazy"',
    'decoding="async"',
    options.className ? `class="${escapeHtml(options.className)}"` : '',
  ].filter(Boolean);
  return `<img ${attrs.join(' ')}>`;
}
