import { Router, type Request, type RequestHandler, type Response } from 'express';
import { writeAudit } from '../../admin/audit.js';
import { regenerateRecoveryCodes, requireRecentPassword } from '../../admin/auth.js';
import {
  renderAdminPlain,
  renderAdminShell,
  requestInfo,
  requireCsrf,
  requirePermission,
  requireSignedIn,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import {
  deletePasskey,
  finishRegistration,
  listPasskeys,
  startRegistration,
} from '../../admin/passkeys.js';
import type { AdminServices } from '../../admin/services.js';
import { recentlyReauthenticated } from '../../admin/sessions.js';
import { countRecoveryCodes } from '../../admin/users.js';
import { formBody, jsonBody } from '../../http/parsers.js';
import { emptyForm, field, reauthFailure, type FormState } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

/**
 * Registering and removing passkeys. Registration is a normal form post that carries the
 * browser's response, so the only JSON endpoint is the one that hands out the challenge.
 * The same screens serve the account page and the required-setup page.
 */
export function passkeysRouter(svc: AdminServices): Router {
  const router = Router();
  const account: RequestHandler[] = [requireSignedIn(svc), requirePermission('account.self')];
  const setup: RequestHandler[] = [requireSignedIn(svc, { allowDuringEnrolment: true })];
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const needsPassword = (res: Response): boolean =>
    !recentlyReauthenticated(me(res).session, svc.now());

  const optionsRoute = (gate: RequestHandler[]): RequestHandler[] => [
    jsonBody,
    ...gate,
    requireCsrf(svc, 'session'),
    wrap(async (_req, res) => {
      const options = await startRegistration(svc, me(res));
      res.setHeader('Cache-Control', 'no-store');
      res.json(options);
    }),
  ];
  router.post('/account/passkeys/options', ...optionsRoute(account));
  router.post('/two-step/passkey/options', ...optionsRoute(setup));

  /** Verifies the registration and, for a person's first second step, issues recovery codes. */
  const register = async (
    req: Request,
    res: Response,
    from: 'account' | 'setup',
  ): Promise<void> => {
    const loaded = me(res);
    const info = requestInfo(req);
    const form: FormState = { values: { name: field(req, 'name', 60) }, errors: {} };
    const fail = async (message: string, status: number): Promise<void> => {
      form.errors.passkey = message;
      res.status(status);
      if (from === 'setup') {
        res.redirect(303, `${base(res)}/two-step/setup?passkey=failed`);
        return;
      }
      await renderAccountFailure(req, res, form);
    };
    const reauth = await requireRecentPassword(
      svc,
      loaded,
      field(req, 'currentPassword', 1024),
      info,
    );
    if (reauth.kind !== 'ok') {
      const failure = reauthFailure(res, reauth);
      await fail(failure.message, failure.status);
      return;
    }
    const result = await finishRegistration(
      svc,
      loaded,
      field(req, 'passkey', 8000),
      form.values.name ?? '',
    );
    if (!result.ok) {
      await fail(result.message, 400);
      return;
    }
    await writeAudit(svc.pool, {
      actor: `user:${loaded.user.id}`,
      action: 'passkey.added',
      entity: 'admin_user',
      entityId: loaded.user.id,
      metadata: { name: result.passkey.name },
      ip: info.ip,
    });
    const hadCodes = (await countRecoveryCodes(svc.pool, loaded.user.id)) > 0;
    if (!loaded.user.twoStepEnabled && !hadCodes) {
      const codes = await regenerateRecoveryCodes(svc, loaded.user, info);
      await renderAdminPlain(req, res, 'admin/pages/recovery-codes', 'Save your recovery codes', {
        codes,
        heading: 'Your passkey is registered',
      });
      return;
    }
    res.redirect(
      303,
      from === 'setup' ? `${base(res)}/` : `${base(res)}/account/passkeys?done=passkey-added`,
    );
  };

  const renderAccountFailure = async (
    _req: Request,
    res: Response,
    _form: FormState,
  ): Promise<void> => {
    res.redirect(303, `${base(res)}/account/passkeys?error=passkey`);
  };

  router.post(
    '/account/passkeys',
    formBody,
    ...account,
    requireCsrf(svc, 'session'),
    wrap((req, res) => register(req, res, 'account')),
  );
  router.post(
    '/two-step/passkey',
    formBody,
    ...setup,
    requireCsrf(svc, 'session'),
    wrap((req, res) => register(req, res, 'setup')),
  );

  /* Removing ---------------------------------------------------------------------------------- */
  const removalBlocked = (loaded: Loaded): string | null =>
    svc.config.admin.requireTwoFactor && !loaded.user.totpEnabled && loaded.user.passkeyCount <= 1
      ? 'Two-step verification is required, and this is your only second step. Add an authenticator app or another passkey first.'
      : null;

  const confirm = async (
    req: Request,
    res: Response,
    id: string,
    form: FormState,
  ): Promise<void> => {
    const passkey = (await listPasskeys(svc.pool, me(res).user.id)).find((row) => row.id === id);
    if (!passkey) {
      res.redirect(303, `${base(res)}/account/passkeys`);
      return;
    }
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: 'Remove passkey',
      navId: 'account',
      data: {
        form,
        needsPassword: needsPassword(res),
        spec: {
          title: `Remove the passkey "${passkey.name}"`,
          message: 'It will no longer work for signing in. You can register it again later.',
          button: 'Remove passkey',
          danger: true,
          action: `${base(res)}/account/passkeys/${passkey.id}/remove`,
          cancel: `${base(res)}/account/passkeys`,
        },
      },
    });
  };

  router.get(
    '/account/passkeys/:id/remove',
    ...account,
    wrap(async (req, res) => {
      const blocked = removalBlocked(me(res));
      const form = emptyForm();
      if (blocked) form.errors.form = blocked;
      await confirm(req, res, String(req.params.id ?? ''), form);
    }),
  );

  router.post(
    '/account/passkeys/:id/remove',
    formBody,
    ...account,
    requireCsrf(svc, 'session'),
    wrap(async (req, res) => {
      const loaded = me(res);
      const id = String(req.params.id ?? '');
      const form = emptyForm();
      const blocked = removalBlocked(loaded);
      if (blocked) {
        form.errors.form = blocked;
        res.status(409);
        await confirm(req, res, id, form);
        return;
      }
      const reauth = await requireRecentPassword(
        svc,
        loaded,
        field(req, 'currentPassword', 1024),
        requestInfo(req),
      );
      if (reauth.kind !== 'ok') {
        const failure = reauthFailure(res, reauth);
        form.errors.currentPassword = failure.message;
        res.status(failure.status);
        await confirm(req, res, id, form);
        return;
      }
      const removed = await deletePasskey(svc.pool, loaded.user.id, id);
      if (removed) {
        // Recovery codes only protect a second step that still exists.
        await svc.pool.query(
          `DELETE FROM admin_recovery_codes WHERE user_id = $1
           AND NOT EXISTS (SELECT 1 FROM admin_passkeys WHERE user_id = $1)
           AND NOT EXISTS (SELECT 1 FROM admin_users WHERE id = $1 AND totp_enabled_at IS NOT NULL)`,
          [loaded.user.id],
        );
        await writeAudit(svc.pool, {
          actor: `user:${loaded.user.id}`,
          action: 'passkey.removed',
          entity: 'admin_user',
          entityId: loaded.user.id,
          ip: requestInfo(req).ip,
        });
      }
      res.redirect(303, `${base(res)}/account/passkeys?done=passkey-removed`);
    }),
  );

  return router;
}
