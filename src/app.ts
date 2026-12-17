import compression from 'compression';
import express from 'express';
import type { Express, RequestHandler } from 'express';
import type pg from 'pg';
import type { AppConfig } from './config/env.js';
import { createNotFoundHandler, errorHandler } from './http/errors.js';
import { rateLimiter } from './http/rate-limit.js';
import { templateLocals } from './http/render.js';
import { requestContext } from './http/request-context.js';
import { securityHeaders } from './http/security.js';
import { loadAssetResolver, type AssetResolver } from './lib/assets.js';
import type { Logger } from './lib/logger.js';
import { ROOT_FILES_DIR, STATIC_DIR, VIEWS_DIR } from './lib/paths.js';
import { mediaRouter } from './media/serve.js';
import { adminRouter } from './routes/admin/index.js';
import { createAdminServices, type AdminServices } from './admin/services.js';
import { randomBytes } from 'node:crypto';
import { deriveKey } from './security/crypto.js';
import { PostgresRateLimitStore } from './security/pg-rate-limit-store.js';
import { livenessRouter, readinessRouter } from './routes/health.js';
import { publicRouter } from './routes/public.js';
import { seoRouter } from './routes/seo.js';
import { MemoryRateLimitStore, type RateLimitStore } from './security/rate-limit-store.js';
import { createHealthService, type HealthService } from './services/health.js';
import { Analytics } from './analytics/service.js';
import { Assistant } from './assistant/service.js';
import { assistantRouter } from './routes/assistant.js';
import { ANIMATIONS_DIR, animationUrl, isAnimationName } from './public/animations.js';
import { loadSite } from './public/model.js';
import { join } from 'node:path';

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  pool: pg.Pool;
  /** Override in tests. Defaults to a service backed by the pool. */
  healthService?: HealthService;
  /** Swap the rate limit storage without touching the limiter. */
  rateLimitStore?: RateLimitStore;
  /** Shared store for admin security limits. Defaults to a Postgres store on the pool. */
  adminRateLimitStore?: RateLimitStore;
  /** Pass the services built at startup so bootstrap and the app share them. Null means admin is not configured. */
  adminServices?: AdminServices | null;
  assets?: AssetResolver;
  /** Share the visit measurement services with the server's timers. Built here when absent. */
  analytics?: Analytics;
  assistant?: Assistant;
}

/**
 * Builds the Express app. It does not listen on a port, so tests can import it and
 * drive it directly.
 */
export function createApp(deps: AppDependencies): Express {
  const { config, logger, pool } = deps;
  const asset = deps.assets ?? loadAssetResolver();
  const health = deps.healthService ?? createHealthService(pool);
  const store =
    deps.rateLimitStore ?? new MemoryRateLimitStore({ maxKeys: config.rateLimit.maxKeys });

  const sharedStore =
    deps.adminRateLimitStore ??
    new PostgresRateLimitStore(pool, { maxRows: 50_000 }, (error) =>
      logger.error('Shared rate limit store error', { err: error }),
    );
  const adminServices =
    deps.adminServices !== undefined
      ? deps.adminServices
      : createAdminServices({ config, logger, pool, store: sharedStore });
  const formKey = config.admin.secretKey
    ? deriveKey(config.admin.secretKey, 'contact-form')
    : randomBytes(32);

  const analytics = deps.analytics ?? new Analytics(pool, config, asset, logger);
  const assistant = deps.assistant ?? new Assistant(pool, config);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustedProxyHops);
  app.set('case sensitive routing', true);
  app.set('query parser', 'simple');
  app.set('view engine', 'ejs');
  app.set('views', VIEWS_DIR);
  app.set('view cache', config.isProduction);

  app.use(requestContext(logger, config.adminPathSlug));
  app.use(analytics.refreshHeaders());
  app.use(
    securityHeaders(
      config,
      () => adminServices?.media.settings.publicOrigin() ?? null,
      () => analytics.directOriginSync(),
    ),
  );
  app.use(compression({ threshold: 1024 }));
  app.use(templateLocals(config, asset));

  // Liveness comes before the rate limiter so platform health checks are never throttled.
  app.use(livenessRouter(health));
  // Measurement routes and the crawler counter sit before the limiter: a limit only drops data.
  app.use(analytics.proxy.middleware());
  app.use(analytics.crawlers.middleware());
  app.use(
    rateLimiter({
      store,
      max: config.rateLimit.max,
      windowMs: config.rateLimit.windowMs,
      logger,
    }),
  );

  const allowCrossOrigin: RequestHandler = (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  };
  app.use(
    '/static',
    allowCrossOrigin,
    express.static(STATIC_DIR, {
      maxAge: '1y',
      immutable: true,
      index: false,
      redirect: false,
      dotfiles: 'ignore',
    }),
  );
  if (adminServices) app.use(mediaRouter(adminServices.media, logger));
  app.get('/favicon.ico', (req, res, next) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile('favicon.ico', { root: ROOT_FILES_DIR, dotfiles: 'deny' }, (error) => {
      if (error) next();
    });
  });

  // The owner's Lottie files, only the two known names, only when the file exists.
  app.get('/animations/:file', (req, res, next) => {
    const match = /^([a-z-]+)\.json$/.exec(req.params.file ?? '');
    const name = match?.[1] ?? '';
    if (!isAnimationName(name)) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.sendFile(join(ANIMATIONS_DIR, `${name}.json`), { dotfiles: 'deny' }, (error) => {
      if (error) next();
    });
  });

  app.use(readinessRouter(health));
  app.use(seoRouter(config, pool, asset));
  app.use(
    publicRouter({
      config,
      logger,
      pool,
      media: adminServices?.media ?? null,
      store: sharedStore,
      formKey,
      analytics,
      assistant,
    }),
  );
  app.use(assistantRouter({ config, pool, assistant, store: sharedStore }));
  app.use(`/${config.adminPathSlug}`, adminRouter(adminServices, config, analytics, assistant));

  app.use(
    createNotFoundHandler({
      loadFlags: async () => {
        const site = await loadSite(pool);
        return { site, flags: site.flags };
      },
      onMissing: (req) => {
        analytics.events.fire(req, {
          name: 'not_found',
          url: req.path,
          data: { path: req.path, referrer: req.get('referer') ?? '' },
        });
      },
      animation: () => animationUrl('not-found'),
    }),
  );
  app.use(errorHandler(logger));
  return app;
}
