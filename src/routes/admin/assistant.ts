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
import {
  complete,
  listModels,
  ProviderError,
  type ProviderErrorKind,
} from '../../assistant/provider.js';
import { runChecks } from '../../assistant/checks.js';
import type { Assistant } from '../../assistant/service.js';
import {
  healthText,
  LIMITS,
  parseBaseUrl,
  type AssistantForm,
  type ProviderInput,
  type ProviderRow,
} from '../../assistant/settings.js';
import { formBody } from '../../http/parsers.js';
import { emptyForm, field, flashFrom, reauthFailure, type FormState } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const providerText = (kind: ProviderErrorKind): string => {
  if (kind === 'auth')
    return 'The provider refused the key. Check that it is correct and allowed to use this model.';
  if (kind === 'rate') return 'The provider is limiting requests right now. Try again in a minute.';
  if (kind === 'model') return 'The provider does not know this model. Load the list and pick one.';
  if (kind === 'timeout') return 'The provider took too long to answer. Try again.';
  if (kind === 'empty') return 'The provider answered with nothing.';
  if (kind === 'unsupported_tools')
    return 'Connected. This model cannot look things up, so it will answer from short extracts.';
  if (kind === 'bad_request')
    return 'The provider did not accept the request. Check the address and the model name.';
  return 'The provider could not be reached. Check the address.';
};

export interface ProviderCard extends ProviderRow {
  state: 'off' | 'working' | 'failing' | 'new';
  host: string;
  note: string;
}

function cardOf(row: ProviderRow): ProviderCard {
  let host = '';
  try {
    host = new URL(row.baseUrl).host;
  } catch {
    host = row.baseUrl;
  }
  let state: ProviderCard['state'] = 'new';
  if (!row.enabled) state = 'off';
  else if (row.failStreak > 0 && row.lastErrorAt) state = 'failing';
  else if (row.lastOkAt) state = 'working';
  return { ...row, state, host, note: row.failStreak > 0 ? healthText(row.lastError) : '' };
}

