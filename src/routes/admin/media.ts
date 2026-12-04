import { Router, type Request, type RequestHandler, type Response } from 'express';
import { requireRecentPassword } from '../../admin/auth.js';
import { writeAudit } from '../../admin/audit.js';
import { originAllowed, verifySessionCsrf } from '../../admin/csrf.js';
import {
  renderAdminShell,
  requestInfo,
  requireCsrf,
  requirePermission,
  requireSignedIn,
  sectionAllowed,
  stateOf,
  wrap,
} from '../../admin/middleware.js';
import type { AdminServices } from '../../admin/services.js';
import { recentlyReauthenticated } from '../../admin/sessions.js';
import { getDefinition } from '../../content/registry.js';
import { listUsage } from '../../content/store.js';
import { formBody } from '../../http/parsers.js';
import {
  auditDeleted,
  beginDelete,
  getAsset,
  getVariants,
  libraryTotals,
  LIBRARY_SEARCH_BOUND,
  listLibrary,
  removeRow,
  updateMeta,
  usedByCount,
  variantsFor,
  type AssetRow,
  type LibraryFilter,
  type MediaCtx,
  type VariantRow,
} from '../../media/assets.js';
import { attachAvatar, storeAvatar } from '../../media/avatar.js';
import { possibleKeysFor } from '../../media/keys.js';
import { isConfigured, isAssetId } from '../../media/types.js';
import {
  MULTIPART_OVERHEAD,
  fail,
  readMultipart,
  storeUpload,
  type UploadFailure,
} from '../../media/upload.js';
import { can } from '../../security/permissions.js';
import { emptyForm, field, flashFrom, reauthFailure } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

