import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import type { AppConfig } from '../config/env.js';
import { footerGroups, headerCta, primaryNav } from '../config/nav.js';
import { writeAudit } from '../admin/audit.js';
import { getClientIp, rateLimitKey } from '../lib/client-ip.js';
import type { Logger } from '../lib/logger.js';
import { formBody } from '../http/parsers.js';
import { originAllowed } from '../admin/csrf.js';
import { renderPage, type PageMeta } from '../http/render.js';
import { BUDGETS, NEEDS, checkEnquiry, createEnquiry, recentCount } from '../inbox/enquiries.js';
import type { MediaServices } from '../media/services.js';
import { checkFormToken, issueFormToken } from '../public/contact-form.js';
import { loadImages, type PublicImages } from '../public/images.js';
import { readMaintenance, retryAfterSeconds } from '../public/maintenance.js';
import { animationUrl } from '../public/animations.js';
import type { Analytics } from '../analytics/service.js';
import {
  loadAbout,
  loadHome,
  loadLegal,
  loadOpenSource,
  loadProduct,
  loadProducts,
  loadServices,
  loadSite,
  loadUpdate,
  loadUpdates,
  type SiteInfo,
} from '../public/model.js';
import { seoBuilder } from '../public/seo.js';
import { shorten } from '../public/text.js';
import type pg from 'pg';
import type { RateLimitStore } from '../security/rate-limit-store.js';

export interface PublicDeps {
  config: AppConfig;
  logger: Logger;
  pool: pg.Pool;
  media: MediaServices | null;
  store: RateLimitStore;
  formKey: Buffer;
  analytics: Analytics;
}

const HTML_CACHE = 'public, max-age=0, must-revalidate';

