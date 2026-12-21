import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listModels, ProviderError } from '../src/assistant/provider.js';
import {
  postForm,
  signInFully,
  startAdmin,
  BASE,
  type Agent,
  type AdminHarness,
} from './helpers/admin.js';
import { TEST_SECRET } from './helpers/app.js';

const UMAMI_PASSWORD = 'umami-PASSWORD-s3cret-77';
const LLM_KEY = 'sk-LLM-KEY-s3cret-88';

let h: AdminHarness;
let owner: Agent;
let editor: Agent;

beforeAll(async () => {
  h = await startAdmin({ ADMIN_REQUIRE_2FA: 'false' });
  await h.user({ email: 'owner@example.com', name: 'Olive Owner', role: 'owner' });
  await h.user({ email: 'editor@example.com', name: 'Edie Editor', role: 'editor' });
  owner = await signInFully(h, 'owner@example.com');
  editor = await signInFully(h, 'editor@example.com');
  const a = await postForm(owner, '/settings/analytics', '/settings/analytics', {
    enabled: 'on',
    scriptUrl: 'https://u.example.org/script.js',
    websiteId: '3f0b2c1e-8a4d-4c55-9a77-1b2c3d4e5f60',
    proxy: 'on',
    loaderPath: '/lib/p.js',
    scriptPath: '/lib/t.js',
    collectPath: '/lib/c',
    apiUser: 'reader',
    apiPassword: UMAMI_PASSWORD,
  });
  expect(a.status, a.text.slice(0, 200)).toBe(303);
  // Providers have their own page since 2.3.0, and the assistant can only be switched on once
  // one exists.
  const p = await postForm(owner, '/settings/assistant/providers/new', '/settings/assistant/providers', {
    name: 'Main',
    enabled: 'on',
    baseUrl: 'https://llm.example.org/v1',
    apiKey: LLM_KEY,
    model: 'm-1',
  });
  expect(p.status, p.text.slice(0, 200)).toBe(303);
  const b = await postForm(owner, '/settings/assistant', '/settings/assistant', {
    enabled: 'on',
    name: 'Guide',
  });
  expect(b.status, b.text.slice(0, 200)).toBe(303);
});
afterAll(async () => h.close());

const SECRETS = [UMAMI_PASSWORD, LLM_KEY, TEST_SECRET];
const PAGES = [
  '/',
  '/analytics',
  '/settings',
  '/settings/analytics',
  '/settings/assistant',
  '/settings/media-storage',
  '/users',
  '/audit',
  '/inbox',
  '/content',
];

describe('admin pages never show a saved secret', () => {
  it.each(PAGES)('%s is private and clean', async (path) => {
    const res = await owner.get(`${BASE}${path}`);
    expect(res.status, path).toBe(200);
    expect(res.headers['cache-control'], path).toContain('no-store');
    expect(res.headers['x-robots-tag'] ?? '', path).toContain('noindex');
    expect(res.text, path).toContain('name="robots" content="noindex');
    for (const secret of SECRETS) expect(res.text, `${path} leaks`).not.toContain(secret);
    expect(res.text).not.toMatch(
      /apiPassEnc|apiKeyEnc|v1\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\./,
    );
  });

  it('only says that a key is saved', async () => {
    // Providers have their own edit page since 2.3.0, and that is where the key line lives.
    const list = (await owner.get(`${BASE}/settings/assistant`)).text;
    const edit = /\/settings\/assistant\/providers\/[0-9a-f-]{36}\/edit/.exec(list)?.[0];
    expect(edit, 'a provider edit link').toBeTruthy();
    expect((await owner.get(`${BASE}${edit}`)).text).toContain('A key is saved');
    expect((await owner.get(`${BASE}/settings/analytics`)).text).toContain(
      'Saved. Leave blank to keep it.',
    );
  });

  it('keeps secrets out of the logs', () => {
    const logs = h.lines.join('\n');
    for (const secret of SECRETS) expect(logs).not.toContain(secret);
    expect(logs).not.toContain(h.db.url);
  });
});

describe('only the owner can open the sensitive settings', () => {
  it.each(['/settings/analytics', '/settings/assistant'])('%s refuses an editor', async (path) => {
    const res = await editor.get(`${BASE}${path}`);
    expect([302, 303, 403]).toContain(res.status);
    expect(res.text).not.toContain('Provider address');
  });

  it('refuses a save without a valid form token', async () => {
    const res = await owner
      .post(`${BASE}/settings/assistant`)
      .set('Origin', 'https://allovity.test')
      .type('form')
      .send({ enabled: 'on', apiKey: 'x' });
    expect(res.status).toBe(403);
  });
});

describe('test buttons show friendly errors, never raw output', () => {
  it('assistant: an unusable address is explained in plain words', async () => {
    const res = await postForm(owner, '/settings/assistant/providers/new', '/settings/assistant/providers/test', {
      baseUrl: 'https://127.0.0.1/v1',
      apiKey: 'k',
      model: 'm',
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.message).toMatch(/public host name/);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONN|ENOTFOUND|stack|at .*\(.*:\d+:\d+\)/);
  });

  it('analytics: an unreachable Umami gives a friendly line', async () => {
    const res = await postForm(owner, '/settings/analytics', '/settings/analytics/test', {});
    expect(res.status).toBe(200);
    expect(res.text).not.toMatch(/ECONN|ENOTFOUND|stack trace|at .*\(.*:\d+:\d+\)/);
    expect(res.text).toMatch(/could not be reached|refused|Connect/i);
  });
});

describe('the provider call is guarded against internal addresses', () => {
  const cfg = { baseUrl: 'https://x', model: 'm', maxTokens: 10, temperature: 0 } as never;
  it.each([
    'https://127.0.0.1/v1',
    'https://10.0.0.8/v1',
    'https://169.254.169.254/v1',
    'https://[::1]/v1',
    'https://localhost/v1',
  ])('refuses %s', async (baseUrl) => {
    await expect(
      listModels({ ...(cfg as object), baseUrl, apiKey: 'key' } as never),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('public responses', () => {
  it('the chat and keep-awake routes are not indexable or cacheable', async () => {
    const ping = await request(h.app).get('/ping');
    expect(ping.headers['x-robots-tag']).toContain('noindex');
    const chat = await request(h.app)
      .post('/assistant/chat')
      .set('Content-Type', 'application/json')
      .set('Origin', 'https://evil.example')
      .send('{}');
    expect(chat.status).toBe(403);
    expect(chat.headers['cache-control']).toContain('no-store');
    expect(chat.headers['x-robots-tag']).toContain('noindex');
    const robots = (await request(h.app).get('/robots.txt')).text;
    expect(robots).toContain('Disallow: /assistant/');
  });

  it('public pages carry no secret', async () => {
    const html = (await request(h.app).get('/')).text;
    for (const secret of SECRETS) expect(html).not.toContain(secret);
  });
});
