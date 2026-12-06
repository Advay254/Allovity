import { Router, type Response } from 'express';
import { loadDashboard } from '../../admin/dashboard-model.js';
import {
  navStateOf,
  renderAdminShell,
  requireSignedIn,
  requirePermission,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import type { AdminServices } from '../../admin/services.js';
import { getTeamPolicy } from '../../admin/team.js';
import { publicUser } from '../../admin/users.js';
import { isConfigured } from '../../media/types.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

/** One control centre per role, chosen by permission. Data and links are scoped on the server. */
export function dashboardRouter(svc: AdminServices): Router {
  const router = Router();
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;

  router.get(
    '/',
    requireSignedIn(svc),
    requirePermission('account.self'),
    wrap(async (req, res) => {
      const { user } = me(res);
      const nav = navStateOf(res);
      const settings = svc.media.settings.get();
      const dashboard = await loadDashboard(svc.pool, {
        base: res.locals.adminBase as string,
        now: new Date(svc.now()),
        user: publicUser(user),
        sections: nav.sections,
        policy: await getTeamPolicy(svc.pool),
        unread: nav.badges.notifications,
        twoStepRequired: svc.config.admin.requireTwoFactor,
        media: {
          enabled: settings.enabled,
          configured: isConfigured(settings),
          totalMb: settings.totalMb,
        },
      });
      await renderAdminShell(req, res, `admin/pages/dashboard-${dashboard.role}`, {
        title: 'Dashboard',
        navId: 'dashboard',
        extraScript: 'admin/dashboard.js',
        data: { dash: dashboard },
      });
    }),
  );

  return router;
}
