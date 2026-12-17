import type pg from 'pg';
import type { AppConfig } from '../config/env.js';
import { deriveKey } from '../security/crypto.js';
import { AssistantCounters } from './counters.js';
import { AssistantSettings } from './settings.js';

/** The assistant's settings and counters, built once and shared. */
export class Assistant {
  readonly settings: AssistantSettings;
  readonly counters: AssistantCounters;

  constructor(pool: pg.Pool, config: AppConfig) {
    const key = config.admin.secretKey ? deriveKey(config.admin.secretKey, 'assistant-secret') : null;
    this.settings = new AssistantSettings(pool, key);
    this.counters = new AssistantCounters(pool);
  }

  /** What the public layout needs, or null when the assistant is off or not complete. */
  async tag(): Promise<{ name: string } | null> {
    const cfg = await this.settings.config();
    return cfg.active ? { name: cfg.name } : null;
  }
}
