import { rankMatches, SEARCH_BOUNDS } from '../../admin/search.js';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  requireRecentPassword,
  verifyFreshSecondStep,
  verifyPasswordNow,
} from '../../admin/auth.js';
import { clearSessionCookie } from '../../admin/cookies.js';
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
import { startAuthentication } from '../../admin/passkeys.js';
import {
  grantableSections,
  isSectionLimited,
  sectionAccessFor,
  sectionsSummary,
  selectedSectionIds,
} from '../../admin/sections.js';
import type { AdminServices } from '../../admin/services.js';
import { recentlyReauthenticated } from '../../admin/sessions.js';
import {
  DEFAULT_TEAM_POLICY,
  MAX_ADMINS_RANGE,
  MAX_EDITORS_RANGE,
  REVIEW_POLICY_LABELS,
  countTeam,
  getTeamPolicy,
  saveTeamPolicy,
} from '../../admin/team.js';
import {
  changeManager,
  changeUserRole,
  createManagedUser,
  deleteUser,
  generateTemporaryPassword,
  resetUserPassword,
  resetUserTwoStep,
  setUserActive,
  setUserSections,
  transferOwnership,
  updateUserProfile,
  type UserOpResult,
} from '../../admin/user-admin.js';
import {
  findUserById,
  listTeamFor,
  listUsers,
  publicUser,
  type AdminUser,
} from '../../admin/users.js';
import { formBody, jsonBody } from '../../http/parsers.js';
import {
  assignableRoles,
  can,
  canManageUser,
  canReceiveOwnership,
  type UserAction,
} from '../../security/permissions.js';
import {
  emptyForm,
  field,
  flashFrom,
  reauthFailure,
  throttleMessage,
  type FormState,
} from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const ACTIONS = {
  role: { permission: 'change-role' as UserAction, done: 'role' },
  deactivate: { permission: 'deactivate' as UserAction, done: 'deactivated' },
  reactivate: { permission: 'reactivate' as UserAction, done: 'reactivated' },
  'reset-two-step': { permission: 'reset-two-step' as UserAction, done: 'two-step-reset' },
  delete: { permission: 'delete' as UserAction, done: 'user-deleted' },
} as const;
type ActionKey = keyof typeof ACTIONS;
const isAction = (value: string): value is ActionKey => value in ACTIONS;

/** Several checkbox values arrive as one string or an array. */
function listField(req: Request, name: string): string[] {
  const value = (req.body as Record<string, unknown> | undefined)?.[name];
  const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return items
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.slice(0, 40))
    .slice(0, 60);
}

