import { Router } from 'express';
import { AUDIT_PAGE_SIZE, listAudit, type AuditRow, type AuditScope } from '../../admin/audit.js';
import { actionsIn, AUDIT_CATEGORIES, describe, detailRows } from '../../admin/audit-text.js';
import {
  renderAdminShell,
  requirePermission,
  requireSignedIn,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import type { AdminServices } from '../../admin/services.js';
import { listTeamFor } from '../../admin/users.js';
import { getDefinition } from '../../content/registry.js';
import { can } from '../../security/permissions.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function auditRouter(svc: AdminServices): Router {
  const router = Router();

  router.get(
    '/audit',
    requireSignedIn(svc),
    requirePermission('audit.view'),
    wrap(async (req, res) => {
      const viewer = (stateOf(res).loaded as Loaded).user;
      const q = req.query;
      // The owner sees every event. An admin sees only their own events and those of the
      // editors they manage. The restriction is applied inside the query itself.
      const ownerView = can(viewer.role, 'team.settings');
      const scope: AuditScope = ownerView ? { kind: 'all' } : { kind: 'team', adminId: viewer.id };

      const team = await listTeamFor(svc.pool, { id: viewer.id, seesAll: ownerView });
      const names = new Map(team.map((user) => [user.id, user.displayName]));
      const actorOptions = [
        ...team.map((user) => ({ value: `user:${user.id}`, label: user.displayName })),
        ...(ownerView
          ? [
              { value: 'system', label: 'System' },
              { value: 'anonymous', label: 'Not signed in' },
            ]
          : []),
      ];
      const rawCategory = typeof q.category === 'string' ? q.category : '';
      const category = AUDIT_CATEGORIES.some((c) => c.id === rawCategory) ? rawCategory : '';
      const actor =
        typeof q.user === 'string' && actorOptions.some((option) => option.value === q.user)
          ? q.user
          : '';
      const from = typeof q.from === 'string' && DAY.test(q.from) ? q.from : '';
      const to = typeof q.to === 'string' && DAY.test(q.to) ? q.to : '';
      const rawPage = typeof q.page === 'string' ? Number.parseInt(q.page, 10) : 1;
      const page = Number.isInteger(rawPage) ? Math.min(Math.max(rawPage, 1), 1000) : 1;

      const result = await listAudit(svc.pool, {
        ...(category ? { actions: actionsIn(category) } : {}),
        actor,
        from,
        to,
        page,
        scope,
      });

      // Names for the sentences: accounts, content items and images that the page mentions.
      const accountIds = new Set<string>();
      const contentIds: string[] = [];
      const mediaIds: string[] = [];
      for (const row of result.rows) {
        if (row.entity === 'admin_user' && row.entityId) accountIds.add(row.entityId);
        if (row.entity === 'content' && row.entityId) contentIds.push(row.entityId);
        if (row.entity === 'media' && row.entityId) mediaIds.push(row.entityId);
      }
      const accountNames = new Map(names);
      const missing = [...accountIds].filter((id) => !accountNames.has(id));
      if (missing.length) {
        const found = await svc.pool.query(
          'SELECT id::text, display_name FROM admin_users WHERE id::text = ANY($1::text[])',
          [missing],
        );
        for (const row of found.rows)
          accountNames.set(row.id as string, row.display_name as string);
      }
      const contentTitles = new Map<string, string>();
      if (contentIds.length) {
        const found = await svc.pool.query(
          'SELECT id::text, title FROM content_items WHERE id::text = ANY($1::text[])',
          [contentIds],
        );
        for (const row of found.rows) contentTitles.set(row.id as string, row.title as string);
      }
      const mediaTitles = new Map<string, string>();
      if (mediaIds.length) {
        const found = await svc.pool.query(
          'SELECT id::text, title, display_name FROM media_assets WHERE id::text = ANY($1::text[])',
          [mediaIds],
        );
        for (const row of found.rows) {
          mediaTitles.set(row.id as string, (row.title || row.display_name) as string);
        }
      }

      const personOf = (id: string): string => {
        if (id.startsWith('user:')) return accountNames.get(id.slice(5)) ?? 'A removed account';
        if (id === 'system') return 'The site (automatic)';
        if (id === 'anonymous') return 'Someone not signed in';
        return 'Someone';
      };
      const itemOf = (row: AuditRow): string => {
        if (row.entity === 'content') {
          const typeId = String(row.metadata.type ?? '');
          const def = getDefinition(typeId);
          const title = row.entityId ? contentTitles.get(row.entityId) : undefined;
          const label = title || String(row.metadata.slug ?? '') || 'an item';
          return def ? `${def.plural}: ${label}` : label;
        }
        if (row.entity === 'media') {
          return row.entityId ? (mediaTitles.get(row.entityId) ?? '') : '';
        }
        return '';
      };

      const rows = result.rows.map((row) => {
        const actorName = personOf(row.actor);
        const target =
          row.entity === 'admin_user' && row.entityId
            ? (accountNames.get(row.entityId) ?? 'an account')
            : 'an account';
        const shown = describe(row.action, {
          actor: actorName,
          target,
          item: itemOf(row),
          meta: row.metadata,
        });
        return {
          id: row.id,
          sentence: shown.sentence,
          icon: shown.icon,
          createdAt: row.createdAt,
          actorName,
          ip: row.ip,
          code: row.action,
          details: detailRows(row.metadata),
        };
      });

      const params = (target: number): string => {
        const search = new URLSearchParams();
        if (category) search.set('category', category);
        if (actor) search.set('user', actor);
        if (from) search.set('from', from);
        if (to) search.set('to', to);
        if (target > 1) search.set('page', String(target));
        const text = search.toString();
        return text ? `?${text}` : '';
      };
      await renderAdminShell(req, res, 'admin/pages/audit', {
        title: 'Audit log',
        navId: 'audit',
        data: {
          rows,
          page,
          pageSize: AUDIT_PAGE_SIZE,
          hasMore: result.hasMore,
          categories: AUDIT_CATEGORIES,
          actorOptions,
          filter: { category, user: actor, from, to },
          scopeNote: ownerView
            ? ''
            : 'You see your own events and those of the editors you manage.',
          newerHref: page > 1 ? params(page - 1) : null,
          olderHref: result.hasMore ? params(page + 1) : null,
        },
      });
    }),
  );

  return router;
}
