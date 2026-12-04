import { Router, type Request, type Response } from 'express';
import { writeAudit } from '../../admin/audit.js';
import {
  changePassword,
  disableTwoStep,
  regenerateRecoveryCodes,
  requireRecentPassword,
} from '../../admin/auth.js';
import { clearSessionCookie, setSessionCookie } from '../../admin/cookies.js';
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
import type { AdminServices } from '../../admin/services.js';
import {
  describeAgent,
  listActiveSessions,
  recentlyReauthenticated,
  revokeSession,
  revokeUserSessions,
} from '../../admin/sessions.js';
import { listPasskeys } from '../../admin/passkeys.js';
import { detachAvatar } from '../../media/avatar.js';
import { isConfigured } from '../../media/types.js';
import { countRecoveryCodes } from '../../admin/users.js';
import { formBody } from '../../http/parsers.js';
import { emptyForm, field, flashFrom, reauthFailure, type FormState } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

/** Dashboard summary and the signed-in user's own account page. */
export function accountRouter(svc: AdminServices): Router {
  const router = Router();
  const signedIn = requireSignedIn(svc);
  const self = requirePermission('account.self');
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const needsPassword = (res: Response): boolean =>
    !recentlyReauthenticated(me(res).session, svc.now());

  const SCREENS = [
    'home',
    'profile',
    'security',
    'password',
    'two-step',
    'passkeys',
    'sessions',
  ] as const;
  type Screen = (typeof SCREENS)[number];
  const TITLES: Record<Screen, string> = {
    home: 'Account',
    profile: 'Profile',
    security: 'Security',
    password: 'Password',
    'two-step': 'Two-step verification',
    passkeys: 'Passkeys',
    sessions: 'Sessions',
  };

  const PASSKEY_ERROR =
    'The passkey could not be added. Check your password, use the site address that is set as the public site, and try again.';
  const PICTURE_ERROR =
    'The picture was not accepted. Use a JPEG, PNG, WebP or AVIF image that is not too large.';

  /** Renders one short account screen inside the shared account frame. */
  const renderScreen = async (
    req: Request,
    res: Response,
    screen: Screen,
    form: FormState = emptyForm(),
    flash: string | null = flashFrom(req),
  ): Promise<void> => {
    const { user, session } = me(res);
    const settings = svc.media.settings.get();
    const data: Record<string, unknown> = {
      screen,
      form,
      flash,
      needsPassword: needsPassword(res),
      pageTitle: TITLES[screen],
    };
    if (screen === 'home' || screen === 'profile' || screen === 'security') {
      const managerName = user.managerId
        ? ((
            await svc.pool.query('SELECT display_name FROM admin_users WHERE id = $1', [
              user.managerId,
            ])
          ).rows[0]?.display_name as string | undefined)
        : undefined;
      const previous = await svc.pool.query<{ created_at: Date }>(
        `SELECT created_at FROM audit_log WHERE actor = $1 AND action = 'auth.sign_in'
         ORDER BY id DESC OFFSET 1 LIMIT 1`,
        [`user:${user.id}`],
      );
      data.managerName = managerName ?? '';
      data.previousSignIn = previous.rows[0]?.created_at ?? null;
      data.canUpload = settings.enabled && isConfigured(settings);
      data.pictureFailed = req.query.picture === 'failed';
      data.pictureError = PICTURE_ERROR;
      data.maxFileMb = settings.maxFileMb;
      data.uploadUrl = `${base(res)}/media/upload?purpose=avatar&redirect=1`;
      data.uploadApi = `${base(res)}/media/upload?purpose=avatar`;
    }
    if (screen === 'security' || screen === 'two-step') {
      data.recoveryCodesLeft = user.twoStepEnabled
        ? await countRecoveryCodes(svc.pool, user.id)
        : 0;
      data.totpEnabled = user.totpEnabled;
      data.passkeyCount = user.passkeyCount;
      data.canTurnOffAuthenticator = canTurnOffAuthenticator(user);
      data.twoStepRequired = svc.config.admin.requireTwoFactor;
    }
    if (screen === 'passkeys' || screen === 'two-step') {
      data.passkeys = await listPasskeys(svc.pool, user.id);
      data.errorText = req.query.error === 'passkey' ? PASSKEY_ERROR : null;
    }
    if (screen === 'sessions' || screen === 'security') {
      const sessions = await listActiveSessions(svc.pool, user.id, svc.now());
      data.sessions = sessions.map((item) => {
        const device = describeAgent(item.userAgent);
        return {
          id: item.id,
          device,
          mobile: /Android|iOS/.test(device),
          ip: item.ip,
          startedAt: item.createdAt,
          lastSeenAt: item.lastSeenAt,
          current: item.id === session.id,
        };
      });
    }
    await renderAdminShell(req, res, 'admin/pages/account-frame', {
      title: TITLES[screen],
      navId: 'account',
      extraScript:
        screen === 'passkeys'
          ? ['admin/passkey.js']
          : screen === 'profile'
            ? ['admin/avatar.js']
            : [],
      data,
    });
  };

  const renderAccount = (
    req: Request,
    res: Response,
    form: FormState = emptyForm(),
    flash: string | null = flashFrom(req),
  ): Promise<void> => renderScreen(req, res, 'password', form, flash);

  for (const screen of SCREENS) {
    router.get(
      screen === 'home' ? '/account' : `/account/${screen}`,
      signedIn,
      self,
      wrap((req, res) => renderScreen(req, res, screen)),
    );
  }

  const sensitive = [formBody, signedIn, self, requireCsrf(svc, 'session')];

  router.post(
    '/account/password',
    ...sensitive,
    wrap(async (req, res) => {
      const loaded = me(res);
      const info = requestInfo(req);
      const form: FormState = { values: {}, errors: {} };
      const reauth = await requireRecentPassword(
        svc,
        loaded,
        field(req, 'currentPassword', 1024),
        info,
      );
      if (reauth.kind !== 'ok') {
        const failure = reauthFailure(res, reauth);
        form.errors.currentPassword = failure.message;
        res.status(failure.status);
        await renderAccount(req, res, form, null);
        return;
      }
      const result = await changePassword(
        svc,
        loaded,
        field(req, 'password', 1024),
        field(req, 'confirm', 1024),
        info,
        false,
      );
      if (result.kind === 'invalid') {
        form.errors[result.field] = result.message;
        res.status(400);
        await renderAccount(req, res, form, null);
        return;
      }
      setSessionCookie(res, svc.config, result.token);
      res.redirect(303, `${base(res)}/account/password?done=password`);
    }),
  );

  /* Two-step: turn off ---------------------------------------------------------- */
  const confirmView = (
    req: Request,
    res: Response,
    spec: { title: string; message: string; action: string; button: string; danger?: boolean },
    form: FormState = emptyForm(),
  ): Promise<void> =>
    renderAdminShell(req, res, 'admin/pages/confirm', {
      title: spec.title,
      navId: 'account',
      data: {
        form,
        needsPassword: needsPassword(res),
        spec: {
          ...spec,
          cancel: `${base(res)}/account/two-step`,
          action: `${base(res)}${spec.action}`,
        },
      },
    });

  /** The authenticator can go when something else remains, or when two-step is optional. */
  const canTurnOffAuthenticator = (user: { totpEnabled: boolean; passkeyCount: number }): boolean =>
    user.totpEnabled && (!svc.config.admin.requireTwoFactor || user.passkeyCount > 0);

  const disableSpec = {
    title: 'Turn off the authenticator app',
    message:
      'Codes from your authenticator app will stop working. If you have no passkey, your account will be protected by your password alone and your recovery codes will stop working.',
    action: '/account/two-step/disable',
    button: 'Turn off',
    danger: true,
  };

  router.get(
    '/account/two-step/disable',
    signedIn,
    self,
    wrap(async (req, res) => {
      if (!canTurnOffAuthenticator(me(res).user)) {
        res.redirect(303, `${base(res)}/account/two-step`);
        return;
      }
      await confirmView(req, res, disableSpec);
    }),
  );

  router.post(
    '/account/two-step/disable',
    ...sensitive,
    wrap(async (req, res) => {
      const loaded = me(res);
      if (!canTurnOffAuthenticator(loaded.user)) {
        res.redirect(303, `${base(res)}/account/two-step`);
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
        res.status(failure.status);
        await confirmView(req, res, disableSpec, {
          values: {},
          errors: { currentPassword: failure.message },
        });
        return;
      }
      await disableTwoStep(svc, loaded.user, requestInfo(req));
      res.redirect(303, `${base(res)}/account/two-step?done=two-step-disabled`);
    }),
  );

  /* Recovery codes -------------------------------------------------------------- */
  const regenSpec = {
    title: 'Create new recovery codes',
    message: 'Your current recovery codes will stop working. The new codes are shown once.',
    action: '/account/recovery-codes',
    button: 'Create new codes',
  };

  router.get(
    '/account/recovery-codes',
    signedIn,
    self,
    wrap(async (req, res) => {
      if (!me(res).user.twoStepEnabled) {
        res.redirect(303, `${base(res)}/account/two-step`);
        return;
      }
      await confirmView(req, res, regenSpec);
    }),
  );

  router.post(
    '/account/recovery-codes',
    ...sensitive,
    wrap(async (req, res) => {
      const loaded = me(res);
      if (!loaded.user.twoStepEnabled) {
        res.redirect(303, `${base(res)}/account/two-step`);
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
        res.status(failure.status);
        await confirmView(req, res, regenSpec, {
          values: {},
          errors: { currentPassword: failure.message },
        });
        return;
      }
      const codes = await regenerateRecoveryCodes(svc, loaded.user, requestInfo(req));
      await renderAdminPlain(req, res, 'admin/pages/recovery-codes', 'Save your recovery codes', {
        codes,
        heading: 'Your new recovery codes',
      });
    }),
  );

  /* Profile ------------------------------------------------------------------------------ */
  const NAME_MIN = 2;
  const NAME_MAX = 60;

  router.post(
    '/account/profile',
    ...sensitive,
    wrap(async (req, res) => {
      const loaded = me(res);
      const raw = field(req, 'displayName', 200).replace(/\s+/g, ' ').trim();
      const length = Array.from(raw).length;
      const form: FormState = { values: { displayName: raw }, errors: {} };
      if (/[\p{Cc}\p{Cf}]/u.test(raw)) {
        form.errors.displayName = 'The name contains characters that are not allowed.';
      } else if (length < NAME_MIN || length > NAME_MAX) {
        form.errors.displayName = `Use ${NAME_MIN} to ${NAME_MAX} characters.`;
      }
      if (form.errors.displayName) {
        res.status(400);
        await renderScreen(req, res, 'profile', form, null);
        return;
      }
      if (raw !== loaded.user.displayName) {
        await svc.pool.query(
          'UPDATE admin_users SET display_name = $1, updated_at = now() WHERE id = $2',
          [raw, loaded.user.id],
        );
        await writeAudit(svc.pool, {
          actor: `user:${loaded.user.id}`,
          action: 'profile.updated',
          entity: 'admin_user',
          entityId: loaded.user.id,
          metadata: { fields: 'name' },
          ip: requestInfo(req).ip,
        });
      }
      res.redirect(303, `${base(res)}/account/profile?done=profile-saved`);
    }),
  );

  router.post(
    '/account/profile/picture/remove',
    ...sensitive,
    wrap(async (req, res) => {
      const loaded = me(res);
      if (await detachAvatar(svc.media, loaded.user.id)) {
        await writeAudit(svc.pool, {
          actor: `user:${loaded.user.id}`,
          action: 'profile.picture_removed',
          entity: 'admin_user',
          entityId: loaded.user.id,
          ip: requestInfo(req).ip,
        });
      }
      res.redirect(303, `${base(res)}/account/profile?done=picture-removed`);
    }),
  );

  /* Sessions ----------------------------------------------------------------------- */
  router.post(
    '/account/sessions/:id/revoke',
    ...sensitive,
    wrap(async (req, res) => {
      const loaded = me(res);
      const id = String(req.params.id ?? '');
      const sessions = await listActiveSessions(svc.pool, loaded.user.id, svc.now());
      const target = sessions.find((item) => item.id === id);
      if (!target) {
        res.redirect(303, `${base(res)}/account/two-step`);
        return;
      }
      await revokeSession(svc.pool, target.id);
      await writeAudit(svc.pool, {
        actor: `user:${loaded.user.id}`,
        action: 'session.revoked',
        entity: 'admin_session',
        entityId: target.id,
        ip: requestInfo(req).ip,
      });
      if (target.id === loaded.session.id) {
        clearSessionCookie(res, svc.config);
        res.redirect(303, `${base(res)}/login`);
        return;
      }
      res.redirect(303, `${base(res)}/account/sessions?done=session-revoked`);
    }),
  );

  router.post(
    '/account/sessions/revoke-others',
    ...sensitive,
    wrap(async (req, res) => {
      const loaded = me(res);
      const count = await revokeUserSessions(svc.pool, loaded.user.id, loaded.session.id);
      await writeAudit(svc.pool, {
        actor: `user:${loaded.user.id}`,
        action: 'session.revoked_all',
        entity: 'admin_user',
        entityId: loaded.user.id,
        metadata: { count },
        ip: requestInfo(req).ip,
      });
      res.redirect(303, `${base(res)}/account/sessions?done=others-revoked`);
    }),
  );

  return router;
}
