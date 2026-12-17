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
import { complete, listModels, ProviderError } from '../../assistant/provider.js';
import type { Assistant } from '../../assistant/service.js';
import {
  LIMITS,
  parseBaseUrl,
  type AssistantConfig,
  type AssistantForm,
} from '../../assistant/settings.js';
import { formBody } from '../../http/parsers.js';
import { emptyForm, field, flashFrom, reauthFailure, type FormState } from './shared.js';

type Loaded = NonNullable<ReturnType<typeof stateOf>['loaded']>;

const providerText = (error: unknown): string => {
  const kind = error instanceof ProviderError ? error.kind : 'unavailable';
  if (kind === 'auth')
    return 'The provider refused the key. Check that it is correct and allowed to use this model.';
  if (kind === 'rate') return 'The provider is limiting requests right now. Try again in a minute.';
  if (kind === 'unsupported_tools')
    return 'The model does not support tools. The assistant will fall back to searching pages for it.';
  if (kind === 'bad_request')
    return 'The provider did not accept the request. Check the address and the model name.';
  return 'The provider could not be reached. Check the address.';
};

/** Owner-only settings for the site assistant. The key is write-only and encrypted. */
export function assistantAdminRouter(svc: AdminServices, assistant: Assistant): Router {
  const router = Router();
  const base = (res: Response): string => res.locals.adminBase as string;
  const me = (res: Response): Loaded => stateOf(res).loaded as Loaded;
  const manage: RequestHandler[] = [requireSignedIn(svc), requirePermission('storage.manage')];
  const post: RequestHandler[] = [formBody, ...manage, requireCsrf(svc, 'session')];

  const render = async (
    req: Request,
    res: Response,
    options: { form?: FormState; values?: AssistantForm & { hasKey: boolean } } = {},
  ): Promise<void> => {
    const saved = await assistant.settings.form();
    await renderAdminShell(req, res, 'admin/pages/settings-assistant', {
      title: 'AI assistant',
      navId: 'settings',
      extraScript: 'admin/assistant-settings.js',
      data: {
        values: options.values ?? saved,
        hasKey: saved.hasKey,
        form: options.form ?? emptyForm(),
        flash: flashFrom(req),
        needsPassword: !recentlyReauthenticated(me(res).session, svc.now()),
        base: base(res),
        limits: LIMITS,
        keyUsable: Boolean(svc.config.admin.secretKey),
      },
    });
  };

  router.get(
    '/settings/assistant',
    ...manage,
    wrap(async (req, res) => {
      await render(req, res);
    }),
  );

  const readForm = (req: Request): AssistantForm => ({
    enabled: field(req, 'enabled', 5) === 'on',
    name: field(req, 'name', 80),
    systemPrompt: field(req, 'systemPrompt', LIMITS.systemPrompt + 200),
    baseUrl: field(req, 'baseUrl', 400),
    apiKey: field(req, 'apiKey', 600),
    model: field(req, 'model', 160),
    maxTokens: field(req, 'maxTokens', 10),
    temperature: field(req, 'temperature', 10),
    maxMessageChars: field(req, 'maxMessageChars', 10),
    perHour: field(req, 'perHour', 10),
    dailyCap: field(req, 'dailyCap', 10),
  });

  router.post(
    '/settings/assistant',
    ...post,
    wrap(async (req, res) => {
      const form = readForm(req);
      const echo = { ...form, apiKey: '', hasKey: (await assistant.settings.form()).hasKey };
      const result = await requireRecentPassword(
        svc,
        me(res),
        field(req, 'currentPassword', 1024),
        requestInfo(req),
      );
      if (result.kind !== 'ok') {
        const failure = reauthFailure(res, result);
        const state = emptyForm();
        state.errors.currentPassword = failure.message;
        res.status(failure.status);
        await render(req, res, { form: state, values: echo });
        return;
      }
      const saved = await assistant.settings.save(form);
      if (!saved.ok) {
        const state = emptyForm();
        state.errors = saved.errors;
        res.status(400);
        await render(req, res, { form: state, values: echo });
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

  /** The address, key and model to try: what is typed, else what is saved. */
  const trial = async (
    req: Request,
  ): Promise<{ cfg: AssistantConfig; key: string } | { error: string }> => {
    const saved = await assistant.settings.config();
    const typedBase = field(req, 'baseUrl', 400);
    const parsed = typedBase ? parseBaseUrl(typedBase) : null;
    if (parsed && !parsed.ok) return { error: parsed.error };
    const baseUrl = parsed && parsed.ok ? parsed.value : saved.baseUrl;
    if (!baseUrl) return { error: 'Enter the provider address first.' };
    const key = field(req, 'apiKey', 600) || (await assistant.settings.apiKey());
    if (!key) return { error: 'Enter the API key first.' };
    const model = field(req, 'model', 160) || saved.model;
    return { cfg: { ...saved, baseUrl, model, maxTokens: 20, temperature: 0 }, key };
  };

  router.post(
    '/settings/assistant/models',
    ...post,
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const t = await trial(req);
      if ('error' in t) {
        res.json({ ok: false, message: t.error });
        return;
      }
      try {
        const models = await listModels(t.cfg, t.key);
        res.json({
          ok: true,
          models,
          message: models.length
            ? `${models.length} models found.`
            : 'The provider listed no models. You can type one in.',
        });
      } catch (error) {
        res.json({ ok: false, message: providerText(error) });
      }
    }),
  );

  router.post(
    '/settings/assistant/test',
    ...post,
    wrap(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const t = await trial(req);
      if ('error' in t) {
        res.json({ ok: false, message: t.error });
        return;
      }
      if (!t.cfg.model) {
        res.json({ ok: false, message: 'Choose a model first.' });
        return;
      }
      try {
        const out = await complete(
          t.cfg,
          t.key,
          [{ role: 'user', content: 'Reply with the single word: ok' }],
          {
            tools: null,
            onDelta: () => undefined,
          },
        );
        await writeAudit(svc.pool, {
          actor: `user:${me(res).user.id}`,
          action: 'assistant.connection_tested',
          entity: 'assistant',
          ip: requestInfo(req).ip,
          metadata: { result: 'ok' },
        });
        res.json({
          ok: true,
          message: out.text
            ? 'Connected. The model answered.'
            : 'Connected, but the model sent an empty answer.',
        });
      } catch (error) {
        await writeAudit(svc.pool, {
          actor: `user:${me(res).user.id}`,
          action: 'assistant.connection_tested',
          entity: 'assistant',
          ip: requestInfo(req).ip,
          metadata: { result: 'failed' },
        });
        res.json({ ok: false, message: providerText(error) });
      }
    }),
  );

  return router;
}