export function usersRouter(svc: AdminServices): Router {
  const router = Router();
  const gate: RequestHandler[] = [requireSignedIn(svc), requirePermission('users.manage')];
  const post: RequestHandler[] = [formBody, ...gate, requireCsrf(svc, 'session')];
  const ownerGate: RequestHandler[] = [requireSignedIn(svc), requirePermission('team.settings')];
  const ownerPost: RequestHandler[] = [formBody, ...ownerGate, requireCsrf(svc, 'session')];
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const needsPassword = (res: Response): boolean =>
    !recentlyReauthenticated(me(res).session, svc.now());

  const forbidden = async (req: Request, res: Response): Promise<void> => {
    res.status(403);
    await renderAdminShell(req, res, 'admin/pages/forbidden', {
      title: 'Not allowed',
      navId: 'users',
    });
  };

  /** Re-checks the password for a change, rendering the same page again with the error if it fails. */
  const reauthorised = async (
    req: Request,
    res: Response,
    form: FormState,
    rerender: (form: FormState) => Promise<void>,
  ): Promise<boolean> => {
    const reauth = await requireRecentPassword(
      svc,
      me(res),
      field(req, 'currentPassword', 1024),
      requestInfo(req),
    );
    if (reauth.kind === 'ok') return true;
    const failure = reauthFailure(res, reauth);
    form.errors.currentPassword = failure.message;
    res.status(failure.status);
    await rerender(form);
    return false;
  };

  const loadManaged = async (
    req: Request,
    res: Response,
    action: UserAction,
  ): Promise<AdminUser | null> => {
    const record = await findUserById(svc.pool, String(req.params.id ?? ''));
    if (!record) {
      res.redirect(303, `${base(res)}/users`);
      return null;
    }
    const target = publicUser(record);
    if (!canManageUser(me(res).user, target, action)) {
      await forbidden(req, res);
      return null;
    }
    return target;
  };

  const finish = async (
    req: Request,
    res: Response,
    result: UserOpResult<unknown>,
    form: FormState,
    done: string,
    rerender: (form: FormState) => Promise<void>,
  ): Promise<void> => {
    if (result.ok) {
      res.redirect(303, `${base(res)}/users?done=${done}`);
      return;
    }
    form.errors[result.field ?? 'form'] = result.message;
    res.status(result.status);
    await rerender(form);
  };

  /* Team list ------------------------------------------------------------------------- */
  router.get(
    '/users',
    ...gate,
    wrap(async (req, res) => {
      const actor = me(res).user;
      const seesAll = can(actor.role, 'team.settings');
      const team = await listTeamFor(svc.pool, { id: actor.id, seesAll });
      const names = new Map(team.map((user) => [user.id, user.displayName]));
      const rows = await Promise.all(
        team.map(async (user) => {
          const access = isSectionLimited(user.role)
            ? await sectionAccessFor(svc.pool, user)
            : null;
          return {
            ...user,
            isMe: user.id === actor.id,
            managerName: user.managerId ? (names.get(user.managerId) ?? 'Another admin') : '',
            sectionsText: access ? sectionsSummary(access, user.role).text : '',
            can: {
              edit: canManageUser(actor, user, 'edit'),
              sections: !!access && canManageUser(actor, user, 'sections'),
              manager: !!access && canManageUser(actor, user, 'reassign'),
              role: canManageUser(actor, user, 'change-role'),
              password: canManageUser(actor, user, 'reset-password'),
              resetTwoStep: user.twoStepEnabled && canManageUser(actor, user, 'reset-two-step'),
              deactivate: user.active && canManageUser(actor, user, 'deactivate'),
              reactivate: !user.active && canManageUser(actor, user, 'reactivate'),
              delete: !user.active && canManageUser(actor, user, 'delete'),
            },
          };
        }),
      );
      const counts = await countTeam(svc.pool);
      const policy = await getTeamPolicy(svc.pool);
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const roleParam = typeof req.query.role === 'string' ? req.query.role : '';
      const roleFilter = ['admin', 'editor', 'inactive'].includes(roleParam) ? roleParam : '';
      const filtered = rows.filter((row) =>
        roleFilter === 'inactive' ? !row.active : roleFilter ? row.role === roleFilter : true,
      );
      let shown: Array<(typeof rows)[number] & { depth: number }>;
      let truncated = false;
      if (q) {
        const bounded = filtered.slice(0, SEARCH_BOUNDS.team);
        truncated = filtered.length > SEARCH_BOUNDS.team;
        shown = rankMatches(bounded, q, (row) => ({
          primary: row.displayName,
          secondary: row.email,
        })).map((entry) => ({ ...entry.item, depth: 0 }));
      } else {
        // The hierarchy: owner, then each admin followed by the editors they manage.
        const ids = new Set(filtered.map((row) => row.id));
        const rank = (role: string): number => (role === 'owner' ? 0 : role === 'admin' ? 1 : 2);
        const top = filtered
          .filter((row) => row.role !== 'editor' || !row.managerId || !ids.has(row.managerId))
          .sort(
            (x, y) => rank(x.role) - rank(y.role) || x.displayName.localeCompare(y.displayName),
          );
        shown = [];
        for (const row of top) {
          shown.push({ ...row, depth: 0 });
          filtered
            .filter((child) => child.role === 'editor' && child.managerId === row.id)
            .sort((x, y) => x.displayName.localeCompare(y.displayName))
            .forEach((child) => shown.push({ ...child, depth: 1 }));
        }
      }
      await renderAdminShell(req, res, 'admin/pages/users', {
        title: 'Team',
        navId: 'users',
        extraScript: 'admin/list.js',
        data: {
          users: shown,
          q,
          roleFilter,
          truncated,
          bound: SEARCH_BOUNDS.team,
          flash: flashFrom(req),
          canCreate: assignableRoles(actor.role).length > 0,
          counts,
          policy,
          isOwner: seesAll,
        },
      });
    }),
  );

  /* Create ------------------------------------------------------------------------------ */
  const createExtras = async (res: Response) => {
    const actor = me(res).user;
    const owner = can(actor.role, 'team.settings');
    const managers = owner
      ? (await listUsers(svc.pool)).filter((user) => user.active && can(user.role, 'users.manage'))
      : [];
    return {
      roles: assignableRoles(actor.role),
      managers: managers.map((user) => ({ id: user.id, name: user.displayName })),
      sections: grantableSections('editor').map((def) => ({ id: def.id, label: def.plural })),
      ownerId: actor.id,
    };
  };

  const renderNew = async (req: Request, res: Response, form: FormState): Promise<void> => {
    await renderAdminShell(req, res, 'admin/pages/user-new', {
      title: 'Create user',
      navId: 'users',
      data: { form, needsPassword: needsPassword(res), ...(await createExtras(res)) },
    });
  };

  router.get(
    '/users/new',
    ...gate,
    wrap(async (req, res) => {
      const roles = assignableRoles(me(res).user.role);
      await renderNew(req, res, {
        values: {
          role: roles.includes('editor') ? 'editor' : (roles[0] ?? ''),
          password: generateTemporaryPassword(),
          sectionMode: 'selected',
        },
        errors: {},
      });
    }),
  );

  router.post(
    '/users',
    ...post,
    wrap(async (req, res) => {
      const loaded = me(res);
      const values = {
        email: field(req, 'email', 254),
        displayName: field(req, 'displayName', 80),
        role: field(req, 'role', 20),
        password: field(req, 'password', 128),
        managerId: field(req, 'managerId', 40),
        sectionMode: field(req, 'sectionMode', 10) === 'all' ? 'all' : 'selected',
      };
      const sections = listField(req, 'sections');
      const form: FormState = { values: { ...values, sections: sections.join(',') }, errors: {} };
      const rerender = (next: FormState) => renderNew(req, res, next);
      if (!(await reauthorised(req, res, form, rerender))) return;
      const result = await createManagedUser(
        svc,
        loaded.user,
        { ...values, sectionMode: values.sectionMode as 'all' | 'selected', sections },
        requestInfo(req),
      );
      await finish(req, res, result, form, 'created', rerender);
    }),
  );

  /* Ownership: registered before the generic action routes ------------------------------------ */
  const transferData = async (res: Response) => {
    const loaded = me(res);
    const admins = (await listUsers(svc.pool)).filter((user) => canReceiveOwnership(user));
    return {
      candidates: admins.map((user) => ({
        id: user.id,
        name: user.displayName,
        email: user.email,
      })),
      hasTotp: loaded.user.totpEnabled,
      hasPasskey: loaded.user.passkeyCount > 0,
      ready: loaded.user.twoStepEnabled,
    };
  };

  const renderTransfer = async (req: Request, res: Response, form: FormState): Promise<void> => {
    await renderAdminShell(req, res, 'admin/pages/ownership', {
      title: 'Hand over ownership',
      navId: 'users',
      extraScript: 'admin/passkey.js',
      data: { form, ...(await transferData(res)) },
    });
  };

  router.get(
    '/ownership/transfer',
    ...ownerGate,
    wrap(async (req, res) => renderTransfer(req, res, emptyForm())),
  );

  router.post(
    '/ownership/passkey-options',
    jsonBody,
    ...ownerGate,
    requireCsrf(svc, 'session'),
    wrap(async (_req, res) => {
      const options = await startAuthentication(svc, me(res), 'confirm');
      if (!options) {
        res.status(409).json({ error: 'No passkey is registered.' });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(options);
    }),
  );

  router.post(
    '/ownership/transfer',
    ...ownerPost,
    wrap(async (req, res) => {
      const loaded = me(res);
      const info = requestInfo(req);
      const targetId = field(req, 'targetId', 40);
      const form: FormState = { values: { targetId }, errors: {} };
      const rerender = (next: FormState) => renderTransfer(req, res, next);
      if (!loaded.user.twoStepEnabled) {
        form.errors.form = 'Turn on two-step verification on your own account first.';
        res.status(409);
        await rerender(form);
        return;
      }
      const password = await verifyPasswordNow(
        svc,
        loaded,
        field(req, 'currentPassword', 1024),
        info,
      );
      if (password.kind !== 'ok') {
        if (password.kind === 'throttled')
          res.setHeader('Retry-After', String(password.retryAfterSeconds));
        form.errors.currentPassword =
          password.kind === 'throttled'
            ? throttleMessage(password.retryAfterSeconds)
            : 'That password is not correct.';
        res.status(password.kind === 'throttled' ? 429 : 401);
        await rerender(form);
        return;
      }
      const second = await verifyFreshSecondStep(
        svc,
        loaded,
        { code: field(req, 'code', 20), passkey: field(req, 'passkey', 8000) || undefined },
        info,
      );
      if (second.kind !== 'ok') {
        if (second.kind === 'throttled')
          res.setHeader('Retry-After', String(second.retryAfterSeconds));
        form.errors.code =
          second.kind === 'throttled'
            ? throttleMessage(second.retryAfterSeconds)
            : 'That code or passkey was not accepted.';
        res.status(second.kind === 'throttled' ? 429 : 401);
        await rerender(form);
        return;
      }
      const result = await transferOwnership(svc, loaded.user, targetId, info);
      if (!result.ok) {
        form.errors[result.field ?? 'form'] = result.message;
        res.status(result.status);
        await rerender(form);
        return;
      }
      clearSessionCookie(res, svc.config);
      res.redirect(303, `${base(res)}/login`);
    }),
  );

  /* Team policy ---------------------------------------------------------------------------------- */
  const renderPolicy = async (req: Request, res: Response, form: FormState): Promise<void> => {
    await renderAdminShell(req, res, 'admin/pages/team-policy', {
      title: 'Team policy',
      navId: 'settings',
      data: {
        form,
        needsPassword: needsPassword(res),
        ranges: { admins: MAX_ADMINS_RANGE, editors: MAX_EDITORS_RANGE },
        reviewChoices: Object.entries(REVIEW_POLICY_LABELS).map(([value, label]) => ({
          value,
          label,
        })),
        counts: await countTeam(svc.pool),
      },
    });
  };

  router.get(
    '/settings/team',
    ...ownerGate,
    wrap(async (req, res) => {
      const policy = await getTeamPolicy(svc.pool);
      await renderPolicy(req, res, {
        values: {
          maxAdmins: String(policy.maxAdmins),
          maxEditors: policy.maxEditors === null ? '' : String(policy.maxEditors),
          reviewPolicy: policy.reviewPolicy,
        },
        errors: {},
      });
    }),
  );

  router.post(
    '/settings/team',
    ...ownerPost,
    wrap(async (req, res) => {
      const values = {
        maxAdmins: field(req, 'maxAdmins', 6).trim(),
        maxEditors: field(req, 'maxEditors', 6).trim(),
        reviewPolicy: field(req, 'reviewPolicy', 20),
      };
      const form: FormState = { values, errors: {} };
      const rerender = (next: FormState) => renderPolicy(req, res, next);
      const admins = /^\d{1,3}$/.test(values.maxAdmins) ? Number(values.maxAdmins) : NaN;
      const editors =
        values.maxEditors === ''
          ? null
          : /^\d{1,5}$/.test(values.maxEditors)
            ? Number(values.maxEditors)
            : NaN;
      if (!(admins >= MAX_ADMINS_RANGE.min && admins <= MAX_ADMINS_RANGE.max)) {
        form.errors.maxAdmins = `Enter a whole number from ${MAX_ADMINS_RANGE.min} to ${MAX_ADMINS_RANGE.max}.`;
      }
      if (
        editors !== null &&
        !(editors >= MAX_EDITORS_RANGE.min && editors <= MAX_EDITORS_RANGE.max)
      ) {
        form.errors.maxEditors = `Leave empty for no limit, or enter ${MAX_EDITORS_RANGE.min} to ${MAX_EDITORS_RANGE.max}.`;
      }
      if (values.reviewPolicy !== 'any-admin' && values.reviewPolicy !== 'managing-admin') {
        form.errors.reviewPolicy = 'Choose who can review.';
      }
      if (Object.keys(form.errors).length > 0) {
        res.status(400);
        await rerender(form);
        return;
      }
      if (!(await reauthorised(req, res, form, rerender))) return;
      const before = await getTeamPolicy(svc.pool);
      const next = {
        ...DEFAULT_TEAM_POLICY,
        maxAdmins: admins,
        maxEditors: editors,
        reviewPolicy: values.reviewPolicy as 'any-admin' | 'managing-admin',
      };
      await saveTeamPolicy(svc.pool, next);
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'team.policy_changed',
        entity: 'site_settings',
        entityId: 'team_settings',
        metadata: {
          max_admins: `${before.maxAdmins}>${next.maxAdmins}`,
          max_editors: `${before.maxEditors ?? 'none'}>${next.maxEditors ?? 'none'}`,
          review_policy: `${before.reviewPolicy}>${next.reviewPolicy}`,
        },
        ip: requestInfo(req).ip,
      });
      res.redirect(303, `${base(res)}/settings?done=team-policy`);
    }),
  );

  /* Edit, password, sections, manager -------------------------------------------------------------- */
  const renderAction = async (
    req: Request,
    res: Response,
    target: AdminUser,
    mode: 'edit' | 'password' | 'manager',
    form: FormState,
  ): Promise<void> => {
    const copy = {
      edit: {
        title: `Edit ${target.displayName}`,
        message: 'Changing the email changes how they sign in.',
        button: 'Save changes',
        path: 'edit',
      },
      password: {
        title: `Reset password for ${target.displayName}`,
        message:
          'They sign in with this temporary password and must choose their own. Their sessions end now.',
        button: 'Reset password',
        path: 'reset-password',
      },
      manager: {
        title: `Change manager for ${target.displayName}`,
        message: 'They will be told who they now report to.',
        button: 'Change manager',
        path: 'manager',
      },
    }[mode];
    const managers =
      mode === 'manager'
        ? (await listUsers(svc.pool))
            .filter((user) => user.active && can(user.role, 'users.manage'))
            .map((user) => ({ id: user.id, name: user.displayName }))
        : [];
    await renderAdminShell(req, res, 'admin/pages/user-action', {
      title: copy.title,
      navId: 'users',
      data: {
        form,
        needsPassword: needsPassword(res),
        mode,
        managers,
        spec: {
          title: copy.title,
          message: copy.message,
          button: copy.button,
          action: `${base(res)}/users/${target.id}/${copy.path}`,
          cancel: `${base(res)}/users`,
        },
      },
    });
  };

  router.get(
    '/users/:id/edit',
    ...gate,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'edit');
      if (target)
        await renderAction(req, res, target, 'edit', {
          values: { displayName: target.displayName, email: target.email },
          errors: {},
        });
    }),
  );
  router.post(
    '/users/:id/edit',
    ...post,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'edit');
      if (!target) return;
      const values = {
        displayName: field(req, 'displayName', 80),
        email: field(req, 'email', 254),
      };
      const form: FormState = { values, errors: {} };
      const rerender = (next: FormState) => renderAction(req, res, target, 'edit', next);
      if (!(await reauthorised(req, res, form, rerender))) return;
      await finish(
        req,
        res,
        await updateUserProfile(svc, me(res).user, target.id, values, requestInfo(req)),
        form,
        'updated',
        rerender,
      );
    }),
  );

  router.get(
    '/users/:id/reset-password',
    ...gate,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'reset-password');
      if (target)
        await renderAction(req, res, target, 'password', {
          values: { password: generateTemporaryPassword() },
          errors: {},
        });
    }),
  );
  router.post(
    '/users/:id/reset-password',
    ...post,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'reset-password');
      if (!target) return;
      const values = { password: field(req, 'password', 128) };
      const form: FormState = { values, errors: {} };
      const rerender = (next: FormState) => renderAction(req, res, target, 'password', next);
      if (!(await reauthorised(req, res, form, rerender))) return;
      await finish(
        req,
        res,
        await resetUserPassword(svc, me(res).user, target.id, values.password, requestInfo(req)),
        form,
        'password-reset',
        rerender,
      );
    }),
  );

  router.get(
    '/users/:id/manager',
    ...gate,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'reassign');
      if (target)
        await renderAction(req, res, target, 'manager', {
          values: { managerId: target.managerId ?? '' },
          errors: {},
        });
    }),
  );
  router.post(
    '/users/:id/manager',
    ...post,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'reassign');
      if (!target) return;
      const values = { managerId: field(req, 'managerId', 40) };
      const form: FormState = { values, errors: {} };
      const rerender = (next: FormState) => renderAction(req, res, target, 'manager', next);
      if (!(await reauthorised(req, res, form, rerender))) return;
      await finish(
        req,
        res,
        await changeManager(svc, me(res).user, target.id, values.managerId, requestInfo(req)),
        form,
        'manager',
        rerender,
      );
    }),
  );

  const renderSections = async (
    req: Request,
    res: Response,
    target: AdminUser,
    form: FormState,
  ): Promise<void> => {
    await renderAdminShell(req, res, 'admin/pages/user-sections', {
      title: `Sections for ${target.displayName}`,
      navId: 'users',
      data: {
        form,
        target,
        needsPassword: needsPassword(res),
        sections: grantableSections('editor').map((def) => ({ id: def.id, label: def.plural })),
        selected: (form.values.sections ?? '').split(',').filter(Boolean),
        action: `${base(res)}/users/${target.id}/sections`,
        cancel: `${base(res)}/users`,
      },
    });
  };
  router.get(
    '/users/:id/sections',
    ...gate,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'sections');
      if (!target) return;
      if (!isSectionLimited(target.role)) {
        res.redirect(303, `${base(res)}/users`);
        return;
      }
      const selected = await selectedSectionIds(svc.pool, target.id);
      await renderSections(req, res, target, {
        values: { sectionMode: 'selected', sections: selected.join(',') },
        errors: {},
      });
    }),
  );
  router.post(
    '/users/:id/sections',
    ...post,
    wrap(async (req, res) => {
      const target = await loadManaged(req, res, 'sections');
      if (!target) return;
      const sections = listField(req, 'sections');
      const mode = field(req, 'sectionMode', 10) === 'all' ? 'all' : 'selected';
      const form: FormState = {
        values: { sectionMode: mode, sections: sections.join(',') },
        errors: {},
      };
      const rerender = (next: FormState) => renderSections(req, res, target, next);
      if (!(await reauthorised(req, res, form, rerender))) return;
      await finish(
        req,
        res,
        await setUserSections(svc, me(res).user, target.id, { mode, sections }, requestInfo(req)),
        form,
        'sections',
        rerender,
      );
    }),
  );

  /* Confirm and apply a simple action ------------------------------------------------------------------ */
  const confirmPage = async (
    req: Request,
    res: Response,
    target: AdminUser,
    action: ActionKey,
    form: FormState = emptyForm(),
  ): Promise<void> => {
    const copy: Record<
      ActionKey,
      { title: string; message: string; button: string; danger?: boolean }
    > = {
      role: {
        title: `Change role for ${target.displayName}`,
        message:
          'Their sessions will end so the new role applies at once. Promoting an editor withdraws their pending submissions. Demoting an admin moves their editors to you.',
        button: 'Change role',
      },
      deactivate: {
        title: `Deactivate ${target.displayName}`,
        message:
          'They will be signed out everywhere and will not be able to sign in. If they manage editors, those editors move to the owner.',
        button: 'Deactivate',
        danger: true,
      },
      reactivate: {
        title: `Reactivate ${target.displayName}`,
        message: 'They will be able to sign in again with their current password.',
        button: 'Reactivate',
      },
      'reset-two-step': {
        title: `Reset two-step verification for ${target.displayName}`,
        message:
          'Their authenticator, passkeys and recovery codes are removed and their sessions end. They must set it up again.',
        button: 'Reset',
        danger: true,
      },
      delete: {
        title: `Delete ${target.displayName}`,
        message:
          'This removes the account permanently. Audit entries and content they wrote stay, attributed by identifier. This cannot be undone.',
        button: 'Delete permanently',
        danger: true,
      },
    };
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: copy[action].title,
      navId: 'users',
      data: {
        form,
        needsPassword: needsPassword(res),
        spec: {
          ...copy[action],
          action: `${base(res)}/users/${target.id}/${action}`,
          cancel: `${base(res)}/users`,
          roleChoices: action === 'role' ? assignableRoles(me(res).user.role) : null,
          currentRole: target.role,
        },
      },
    });
  };

  const loadAction = async (
    req: Request,
    res: Response,
  ): Promise<{ target: AdminUser; action: ActionKey } | null> => {
    const action = String(req.params.action ?? '');
    if (!isAction(action)) {
      res.redirect(303, `${base(res)}/users`);
      return null;
    }
    const target = await loadManaged(req, res, ACTIONS[action].permission);
    return target ? { target, action } : null;
  };

  router.get(
    '/users/:id/:action',
    ...gate,
    wrap(async (req, res) => {
      const found = await loadAction(req, res);
      if (found) await confirmPage(req, res, found.target, found.action);
    }),
  );

  router.post(
    '/users/:id/:action',
    ...post,
    wrap(async (req, res) => {
      const found = await loadAction(req, res);
      if (!found) return;
      const { target, action } = found;
      const loaded = me(res);
      const info = requestInfo(req);
      const form: FormState = emptyForm();
      const rerender = (next: FormState) => confirmPage(req, res, target, action, next);
      if (!(await reauthorised(req, res, form, rerender))) return;
      let result: UserOpResult<unknown>;
      if (action === 'role')
        result = await changeUserRole(svc, loaded.user, target.id, field(req, 'role', 20), info);
      else if (action === 'deactivate')
        result = await setUserActive(svc, loaded.user, target.id, false, info);
      else if (action === 'reactivate')
        result = await setUserActive(svc, loaded.user, target.id, true, info);
      else if (action === 'delete') result = await deleteUser(svc, loaded.user, target.id, info);
      else result = await resetUserTwoStep(svc, loaded.user, target.id, info);
      await finish(req, res, result, form, ACTIONS[action].done, rerender);
    }),
  );

  return router;
}
