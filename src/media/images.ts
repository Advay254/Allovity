import sharp, { type Metadata, type Sharp } from 'sharp';
import { AVATAR_SIZES, ORIGINAL_MAX_SIDE, VARIANT_WIDTHS, type VariantName } from './types.js';

// Small hosts: no internal cache, few threads. Memory is released after each image.
sharp.cache(false);
sharp.concurrency(2);

export type ImageKind = 'jpeg' | 'png' | 'webp' | 'avif';

/** Largest width or height accepted, whatever the pixel count. */
export const MAX_SIDE = 16_000;

export class ImageError extends Error {
  constructor(
    readonly code:
      'unsupported' | 'corrupt' | 'too_many_pixels' | 'too_wide' | 'animated' | 'empty',
    message: string,
  ) {
    super(message);
    this.name = 'ImageError';
  }
}

/** Identifies the file by its first bytes. The name and the claimed type are never used. */
export function sniff(bytes: Buffer): ImageKind | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'jpeg';
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  if (bytes.length >= 16 && bytes.subarray(4, 8).toString('latin1') === 'ftyp') {
    const boxSize = bytes.readUInt32BE(0);
    const end = Math.min(bytes.length, boxSize >= 16 && boxSize <= 256 ? boxSize : 32);
    const brands = [bytes.subarray(8, 12).toString('latin1')];
    for (let at = 16; at + 4 <= end; at += 4)
      brands.push(bytes.subarray(at, at + 4).toString('latin1'));
    if (brands.some((brand) => brand === 'avif' || brand === 'avis')) return 'avif';
  }
  return null;
}

export const MESSAGES = {
  unsupported: 'Only JPEG, PNG, WebP and AVIF images can be uploaded.',
  corrupt: 'That file could not be read as an image. It may be damaged or incomplete.',
  too_many_pixels: 'That image has too many pixels. Resize it and try again.',
  too_wide: 'That image is too wide or too tall. Resize it and try again.',
  animated: 'Animated images are not supported. Upload a still image.',
  empty: 'That file is empty.',
} as const;

export interface Inspected {
  width: number;
  height: number;
}

/** Reads only the image header, so a tiny file that expands hugely is refused cheaply. */
export async function inspect(bytes: Buffer, maxPixels: number): Promise<Inspected> {
  if (bytes.length === 0) throw new ImageError('empty', MESSAGES.empty);
  let meta: Metadata;
  try {
    meta = await sharp(bytes, { limitInputPixels: false, failOn: 'error' }).metadata();
  } catch {
    throw new ImageError('corrupt', MESSAGES.corrupt);
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 1 || height < 1) throw new ImageError('corrupt', MESSAGES.corrupt);
  if ((meta.pages ?? 1) > 1) throw new ImageError('animated', MESSAGES.animated);
  if (width > MAX_SIDE || height > MAX_SIDE) throw new ImageError('too_wide', MESSAGES.too_wide);
  if (width * height > maxPixels) throw new ImageError('too_many_pixels', MESSAGES.too_many_pixels);
  return { width, height };
}

export interface ProcessedVariant {
  name: VariantName;
  width: number;
  height: number;
  bytes: Buffer;
}

export interface Processed {
  variants: ProcessedVariant[];
  /** Dimensions of the largest variant. */
  width: number;
  height: number;
  dominant: string;
}

const hexByte = (n: number): string =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0');

/**
 * Re-encodes the image. The original upload is never kept: orientation is applied,
 * every kind of metadata (including location data) is dropped, and every variant is
 * a fresh WebP made by this server. Variants are never enlarged.
 */
export async function processImage(bytes: Buffer, maxPixels: number): Promise<Processed> {
  const open = () =>
    sharp(bytes, { limitInputPixels: maxPixels, failOn: 'error', sequentialRead: true }).rotate();
  try {
    const meta = await sharp(bytes, { limitInputPixels: maxPixels, failOn: 'error' }).metadata();
    const swapped = (meta.orientation ?? 1) >= 5;
    const sourceWidth = (swapped ? meta.height : meta.width) ?? 0;

    const encode = async (pipeline: Sharp, quality: number) => {
      const { data, info } = await pipeline
        .webp({ quality, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      return { bytes: data, width: info.width, height: info.height };
    };

    const variants: ProcessedVariant[] = [];
    for (const width of VARIANT_WIDTHS) {
      if (width > sourceWidth) continue;
      const out = await encode(open().resize({ width, withoutEnlargement: true }), 80);
      variants.push({ name: `w${width}` as VariantName, ...out });
    }
    const original = await encode(
      open().resize({
        width: ORIGINAL_MAX_SIDE,
        height: ORIGINAL_MAX_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      }),
      85,
    );
    variants.push({ name: 'original', ...original });

    const smallest = (variants[0] as ProcessedVariant).bytes;
    const stats = await sharp(smallest).resize(32, 32, { fit: 'inside' }).stats();
    const { r, g, b } = stats.dominant;
    return {
      variants,
      width: original.width,
      height: original.height,
      dominant: `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`,
    };
  } catch (error) {
    if (error instanceof ImageError) throw error;
    const message = String((error as Error)?.message ?? '');
    if (/pixel limit|exceeds/i.test(message))
      throw new ImageError('too_many_pixels', MESSAGES.too_many_pixels);
    throw new ImageError('corrupt', MESSAGES.corrupt);
  }
}

export interface ProcessedAvatar {
  variants: ProcessedVariant[];
  dominant: string;
}

/**
 * A profile picture: the image is cropped to a centred square, then made into two small WebP
 * sizes. Orientation is applied and all metadata is dropped, as for library images.
 */
export async function processAvatar(bytes: Buffer, maxPixels: number): Promise<ProcessedAvatar> {
  try {
    const variants: ProcessedVariant[] = [];
    for (const { name, side } of AVATAR_SIZES) {
      const { data, info } = await sharp(bytes, {
        limitInputPixels: maxPixels,
        failOn: 'error',
        sequentialRead: true,
      })
        .rotate()
        .resize(side, side, { fit: 'cover', position: 'centre', withoutEnlargement: false })
        .webp({ quality: 82, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      variants.push({ name, width: info.width, height: info.height, bytes: data });
    }
    const stats = await sharp((variants[variants.length - 1] as ProcessedVariant).bytes).stats();
    const { r, g, b } = stats.dominant;
    return { variants, dominant: `#${hexByte(r)}${hexByte(g)}${hexByte(b)}` };
  } catch (error) {
    if (error instanceof ImageError) throw error;
    const message = String((error as Error)?.message ?? '');
    if (/pixel limit|exceeds/i.test(message))
      throw new ImageError('too_many_pixels', MESSAGES.too_many_pixels);
    throw new ImageError('corrupt', MESSAGES.corrupt);
  }
}