export function mediaRouter(svc: AdminServices): Router {
  const router = Router();
  const media = svc.media;
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const ctxOf = (req: Request, res: Response): MediaCtx => ({
    actor: `user:${me(res).user.id}`,
    ip: requestInfo(req).ip,
  });
  const gate: RequestHandler[] = [requireSignedIn(svc), requirePermission('media.upload')];
  const post: RequestHandler[] = [formBody, ...gate, requireCsrf(svc, 'session')];

  /** The smallest variant that is still sharp in a grid. */
  const thumbOf = (variants: VariantRow[]): string =>
    variants.some((v) => v.name === 'w480') ? 'w480' : 'original';

  const card = (asset: AssetRow, variants: VariantRow[]) => ({
    id: asset.id,
    title: asset.title || asset.displayName,
    alt: asset.alt,
    decorative: asset.decorative,
    width: asset.width,
    height: asset.height,
    thumb: media.url(asset.id, thumbOf(variants) as never),
    needsAlt: asset.alt === '' && !asset.decorative,
  });

  /* Upload ---------------------------------------------------------------------------- */

  const isAvatarUpload = (req: Request): boolean => req.query.purpose === 'avatar';

  const sendFailure = (req: Request, res: Response, failure: UploadFailure): void => {
    if (isAvatarUpload(req) && req.query.redirect === '1') {
      // A plain form post (no JavaScript) goes back to the profile screen.
      if (failure.code !== 'too_large') req.resume();
      res.redirect(303, `${base(res)}/account/profile?picture=failed`);
      return;
    }
    if (failure.retryAfter) res.setHeader('Retry-After', String(failure.retryAfter));
    res.setHeader('Connection', 'close');
    // Let the browser finish sending so it can read this answer, unless the upload is huge.
    if (failure.code !== 'too_large') req.resume();
    res.status(failure.status).json({ ok: false, code: failure.code, error: failure.message });
  };

  router.post(
    '/media/upload',
    ...gate,
    wrap(async (req, res) => {
      const loaded = me(res);
      const settings = media.settings.get();
      const rejected = async (failure: UploadFailure, bytes: number | null): Promise<void> => {
        const quiet = ['csrf', 'rate', 'busy', 'aborted', 'timeout'].includes(failure.code);
        if (!quiet) {
          await writeAudit(svc.pool, {
            actor: `user:${loaded.user.id}`,
            action: 'media.upload_rejected',
            entity: 'media',
            ip: requestInfo(req).ip,
            metadata: { reason: failure.code, ...(bytes !== null ? { bytes } : {}) },
          });
        }
        sendFailure(req, res, failure);
      };

      // 1. Cheap checks first, before a byte of the body is read.
      const host = req.get('host');
      const allowed = [svc.config.publicSiteUrl, ...(host ? [`${req.protocol}://${host}`] : [])];
      if (!originAllowed(req, allowed)) {
        return rejected(
          fail(403, 'csrf', 'The request was refused. Reload the page and try again.'),
          null,
        );
      }
      if (!settings.enabled)
        return rejected(fail(409, 'storage_off', 'Media storage is turned off.'), null);
      if (!isConfigured(settings)) {
        return rejected(fail(409, 'storage_not_configured', 'Media storage is not set up.'), null);
      }
      const hit = await svc.store.increment(`adm:upload:${loaded.user.id}`, 3_600_000, svc.now());
      if (hit.count > svc.config.media.uploadsPerHour) {
        return rejected(
          fail(
            429,
            'rate',
            'You have uploaded a lot of images this hour. Try again later.',
            Math.max(1, Math.ceil(hit.resetMs / 1000)),
          ),
          null,
        );
      }
      const declared = Number(req.headers['content-length']);
      if (!Number.isFinite(declared) || declared <= 0) {
        return rejected(
          fail(411, 'length_required', 'The upload did not say how large it is.'),
          null,
        );
      }
      const maxBytes = settings.maxFileMb * 1024 * 1024;
      if (declared > maxBytes + MULTIPART_OVERHEAD) {
        return rejected(
          fail(413, 'too_large', `That file is larger than the allowed ${settings.maxFileMb} MB.`),
          declared,
        );
      }
      const totals = await libraryTotals(svc.pool);
      if (totals.bytes >= settings.totalMb * 1024 * 1024) {
        return rejected(
          fail(
            409,
            'storage_full',
            'The library is full. Delete unused images or raise the space limit.',
          ),
          declared,
        );
      }
      const ticket = media.gate.enter();
      if (!ticket)
        return rejected(
          fail(503, 'busy', 'The server is busy processing images. Try again in a moment.', 5),
          declared,
        );

      try {
        // 2. The forgery token is checked as the form arrives, before any file is kept.
        const header = req.headers['x-csrf-token'];
        const received = await readMultipart(req, {
          maxBytes,
          tokenInHeader:
            typeof header === 'string' && verifySessionCsrf(svc, loaded.session.id, header),
          checkFormToken: (value) => verifySessionCsrf(svc, loaded.session.id, value),
        });
        if ('ok' in received) return rejected(received, declared);

        if (isAvatarUpload(req)) {
          // A profile picture goes through the same checks, then becomes this person's avatar.
          const avatar = await storeAvatar(
            media,
            settings,
            received,
            ctxOf(req, res),
            ticket,
            loaded.user.id,
          );
          if (!avatar.ok) return rejected(avatar, declared);
          if (!avatar.unchanged) {
            await attachAvatar(media, loaded.user.id, avatar.asset.id);
            await writeAudit(svc.pool, {
              actor: `user:${loaded.user.id}`,
              action: 'profile.picture_changed',
              entity: 'admin_user',
              entityId: loaded.user.id,
              ip: requestInfo(req).ip,
            });
          }
          if (req.query.redirect === '1') {
            res.redirect(303, `${base(res)}/account/profile?done=picture-changed`);
            return;
          }
          res.json({ ok: true, avatarUrl: media.url(avatar.asset.id, 'a192') });
          return;
        }
        const stored = await storeUpload(media, settings, received, ctxOf(req, res), ticket);
        if (!stored.ok) return rejected(stored, declared);
        res.json({
          ok: true,
          duplicate: stored.duplicate,
          asset: {
            ...card(stored.asset, stored.variants),
            detail: `${base(res)}/media/${stored.asset.id}`,
          },
        });
      } finally {
        ticket.release();
      }
    }),
  );

  /* Picker data ------------------------------------------------------------------------ */

  router.get(
    '/media/picker.json',
    ...gate,
    wrap(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const rawPage = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
      const page = Number.isInteger(rawPage) ? Math.min(Math.max(rawPage, 1), 1000) : 1;
      const result = await listLibrary(svc.pool, { q, filter: '', page });
      const variants = await variantsFor(
        svc.pool,
        result.rows.map((row) => row.id),
      );
      res.json({
        page,
        hasMore: result.hasMore,
        items: result.rows.map((row) => card(row, variants.get(row.id) ?? [])),
      });
    }),
  );

  /* Library ---------------------------------------------------------------------------- */

  router.get(
    '/media',
    ...gate,
    wrap(async (req, res) => {
      const role = me(res).user.role;
      const settings = media.settings.get();
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const rawFilter = typeof req.query.filter === 'string' ? req.query.filter : '';
      const filter: LibraryFilter =
        rawFilter === 'unused' || rawFilter === 'noalt' ? rawFilter : '';
      const rawPage = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : 1;
      const page = Number.isInteger(rawPage) ? Math.min(Math.max(rawPage, 1), 1000) : 1;
      const [result, totals] = await Promise.all([
        listLibrary(svc.pool, { q, filter, page }),
        libraryTotals(svc.pool),
      ]);
      const variants = await variantsFor(
        svc.pool,
        result.rows.map((row) => row.id),
      );
      const query = (target: number): string => {
        const search = new URLSearchParams();
        if (q) search.set('q', q);
        if (filter) search.set('filter', filter);
        if (req.query.view === 'list') search.set('view', 'list');
        if (target > 1) search.set('page', String(target));
        const text = search.toString();
        return text ? `?${text}` : '';
      };
      await renderAdminShell(req, res, 'admin/pages/media-list', {
        title: 'Media',
        navId: 'media',
        extraScript: ['admin/media-upload.js', 'admin/list.js'],
        data: {
          view: req.query.view === 'list' ? 'list' : 'grid',
          truncated: result.truncated,
          bound: LIBRARY_SEARCH_BOUND,
          items: result.rows.map((row) => ({
            ...card(row, variants.get(row.id) ?? []),
            usedBy: row.usedBy,
          })),
          q,
          filter,
          page,
          flash: flashFrom(req),
          newerHref: page > 1 ? query(page - 1) : null,
          olderHref: result.hasMore ? query(page + 1) : null,
          storageReady: settings.enabled && isConfigured(settings),
          storageOn: settings.enabled,
          storageConfigured: isConfigured(settings),
          canManageStorage: can(role, 'storage.manage'),
          maxFileMb: settings.maxFileMb,
          usedMb: Math.round((totals.bytes / (1024 * 1024)) * 10) / 10,
          totalMb: settings.totalMb,
          files: totals.files,
          uploadUrl: `${base(res)}/media/upload`,
          settingsHref: `${base(res)}/settings/media-storage`,
        },
      });
    }),
  );

  /* One image -------------------------------------------------------------------------- */

  const loadAsset = async (req: Request, res: Response): Promise<AssetRow | null> => {
    const id = String(req.params.id ?? '');
    const asset = isAssetId(id) ? await getAsset(svc.pool, id) : null;
    if (!asset || asset.state !== 'ready' || asset.purpose !== 'library') {
      res.redirect(303, `${base(res)}/media`);
      return null;
    }
    return asset;
  };

  const renderDetail = async (
    req: Request,
    res: Response,
    asset: AssetRow,
    form = emptyForm(),
  ): Promise<void> => {
    const role = me(res).user.role;
    const [variants, usage] = await Promise.all([
      getVariants(svc.pool, asset.id),
      listUsage(svc.pool, asset.id),
    ]);
    const items = new Map<string, { title: string; href: string; where: string[] }>();
    for (const row of usage) {
      // Titles from sections the person cannot open are not shown to them.
      if (!sectionAllowed(res, row.type)) continue;
      const def = getDefinition(row.type);
      const href = def?.singleton
        ? `${base(res)}/content/${row.type}`
        : `${base(res)}/content/${row.type}/${row.itemId}`;
      const entry = items.get(row.itemId) ?? {
        title: row.title || def?.singular || row.type,
        href,
        where: [],
      };
      const label = row.scope === 'published' ? 'published' : 'draft';
      if (!entry.where.includes(label)) entry.where.push(label);
      items.set(row.itemId, entry);
    }
    await renderAdminShell(req, res, 'admin/pages/media-detail', {
      title: asset.title || asset.displayName,
      navId: 'media',
      data: {
        // Not named "asset": that name belongs to the template helper that builds file addresses.
        image: asset,
        form,
        flash: flashFrom(req),
        preview: media.url(asset.id, variants.some((v) => v.name === 'w960') ? 'w960' : 'original'),
        variants: variants.map((v) => ({ ...v, address: media.url(asset.id, v.name) })),
        usedIn: [...items.values()],
        canDelete: can(role, 'media.delete'),
        base: base(res),
        values: {
          title: form.values.title ?? asset.title,
          alt: form.values.alt ?? asset.alt,
          decorative:
            form.values.decorative !== undefined
              ? form.values.decorative === 'on'
              : asset.decorative,
        },
      },
    });
  };

  router.get(
    '/media/:id',
    ...gate,
    wrap(async (req, res) => {
      const asset = await loadAsset(req, res);
      if (asset) await renderDetail(req, res, asset);
    }),
  );

  router.post(
    '/media/:id',
    ...post,
    wrap(async (req, res) => {
      const asset = await loadAsset(req, res);
      if (!asset) return;
      const input = {
        title: field(req, 'title', 400),
        alt: field(req, 'alt', 400),
        decorative: field(req, 'decorative', 5) === 'on',
      };
      const result = await updateMeta(svc.pool, ctxOf(req, res), asset.id, input);
      if (!result.ok) {
        const form = emptyForm();
        form.errors.form = result.message;
        form.values = {
          title: input.title,
          alt: input.alt,
          decorative: input.decorative ? 'on' : '',
        };
        res.status(result.kind === 'missing' ? 404 : 400);
        await renderDetail(req, res, asset, form);
        return;
      }
      res.redirect(303, `${base(res)}/media/${asset.id}?done=media-saved`);
    }),
  );

  /* Delete ------------------------------------------------------------------------------ */

  const deleteGate: RequestHandler[] = [...gate, requirePermission('media.delete')];

  const confirmDelete = async (
    req: Request,
    res: Response,
    asset: AssetRow,
    form = emptyForm(),
  ): Promise<void> => {
    const used = await usedByCount(svc.pool, asset.id);
    await renderAdminShell(req, res, 'admin/pages/confirm', {
      title: 'Delete image',
      navId: 'media',
      data: {
        form,
        needsPassword: !recentlyReauthenticated(me(res).session, svc.now()),
        spec: {
          title: `Delete ${asset.title || asset.displayName}`,
          message:
            used > 0
              ? 'This image is used by content and cannot be deleted. Remove it from that content first.'
              : 'The image and all its sizes are removed from the library and from storage. This cannot be undone.',
          button: 'Delete permanently',
          danger: true,
          action: `${base(res)}/media/${asset.id}/delete`,
          cancel: `${base(res)}/media/${asset.id}`,
        },
      },
    });
  };

  router.get(
    '/media/:id/delete',
    ...deleteGate,
    wrap(async (req, res) => {
      const asset = await loadAsset(req, res);
      if (asset) await confirmDelete(req, res, asset);
    }),
  );

  router.post(
    '/media/:id/delete',
    formBody,
    ...deleteGate,
    requireCsrf(svc, 'session'),
    wrap(async (req, res) => {
      const asset = await loadAsset(req, res);
      if (!asset) return;
      const form = emptyForm();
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
        await confirmDelete(req, res, asset, form);
        return;
      }
      const storage = media.storage();
      if (!storage) {
        form.errors.form =
          'Storage is not set up, so the files cannot be removed. Set it up first.';
        res.status(409);
        await confirmDelete(req, res, asset, form);
        return;
      }
      const started = await beginDelete(svc.pool, asset.id);
      if (!started.ok) {
        form.errors.form = started.message;
        res.status(started.kind === 'in_use' ? 409 : 404);
        await confirmDelete(req, res, asset, form);
        return;
      }
      let clean = true;
      for (const key of possibleKeysFor(asset.id)) {
        try {
          await storage.delete(key);
        } catch (error) {
          clean = false;
          svc.logger.warn('Media object delete failed', { err: error });
        }
      }
      media.memory.clear();
      if (clean) {
        await removeRow(svc.pool, asset.id);
        await auditDeleted(svc.pool, ctxOf(req, res), asset);
        res.redirect(303, `${base(res)}/media?done=media-deleted`);
        return;
      }
      // Left in the deleting state: it is hidden at once and the sweeper finishes it.
      await auditDeleted(svc.pool, ctxOf(req, res), asset);
      res.redirect(303, `${base(res)}/media?done=media-delete-pending`);
    }),
  );

  return router;
}
