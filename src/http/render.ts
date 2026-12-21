import type { Request, RequestHandler, Response } from 'express';
import { footerGroups, headerCta, primaryNav } from '../config/nav.js';
import type { AppConfig } from '../config/env.js';
import { site } from '../config/site.js';
import type { AssetResolver } from '../lib/assets.js';
import { icon } from '../lib/icons.js';
import { createIconSet, librarySprite } from '../lib/phosphor.js';

export interface PageMeta {
  /** Stable identifier written to <body data-page>. */
  pageId: string;
  title?: string;
  description?: string;
  /** Path such as "/". Omit for pages that must not have a canonical link. */
  canonicalPath?: string;
  /** Path of a social image, for example an asset URL. Defaults to the site image. */
  image?: string;
  noindex?: boolean;
  /** Neighbouring pages of a paged list, for search engines. */
  prevPath?: string;
  nextPath?: string;
  /** Open Graph type. Articles also set published and modified. */
  ogType?: 'website' | 'article';
  published?: Date;
  modified?: Date;
  imageWidth?: number;
  imageHeight?: number;
  imageAlt?: string;
  /** Structured data objects, printed as one JSON-LD block. */
  jsonLd?: object[];
  /** Logical asset name of a page script, for example "pages/home.js". */
  pageScript?: string;
  /** More page scripts, loaded in order after the first. */
  extraScript?: string | string[];
}

/** Template helpers and shared data available to every view. */
export function templateLocals(config: AppConfig, asset: AssetResolver): RequestHandler {
  const absoluteUrl = (path: string): string =>
    new URL(path, `${config.publicSiteUrl}/`).toString();
  return (_req, res, next) => {
    const icons = createIconSet();
    let libraryOut = false;
    Object.assign(res.locals, {
      pico: icons.pico,
      pui: icons.pui,
      iconSprite: icons.sprite,
      /** The full library, once per page, for the admin icon picker. */
      iconLibrarySprite: (): string => {
        if (libraryOut) return '';
        libraryOut = true;
        return librarySprite();
      },
      site: { ...site, introduction: '', footerText: '', contactEmail: '', social: [] },
      asset,
      icon,
      absoluteUrl,
      nav: primaryNav({ products: false, openSource: false, updates: false }),
      headerCta,
      footerGroups: footerGroups({ products: false, openSource: false, updates: false }),
      jsonLdText: (data: object[]): string =>
        JSON.stringify(data.length === 1 ? data[0] : data).replace(/</g, '\\u003c'),
      year: new Date().getFullYear(),
      /** The visit counter tag. Set per page by the public router, null everywhere else. */
      analytics: null,
      /** The assistant widget tag. Set per page by the public router. */
      assistant: null,
    });
    next();
  };
}

function renderView(res: Response, view: string, data: Record<string, unknown>): Promise<string> {
  return new Promise((resolve, reject) => {
    res.render(view, data, (error: Error | null, html?: string) =>
      error || html === undefined ? reject(error ?? new Error('Empty render')) : resolve(html),
    );
  });
}

/**
 * Renders a page view inside a layout. EJS has no layouts, so the page is rendered
 * to a string first and then passed to the layout as `body`.
 */
export async function renderPage(
  _req: Request,
  res: Response,
  view: string,
  meta: PageMeta,
  data: Record<string, unknown> = {},
  layout = 'layout',
): Promise<void> {
  const body = await renderView(res, view, { ...data, meta });
  const html = await renderView(res, layout, { ...data, meta, body });
  res.type('html').send(html);
}
