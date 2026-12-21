import { PH_LIBRARY, resolveFeature } from '../../lib/phosphor.js';
import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { requirePermission } from '../../admin/middleware.js';
import { requireRecentPassword } from '../../admin/auth.js';
import {
  renderAdminShell,
  requestInfo,
  requireCsrf,
  requireSignedIn,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import type { AdminServices } from '../../admin/services.js';
import { recentlyReauthenticated } from '../../admin/sessions.js';
import { sectionAllowed } from '../../admin/middleware.js';
import { latestSubmissionFor, reviewStatusFor } from '../../admin/review.js';
import { listUsers } from '../../admin/users.js';
import { contentCounts } from '../../admin/dashboard.js';
import { allDefinitions, getDefinition } from '../../content/registry.js';
import { ICON_NAMES, maxLengthOf } from '../../content/validate.js';
import { MARKDOWN_MAX_CHARS, renderMarkdown } from '../../content/markdown.js';
import { CONTENT_SEARCH_BOUND } from '../../content/store.js';
import { getReadyAsset, getVariants } from '../../media/assets.js';
import {
  archiveItem,
  createItem,
  deleteItem,
  displayStatus,
  getItem,
  getSingletonItem,
  getVersion,
  isUuid,
  listHistory,
  listItems,
  moveItem,
  publishItem,
  restoreVersion,
  saveDraft,
  slugLocked,
  STATUS_FILTERS,
  STATUS_LABELS,
  unarchiveItem,
  unpublishItem,
  type Ctx,
  type Failure,
  type ItemRow,
  type StatusFilter,
} from '../../content/store.js';
import type { ContentDefinition, FieldValues } from '../../content/types.js';
import { can } from '../../security/permissions.js';
import { contentFormBody, previewFormBody } from '../../http/parsers.js';
import { emptyForm, field, flashFrom, reauthFailure, type FormState } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;
type Kind = 'edit' | 'publish' | 'delete';

const RESERVED_FORM_KEYS = new Set(['_csrf', 'baseVersion', 'slug', 'note']);
const PREVIEW_LIMIT = { max: 30, windowMs: 60_000 };

const ACTIONS = {
  publish: { kind: 'publish' as Kind, done: 'content-published' },
  unpublish: { kind: 'publish' as Kind, done: 'content-unpublished' },
  archive: { kind: 'publish' as Kind, done: 'content-archived' },
  unarchive: { kind: 'publish' as Kind, done: 'content-restored' },
  delete: { kind: 'delete' as Kind, done: 'content-deleted' },
} as const;
type ActionKey = keyof typeof ACTIONS;
const isAction = (value: string): value is ActionKey =>
  Object.prototype.hasOwnProperty.call(ACTIONS, value);

const defOf = (res: Response): ContentDefinition => res.locals.contentDef as ContentDefinition;

/**
 * The status shown to a person. Review overrides the plain state, and people who cannot
 * publish see "Live" instead of "Published".
 */
function shownStatus(
  state: string,
  review: { pending: boolean; changesRequested: boolean } | undefined,
  publishes: boolean,
): { key: string; label: string } {
  if (review?.pending) return { key: 'review', label: 'In review' };
  if (review?.changesRequested && state !== 'archived') {
    return { key: 'changes', label: 'Changes requested' };
  }
  if (!publishes && state === 'published') return { key: 'published', label: 'Live' };
  if (!publishes && state === 'changed') return { key: 'changed', label: 'Live, newer draft' };
  return { key: state, label: (STATUS_LABELS as Record<string, string>)[state] ?? state };
}

/** What the form shows for each field, as strings, from stored data. */
function displayValues(
  def: ContentDefinition,
  data: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of def.fields) {
    const raw = data[f.name];
    if (f.kind === 'boolean') out[f.name] = raw === true ? 'on' : '';
    else if (f.kind === 'number') out[f.name] = typeof raw === 'number' ? String(raw) : '';
    else out[f.name] = typeof raw === 'string' ? raw : '';
  }
  return out;
}

