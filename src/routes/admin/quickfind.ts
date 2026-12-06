import { Router } from 'express';
import { navFor } from '../../admin/nav.js';
import { cleanQuery, FIND_LIMIT, quickFind } from '../../admin/quickfind.js';
import { navStateOf, stateOf, wrap } from '../../admin/middleware.js';
import type { AdminServices } from '../../admin/services.js';

/**
 * The quick find endpoint. It answers JSON only (plain text fields, never HTML), needs a fully
 * signed-in session, has its own per-person limit and writes no audit entries.
 */
export function quickFindRouter(svc: AdminServices): Router {
  const router = Router();

  router.get(
    '/find',
    wrap(async (req, res) => {
      const loaded = stateOf(res).loaded;
      const user = loaded?.user;
      if (
        !loaded ||
        !user ||
        loaded.session.stage !== 'active' ||
        user.mustChangePassword ||
        (svc.config.admin.requireTwoFactor && !user.twoStepEnabled)
      ) {
        res.status(401).json({ error: 'Sign in to search.' });
        return;
      }
      const hit = await svc.store.increment(`adm:find:${user.id}`, FIND_LIMIT.windowMs, svc.now());
      if (hit.count > FIND_LIMIT.max) {
        const seconds = Math.max(1, Math.ceil(hit.resetMs / 1000));
        res.setHeader('Retry-After', String(seconds));
        res.status(429).json({ error: 'Too many searches. Wait a moment.' });
        return;
      }
      const state = navStateOf(res);
      const base = res.locals.adminBase as string;
      const groups = await quickFind(
        svc.pool,
        {
          id: user.id,
          role: user.role,
          sections: state.sections,
          nav: navFor(user.role, state),
          base,
        },
        cleanQuery(req.query.q),
      );
      res.json({ groups });
    }),
  );

  return router;
}
