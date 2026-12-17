import { Router } from 'express';
import type { AppConfig } from '../../config/env.js';
import {
  adminHeaders,
  adminRequestLimiter,
  exposeNavState,
  exposeSessionCsrf,
  loadAdminState,
  renderAdminPlain,
  wrap,
} from '../../admin/middleware.js';
import type { AdminServices } from '../../admin/services.js';
import { isConfigured } from '../../media/types.js';
import { avatarTone, initialsOf } from '../../admin/avatar-ui.js';
import type { Analytics } from '../../analytics/service.js';
import type { Assistant } from '../../assistant/service.js';
import { assistantAdminRouter } from './assistant.js';
import { accountRouter } from './account.js';
import { analyticsRouter } from './analytics.js';
import { auditRouter } from './audit.js';
import { authRouter } from './auth.js';
import { contentRouter } from './content.js';
import { inboxRouter } from './inbox.js';
import { mediaRouter } from './media.js';
import { notificationsRouter } from './notifications.js';
import { dashboardRouter } from './dashboard.js';
import { passkeysRouter } from './passkeys.js';
import { quickFindRouter } from './quickfind.js';
import { reviewRouter } from './review.js';
import { settingsRouter } from './settings.js';
import { usersRouter } from './users.js';

/**
 * Admin area, mounted at the secret path. The path is an extra layer only: every route
 * below checks authentication and the specific permission on the server.
 *
 * When the encryption secret is unusable, `services` is null. The public site keeps
 * working and every admin URL answers 503 with a plain explanation.
 */
export function adminRouter(
  services: AdminServices | null,
  config: Pick<AppConfig, 'adminPathSlug'>,
  analytics: Analytics,
  assistant: Assistant,
): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.locals.adminBase = `/${config.adminPathSlug}`;
    res.locals.initials = initialsOf;
    res.locals.avatarTone = avatarTone;
    res.locals.utc = (value: Date | string | number): string => new Date(value).toISOString();
    next();
  });
  router.use(adminHeaders);

  if (!services) {
    router.use(
      wrap(async (req, res) => {
        res.setHeader('Retry-After', '3600');
        res.status(503);
        await renderAdminPlain(req, res, 'admin/pages/not-configured', 'Admin is not configured');
      }),
    );
    return router;
  }

  router.use((_req, res, next) => {
    res.locals.avatarUrl = (id: string | null, name: 'a64' | 'a192' = 'a64'): string =>
      id && services.media.settings.get().enabled && isConfigured(services.media.settings.get())
        ? services.media.url(id, name)
        : '';
    next();
  });
  router.use(adminRequestLimiter(services));
  router.use(loadAdminState(services));
  router.use(exposeSessionCsrf(services));
  router.use(exposeNavState(services));
  router.use(authRouter(services));
  router.use(accountRouter(services));
  router.use(dashboardRouter(services));
  router.use(quickFindRouter(services));
  router.use(passkeysRouter(services));
  router.use(usersRouter(services));
  router.use(reviewRouter(services));
  router.use(notificationsRouter(services));
  router.use(contentRouter(services));
  router.use(inboxRouter(services));
  router.use(mediaRouter(services));
  router.use(settingsRouter(services));
  router.use(analyticsRouter(services, analytics, assistant));
  router.use(assistantAdminRouter(services, assistant));
  router.use(auditRouter(services));
  return router;
}
