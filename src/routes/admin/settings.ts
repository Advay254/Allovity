import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { AppConfig } from '../../config/env.js';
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
import { formBody } from '../../http/parsers.js';
import { MESSAGE_MAX, readMaintenance, saveMaintenance } from '../../public/maintenance.js';
import { keepAliveStatus } from '../../services/keepalive.js';
import { countAllAssets, libraryTotals } from '../../media/assets.js';
import {
  checkSettingsForm,
  readSettings,
  saveStored,
  viewOf,
  type SettingsForm,
} from '../../media/settings.js';
import { FAILURE_TEXT } from '../../media/storage.js';
import { isConfigured, type MediaSettings } from '../../media/types.js';
import { emptyForm, field, flashFrom, reauthFailure, type FormState } from './shared.js';

function hostingView(
  config: AppConfig['keepAlive'],
  siteUrl: string,
): {
  state: string;
  interval: number;
  target: string;
  source: string;
  lastAt: Date | null;
  lastResult: string;
  total: number;
  failed: number;
  monitorUrl: string;
} {
  const status = keepAliveStatus();
  const state =
    status.state === 'running'
      ? 'On'
      : status.state === 'idle'
        ? 'Off (no public address known)'
        : 'Off';
  let monitorUrl = '';
  try {
    monitorUrl = `${new URL(siteUrl).origin}/ping`;
  } catch {
    monitorUrl = '';
  }
  return {
    state: config.enabled && status.state === 'off' ? 'Off' : state,
    interval: config.intervalSeconds,
    target: status.target ?? '',
    source: status.source ?? '',
    lastAt: status.lastAt,
    lastResult:
      status.lastOk === null
        ? 'No ping yet'
        : status.lastOk
          ? 'Worked'
          : `Failed: ${status.lastDetail}`,
    total: status.total,
    failed: status.failed,
    monitorUrl,
  };
}

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const FIELD_LABELS: Array<[keyof MediaSettings, string]> = [
  ['enabled', 'enabled'],
  ['endpoint', 'endpoint'],
  ['accessKeyId', 'access key'],
  ['bucket', 'bucket'],
  ['region', 'region'],
  ['publicUrl', 'public address'],
  ['pathStyle', 'address style'],
  ['maxFileMb', 'file size limit'],
  ['totalMb', 'space limit'],
];