export function publicRouter(deps: PublicDeps): Router {
  const { config, pool, logger, media, store, formKey, analytics } = deps;
  const router = Router();
  const origin = config.publicSiteUrl;

  /** Redirects /about/ to /about, shows the maintenance notice when on, and loads site data. */
  const prepare: RequestHandler = (req, res, next) => {
    (async () => {
      if (
        req.path.length > 1 &&
        req.path.endsWith('/') &&
        (req.method === 'GET' || req.method === 'HEAD')
      ) {
        const query = req.url.slice(req.path.length);
        res.redirect(301, `${req.path.replace(/\/+$/, '')}${query}`);
        return;
      }
      const site = await loadSite(pool);
      Object.assign(res.locals, {
        site: { ...res.locals.site, ...site },
        nav: primaryNav(site.flags),
        headerCta,
        footerGroups: footerGroups(site.flags),
      });
      const maintenance = await readMaintenance(pool);
      if (maintenance.on) {
        res.status(503).setHeader('Retry-After', String(retryAfterSeconds(maintenance)));
        res.setHeader('Cache-Control', 'no-store');
        analytics.events.fire(req, {
          name: 'maintenance_hit',
          url: req.path,
          data: { path: req.path },
        });
        await renderPage(
          req,
          res,
          'pages/maintenance',
          {
            pageId: 'maintenance',
            title: 'We will be right back',
            description: 'The site is briefly down for maintenance.',
            noindex: true,
            pageScript: 'pages/status.js',
          },
          { maintenance, animation: await animationUrl('maintenance') },
        );
        return;
      }
      res.locals.analytics = await analytics.tagFor(req);
      next();
    })().catch(next);
  };

  const siteOf = (res: Response): SiteInfo => res.locals.site as SiteInfo;
  const seo = (res: Response): ReturnType<typeof seoBuilder> => seoBuilder(origin, siteOf(res));

  /** Fills in share image details and renders. */
  async function show(
    req: Request,
    res: Response,
    view: string,
    meta: PageMeta,
    images: PublicImages,
    shareId: string,
    data: Record<string, unknown> = {},
  ): Promise<void> {
    const site = siteOf(res);
    const wanted = shareId || site.shareImageId;
    const share = wanted ? images.share(wanted) : null;
    const full: PageMeta = {
      ...meta,
      ...(share ? { image: share.path, imageWidth: share.width, imageHeight: share.height } : {}),
    };
    if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', HTML_CACHE);
    await renderPage(req, res, view, full, { images, ...data });
  }

  const imagesFor = (ids: Array<string | undefined>, site: SiteInfo): Promise<PublicImages> =>
    loadImages(pool, media, [...ids, site.shareImageId]);

  const get = (
    path: string,
    handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
  ): void => {
    router.get(path, prepare, (req, res, next) => {
      handler(req, res, next).catch(next);
    });
  };

  // ---------------------------------------------------------------------------- home
  get('/', async (req, res) => {
    const site = siteOf(res);
    const [content, services, products, openSource, updates] = await Promise.all([
      loadHome(pool),
      loadServices(pool),
      site.flags.products ? loadProducts(pool) : Promise.resolve([]),
      site.flags.openSource ? loadOpenSource(pool) : Promise.resolve([]),
      loadUpdates(pool),
    ]);
    const featured = products.slice(0, 3);
    const images = await imagesFor([content.shareImageId, ...featured.map((p) => p.imageId)], site);
    const description = content.seoDescription || site.description;
    await show(
      req,
      res,
      'pages/home',
      {
        pageId: 'home',
        ...(content.seoTitle ? { title: content.seoTitle } : {}),
        description,
        canonicalPath: '/',
        pageScript: 'pages/home.js',
        extraScript: 'media/placeholder.js',
        jsonLd: seo(res).home(),
      },
      images,
      content.shareImageId,
      {
        content,
        services,
        featured,
        openSource: openSource.slice(0, 3),
        updates: updates.slice(0, 3),
      },
    );
  });

  // ------------------------------------------------------------------------ services
  get('/services', async (req, res) => {
    const site = siteOf(res);
    const [services, home] = await Promise.all([loadServices(pool), loadHome(pool)]);
    const images = await imagesFor([], site);
    const description =
      'Web applications, automation and integrations, APIs and gateways, AI and chat systems, and maintenance from an independent engineering studio.';
    await show(
      req,
      res,
      'pages/services',
      {
        pageId: 'services',
        title: 'Services',
        description,
        canonicalPath: '/services',
        jsonLd: seo(res).page('CollectionPage', '/services', 'Services', description, [
          { name: 'Services', path: '/services' },
        ]),
      },
      images,
      '',
      { services, lead: home.servicesLead, needs: NEEDS },
    );
  });

  // ------------------------------------------------------------------------ products
  get('/products', async (req, res, next) => {
    const site = siteOf(res);
    if (!site.flags.products) return next();
    const products = await loadProducts(pool);
    const images = await imagesFor(
      products.map((p) => p.imageId),
      site,
    );
    const description = 'Software products built and run by Allovity.';
    await show(
      req,
      res,
      'pages/products',
      {
        pageId: 'products',
        title: 'Products',
        description,
        canonicalPath: '/products',
        extraScript: 'media/placeholder.js',
        jsonLd: seo(res).page('CollectionPage', '/products', 'Products', description, [
          { name: 'Products', path: '/products' },
        ]),
      },
      images,
      '',
      { products },
    );
  });

  get('/products/:slug', async (req, res, next) => {
    const site = siteOf(res);
    if (!site.flags.products) return next();
    const product = await loadProduct(pool, String(req.params.slug ?? ''));
    if (!product) return next();
    const images = await imagesFor([product.imageId, product.shareImageId], site);
    const path = `/products/${product.slug}`;
    const description = product.seoDescription || shorten(product.pitch, 160);
    const share = images.share(product.shareImageId || product.imageId);
    await show(
      req,
      res,
      'pages/product',
      {
        pageId: 'product',
        title: product.seoTitle || product.name,
        description,
        canonicalPath: path,
        extraScript: 'media/placeholder.js',
        jsonLd: seo(res).product({
          path,
          name: product.name,
          description,
          url: product.websiteUrl,
          ...(share ? { image: share.path } : {}),
        }),
      },
      images,
      product.shareImageId || product.imageId,
      { product },
    );
  });

  // ---------------------------------------------------------------------- open source
  get('/open-source', async (req, res, next) => {
    const site = siteOf(res);
    if (!site.flags.openSource) return next();
    const projects = await loadOpenSource(pool);
    const images = await imagesFor([], site);
    const description = 'Open source projects maintained by Allovity.';
    await show(
      req,
      res,
      'pages/open-source',
      {
        pageId: 'open-source',
        title: 'Open source',
        description,
        canonicalPath: '/open-source',
        jsonLd: seo(res).page('CollectionPage', '/open-source', 'Open source', description, [
          { name: 'Open source', path: '/open-source' },
        ]),
      },
      images,
      '',
      { projects },
    );
  });

  // -------------------------------------------------------------------------- about
  get('/about', async (req, res) => {
    const site = siteOf(res);
    const about = await loadAbout(pool);
    const images = await imagesFor([about.founderImageId, about.shareImageId], site);
    const description =
      about.seoDescription ||
      'Allovity is an independent software engineering studio working from Chuka, Kenya, with clients worldwide.';
    await show(
      req,
      res,
      'pages/about',
      {
        pageId: 'about',
        title: about.seoTitle || 'About',
        description,
        canonicalPath: '/about',
        extraScript: 'media/placeholder.js',
        jsonLd: seo(res).page('AboutPage', '/about', 'About', description, [
          { name: 'About', path: '/about' },
        ]),
      },
      images,
      about.shareImageId,
      { about },
    );
  });

  // ------------------------------------------------------------------------- updates
  get('/updates', async (req, res, next) => {
    const updates = await loadUpdates(pool);
    if (updates.length === 0) return next();
    const images = await imagesFor(
      updates.map((u) => u.imageId),
      siteOf(res),
    );
    const description = 'News, releases and notes from the studio.';
    await show(
      req,
      res,
      'pages/updates',
      {
        pageId: 'updates',
        title: 'Updates',
        description,
        canonicalPath: '/updates',
        extraScript: 'media/placeholder.js',
        jsonLd: seo(res).page('CollectionPage', '/updates', 'Updates', description, [
          { name: 'Updates', path: '/updates' },
        ]),
      },
      images,
      '',
      { updates },
    );
  });

  get('/updates/:slug', async (req, res, next) => {
    const update = await loadUpdate(pool, String(req.params.slug ?? ''));
    if (!update) return next();
    const images = await imagesFor([update.imageId, update.shareImageId], siteOf(res));
    const path = `/updates/${update.slug}`;
    const description = update.seoDescription || shorten(update.summary, 160);
    const share = images.share(update.shareImageId || update.imageId);
    await show(
      req,
      res,
      'pages/update',
      {
        pageId: 'update',
        title: update.seoTitle || update.title,
        description,
        canonicalPath: path,
        ogType: 'article',
        published: update.date,
        modified: update.modified,
        extraScript: 'media/placeholder.js',
        jsonLd: seo(res).article({
          path,
          title: update.title,
          description,
          published: update.date,
          modified: update.modified,
          ...(share ? { image: share.path } : {}),
        }),
      },
      images,
      update.shareImageId || update.imageId,
      { update },
    );
  });

  // --------------------------------------------------------------------------- legal
  get('/legal/:slug', async (req, res, next) => {
    const pages = await loadLegal(pool);
    const page = pages.find((entry) => entry.slug === req.params.slug);
    if (!page) return next();
    const images = await imagesFor([], siteOf(res));
    const path = `/legal/${page.slug}`;
    await show(
      req,
      res,
      'pages/legal',
      {
        pageId: 'legal',
        title: page.title,
        description: page.excerpt,
        canonicalPath: path,
        jsonLd: seo(res).page('WebPage', path, page.title, page.excerpt, [
          { name: page.title, path },
        ]),
      },
      images,
      '',
      { page },
    );
  });

  // ------------------------------------------------------------------------- contact
  const contactData = (
    form: { values: Record<string, string>; errors: Record<string, string> },
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    form,
    needs: NEEDS,
    budgets: BUDGETS,
    token: issueFormToken(formKey),
    notice: '',
    ...extra,
  });

  const contactMeta = (res: Response, sent: boolean): PageMeta => {
    const description =
      'Tell us what you want to build. We reply with questions and a clear next step.';
    return {
      pageId: 'contact',
      title: sent ? 'Message received' : 'Start a project',
      description,
      canonicalPath: '/contact',
      noindex: sent,
      pageScript: 'pages/contact.js',
      jsonLd: sent
        ? []
        : seo(res).page('ContactPage', '/contact', 'Start a project', description, [
            { name: 'Contact', path: '/contact' },
          ]),
    };
  };

  get('/contact', async (req, res) => {
    const images = await imagesFor([], siteOf(res));
    const need = typeof req.query.need === 'string' ? req.query.need : '';
    const values = { need: (NEEDS as readonly string[]).includes(need) ? need : '' };
    res.setHeader('Cache-Control', 'no-store');
    await show(req, res, 'pages/contact', contactMeta(res, false), images, '', {
      ...contactData({ values, errors: {} }),
      sent: false,
    });
  });

  get('/contact/sent', async (req, res) => {
    const images = await imagesFor([], siteOf(res));
    res.setHeader('Cache-Control', 'no-store');
    await show(req, res, 'pages/contact', contactMeta(res, true), images, '', {
      ...contactData({ values: {}, errors: {} }),
      sent: true,
    });
  });

  const limit = async (key: string, max: number, windowMs: number): Promise<number> => {
    try {
      const hit = await store.increment(key, windowMs, Date.now());
      return hit.count > max ? Math.max(1, Math.ceil(hit.resetMs / 1000)) : 0;
    } catch (error) {
      logger.error('Contact rate limit failed, allowing request', { err: error });
      return 0;
    }
  };

  router.post('/contact', formBody, prepare, (req, res, next) => {
    (async () => {
      const ip = getClientIp(req);
      const images = await imagesFor([], siteOf(res));
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rerender = async (
        status: number,
        errors: Record<string, string>,
        message?: string,
      ): Promise<void> => {
        const values: Record<string, string> = {};
        for (const key of ['name', 'email', 'need', 'budget', 'message']) {
          values[key] = typeof body[key] === 'string' ? (body[key] as string).slice(0, 5000) : '';
        }
        res.status(status).setHeader('Cache-Control', 'no-store');
        await show(req, res, 'pages/contact', contactMeta(res, false), images, '', {
          ...contactData({ values, errors }),
          sent: false,
          notice: message ?? '',
        });
      };

      if (!originAllowed(req, [new URL(origin).origin])) {
        res.status(403).type('text/plain').send('This request could not be verified.');
        return;
      }
      const wait =
        (await limit(`contact|${rateLimitKey(ip)}`, 5, 10 * 60_000)) ||
        (await limit('contact|all', 60, 60 * 60_000));
      if (wait > 0) {
        res.setHeader('Retry-After', String(wait));
        await rerender(429, {}, 'Too many messages just now. Please try again in a few minutes.');
        return;
      }
      // A hidden field real visitors never fill in. Pretend it worked so bots learn nothing.
      if (typeof body.website === 'string' && body.website !== '') {
        res.redirect(303, '/contact/sent');
        return;
      }
      if (!checkFormToken(formKey, body._token)) {
        await rerender(400, {}, 'The form expired or was sent too quickly. Please try again.');
        return;
      }
      const checked = checkEnquiry(body);
      if (!checked.ok) {
        await rerender(422, checked.errors);
        return;
      }
      if ((await recentCount(pool, 24)) >= 300) {
        await rerender(503, {}, 'We cannot take new messages right now. Please try again later.');
        return;
      }
      const id = await createEnquiry(pool, checked.value);
      analytics.events.fire(req, {
        name: 'contact_form_submitted',
        url: '/contact',
        data: { need: checked.value.need },
      });
      await writeAudit(pool, {
        actor: 'anonymous',
        action: 'enquiry.received',
        entity: 'enquiry',
        entityId: id,
        ip,
      });
      res.redirect(303, '/contact/sent');
    })().catch(next);
  });

  return router;
}
