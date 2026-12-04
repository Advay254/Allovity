/** The only variant names that exist. Anything else is refused before any lookup. */
export const VARIANT_NAMES = ['w480', 'w960', 'w1600', 'original', 'a64', 'a192'] as const;
export type VariantName = (typeof VARIANT_NAMES)[number];
export const VARIANT_WIDTHS = [480, 960, 1600] as const;
export const ORIGINAL_MAX_SIDE = 2400;
/** Profile pictures are square crops in two sizes. */
export const AVATAR_SIZES = [
  { name: 'a192', side: 192 },
  { name: 'a64', side: 64 },
] as const;

/** Every object of the library lives under this folder in the bucket, and nowhere else. */
export const KEY_PREFIX = 'allovity-media';

export const isVariantName = (value: string): value is VariantName =>
  (VARIANT_NAMES as readonly string[]).includes(value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isAssetId = (value: string): boolean => UUID.test(value);

export function variantKey(assetId: string, name: VariantName): string {
  return `${KEY_PREFIX}/${assetId}/${name}.webp`;
}

/** What the owner configured. The secret is never part of this shape. */
export interface MediaSettingsView {
  enabled: boolean;
  endpoint: string;
  accessKeyId: string;
  hasSecret: boolean;
  bucket: string;
  region: string;
  publicUrl: string;
  pathStyle: boolean;
  maxFileMb: number;
  totalMb: number;
}

/** In-memory settings including the decrypted secret. Never leaves the server process. */
export interface MediaSettings extends MediaSettingsView {
  secretKey: string | null;
}

export const DEFAULT_SETTINGS: MediaSettings = {
  enabled: false,
  endpoint: '',
  accessKeyId: '',
  hasSecret: false,
  secretKey: null,
  bucket: '',
  region: 'auto',
  publicUrl: '',
  pathStyle: false,
  maxFileMb: 10,
  totalMb: 1000,
};

export function isConfigured(settings: MediaSettings): boolean {
  return (
    settings.endpoint !== '' &&
    settings.accessKeyId !== '' &&
    settings.secretKey !== null &&
    settings.bucket !== '' &&
    settings.region !== ''
  );
}
