import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from '../lib/logger.js';
import {
  footerGroups,
  headerCta,
  primaryNav,
  type NavItem,
  type SectionFlags,
} from '../config/nav.js';
import { renderPage } from './render.js';

export interface NotFoundHooks {
  /** The live site settings, or null when they cannot be read. */
  loadFlags?: () => Promise<{ site: object; flags: SectionFlags } | null>;
  /** Called once per missing page. Must not throw. */
  onMissing?: (req: Parameters<RequestHandler>[0]) => void;
  /** Where a Lottie file for this page lives, if the owner added one. */
  animation?: () => Promise<string | null>;
}

const SECTION_ICONS: Record<string, string> = {
  '/services': 'layers',
  '/products': 'package',
  '/open-source': 'git-branch',
  '/about': 'users',
  '/updates': 'newspaper',
  '/contact': 'mail',
};

/** The 404 page: HTTP 404, noindex, a link to every section that exists right now. */
export function createNotFoundHandler(hooks: NotFoundHooks = {}): RequestHandler {
  return (req, res, next) => {
    (async () => {
      res.status(404).setHeader('Cache-Control', 'no-store');
      let flags: SectionFlags = { products: false, openSource: false, updates: false };
      try {
        const loaded = await hooks.loadFlags?.();
        if (loaded) {
          flags = loaded.flags;
          Object.assign(res.locals, {
            site: { ...res.locals.site, ...loaded.site },
            nav: primaryNav(flags),
            headerCta,
            footerGroups: footerGroups(flags),
          });
        }
      } catch {
        // The page still works with the built-in navigation.
      }
      try {
        hooks.onMissing?.(req);
      } catch {
        // Measurement must never change the page.
      }
      const links: Array<NavItem & { icon: string }> = [
        ...primaryNav(flags),
        { label: 'Contact', href: '/contact' },
      ].map((item) => ({ ...item, icon: SECTION_ICONS[item.href] ?? 'arrow-right' }));
      const animation = (await hooks.animation?.().catch(() => null)) ?? null;
      await renderPage(
        req,
        res,
        'pages/404',
        {
          pageId: 'not-found',
          title: 'Page not found',
          description: 'This page does not exist.',
          noindex: true,
          pageScript: 'pages/status.js',
        },
        { links, animation },
      );
    })().catch(next);
  };
}

/** The plain 404 with no extras, kept for callers that do not have the site services. */
export const notFoundHandler: RequestHandler = createNotFoundHandler();

function clientErrorStatus(error: unknown): number | undefined {
  const status =
    (error as { status?: unknown; statusCode?: unknown })?.status ??
    (error as { statusCode?: unknown })?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

/**
 * Visitors only ever see a generic page and a request reference. Details, including
 * stack traces and SQL errors, go to the server log.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const log = (res.locals.log as Logger | undefined) ?? logger;
    const clientStatus = clientErrorStatus(error);
    const status = clientStatus ?? 500;

    if (clientStatus) {
      log.warn('Request rejected', { status, err: error });
    } else {
      log.error('Unhandled error', { err: error, method: req.method });
    }

    res.status(status).setHeader('Cache-Control', 'no-store');
    const copy = clientStatus
      ? {
          code: status,
          heading: 'That request could not be processed.',
          message: 'Check the address and try again.',
        }
      : {
          code: 500,
          heading: 'Something broke on our side.',
          message: 'The problem has been logged. Try again in a moment.',
        };

    renderPage(
      req,
      res,
      'pages/500',
      {
        pageId: 'error',
        title: 'Something went wrong',
        description: 'An error occurred while loading this page.',
        noindex: true,
      },
      copy,
    ).catch((renderError: unknown) => {
      log.error('Error page failed to render', { err: renderError });
      if (!res.headersSent) res.type('text/plain').send('Something went wrong.');
    });
  };
}