export function contentRouter(svc: AdminServices): Router {
  const router = Router();
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const ctxOf = (req: Request, res: Response): Ctx => ({
    actor: `user:${me(res).user.id}`,
    ip: requestInfo(req).ip,
    maxVersions: svc.config.contentMaxVersions,
  });
  const needsPassword = (res: Response): boolean =>
    !recentlyReauthenticated(me(res).session, svc.now());

  /** Finds the content type from the address and checks the permission, server side. */
  const typeGate = (kind: Kind): RequestHandler[] => [
    requireSignedIn(svc),
    wrap(async (req, res, next: NextFunction) => {
      const def = getDefinition(String(req.params.type ?? ''));
      if (!def) {
        res.redirect(303, `${base(res)}/`);
        return;
      }
      // A section the person does not have is answered exactly like a section that does not exist.
      if (!sectionAllowed(res, def.id)) {
        res.redirect(303, `${base(res)}/`);
        return;
      }
      res.locals.contentDef = def;
      if (!can(me(res).user.role, def.permissions[kind])) {
        res.status(403);
        await renderAdminShell(req, res, 'admin/pages/forbidden', {
          title: 'Not allowed',
          navId: 'none',
        });
        return;
      }
      next();
    }),
  ];
  const post = (kind: Kind, parser: RequestHandler = contentFormBody): RequestHandler[] => [
    parser,
    ...typeGate(kind),
    requireCsrf(svc, 'session'),
  ];

  const hrefOf = (res: Response, item: ItemRow): string =>
    defOf(res).singleton
      ? `${base(res)}/content/${defOf(res).id}`
      : `${base(res)}/content/${defOf(res).id}/${item.id}`;
  const listHref = (res: Response): string => `${base(res)}/content/${defOf(res).id}`;

  const names = async (): Promise<Map<string, string>> => {
    const users = await listUsers(svc.pool);
    const map = new Map(users.map((user) => [`user:${user.id}`, user.displayName]));
    map.set('system', 'System');
    return map;
  };
  const nameOf = (map: Map<string, string>, actor: string): string =>
    map.get(actor) ?? (actor.startsWith('user:') ? 'Removed user' : actor);

  const statusCode = (failure: Failure): number =>
    failure.kind === 'invalid'
      ? 400
      : failure.kind === 'conflict' || failure.kind === 'refused'
        ? 409
        : 404;

  /* Edit form ------------------------------------------------------------------------ */

  const renderForm = async (
    req: Request,
    res: Response,
    item: ItemRow | null,
    form: FormState,
    extra: { baseVersion?: number; conflict?: boolean } = {},
  ): Promise<void> => {
    const def = defOf(res);
    const role = me(res).user.role;
    const state = item ? displayStatus(item) : null;
    const archived = state === 'archived';
    const imageNames = def.fields.filter((f) => f.kind === 'image').map((f) => f.name);
    const imageInfo: Record<string, unknown> = {};
    for (const name of imageNames) {
      const id = form.values[name];
      if (!id || imageInfo[id]) continue;
      const asset = await getReadyAsset(svc.pool, id);
      if (!asset) {
        imageInfo[id] = { missing: true };
        continue;
      }
      const variants = await getVariants(svc.pool, asset.id);
      imageInfo[id] = {
        url: svc.media.url(asset.id, variants.some((v) => v.name === 'w480') ? 'w480' : 'original'),
        title: asset.title || asset.displayName,
        alt: asset.alt,
        decorative: asset.decorative,
        missing: false,
      };
    }
    const settings = svc.media.settings.get();
    const latest = item ? await latestSubmissionFor(svc.pool, item.id) : null;
    const publishes = can(role, def.permissions.publish);
    const shown = state
      ? shownStatus(
          state,
          latest
            ? {
                pending: latest.status === 'pending',
                changesRequested: latest.status === 'changes_requested',
              }
            : undefined,
          publishes,
        )
      : null;
    await renderAdminShell(req, res, 'admin/pages/content-edit', {
      title: item ? `Edit ${def.singular.toLowerCase()}` : `New ${def.singular.toLowerCase()}`,
      navId: `content-${def.id}`,
      focus: {
        back: def.singleton ? `${base(res)}/content` : listHref(res),
        title: item ? item.title || def.singular : `New ${def.singular.toLowerCase()}`,
      },
      extraScript:
        imageNames.length > 0 ? ['admin/content.js', 'admin/image-field.js'] : 'admin/content.js',
      data: {
        imageInfo,
        hasImageField: imageNames.length > 0,
        pickerUrl: `${base(res)}/media/picker.json`,
        uploadUrl: `${base(res)}/media/upload`,
        libraryUrl: `${base(res)}/media`,
        maxFileMb: settings.maxFileMb,
        def,
        fields: def.fields.map((f) => ({ ...f, maxlen: maxLengthOf(f) })),
        iconNames: ICON_NAMES,
        libraryIcons: PH_LIBRARY,
        resolveFeatureIcon: resolveFeature,
        item,
        form,
        flash: flashFrom(req),
        baseVersion: extra.baseVersion ?? item?.currentVersion ?? 0,
        conflict: extra.conflict === true,
        statusKey: state,
        statusLabel: shown ? shown.label : '',
        shownKey: shown ? shown.key : '',
        canSubmit: can(role, 'content.submit') && !!item && !archived,
        latest,
        archived,
        slugLocked: item ? slugLocked(def, item) : false,
        showSlug: def.slug.kind !== 'fixed',
        canPublish: can(role, def.permissions.publish),
        canDelete: can(role, def.permissions.delete) && !def.singleton,
        canArchive: can(role, def.permissions.publish) && !def.singleton,
        listHref: listHref(res),
        itemHref: item ? hrefOf(res, item) : listHref(res),
        itemBase: item ? `${base(res)}/content/${def.id}/${item.id}` : '',
        previewUrl: `${base(res)}/content/${def.id}/preview`,
      },
    });
  };

  const readForm = (req: Request, def: ContentDefinition) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const values: Record<string, unknown> = {};
    for (const key of Object.keys(body)) {
      if (!RESERVED_FORM_KEYS.has(key) && key !== '__proto__') values[key] = body[key];
    }
    const shown: Record<string, string> = {};
    for (const f of def.fields) {
      const raw = body[f.name];
      shown[f.name] = typeof raw === 'string' ? raw : '';
    }
    const shownSlug = field(req, 'slug', 120);
    const note = field(req, 'note', 400);
    shown.slug = shownSlug;
    shown.note = note;
    const baseVersion = Number.parseInt(field(req, 'baseVersion', 12), 10);
    return {
      values,
      slug: shownSlug,
      note,
      shown,
      baseVersion: Number.isInteger(baseVersion) ? baseVersion : -1,
    };
  };

  /* Preview --------------------------------------------------------------------------- */

  router.post(
    '/content/:type/preview',
    ...post('edit', previewFormBody),
    wrap(async (req, res) => {
      const key = `adm:preview:${me(res).user.id}`;
      const hit = await svc.store.increment(key, PREVIEW_LIMIT.windowMs, svc.now());
      if (hit.count > PREVIEW_LIMIT.max) {
        const seconds = Math.max(1, Math.ceil(hit.resetMs / 1000));
        res.setHeader('Retry-After', String(seconds));
        res.status(429).json({ error: 'Too many previews. Wait a moment and try again.' });
        return;
      }
      const raw = (req.body as Record<string, unknown> | undefined)?.text;
      const text = typeof raw === 'string' ? raw : '';
      if (text.length > MARKDOWN_MAX_CHARS) {
        res.status(413).json({ error: 'That text is too long to preview.' });
        return;
      }
      res.json({ html: renderMarkdown(text) });
    }),
  );

  /* List, or the single item of a singleton ------------------------------------------ */

  router.get(
    '/content',
    requireSignedIn(svc),
    requirePermission('content.edit'),
    wrap(async (req, res) => {
      const counts = await contentCounts(svc.pool);
      const byId = new Map(counts.map((row) => [row.id, row]));
      // Exactly the sections the person may open, the same check every content route uses.
      const sections = allDefinitions()
        .filter((def) => sectionAllowed(res, def.id))
        .map((def) => {
          const row = byId.get(def.id);
          return {
            id: def.id,
            label: def.plural,
            icon: def.icon,
            live: (row?.published ?? 0) + (row?.changed ?? 0),
            drafts: row?.draft ?? 0,
            inReview: row?.inReview ?? 0,
          };
        });
      await renderAdminShell(req, res, 'admin/pages/content-hub', {
        title: 'Content',
        navId: 'content',
        data: { sections, flash: flashFrom(req) },
      });
    }),
  );

  router.get(
    '/content/:type',
    ...typeGate('edit'),
    wrap(async (req, res) => {
      const def = defOf(res);
      if (def.singleton) {
        const item = await getSingletonItem(svc.pool, def);
        if (!item) {
          await renderForm(req, res, null, { values: {}, errors: {} });
          return;
        }
        const version = await getVersion(svc.pool, item.id, item.currentVersion);
        await renderForm(req, res, item, {
          values: displayValues(def, version?.data ?? {}),
          errors: {},
        });
        return;
      }
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const rawStatus = typeof req.query.status === 'string' ? req.query.status : '';
      const status = (STATUS_FILTERS as readonly string[]).includes(rawStatus)
        ? (rawStatus as StatusFilter)
        : '';
      const rawPage = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
      const page = Number.isInteger(rawPage) ? Math.min(Math.max(rawPage, 1), 1000) : 1;
      const result = await listItems(svc.pool, def, { q, status, page });
      const role = me(res).user.role;
      const canPublish = can(role, def.permissions.publish);
      // Reorder mode is a plain query parameter. It only applies to manually ordered sections,
      // for people who may publish, on the unfiltered list.
      const canReorder =
        def.order === 'manual' && canPublish && !q && (status === '' || status === 'all');
      const reorder = canReorder && req.query.reorder === '1';
      const reviews = await reviewStatusFor(
        svc.pool,
        result.rows.map((item) => item.id),
      );
      const rows = result.rows.map((item, index) => {
        const state = displayStatus(item);
        const shown = shownStatus(state, reviews.get(item.id), canPublish);
        return {
          item,
          statusKey: shown.key,
          statusLabel: shown.label,
          canUp: reorder && state !== 'archived' && (index > 0 || page > 1),
          canDown:
            reorder && state !== 'archived' && (index < result.rows.length - 1 || result.hasMore),
        };
      });
      const query = (target: number): string => {
        const search = new URLSearchParams();
        if (q) search.set('q', q);
        if (status) search.set('status', status);
        if (reorder) search.set('reorder', '1');
        if (target > 1) search.set('page', String(target));
        const text = search.toString();
        return text ? `?${text}` : '';
      };
      await renderAdminShell(req, res, 'admin/pages/content-list', {
        title: def.plural,
        navId: `content-${def.id}`,
        extraScript: 'admin/list.js',
        data: {
          def,
          rows,
          q,
          status,
          page,
          reorder,
          canReorder,
          truncated: result.truncated,
          bound: CONTENT_SEARCH_BOUND,
          flash: flashFrom(req),
          newerHref: page > 1 ? query(page - 1) : null,
          olderHref: result.hasMore ? query(page + 1) : null,
          statusOptions: [
            { value: '', label: 'All' },
            { value: 'published', label: 'Live' },
            { value: 'draft', label: 'Drafts' },
            { value: 'changed', label: STATUS_LABELS.changed },
            { value: 'archived', label: 'Archived' },
          ],
          canCreate: can(role, def.permissions.edit),
          total: null,
        },
      });
    }),
  );

  /* Create ----------------------------------------------------------------------------- */

  router.get(
    '/content/:type/new',
    ...typeGate('edit'),
    wrap(async (req, res) => {
      const def = defOf(res);
      if (def.singleton && (await getSingletonItem(svc.pool, def))) {
        res.redirect(303, listHref(res));
        return;
      }
      const values: Record<string, string> = {};
      const form: FormState = { values, errors: {} };
      await renderForm(req, res, null, form);
    }),
  );

  router.post(
    '/content/:type',
    ...post('edit'),
    wrap(async (req, res) => {
      const def = defOf(res);
      const input = readForm(req, def);
      const result = await createItem(svc.pool, def, ctxOf(req, res), {
        values: input.values,
        slug: input.slug,
        note: input.note,
      });
      if (!result.ok) {
        const errors = { ...(result.errors ?? {}) };
        if (!result.errors) errors._form = result.message;
        res.status(statusCode(result));
        await renderForm(req, res, null, { values: input.shown, errors });
        return;
      }
      res.redirect(303, `${hrefOf(res, result.item)}?done=content-created`);
    }),
  );

  /* History ---------------------------------------------------------------------------- */

  const loadItem = async (req: Request, res: Response): Promise<ItemRow | null> => {
    const id = String(req.params.id ?? '');
    const item = isUuid(id) ? await getItem(svc.pool, defOf(res).id, id) : null;
    if (!item) res.redirect(303, listHref(res));
    return item;
  };

  router.get(
    '/content/:type/:id/history',
    ...typeGate('edit'),
    wrap(async (req, res) => {
      const item = await loadItem(req, res);
      if (!item) return;
      const def = defOf(res);
      const rawPage = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
      const page = Number.isInteger(rawPage) ? Math.min(Math.max(rawPage, 1), 1000) : 1;
      const [history, nameMap] = await Promise.all([
        listHistory(svc.pool, def, item, page),
        names(),
      ]);
      const itemBase = `${base(res)}/content/${def.id}/${item.id}`;
      await renderAdminShell(req, res, 'admin/pages/content-history', {
        title: `History of ${item.title || def.singular}`,
        navId: `content-${def.id}`,
        data: {
          def,
          item,
          itemBase,
          backHref: hrefOf(res, item),
          archived: item.status === 'archived',
          rows: history.rows.map((row) => ({ ...row, who: nameOf(nameMap, row.createdBy) })),
          page,
          newerHref: page > 1 ? `?page=${page - 1}` : null,
          olderHref: history.hasMore ? `?page=${page + 1}` : null,
        },
      });
    }),
  );

  const loadVersion = async (req: Request, res: Response) => {
    const item = await loadItem(req, res);
    if (!item) return null;
    const number = Number.parseInt(String(req.params.n ?? ''), 10);
    const version = Number.isInteger(number) ? await getVersion(svc.pool, item.id, number) : null;
    if (!version) {
      res.redirect(303, `${base(res)}/content/${defOf(res).id}/${item.id}/history`);
      return null;
    }
    return { item, version };
  };

  router.get(
    '/content/:type/:id/versions/:n',
    ...typeGate('edit'),
    wrap(async (req, res) => {
      const found = await loadVersion(req, res);
      if (!found) return;
      const def = defOf(res);
      const nameMap = await names();
      const fields = await Promise.all(
        def.fields.map(async (f) => {
          const raw = found.version.data[f.name];
          if (f.sensitive) return { label: f.label, hidden: true, text: '', html: '' };
          if (f.kind === 'image' && typeof raw === 'string' && raw !== '') {
            const asset = await getReadyAsset(svc.pool, raw);
            if (!asset)
              return {
                label: f.label,
                hidden: false,
                text: '',
                html: '',
                image: { missing: true },
              };
            const variants = await getVariants(svc.pool, asset.id);
            const thumb = variants.some((v) => v.name === 'w480') ? 'w480' : 'original';
            return {
              label: f.label,
              hidden: false,
              text: '',
              html: '',
              image: {
                missing: false,
                url: svc.media.url(asset.id, thumb),
                title: asset.title || asset.displayName,
              },
            };
          }
          const text =
            f.kind === 'boolean'
              ? raw === true
                ? 'Yes'
                : 'No'
              : raw === null || raw === undefined
                ? ''
                : String(raw);
          return {
            label: f.label,
            hidden: false,
            text,
            html: f.kind === 'markdown' && text ? renderMarkdown(text) : '',
          };
        }),
      );
      const itemBase = `${base(res)}/content/${def.id}/${found.item.id}`;
      await renderAdminShell(req, res, 'admin/pages/content-version', {
        title: `Version ${found.version.version}`,
        navId: `content-${def.id}`,
        data: {
          def,
          item: found.item,
          version: found.version,
          who: nameOf(nameMap, found.version.createdBy),
          fields,
          isCurrent: found.version.version === found.item.currentVersion,
          archived: found.item.status === 'archived',
          itemBase,
        },
      });
    }),
  );

  const restoreConfirm = async (
    req: Request,
    res: Response,
    item: ItemRow,
    number: number,
    form: FormState = emptyForm(),
  ): Promise<void> => {
    const itemBase = `${base(res)}/content/${defOf(res).id}/${item.id}`;
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: `Restore version ${number}`,
      navId: `content-${defOf(res).id}`,
      data: {
        form,
        needsPassword: false,
        spec: {
          title: `Restore version ${number}`,
          message:
            'This saves a new draft version with the values of the older one. Nothing is rewritten and the public site does not change until you publish.',
          button: 'Restore version',
          action: `${itemBase}/versions/${number}/restore`,
          cancel: `${itemBase}/history`,
        },
      },
    });
  };

  router.get(
    '/content/:type/:id/versions/:n/restore',
    ...typeGate('edit'),
    wrap(async (req, res) => {
      const found = await loadVersion(req, res);
      if (found) await restoreConfirm(req, res, found.item, found.version.version);
    }),
  );

  router.post(
    '/content/:type/:id/versions/:n/restore',
    ...post('edit'),
    wrap(async (req, res) => {
      const found = await loadVersion(req, res);
      if (!found) return;
      const result = await restoreVersion(
        svc.pool,
        defOf(res),
        ctxOf(req, res),
        found.item.id,
        found.version.version,
      );
      if (!result.ok) {
        const form = emptyForm();
        form.errors.form = result.message;
        res.status(statusCode(result));
        await restoreConfirm(req, res, found.item, found.version.version, form);
        return;
      }
      res.redirect(
        303,
        `${hrefOf(res, found.item)}?done=${result.unchanged ? 'content-unchanged' : 'content-version-restored'}`,
      );
    }),
  );

  /* Reorder --------------------------------------------------------------------------- */

  router.post(
    '/content/:type/:id/move/:direction',
    ...post('publish'),
    wrap(async (req, res) => {
      const direction = String(req.params.direction ?? '');
      const id = String(req.params.id ?? '');
      if (!['up', 'down', 'top', 'bottom'].includes(direction) || !isUuid(id)) {
        res.redirect(303, listHref(res));
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      // Each move returns to the same place in the list, still in reorder mode.
      const back = new URLSearchParams();
      const bodyStatus = typeof body.status === 'string' ? body.status : '';
      if ((STATUS_FILTERS as readonly string[]).includes(bodyStatus) && bodyStatus) {
        back.set('status', bodyStatus);
      }
      const bodyPage = typeof body.page === 'string' ? Number.parseInt(body.page, 10) : 1;
      if (Number.isInteger(bodyPage) && bodyPage > 1 && bodyPage <= 1000) {
        back.set('page', String(bodyPage));
      }
      if (body.reorder === '1') back.set('reorder', '1');
      const tail = back.toString() ? `&${back.toString()}` : '';
      const result = await moveItem(
        svc.pool,
        defOf(res),
        ctxOf(req, res),
        id,
        direction as 'up' | 'down' | 'top' | 'bottom',
      );
      if (!result.ok) {
        res.redirect(303, listHref(res));
        return;
      }
      res.redirect(303, `${listHref(res)}?done=content-moved${tail}`);
    }),
  );

  /* Publish, unpublish, archive, restore, delete: confirm step then apply ------------- */

  const actionGate = (): RequestHandler => (req, res, next) => {
    // The action decides which permission applies, so it is checked before the type gate.
    const action = String(req.params.action ?? '');
    if (!isAction(action)) {
      next('route');
      return;
    }
    next();
  };

  const confirmPage = async (
    req: Request,
    res: Response,
    item: ItemRow,
    action: ActionKey,
    form: FormState = emptyForm(),
  ): Promise<void> => {
    const def = defOf(res);
    const label = item.title || def.singular;
    const copy: Record<
      ActionKey,
      { title: string; message: string; button: string; danger?: boolean }
    > = {
      publish: {
        title: `Publish ${label}`,
        message: `Version ${item.currentVersion} becomes what the public site can show.`,
        button: 'Publish',
      },
      unpublish: {
        title: `Unpublish ${label}`,
        message: 'The public site stops showing it. Your versions are kept and it becomes a draft.',
        button: 'Unpublish',
      },
      archive: {
        title: `Archive ${label}`,
        message:
          'It is removed from the public site and hidden from the default list. You can restore it later.',
        button: 'Archive',
        danger: true,
      },
      unarchive: {
        title: `Restore ${label} from the archive`,
        message:
          'It returns to the state it had before it was archived. If it was published, it is public again.',
        button: 'Restore',
      },
      delete: {
        title: `Delete ${label} permanently`,
        message: 'The item and all of its versions are removed for good. This cannot be undone.',
        button: 'Delete permanently',
        danger: true,
      },
    };
    const itemBase = `${base(res)}/content/${def.id}/${item.id}`;
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: copy[action].title,
      navId: `content-${def.id}`,
      data: {
        form,
        needsPassword: action === 'delete' && needsPassword(res),
        spec: {
          ...copy[action],
          action: `${itemBase}/${action}`,
          cancel: hrefOf(res, item),
          hidden: action === 'publish' ? { version: String(item.currentVersion) } : null,
          roleChoices: null,
        },
      },
    });
  };

  /** The permission for an action is chosen per action, so this gate wraps both verbs. */
  const actionChain = (withBody: boolean): RequestHandler[] => [
    ...(withBody ? [contentFormBody] : []),
    actionGate(),
    requireSignedIn(svc),
    wrap(async (req, res, next: NextFunction) => {
      const def = getDefinition(String(req.params.type ?? ''));
      const action = String(req.params.action ?? '') as ActionKey;
      if (!def) {
        res.redirect(303, `${base(res)}/`);
        return;
      }
      res.locals.contentDef = def;
      const kind = ACTIONS[action].kind;
      if (
        !can(me(res).user.role, def.permissions.edit) ||
        !can(me(res).user.role, def.permissions[kind])
      ) {
        res.status(403);
        await renderAdminShell(req, res, 'admin/pages/forbidden', {
          title: 'Not allowed',
          navId: 'none',
        });
        return;
      }
      next();
    }),
    ...(withBody ? [requireCsrf(svc, 'session')] : []),
  ];

  router.get(
    '/content/:type/:id/:action',
    ...actionChain(false),
    wrap(async (req, res) => {
      const item = await loadItem(req, res);
      if (!item) return;
      const action = String(req.params.action) as ActionKey;
      if (defOf(res).singleton && ['archive', 'unarchive', 'delete'].includes(action)) {
        res.redirect(303, hrefOf(res, item));
        return;
      }
      await confirmPage(req, res, item, action);
    }),
  );

  router.post(
    '/content/:type/:id/:action',
    ...actionChain(true),
    wrap(async (req, res) => {
      const item = await loadItem(req, res);
      if (!item) return;
      const def = defOf(res);
      const action = String(req.params.action) as ActionKey;
      const ctx = ctxOf(req, res);
      const form = emptyForm();

      if (action === 'delete') {
        const reauth = await requireRecentPassword(
          svc,
          me(res),
          field(req, 'currentPassword', 1024),
          requestInfo(req),
        );
        if (reauth.kind !== 'ok') {
          const failure = reauthFailure(res, reauth);
          form.errors.currentPassword = failure.message;
          res.status(failure.status);
          await confirmPage(req, res, item, action, form);
          return;
        }
      }

      let result: { ok: true; changed?: boolean } | Failure;
      if (action === 'publish') {
        const asked = Number.parseInt(field(req, 'version', 12), 10);
        result = await publishItem(
          svc.pool,
          def,
          ctx,
          item.id,
          Number.isInteger(asked) ? asked : null,
        );
      } else if (action === 'unpublish') {
        result = await unpublishItem(svc.pool, def, ctx, item.id);
      } else if (action === 'archive') {
        result = await archiveItem(svc.pool, def, ctx, item.id);
      } else if (action === 'unarchive') {
        result = await unarchiveItem(svc.pool, def, ctx, item.id);
      } else {
        result = await deleteItem(svc.pool, def, ctx, item.id);
      }
      if (!result.ok) {
        form.errors.form = result.message;
        res.status(statusCode(result));
        const fresh = await getItem(svc.pool, def.id, item.id);
        if (fresh) await confirmPage(req, res, fresh, action, form);
        else res.redirect(303, listHref(res));
        return;
      }
      if (action === 'delete') {
        res.redirect(303, `${listHref(res)}?done=content-deleted`);
        return;
      }
      const noop = result.changed === false;
      const done =
        action === 'publish' && noop ? 'content-already-published' : ACTIONS[action].done;
      res.redirect(303, `${hrefOf(res, item)}?done=${done}`);
    }),
  );

  /* Edit and save ---------------------------------------------------------------------- */

  router.get(
    '/content/:type/:id',
    ...typeGate('edit'),
    wrap(async (req, res) => {
      const item = await loadItem(req, res);
      if (!item) return;
      const def = defOf(res);
      if (def.singleton) {
        res.redirect(303, listHref(res));
        return;
      }
      const version = await getVersion(svc.pool, item.id, item.currentVersion);
      await renderForm(req, res, item, {
        values: displayValues(def, version?.data ?? {}),
        errors: {},
      });
    }),
  );

  router.post(
    '/content/:type/:id',
    ...post('edit'),
    wrap(async (req, res) => {
      const item = await loadItem(req, res);
      if (!item) return;
      const def = defOf(res);
      const input = readForm(req, def);
      const result = await saveDraft(svc.pool, def, ctxOf(req, res), item.id, input.baseVersion, {
        values: input.values,
        slug: input.slug,
        note: input.note,
      });
      if (!result.ok) {
        const errors = { ...(result.errors ?? {}) };
        if (!result.errors) errors._form = result.message;
        const fresh = (await getItem(svc.pool, def.id, item.id)) ?? item;
        res.status(statusCode(result));
        await renderForm(
          req,
          res,
          fresh,
          { values: input.shown, errors },
          {
            baseVersion: input.baseVersion,
            conflict: result.kind === 'conflict',
          },
        );
        return;
      }
      const key = result.unchanged ? 'content-unchanged' : 'content-saved';
      res.redirect(303, `${hrefOf(res, result.item)}?done=${key}`);
    }),
  );

  return router;
}

export type { FieldValues };
