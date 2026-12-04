import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import {
  renderAdminShell,
  requestInfo,
  requireCsrf,
  requirePermission,
  requireSignedIn,
  sectionAllowed,
  sectionsOf,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import {
  compareVersions,
  decideSubmission,
  getSubmission,
  listMine,
  listQueue,
  loadComparisonSource,
  submitForReview,
  withdrawSubmission,
  SUBMISSION_LABELS,
  type Decision,
  type ReviewFailure,
  type Submission,
} from '../../admin/review.js';
import type { AdminServices } from '../../admin/services.js';
import { getTeamPolicy } from '../../admin/team.js';
import { getDefinition } from '../../content/registry.js';
import { getItem, type Ctx } from '../../content/store.js';
import type { ContentDefinition } from '../../content/types.js';
import { formBody } from '../../http/parsers.js';
import { getReadyAsset } from '../../media/assets.js';
import { canDecideSubmission, can } from '../../security/permissions.js';
import { emptyForm, field, type FormState } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const DECISIONS = {
  approve: {
    decision: 'approve' as Decision,
    button: 'Approve and publish',
    noteRequired: false,
    done: 'review-approved',
  },
  changes: {
    decision: 'changes' as Decision,
    button: 'Request changes',
    noteRequired: true,
    done: 'review-changes',
  },
  reject: {
    decision: 'reject' as Decision,
    button: 'Reject',
    noteRequired: true,
    done: 'review-rejected',
  },
} as const;
type DecisionKey = keyof typeof DECISIONS;
const isDecision = (value: string): value is DecisionKey =>
  Object.prototype.hasOwnProperty.call(DECISIONS, value);

export function reviewRouter(svc: AdminServices): Router {
  const router = Router();
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const reviewGate: RequestHandler[] = [requireSignedIn(svc), requirePermission('review.decide')];
  const reviewPost: RequestHandler[] = [formBody, ...reviewGate, requireCsrf(svc, 'session')];
  const mineGate: RequestHandler[] = [requireSignedIn(svc), requirePermission('content.submit')];
  const minePost: RequestHandler[] = [formBody, ...mineGate, requireCsrf(svc, 'session')];

  const page = (req: Request): number => {
    const raw = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
    return Number.isInteger(raw) ? Math.min(Math.max(raw, 1), 1000) : 1;
  };

  const ctxOf = (req: Request, res: Response): Ctx => ({
    actor: `user:${me(res).user.id}`,
    ip: requestInfo(req).ip,
    maxVersions: svc.config.contentMaxVersions,
  });

  const itemLabel = (sub: Submission): string =>
    sub.itemTitle || getDefinition(sub.type)?.singular || sub.type;
  const view = (sub: Submission) => ({
    ...sub,
    label: itemLabel(sub),
    section: getDefinition(sub.type)?.plural ?? sub.type,
    statusLabel: SUBMISSION_LABELS[sub.status],
  });

  /* Review queue ------------------------------------------------------------------------- */
  router.get(
    '/review',
    ...reviewGate,
    wrap(async (req, res) => {
      const policy = await getTeamPolicy(svc.pool);
      const order = req.query.order === 'newest' ? 'newest' : 'oldest';
      const current = page(req);
      const result = await listQueue(svc.pool, me(res).user, policy.reviewPolicy, {
        page: current,
        order,
      });
      const flash: Record<string, string> = {
        'review-approved': 'Approved and published.',
        'review-changes': 'Sent back to the editor with your note.',
        'review-rejected': 'Rejected. The editor was told.',
      };
      const key = typeof req.query.done === 'string' ? req.query.done : '';
      await renderAdminShell(req, res, 'admin/pages/review-queue', {
        title: 'Review queue',
        navId: 'review',
        data: {
          rows: result.rows.map(view),
          order,
          page: current,
          flash: flash[key] ?? null,
          newerHref: current > 1 ? `?order=${order}&page=${current - 1}` : null,
          olderHref: result.hasMore ? `?order=${order}&page=${current + 1}` : null,
          managingOnly:
            policy.reviewPolicy === 'managing-admin' && !can(me(res).user.role, 'team.settings'),
        },
      });
    }),
  );

  /* Review screen ------------------------------------------------------------------------------ */
  const loadForReview = async (
    req: Request,
    res: Response,
  ): Promise<{ sub: Submission; def: ContentDefinition } | null> => {
    const sub = await getSubmission(svc.pool, String(req.params.id ?? ''));
    const def = sub ? getDefinition(sub.type) : undefined;
    const policy = await getTeamPolicy(svc.pool);
    if (
      !sub ||
      !def ||
      !canDecideSubmission(
        me(res).user,
        { actor: sub.submittedBy, managerId: sub.submitterManagerId },
        policy.reviewPolicy,
      )
    ) {
      // Not found and not yours to decide look the same.
      res.redirect(303, `${base(res)}/review`);
      return null;
    }
    return { sub, def };
  };

  const imageTitle = async (id: string | null): Promise<string> => {
    if (!id) return '';
    const asset = await getReadyAsset(svc.pool, id);
    return asset
      ? `Image: ${asset.title || asset.displayName}`
      : 'Image (removed from the library)';
  };

  router.get(
    '/review/:id',
    ...reviewGate,
    wrap(async (req, res) => {
      const found = await loadForReview(req, res);
      if (!found) return;
      const { sub, def } = found;
      const item = await getItem(svc.pool, def.id, sub.itemId);
      if (!item) {
        res.redirect(303, `${base(res)}/review`);
        return;
      }
      const source = await loadComparisonSource(svc.pool, item, sub);
      const comparison = source.submitted
        ? compareVersions(def, source.live, source.submitted)
        : [];
      for (const entry of comparison) {
        if (entry.kind === 'image') {
          entry.submitted = await imageTitle(entry.submitted || null);
          if (entry.live !== null) entry.live = await imageTitle(entry.live || null);
        }
      }
      await renderAdminShell(req, res, 'admin/pages/review-detail', {
        title: 'Review submission',
        navId: 'review',
        data: {
          sub: view(sub),
          comparison,
          missing: source.submitted === null,
          hasLive: source.live !== null,
          notice:
            typeof req.query.done === 'string' && req.query.done === 'review-stale'
              ? 'The live version changed while you were reviewing. Compare again before approving.'
              : null,
        },
      });
    }),
  );

  const decisionPage = async (
    req: Request,
    res: Response,
    sub: Submission,
    key: DecisionKey,
    form: FormState,
    stale: boolean,
  ): Promise<void> => {
    const spec = DECISIONS[key];
    const titles: Record<DecisionKey, string> = {
      approve: `Approve "${itemLabel(sub)}"`,
      changes: `Request changes to "${itemLabel(sub)}"`,
      reject: `Reject "${itemLabel(sub)}"`,
    };
    const messages: Record<DecisionKey, string> = {
      approve: `Version ${sub.version} becomes what the public site can show. Anything newer the editor saved stays a draft.`,
      changes: 'The editor sees your note, can keep editing and can submit again.',
      reject: 'The editor sees your note. Their draft is kept.',
    };
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: titles[key],
      navId: 'review',
      data: {
        form,
        needsPassword: false,
        spec: {
          title: titles[key],
          message: messages[key],
          button: spec.button,
          danger: key === 'reject',
          action: `${base(res)}/review/${sub.id}/${key}`,
          cancel: `${base(res)}/review/${sub.id}`,
          note: {
            label: key === 'approve' ? 'Note to the editor (optional)' : 'Note to the editor',
            hint: 'Plain text, up to 500 characters.',
            required: spec.noteRequired,
          },
          checkbox:
            sub.stale || stale
              ? {
                  name: 'confirmStale',
                  label:
                    'The live version changed since this was submitted, and I compared it before approving.',
                }
              : null,
        },
      },
    });
  };

  router.get(
    '/review/:id/:decision',
    ...reviewGate,
    wrap(async (req, res, next: NextFunction) => {
      const key = String(req.params.decision ?? '');
      if (!isDecision(key)) return next('route');
      const found = await loadForReview(req, res);
      if (found) await decisionPage(req, res, found.sub, key, emptyForm(), false);
    }),
  );

  const failureStatus = (failure: ReviewFailure): number => failure.status;

  router.post(
    '/review/:id/:decision',
    ...reviewPost,
    wrap(async (req, res, next: NextFunction) => {
      const key = String(req.params.decision ?? '');
      if (!isDecision(key)) return next('route');
      const found = await loadForReview(req, res);
      if (!found) return;
      const note = field(req, 'note', 600);
      const confirmStale = field(req, 'confirmStale', 5) === 'on';
      const form: FormState = { values: { note }, errors: {} };
      const result = await decideSubmission(
        svc,
        { ...me(res).user, displayName: me(res).user.displayName },
        found.sub.id,
        DECISIONS[key].decision,
        { note, confirmStale },
        ctxOf(req, res),
      );
      if (!result.ok) {
        form.errors[DECISIONS[key].noteRequired && result.status === 400 ? 'note' : 'form'] =
          result.message;
        res.status(failureStatus(result));
        await decisionPage(req, res, found.sub, key, form, result.stale === true);
        return;
      }
      res.redirect(303, `${base(res)}/review?done=${DECISIONS[key].done}`);
    }),
  );

  /* Submitting from an item ---------------------------------------------------------------------- */
  const contentGate = (): RequestHandler[] => [
    ...mineGate,
    wrap(async (req, res, next: NextFunction) => {
      const def = getDefinition(String(req.params.type ?? ''));
      if (!def || !sectionAllowed(res, def.id) || !can(me(res).user.role, def.permissions.edit)) {
        res.redirect(303, `${base(res)}/`);
        return;
      }
      res.locals.contentDef = def;
      next();
    }),
  ];

  const itemOf = async (
    req: Request,
    res: Response,
  ): Promise<{
    def: ContentDefinition;
    item: NonNullable<Awaited<ReturnType<typeof getItem>>>;
  } | null> => {
    const def = res.locals.contentDef as ContentDefinition;
    const item = await getItem(svc.pool, def.id, String(req.params.id ?? ''));
    if (!item) {
      res.redirect(303, `${base(res)}/content/${def.id}`);
      return null;
    }
    return { def, item };
  };

  const itemHref = (def: ContentDefinition, id: string, res: Response): string =>
    def.singleton ? `${base(res)}/content/${def.id}` : `${base(res)}/content/${def.id}/${id}`;

  const submitPage = async (
    req: Request,
    res: Response,
    def: ContentDefinition,
    item: { id: string; title: string; currentVersion: number },
    form: FormState,
  ): Promise<void> => {
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: 'Submit for review',
      navId: `content-${def.id}`,
      data: {
        form,
        needsPassword: false,
        spec: {
          title: `Submit "${item.title || def.singular}" for review`,
          message: `Version ${item.currentVersion} goes to a reviewer. It is not public until they approve it. Any earlier submission for this item is replaced.`,
          button: 'Submit for review',
          action: `${base(res)}/content/${def.id}/${item.id}/submit`,
          cancel: itemHref(def, item.id, res),
          hidden: { version: String(item.currentVersion) },
          note: {
            label: 'Note for the reviewer (optional)',
            hint: 'What changed or what to look at. Plain text, up to 500 characters.',
            required: false,
          },
        },
      },
    });
  };

  router.get(
    '/content/:type/:id/submit',
    ...contentGate(),
    wrap(async (req, res) => {
      const found = await itemOf(req, res);
      if (found) await submitPage(req, res, found.def, found.item, emptyForm());
    }),
  );

  router.post(
    '/content/:type/:id/submit',
    formBody,
    ...contentGate(),
    requireCsrf(svc, 'session'),
    wrap(async (req, res) => {
      const found = await itemOf(req, res);
      if (!found) return;
      const { def, item } = found;
      const loaded = me(res).user;
      const version = Number.parseInt(field(req, 'version', 12), 10);
      const form: FormState = { values: { note: field(req, 'note', 600) }, errors: {} };
      const result = await submitForReview(
        svc,
        def,
        {
          id: loaded.id,
          role: loaded.role,
          displayName: loaded.displayName,
          managerId: loaded.managerId,
        },
        item.id,
        Number.isInteger(version) ? version : -1,
        form.values.note ?? '',
        requestInfo(req).ip,
      );
      if (!result.ok) {
        form.errors.form = result.message;
        res.status(result.status);
        await submitPage(req, res, def, item, form);
        return;
      }
      res.redirect(303, `${base(res)}/submissions?done=submitted`);
    }),
  );

  /* My submissions ---------------------------------------------------------------------------------- */
  router.get(
    '/submissions',
    ...mineGate,
    wrap(async (req, res) => {
      const access = sectionsOf(res);
      const current = page(req);
      const result = await listMine(
        svc.pool,
        me(res).user.id,
        { all: access.all, ids: [...access.ids] },
        current,
      );
      const flash: Record<string, string> = {
        submitted: 'Submitted. A reviewer has been notified.',
        withdrawn: 'Withdrawn. Your draft is kept.',
      };
      const key = typeof req.query.done === 'string' ? req.query.done : '';
      await renderAdminShell(req, res, 'admin/pages/submissions', {
        title: 'My submissions',
        navId: 'submissions',
        data: {
          rows: result.rows.map((sub) => ({
            ...view(sub),
            href: getDefinition(sub.type)?.singleton
              ? `${base(res)}/content/${sub.type}`
              : `${base(res)}/content/${sub.type}/${sub.itemId}`,
          })),
          flash: flash[key] ?? null,
          page: current,
          newerHref: current > 1 ? `?page=${current - 1}` : null,
          olderHref: result.hasMore ? `?page=${current + 1}` : null,
        },
      });
    }),
  );

  router.post(
    '/submissions/:id/withdraw',
    ...minePost,
    wrap(async (req, res) => {
      const result = await withdrawSubmission(
        svc,
        { id: me(res).user.id },
        String(req.params.id ?? ''),
        requestInfo(req).ip,
      );
      if (!result.ok) {
        res.redirect(303, `${base(res)}/submissions`);
        return;
      }
      res.redirect(303, `${base(res)}/submissions?done=withdrawn`);
    }),
  );

  return router;
}