/** Owner-only settings for the site assistant. Keys are write-only and encrypted. */
export function assistantAdminRouter(svc: AdminServices, assistant: Assistant): Router {
  const router = Router();
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const manage: RequestHandler[] = [requireSignedIn(svc), requirePermission('storage.manage')];
  const post: RequestHandler[] = [formBody, ...manage, requireCsrf(svc, 'session')];
  const needsPassword = (res: Response): boolean =>
    !recentlyReauthenticated(me(res).session, svc.now());
  const audit = (req: Request, res: Response, what: string): Promise<unknown> =>
    writeAudit(svc.pool, {
      actor: `user:${me(res).user.id}`,
      action: 'assistant.provider_changed',
      entity: 'assistant',
      ip: requestInfo(req).ip,
      metadata: { what: what.slice(0, 190) },
    });

  /* The page ----------------------------------------------------------------------------- */

  const render = async (
    req: Request,
    res: Response,
    options: { form?: FormState; values?: AssistantForm } = {},
  ): Promise<void> => {
    const [saved, rows, config] = await Promise.all([
      assistant.settings.form(),
      assistant.providers.list(),
      assistant.settings.config(),
    ]);
    await renderAdminShell(req, res, 'admin/pages/settings-assistant', {
      title: 'AI assistant',
      navId: 'settings-assistant',
      extraScript: 'admin/assistant-settings.js',
      data: {
        values: options.values ?? saved,
        providers: rows.map(cardOf),
        active: config.active,
        form: options.form ?? emptyForm(),
        flash: flashFrom(req),
        needsPassword: needsPassword(res),
        base: base(res),
        limits: LIMITS,
      },
    });
  };

  router.get(
    '/settings/assistant',
    ...manage,
    wrap(async (req, res) => render(req, res)),
  );

  const readForm = (req: Request): AssistantForm => ({
    enabled: field(req, 'enabled', 5) === 'on',
    name: field(req, 'name', 80),
    intro: field(req, 'intro', LIMITS.intro + 50),
    systemPrompt: field(req, 'systemPrompt', LIMITS.systemPrompt + 200),
    keyFacts: field(req, 'keyFacts', LIMITS.keyFacts + 100),
    richReplies: field(req, 'richReplies', 5) === 'on',
    maxReplyChars: field(req, 'maxReplyChars', 10),
    temperature: field(req, 'temperature', 10),
    maxMessageChars: field(req, 'maxMessageChars', 10),
    perHour: field(req, 'perHour', 10),
    dailyCap: field(req, 'dailyCap', 10),
    scopeMessage: field(req, 'scopeMessage', LIMITS.scopeMessage + 100),
    topics: field(req, 'topics', 600),
  });

  /** Asks for the password when it has not been entered lately. Returns true when it may go on. */
  const reauth = async (
    req: Request,
    res: Response,
    again: (state: FormState) => Promise<void>,
  ): Promise<boolean> => {
    const result = await requireRecentPassword(
      svc,
      me(res),
      field(req, 'currentPassword', 1024),
      requestInfo(req),
    );
    if (result.kind === 'ok') return true;
    const failure = reauthFailure(res, result);
    const state = emptyForm();
    state.errors.currentPassword = failure.message;
    res.status(failure.status);
    await again(state);
    return false;
  };

  router.post(
    '/settings/assistant',
    ...post,
    wrap(async (req, res) => {
      const form = readForm(req);
      if (!(await reauth(req, res, (state) => render(req, res, { form: state, values: form }))))
        return;
      const saved = await assistant.settings.save(form);
      if (!saved.ok) {
        const state = emptyForm();
        state.errors = saved.errors;
        res.status(400);
        await render(req, res, { form: state, values: form });
        return;
      }
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'assistant.settings_updated',
        entity: 'assistant',
        ip: requestInfo(req).ip,
        metadata: { changed: saved.changed.join(', ').slice(0, 190) },
      });
      res.redirect(303, `${base(res)}/settings/assistant?done=assistant-saved`);
    }),
  );

  /* Add and edit one provider -------------------------------------------------------------- */

  const renderProvider = async (
    req: Request,
    res: Response,
    existing: ProviderRow | null,
    options: { form?: FormState; values?: ProviderInput } = {},
  ): Promise<void> => {
    const values: ProviderInput = options.values ?? {
      name: existing?.name ?? '',
      baseUrl: existing?.baseUrl ?? '',
      apiKey: '',
      model: existing?.model ?? '',
      enabled: existing ? existing.enabled : true,
      fallback: existing?.fallback ?? false,
    };
    await renderAdminShell(req, res, 'admin/pages/assistant-provider', {
      title: existing ? `Edit ${existing.name}` : 'Add provider',
      navId: 'settings-assistant',
      extraScript: 'admin/assistant-settings.js',
      focus: {
        back: `${base(res)}/settings/assistant`,
        title: existing ? 'Edit provider' : 'Add provider',
      },
      data: {
        existing,
        values,
        hasKey: Boolean(existing?.hasKey),
        form: options.form ?? emptyForm(),
        flash: flashFrom(req),
        needsPassword: needsPassword(res),
        base: base(res),
        limits: LIMITS,
        keyUsable: Boolean(svc.config.admin.secretKey),
      },
    });
  };

  const readProvider = (req: Request): ProviderInput => ({
    name: field(req, 'name', 80),
    baseUrl: field(req, 'baseUrl', 400),
    apiKey: field(req, 'apiKey', 600),
    model: field(req, 'model', 260),
    enabled: field(req, 'enabled', 5) === 'on',
    fallback: field(req, 'fallback', 5) === 'on',
  });

  router.get(
    '/settings/assistant/providers/new',
    ...manage,
    wrap(async (req, res) => renderProvider(req, res, null)),
  );

  router.get(
    '/settings/assistant/providers/:id([0-9a-fA-F-]{36})/edit',
    ...manage,
    wrap(async (req, res, next) => {
      const row = await assistant.providers.get(String(req.params.id ?? ''));
      if (!row) return next();
      await renderProvider(req, res, row);
    }),
  );

  // The bare address used to answer 404. It now goes to the edit page.
  router.get(
    '/settings/assistant/providers/:id([0-9a-fA-F-]{36})',
    ...manage,
    wrap(async (req, res, next) => {
      const row = await assistant.providers.get(String(req.params.id ?? ''));
      if (!row) return next();
      res.redirect(302, `${base(res)}/settings/assistant/providers/${row.id}/edit`);
    }),
  );

  const saveProvider = (id: string | null): RequestHandler =>
    wrap(async (req, res, next) => {
      const existing = id ? await assistant.providers.get(id) : null;
      if (id && !existing) return next();
      const input = readProvider(req);
      const again = (state: FormState): Promise<void> =>
        renderProvider(req, res, existing, { form: state, values: { ...input, apiKey: '' } });
      if (!(await reauth(req, res, again))) return;
      const result = existing
        ? await assistant.providers.update(existing.id, input)
        : await assistant.providers.create(input);
      if (!result.ok) {
        const state = emptyForm();
        state.errors = result.errors;
        res.status(400);
        await again(state);
        return;
      }
      assistant.settings.invalidate();
      await audit(req, res, `${existing ? 'edited' : 'added'}: ${result.changed.join(', ')}`);
      res.redirect(
        303,
        `${base(res)}/settings/assistant/providers/${result.id}/edit?done=provider-saved`,
      );
    });

  router.post('/settings/assistant/providers', ...post, saveProvider(null));
  router.post('/settings/assistant/providers/:id([0-9a-fA-F-]{36})', ...post, (req, res, next) =>
    saveProvider(String(req.params.id ?? ''))(req, res, next),
  );

  /* Quick actions on a card ---------------------------------------------------------------- */

  router.post(
    '/settings/assistant/providers/:id([0-9a-fA-F-]{36})/toggle',
    ...post,
    wrap(async (req, res, next) => {
      const row = await assistant.providers.get(String(req.params.id ?? ''));
      if (!row) return next();
      await assistant.providers.setEnabled(row.id, !row.enabled);
      assistant.settings.invalidate();
      await audit(req, res, row.enabled ? 'turned off' : 'turned on');
      res.redirect(303, `${base(res)}/settings/assistant`);
    }),
  );

  router.post(
    '/settings/assistant/providers/:id([0-9a-fA-F-]{36})/duplicate',
    ...post,
    wrap(async (req, res, next) => {
      const copy = await assistant.providers.duplicate(String(req.params.id ?? ''));
      if (!copy.ok) return next();
      await audit(req, res, 'duplicated');
      res.redirect(
        303,
        `${base(res)}/settings/assistant/providers/${copy.id}/edit?done=provider-duplicated`,
      );
    }),
  );

  router.post(
    '/settings/assistant/providers/:id([0-9a-fA-F-]{36})/move',
    ...post,
    wrap(async (req, res) => {
      const dir = field(req, 'dir', 4) === 'up' ? 'up' : 'down';
      await assistant.providers.move(String(req.params.id ?? ''), dir);
      assistant.settings.invalidate();
      await audit(req, res, 'reordered');
      res.redirect(303, `${base(res)}/settings/assistant`);
    }),
  );

  router.post(
    '/settings/assistant/providers/reorder',
    ...post,
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const ids = field(req, 'ids', 600)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 20);
      await assistant.providers.reorder(ids);
      assistant.settings.invalidate();
      await audit(req, res, 'reordered');
      res.json({ ok: true });
    }),
  );

  router.get(
    '/settings/assistant/providers/:id([0-9a-fA-F-]{36})/delete',
    ...manage,
    wrap(async (req, res, next) => {
      const row = await assistant.providers.get(String(req.params.id ?? ''));
      if (!row) return next();
      await renderAdminShell(req, res, 'admin/pages/confirm', {
        title: `Remove ${row.name}`,
        navId: 'settings-assistant',
        focus: { back: `${base(res)}/settings/assistant`, title: 'Remove provider' },
        data: {
          form: emptyForm(),
          needsPassword: needsPassword(res),
          spec: {
            title: `Remove ${row.name}?`,
            message:
              'Its saved key is deleted too. Visitors are never affected while another provider is on.',
            button: 'Remove provider',
            danger: true,
            action: `${base(res)}/settings/assistant/providers/${row.id}/delete`,
            cancel: `${base(res)}/settings/assistant`,
          },
        },
      });
    }),
  );

  router.post(
    '/settings/assistant/providers/:id([0-9a-fA-F-]{36})/delete',
    ...post,
    wrap(async (req, res, next) => {
      const row = await assistant.providers.get(String(req.params.id ?? ''));
      if (!row) return next();
      const again = async (state: FormState): Promise<void> => {
        await renderAdminShell(req, res, 'admin/pages/confirm', {
          title: `Remove ${row.name}`,
          navId: 'settings-assistant',
          focus: { back: `${base(res)}/settings/assistant`, title: 'Remove provider' },
          data: {
            form: state,
            needsPassword: true,
            spec: {
              title: `Remove ${row.name}?`,
              message: 'Its saved key is deleted too.',
              button: 'Remove provider',
              danger: true,
              action: `${base(res)}/settings/assistant/providers/${row.id}/delete`,
              cancel: `${base(res)}/settings/assistant`,
            },
          },
        });
      };
      if (!(await reauth(req, res, again))) return;
      await assistant.providers.remove(row.id);
      assistant.settings.invalidate();
      await audit(req, res, 'removed');
      res.redirect(303, `${base(res)}/settings/assistant?done=provider-removed`);
    }),
  );

  /* Load models and test ------------------------------------------------------------------- */

  /**
   * The address, key and model to try: what is typed, else what is saved for that provider.
   * A saved key is only ever sent to the address it was saved for.
   */
  const trial = async (
    req: Request,
  ): Promise<
    | { target: { baseUrl: string; apiKey: string; model: string }; stored: ProviderRow | null }
    | { error: string }
  > => {
    const id = field(req, 'id', 40);
    const stored = id ? await assistant.providers.get(id) : null;
    const typedBase = field(req, 'baseUrl', 400);
    const parsed = typedBase ? parseBaseUrl(typedBase) : null;
    if (parsed && !parsed.ok) return { error: parsed.error };
    const baseUrl = parsed && parsed.ok ? parsed.value : (stored?.baseUrl ?? '');
    if (!baseUrl) return { error: 'Enter the provider address first.' };
    let apiKey = field(req, 'apiKey', 600);
    if (!apiKey && stored) {
      if (baseUrl !== stored.baseUrl)
        return { error: 'You changed the address, so enter the key for the new address.' };
      apiKey = (await assistant.providers.apiKey(stored.id)) ?? '';
    }
    if (!apiKey) return { error: 'Enter the API key first.' };
    return {
      target: { baseUrl, apiKey, model: field(req, 'model', 260) || stored?.model || '' },
      stored,
    };
  };

  router.post(
    '/settings/assistant/providers/models',
    ...post,
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const t = await trial(req);
      if ('error' in t) {
        res.json({ ok: false, message: t.error });
        return;
      }
      try {
        const models = await listModels(t.target);
        res.json({
          ok: true,
          models,
          message: models.length
            ? `${models.length} models found.`
            : 'The provider listed no models. You can type one in.',
        });
      } catch (error) {
        res.json({
          ok: false,
          message: providerText(error instanceof ProviderError ? error.kind : 'unavailable'),
        });
      }
    }),
  );

  router.post(
    '/settings/assistant/providers/test',
    ...post,
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const t = await trial(req);
      if ('error' in t) {
        res.json({ ok: false, message: t.error });
        return;
      }
      if (!t.target.model) {
        res.json({ ok: false, message: 'Choose a model first.' });
        return;
      }
      let result: { ok: boolean; message: string; kind: string };
      try {
        const out = await complete(
          t.target,
          [{ role: 'user', content: 'Reply with the single word: ok' }],
          {
            tools: null,
            maxTokens: 60,
            temperature: 0,
            onDelta: () => undefined,
          },
        );
        result = out.text.trim()
          ? { ok: true, message: 'Connected. The model answered.', kind: '' }
          : { ok: false, message: providerText('empty'), kind: 'empty' };
      } catch (error) {
        const kind = error instanceof ProviderError ? error.kind : 'unavailable';
        result = { ok: false, message: providerText(kind), kind };
      }
      if (t.stored) {
        if (result.ok) assistant.providers.recordOk(t.stored.id);
        else
          assistant.providers.recordFailure(t.stored.id, result.kind as ProviderRow['lastError']);
      }
      await writeAudit(svc.pool, {
        actor: `user:${me(res).user.id}`,
        action: 'assistant.connection_tested',
        entity: 'assistant',
        ip: requestInfo(req).ip,
        metadata: { result: result.ok ? 'ok' : 'failed' },
      });
      res.json({ ok: result.ok, message: result.message });
    }),
  );

  /* Run checks: eight fixed questions on the live configuration. Uses tokens only when pressed. */
  let checking = false;
  router.post(
    '/settings/assistant/checks',
    ...post,
    wrap(async (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (checking) {
        res.json({ ok: false, message: 'The checks are already running.' });
        return;
      }
      checking = true;
      try {
        const config = await assistant.settings.config();
        if (!config.active) {
          res.json({ ok: false, message: 'Turn the assistant on first, with at least one working provider.' });
          return;
        }
        res.json({ ok: true, results: await runChecks(assistant) });
      } finally {
        checking = false;
      }
    }),
  );

  return router;
}