export function settingsRouter(svc: AdminServices): Router {
  const router = Router();
  const media = svc.media;
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const gate: RequestHandler[] = [requireSignedIn(svc), requirePermission('storage.manage')];
  const post: RequestHandler[] = [formBody, ...gate, requireCsrf(svc, 'session')];
  const needsPassword = (res: Response): boolean =>
    !recentlyReauthenticated(me(res).session, svc.now());

  router.get(
    '/settings',
    ...gate,
    wrap(async (req, res) => {
      await renderAdminShell(req, res, 'admin/pages/settings-index', {
        title: 'Settings',
        navId: 'settings',
        data: {
          flash: flashFrom(req),
          maintenance: await readMaintenance(svc.pool, 0),
          messageMax: MESSAGE_MAX,
          hosting: hostingView(svc.config.keepAlive, svc.config.publicSiteUrl),
          sections: [
            {
              title: 'Brand and footer',
              text: 'Site name, tagline, contact email, social links and footer text.',
              href: `${base(res)}/content/site-settings`,
              icon: 'app-window',
            },
            {
              title: 'People and review',
              text: 'Add teammates, choose their access and review their work. Hidden from the menu while you work alone.',
              href: `${base(res)}/users`,
              icon: 'users',
            },
            {
              title: 'Team policy',
              text: 'How many admins and editors there can be, and who can review submissions.',
              href: `${base(res)}/settings/team`,
              icon: 'users',
            },
            {
              title: 'AI assistant',
              text: 'A chat on the public site that answers from your published pages. You choose the provider and model.',
              href: `${base(res)}/settings/assistant`,
              icon: 'message-circle',
            },
            {
              title: 'Analytics',
              text: 'Count visits without cookies, and connect the read-only login that fills the Analytics page.',
              href: `${base(res)}/settings/analytics`,
              icon: 'chart-no-axes-column',
            },
            {
              title: 'Media storage',
              text: 'Where uploaded images are kept: the bucket, keys and limits.',
              href: `${base(res)}/settings/media-storage`,
              icon: 'image',
            },
          ],
        },
      });
    }),
  );

  router.post(
    '/settings/maintenance',
    ...post,
    wrap(async (req, res) => {
      const mode = (req.body as Record<string, unknown> | undefined)?.mode;
      const current = await readMaintenance(svc.pool, 0);
      const on = mode === 'on' ? true : mode === 'off' ? false : current.on;
      const message = field(req, 'message', MESSAGE_MAX + 50)
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MESSAGE_MAX);
      const returnRaw = field(req, 'returnAt', 20);
      const parsed = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(returnRaw)
        ? Date.parse(`${returnRaw}:00Z`)
        : NaN;
      const returnAt = Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
      await saveMaintenance(svc.pool, { on, message, returnAt });
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'site.maintenance_changed',
        entity: 'site',
        metadata: { on },
        ip: requestInfo(req).ip,
      });
      res.redirect(
        303,
        `${base(res)}/settings?done=${mode === 'on' ? 'maintenance-on' : mode === 'off' ? 'maintenance-off' : 'maintenance-saved'}`,
      );
    }),
  );

  const formFrom = (settings: MediaSettings): SettingsForm => ({
    enabled: settings.enabled,
    endpoint: settings.endpoint,
    accessKeyId: settings.accessKeyId,
    secretKey: '',
    bucket: settings.bucket,
    region: settings.region,
    publicUrl: settings.publicUrl,
    pathStyle: settings.pathStyle,
    maxFileMb: String(settings.maxFileMb),
    totalMb: String(settings.totalMb),
  });

  const renderPage = async (
    req: Request,
    res: Response,
    options: {
      form?: FormState;
      values?: SettingsForm;
      test?: { ok: boolean; message: string } | null;
    } = {},
  ): Promise<void> => {
    const settings = await readSettings(svc.pool, media.secretKey);
    const [totals, rows] = await Promise.all([libraryTotals(svc.pool), countAllAssets(svc.pool)]);
    await renderAdminShell(req, res, 'admin/pages/settings-media', {
      title: 'Media storage',
      navId: 'settings-media',
      data: {
        view: viewOf(settings),
        values: options.values ?? formFrom(settings),
        form: options.form ?? emptyForm(),
        flash: flashFrom(req),
        test: options.test ?? null,
        locked: rows > 0,
        lockedCount: rows,
        configured: isConfigured(settings),
        needsPassword: needsPassword(res),
        files: totals.files,
        usedMb: Math.round((totals.bytes / (1024 * 1024)) * 10) / 10,
        hardMaxMb: svc.config.media.hardMaxMb,
        allowPrivate: svc.config.media.allowPrivateEndpoints,
        base: base(res),
      },
    });
  };

  router.get(
    '/settings/media-storage',
    ...gate,
    wrap(async (req, res) => {
      await renderPage(req, res);
    }),
  );

  const readForm = (req: Request): SettingsForm => ({
    enabled: field(req, 'enabled', 5) === 'on',
    endpoint: field(req, 'endpoint', 300),
    accessKeyId: field(req, 'accessKeyId', 200),
    secretKey: field(req, 'secretKey', 300),
    bucket: field(req, 'bucket', 100),
    region: field(req, 'region', 60),
    publicUrl: field(req, 'publicUrl', 300),
    pathStyle: field(req, 'pathStyle', 5) === 'on',
    maxFileMb: field(req, 'maxFileMb', 8),
    totalMb: field(req, 'totalMb', 8),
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
    '/settings/media-storage',
    ...post,
    wrap(async (req, res) => {
      const form = readForm(req);
      // The secret is never sent back to the browser, even when something is wrong.
      const echo: SettingsForm = { ...form, secretKey: '' };
      const failure = await reauth(req, res);
      if (failure) {
        const state = emptyForm();
        state.errors.currentPassword = failure.message;
        res.status(failure.status);
        await renderPage(req, res, { form: state, values: echo });
        return;
      }
      const current = await readSettings(svc.pool, media.secretKey);
      const rows = await countAllAssets(svc.pool);
      const checked = checkSettingsForm(form, current, {
        allowPrivate: svc.config.media.allowPrivateEndpoints,
        hardMaxMb: svc.config.media.hardMaxMb,
        locked: rows > 0,
      });
      if (Object.keys(checked.errors).length > 0) {
        const state = emptyForm();
        state.errors = checked.errors;
        res.status(400);
        await renderPage(req, res, { form: state, values: echo });
        return;
      }
      await saveStored(svc.pool, checked.settings, media.secretKey, checked.newSecret);
      const changed = FIELD_LABELS.filter(([key]) => current[key] !== checked.settings[key]).map(
        ([, label]) => label,
      );
      if (checked.newSecret !== undefined) changed.push('secret key');
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'storage.settings_updated',
        entity: 'storage',
        ip: requestInfo(req).ip,
        metadata: { changed: changed.join(', ').slice(0, 190) },
      });
      media.memory.clear();
      await media.settings.refresh();
      res.redirect(303, `${base(res)}/settings/media-storage?done=settings-saved`);
    }),
  );

  router.post(
    '/settings/media-storage/test',
    ...post,
    wrap(async (req, res) => {
      const failure = await reauth(req, res);
      if (failure) {
        const state = emptyForm();
        state.errors.currentPassword = failure.message;
        res.status(failure.status);
        await renderPage(req, res, { form: state });
        return;
      }
      await media.settings.refresh();
      const storage = media.storage();
      let test: { ok: boolean; message: string };
      let outcome: string;
      if (!storage) {
        test = { ok: false, message: 'Save the endpoint, keys and bucket before testing.' };
        outcome = 'not_configured';
      } else {
        const result = await storage.testConnection();
        if (result.ok) {
          test = {
            ok: true,
            message: 'Connected. A test file was written, read back and deleted.',
          };
          outcome = 'ok';
        } else {
          test = { ok: false, message: FAILURE_TEXT[result.reason] };
          outcome = result.reason;
        }
      }
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'storage.connection_tested',
        entity: 'storage',
        ip: requestInfo(req).ip,
        metadata: { result: outcome },
      });
      await renderPage(req, res, { test });
    }),
  );

  const confirmRemove = async (req: Request, res: Response, form = emptyForm()): Promise<void> => {
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: 'Remove saved keys',
      navId: 'settings',
      data: {
        form,
        needsPassword: needsPassword(res),
        spec: {
          title: 'Remove the saved keys',
          message:
            'The access key and secret key are deleted and storage is turned off. Images already stored stay in your bucket, but they cannot be shown or changed until you save keys again.',
          button: 'Remove keys',
          danger: true,
          action: `${base(res)}/settings/media-storage/remove`,
          cancel: `${base(res)}/settings/media-storage`,
        },
      },
    });
  };

  router.get(
    '/settings/media-storage/remove',
    ...gate,
    wrap(async (req, res) => {
      await confirmRemove(req, res);
    }),
  );

  router.post(
    '/settings/media-storage/remove',
    ...post,
    wrap(async (req, res) => {
      const failure = await reauth(req, res);
      if (failure) {
        const state = emptyForm();
        state.errors.currentPassword = failure.message;
        res.status(failure.status);
        await confirmRemove(req, res, state);
        return;
      }
      const current = await readSettings(svc.pool, media.secretKey);
      await saveStored(
        svc.pool,
        { ...current, enabled: false, accessKeyId: '', secretKey: null, hasSecret: false },
        media.secretKey,
        null,
      );
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'storage.credentials_removed',
        entity: 'storage',
        ip: requestInfo(req).ip,
      });
      media.memory.clear();
      await media.settings.refresh();
      res.redirect(303, `${base(res)}/settings/media-storage?done=settings-credentials-removed`);
    }),
  );

  return router;
}
