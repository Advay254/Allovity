import { Router, type RequestHandler, type Response } from 'express';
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
import { formBody } from '../../http/parsers.js';
import {
  STATUSES,
  STATUS_LABELS,
  allForExport,
  deleteEnquiry,
  getEnquiry,
  isEnquiryId,
  listEnquiries,
  markRead,
  setStatus,
  toCsv,
  type EnquiryStatus,
} from '../../inbox/enquiries.js';
import { flashFrom } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const isStatus = (value: string): value is EnquiryStatus =>
  (STATUSES as readonly string[]).includes(value);

export function inboxRouter(svc: AdminServices): Router {
  const router = Router();
  const gate: RequestHandler[] = [requireSignedIn(svc), requirePermission('inbox.manage')];
  const post: RequestHandler[] = [formBody, ...gate, requireCsrf(svc, 'session')];
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const actor = (res: Response): string => `user:${me(res).user.id}`;

  router.get(
    '/inbox',
    ...gate,
    wrap(async (req, res) => {
      const rawStatus = typeof req.query.status === 'string' ? req.query.status : '';
      const status = isStatus(rawStatus) ? rawStatus : '';
      const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
      const rawPage = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
      const page = Number.isInteger(rawPage) ? Math.min(Math.max(rawPage, 1), 1000) : 1;
      const result = await listEnquiries(svc.pool, { status, search, page });
      const keep = (n: number): string => {
        const params = new URLSearchParams();
        if (status) params.set('status', status);
        if (search) params.set('q', search);
        if (n > 1) params.set('page', String(n));
        const text = params.toString();
        return text ? `?${text}` : base(res) + '/inbox';
      };
      await renderAdminShell(req, res, 'admin/pages/inbox-list', {
        title: 'Inbox',
        navId: 'inbox',
        data: {
          flash: flashFrom(req),
          rows: result.rows,
          status,
          search,
          page,
          statusLabels: STATUS_LABELS,
          newerHref: page > 1 ? keep(page - 1) : null,
          olderHref: result.hasMore ? keep(page + 1) : null,
        },
      });
    }),
  );

  router.get(
    '/inbox/export.csv',
    ...gate,
    wrap(async (req, res) => {
      const rows = await allForExport(svc.pool);
      await writeAudit(svc.pool, {
        actor: actor(res),
        action: 'enquiry.exported',
        entity: 'enquiry',
        metadata: { count: rows.length },
        ip: requestInfo(req).ip,
      });
      res.setHeader('Content-Disposition', 'attachment; filename="enquiries.csv"');
      res.type('text/csv; charset=utf-8').send(toCsv(rows));
    }),
  );

  router.get(
    '/inbox/:id',
    ...gate,
    wrap(async (req, res, next) => {
      const enquiry = await getEnquiry(svc.pool, String(req.params.id ?? ''));
      if (!enquiry) {
        next();
        return;
      }
      if (!enquiry.readAt) await markRead(svc.pool, enquiry.id);
      const subject = `Re: your enquiry${enquiry.need ? ` about ${enquiry.need.toLowerCase()}` : ''}`;
      await renderAdminShell(req, res, 'admin/pages/inbox-detail', {
        title: enquiry.name,
        navId: 'inbox',
        focus: { back: `${base(res)}/inbox`, title: 'Enquiry' },
        data: {
          flash: flashFrom(req),
          enquiry,
          statusLabels: STATUS_LABELS,
          mailto: `mailto:${enquiry.email}?subject=${encodeURIComponent(subject)}`,
        },
      });
    }),
  );

  router.post(
    '/inbox/:id/status',
    ...post,
    wrap(async (req, res, next) => {
      const id = String(req.params.id ?? '');
      const next_ = typeof req.body?.status === 'string' ? req.body.status : '';
      if (!isEnquiryId(id) || !isStatus(next_)) {
        next();
        return;
      }
      if (!(await setStatus(svc.pool, id, next_))) {
        next();
        return;
      }
      await writeAudit(svc.pool, {
        actor: actor(res),
        action: 'enquiry.updated',
        entity: 'enquiry',
        entityId: id,
        metadata: { status: next_ },
        ip: requestInfo(req).ip,
      });
      res.redirect(303, `${base(res)}/inbox/${id}?done=enquiry-updated`);
    }),
  );

  router.get(
    '/inbox/:id/delete',
    ...gate,
    wrap(async (req, res, next) => {
      const enquiry = await getEnquiry(svc.pool, String(req.params.id ?? ''));
      if (!enquiry) {
        next();
        return;
      }
      await renderAdminShell(req, res, 'admin/pages/inbox-delete', {
        title: 'Delete enquiry',
        navId: 'inbox',
        focus: { back: `${base(res)}/inbox/${enquiry.id}`, title: 'Delete enquiry' },
        data: { enquiry },
      });
    }),
  );

  router.post(
    '/inbox/:id/delete',
    ...post,
    wrap(async (req, res, next) => {
      const id = String(req.params.id ?? '');
      if (!(await deleteEnquiry(svc.pool, id))) {
        next();
        return;
      }
      await writeAudit(svc.pool, {
        actor: actor(res),
        action: 'enquiry.deleted',
        entity: 'enquiry',
        entityId: id,
        ip: requestInfo(req).ip,
      });
      res.redirect(303, `${base(res)}/inbox?done=enquiry-deleted`);
    }),
  );

  return router;
}
