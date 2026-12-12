import type pg from 'pg';
import { variantsFor } from '../media/assets.js';
import type { MediaServices } from '../media/services.js';
import { isConfigured, isAssetId } from '../media/types.js';
import { imageTag, variantAddress, type ImageTagOptions, type ImageView } from '../media/urls.js';

type Db = Pick<pg.Pool, 'query'>;

export interface PublicImages {
  html(id: string, options?: ImageTagOptions): string;
  /** An absolute-able address for sharing: the largest variant, with its size. */
  share(id: string): { path: string; width: number; height: number } | null;
}

const EMPTY: PublicImages = { html: () => '', share: () => null };

/** Whether stored images can be served at all: storage is switched on and complete. */
function servable(media: MediaServices | null): media is MediaServices {
  if (!media) return false;
  const settings = media.settings.get();
  return settings.enabled && isConfigured(settings);
}

/**
 * Loads the images a page uses in one query. Only images that are ready and in the library
 * are used. The result prints responsive image tags and never fails: a missing image is
 * simply left out.
 */
export async function loadImages(
  db: Db,
  media: MediaServices | null,
  ids: ReadonlyArray<string | null | undefined>,
): Promise<PublicImages> {
  if (!servable(media)) return EMPTY;
  const wanted = [...new Set(ids.filter((id): id is string => !!id && isAssetId(id)))];
  if (wanted.length === 0) return EMPTY;
  const assets = await db.query(
    `SELECT id, alt_text, decorative, width, height, dominant_color
     FROM media_assets WHERE id = ANY($1::uuid[]) AND state = 'ready' AND purpose = 'library'`,
    [wanted],
  );
  const variants = await variantsFor(db, wanted);
  const views = new Map<string, ImageView>();
  for (const row of assets.rows) {
    const list = variants.get(row.id as string) ?? [];
    if (list.length === 0) continue;
    views.set(row.id as string, {
      id: row.id as string,
      alt: row.alt_text as string,
      decorative: row.decorative as boolean,
      width: row.width as number,
      height: row.height as number,
      dominant: row.dominant_color as string,
      variants: list.map((v) => ({ name: v.name, width: v.width })),
    });
  }
  const publicUrl = media.settings.get().publicUrl;
  return {
    html(id, options) {
      const view = views.get(id);
      return view ? imageTag(publicUrl, view, options) : '';
    },
    share(id) {
      const view = views.get(id);
      if (!view) return null;
      const largest = [...view.variants].sort((a, b) => b.width - a.width)[0];
      if (!largest) return null;
      const scale = largest.width / view.width;
      return {
        path: variantAddress(publicUrl, id, largest.name),
        width: largest.width,
        height: Math.max(1, Math.round(view.height * scale)),
      };
    },
  };
}
