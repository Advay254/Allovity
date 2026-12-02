import { Router, type Response } from 'express';
import { adminDashboard, editorDashboard, ownerDashboard } from '../../admin/dashboard.js';
import {
  renderAdminShell,
  requireSignedIn,
  requirePermission,
  sectionsOf,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import { sectionAccessFor } from '../../admin/sections.js';
import type { AdminServices } from '../../admin/services.js';
import { listActiveSessions } from '../../admin/sessions.js';
import { getTeamPolicy } from '../../admin/team.js';
import { displayNames, listTeamFor, publicUser } from '../../admin/users.js';
import { can } from '../../security/permissions.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

/** One dashboard per role, chosen by permission, with the same security summary on each. */
export function dashboardRouter(svc: AdminServices): Router {
  const router = Router();
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;

  router.get(
    '/',
    requireSignedIn(svc),
    requirePermission('account.self'),
    wrap(async (req, res) => {
      const { user, session } = me(res);
      const person = publicUser(user);
      const sessions = await listActiveSessions(svc.pool, user.id, svc.now());
      const previous = await svc.pool.query<{ created_at: Date }>(
        `SELECT created_at FROM audit_log WHERE actor = $1 AND action = 'auth.sign_in'
         ORDER BY id DESC OFFSET 1 LIMIT 1`,
        [`user:${user.id}`],
      );
      const summary = {
        twoStep: user.twoStepEnabled,
        totp: user.totpEnabled,
        passkeys: user.passkeyCount,
        twoStepRequired: svc.config.admin.requireTwoFactor,
        previousSignIn: previous.rows[0]?.created_at ?? null,
        activeSessions: sessions.length,
        sessionStarted: session.createdAt,
      };
      const policy = await getTeamPolicy(svc.pool);
      let view = 'editor';
      let extra: Record<string, unknown> = {};
      if (can(user.role, 'team.settings')) {
        view = 'owner';
        const owner = await ownerDashboard(svc.pool, person, policy);
        const names = await displayNames(
          svc.pool,
          owner.events.map((event) => event.actor),
        );
        extra = { owner, names: Object.fromEntries(names) };
      } else if (can(user.role, 'review.decide')) {
        view = 'admin';
        const team = await listTeamFor(svc.pool, { id: user.id, seesAll: false });
        const editors = team.filter((member) => member.id !== user.id);
        extra = {
          admin: await adminDashboard(svc.pool, person, policy, editors, (member) =>
            sectionAccessFor(svc.pool, member),
          ),
        };
      } else {
        extra = { editor: await editorDashboard(svc.pool, person, sectionsOf(res)) };
      }
      await renderAdminShell(req, res, `admin/pages/dashboard-${view}`, {
        title: 'Dashboard',
        navId: 'dashboard',
        data: { summary, ...extra },
      });
    }),
  );

  return router;
}
