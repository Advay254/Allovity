import { Router, type Request, type RequestHandler, type Response } from 'express';
import { requireRecentPassword } from '../../admin/auth.js';
import { writeAudit } from '../../admin/audit.js';
import {
  renderAdminShell,
  requestInfo,
  requireCsrf,
  requirePermission,
  requireSignedIn,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import type { AdminServices } from '../../admin/services.js';
import { recentlyReauthenticated } from '../../admin/sessions.js';
import type { Analytics } from '../../analytics/service.js';
import type { Assistant } from '../../assistant/service.js';
import type { AnalyticsForm } from '../../analytics/settings.js';
import { classify, failureText, resolveRange } from '../../analytics/umami-api.js';
import { formBody } from '../../http/parsers.js';
import { emptyForm, field, flashFrom, reauthFailure, type FormState } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const dayText = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * The Analytics page and its settings. The page asks one JSON route for the figures, so the
 * shell appears at once with placeholders. Figures come from Umami with a read-only login
 * kept on the server: the browser only ever sees counts.
 */
export function analyticsRouter(
  svc: AdminServices,
  analytics: Analytics,
  assistant: Assistant,
): Router {
  const router = Router();
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const view: RequestHandler[] = [requireSignedIn(svc), requirePermission('settings.manage')];
  const manage: RequestHandler[] = [requireSignedIn(svc), requirePermission('storage.manage')];
  const post: RequestHandler[] = [formBody, ...manage, requireCsrf(svc, 'session')];
  const needsPassword = (res: Response): boolean =>
    !recentlyReauthenticated(me(res).session, svc.now());

  router.get(
    '/analytics',
    ...view,
    wrap(async (req, res) => {
      const cfg = await analytics.settings.config();
      const canConfigure = me(res).user.role === 'owner';
      await renderAdminShell(req, res, 'admin/pages/analytics', {
        title: 'Analytics',
        navId: 'analytics',
        extraScript: 'admin/analytics.js',
        data: {
          canConfigure,
          settingsHref: `${base(res)}/settings/analytics`,
          openUrl: analytics.reader.openUrl(cfg),
          dataUrl: `${base(res)}/analytics/data`,
          today: dayText(Date.now()),
        },
      });
    }),
  );

  router.get(
    '/analytics/data',
    ...view,
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const q = (name: string): string =>
        typeof req.query[name] === 'string' ? (req.query[name] as string) : '';
      const range = resolveRange({ range: q('range'), from: q('from'), to: q('to') });
      const cfg = await analytics.settings.config();
      const openUrl = analytics.reader.openUrl(cfg);
      const crawlers = await analytics.crawlers
        .summary(dayText(range.from), dayText(range.to))
        .catch(() => ({ total: 0, rows: [], groups: [] }));
      const assistantCounts = await assistant.counters.summary(
        dayText(range.from),
        dayText(range.to),
      );
      try {
        const overview = await analytics.reader.overview(range);
        res.json({ ...overview, openUrl, crawlers, assistant: assistantCounts });
      } catch (error) {
        const kind = classify(error, svc.logger);
        res.json({
          state: kind,
          message: failureText(kind),
          openUrl,
          crawlers,
          assistant: assistantCounts,
        });
      }
    }),
  );

  // ------------------------------------------------------------------ settings
  const formState = (
    values: AnalyticsForm & { hasPassword: boolean },
  ): AnalyticsForm & { hasPassword: boolean } => ({
    ...values,
    apiPassword: '',
  });

  const render = async (
    req: Request,
    res: Response,
    options: {
      form?: FormState;
      values?: AnalyticsForm & { hasPassword: boolean };
      test?: { ok: boolean; message: string } | null;
    } = {},
  ): Promise<void> => {
    const saved = await analytics.settings.form();
    await renderAdminShell(req, res, 'admin/pages/settings-analytics', {
      title: 'Analytics settings',
      navId: 'settings',
      data: {
        values: options.values ?? formState(saved),
        hasPassword: saved.hasPassword,
        form: options.form ?? emptyForm(),
        flash: flashFrom(req),
        test: options.test ?? null,
        needsPassword: needsPassword(res),
        base: base(res),
        keyUsable: Boolean(svc.config.admin.secretKey),
      },
    });
  };

  router.get(
    '/settings/analytics',
    ...manage,
    wrap(async (req, res) => {
      await render(req, res);
    }),
  );

  const readForm = (req: Request): AnalyticsForm => ({
    enabled: field(req, 'enabled', 5) === 'on',
    scriptUrl: field(req, 'scriptUrl', 500),
    websiteId: field(req, 'websiteId', 60),
    domains: field(req, 'domains', 600),
    proxy: field(req, 'proxy', 5) === 'on',
    loaderPath: field(req, 'loaderPath', 80),
    scriptPath: field(req, 'scriptPath', 80),
    collectPath: field(req, 'collectPath', 80),
    apiUser: field(req, 'apiUser', 200),
    apiPassword: field(req, 'apiPassword', 400),
  });

  const reauth = async (
    req: Request,
    res: Response,
  ): Promise<{ message: string; status: number } | null> => {
    const result = await requireRecentPassword(
      svc,
      me(res),
      field(req, 'currentPassword', 1024),
      requestInfo(req),
    );
    return result.kind === 'ok' ? null : reauthFailure(res, result);
  };

  router.post(
    '/settings/analytics',
    ...post,
    wrap(async (req, res) => {
      const form = readForm(req);
      const echo = {
        ...form,
        apiPassword: '',
        hasPassword: (await analytics.settings.form()).hasPassword,
      };
      const failure = await reauth(req, res);
      if (failure) {
        const state = emptyForm();
        state.errors.currentPassword = failure.message;
        res.status(failure.status);
        await render(req, res, { form: state, values: echo });
        return;
      }
      const result = await analytics.settings.save(form);
      if (!result.ok) {
        const state = emptyForm();
        state.errors = result.errors;
        res.status(400);
        await render(req, res, { form: state, values: echo });
        return;
      }
      analytics.proxy.clearScript();
      analytics.reader.clear();
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'analytics.settings_updated',
        entity: 'analytics',
        ip: requestInfo(req).ip,
        metadata: { changed: result.changed.join(', ').slice(0, 190) },
      });
      res.redirect(303, `${base(res)}/settings/analytics?done=analytics-saved`);
    }),
  );

  router.post(
    '/settings/analytics/test',
    ...post,
    wrap(async (req, res) => {
      const failure = await reauth(req, res);
      if (failure) {
        const state = emptyForm();
        state.errors.currentPassword = failure.message;
        res.status(failure.status);
        await render(req, res, { form: state });
        return;
      }
      analytics.settings.invalidate();
      const test = await analytics.reader.test();
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'analytics.connection_tested',
        entity: 'analytics',
        ip: requestInfo(req).ip,
        metadata: { result: test.ok ? 'ok' : 'failed' },
      });
      await render(req, res, { test });
    }),
  );

  return router;
}
