import type pg from 'pg';
import type { AppConfig } from '../config/env.js';
import { deriveKey } from '../security/crypto.js';
import { Breaker } from './chat.js';
import { AssistantCounters } from './counters.js';
import { SearchIndex } from './index.js';
import { AssistantSettings, ProviderStore } from './settings.js';

/** The assistant's settings, providers, search index and counters, built once and shared. */
export class Assistant {
  readonly settings: AssistantSettings;
  readonly providers: ProviderStore;
  readonly counters: AssistantCounters;
  readonly index: SearchIndex;
  readonly breaker = new Breaker();

  constructor(pool: pg.Pool, config: AppConfig) {
    const key = config.admin.secretKey
      ? deriveKey(config.admin.secretKey, 'assistant-secret')
      : null;
    this.providers = new ProviderStore(pool, key);
    this.settings = new AssistantSettings(pool, this.providers);
    this.counters = new AssistantCounters(pool);
    this.index = new SearchIndex(pool);
  }

  /** What the public layout needs, or null when the assistant is off or not complete. */
  async tag(): Promise<{ name: string; intro: string } | null> {
    const cfg = await this.settings.config();
    return cfg.active ? { name: cfg.name, intro: cfg.intro } : null;
  }
}
