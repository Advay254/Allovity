import { Router, type RequestHandler, type Response } from 'express';
import {
  renderAdminShell,
  requireCsrf,
  requirePermission,
  requireSignedIn,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import { listNotifications, markAllRead, markRead } from '../../admin/notifications.js';
import type { AdminServices } from '../../admin/services.js';
import { formBody } from '../../http/parsers.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

export function notificationsRouter(svc: AdminServices): Router {
  const router = Router();
  const gate: RequestHandler[] = [requireSignedIn(svc), requirePermission('account.self')];
  const post: RequestHandler[] = [formBody, ...gate, requireCsrf(svc, 'session')];
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;

  router.get(
    '/notifications',
    ...gate,
    wrap(async (req, res) => {
      const raw = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
      const page = Number.isInteger(raw) ? Math.min(Math.max(raw, 1), 1000) : 1;
      const unreadOnly = req.query.filter === 'unread';
      const result = await listNotifications(svc.pool, me(res).user.id, page, unreadOnly);
      await renderAdminShell(req, res, 'admin/pages/notifications', {
        title: 'Notifications',
        navId: 'notifications',
        data: {
          rows: result.rows,
          page,
          newerHref: page > 1 ? `?${unreadOnly ? 'filter=unread&' : ''}page=${page - 1}` : null,
          olderHref: result.hasMore
            ? `?${unreadOnly ? 'filter=unread&' : ''}page=${page + 1}`
            : null,
          unreadOnly,
          anyUnread: result.rows.some((row) => row.readAt === null),
        },
      });
    }),
  );

  router.post(
    '/notifications/read-all',
    ...post,
    wrap(async (_req, res) => {
      await markAllRead(svc.pool, me(res).user.id);
      res.redirect(303, `${base(res)}/notifications`);
    }),
  );

  router.post(
    '/notifications/:id/read',
    ...post,
    wrap(async (req, res) => {
      await markRead(svc.pool, me(res).user.id, String(req.params.id ?? ''));
      res.redirect(303, `${base(res)}/notifications`);
    }),
  );

  return router;
}
