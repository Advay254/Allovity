import type pg from 'pg';
import type { AppConfig } from '../config/env.js';
import { getPublishedSingleton } from '../content/read.js';
import { runtimeHooks } from '../lib/runtime.js';
import { deriveKey } from '../security/crypto.js';
import { AnswerCache } from './cache.js';
import { Breaker } from './chat.js';
import { AssistantCounters } from './counters.js';
import { SearchIndex } from './index.js';
import { AssistantSettings, ProviderStore } from './settings.js';
import { StreamGate, VisitorStrikes } from './visitor.js';

/** The assistant's settings, providers, search index and counters, built once and shared. */
export class Assistant {
  readonly settings: AssistantSettings;
  readonly providers: ProviderStore;
  readonly counters: AssistantCounters;
  readonly index: SearchIndex;
  readonly breaker = new Breaker();
  readonly cache = new AnswerCache();
  readonly strikes = new VisitorStrikes();
  /** At most six chat streams at once. */
  readonly streams = new StreamGate(6);
  private brandCache: { at: number; value: string } | null = null;

  constructor(
    private readonly pool: pg.Pool,
    config: AppConfig,
  ) {
    const key = config.admin.secretKey
      ? deriveKey(config.admin.secretKey, 'assistant-secret')
      : null;
    this.providers = new ProviderStore(pool, key);
    this.settings = new AssistantSettings(pool, this.providers);
    this.counters = new AssistantCounters(pool);
    this.index = new SearchIndex(pool);
    // Any publish moves the content revision, and the cached answers go with it.
    this.index.onChange = () => this.cache.clear();
    runtimeHooks.streams = () => this.streams.running;
  }

  /** The brand name from site settings, cached for a minute. */
  async brand(): Promise<string> {
    const now = Date.now();
    if (this.brandCache && now - this.brandCache.at < 60_000) return this.brandCache.value;
    const site = await getPublishedSingleton(this.pool, 'site-settings').catch(() => null);
    const value = typeof site?.data.siteName === 'string' ? site.data.siteName : '';
    this.brandCache = { at: now, value };
    return value;
  }

  /** What the public layout needs, or null when the assistant is off or not complete. */
  async tag(): Promise<{ name: string; intro: string; topics: string[]; max: number } | null> {
    const cfg = await this.settings.config();
    return cfg.active ? { name: cfg.name, intro: cfg.intro, topics: cfg.topics, max: cfg.maxMessageChars } : null;
  }
}
