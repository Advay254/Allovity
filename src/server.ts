import type { Server } from 'node:http';
import type pg from 'pg';
import { createApp } from './app.js';
import { ConfigError, loadConfig, type AppConfig } from './config/env.js';
import { createPool } from './db/pool.js';
import { ensureSchema } from './db/schema.js';
import { createLogger, type Logger } from './lib/logger.js';
import { MemoryRateLimitStore } from './security/rate-limit-store.js';
import { PostgresRateLimitStore } from './security/pg-rate-limit-store.js';
import { createAdminServices } from './admin/services.js';
import { bootstrapAdmin } from './admin/bootstrap.js';
import { pruneNotifications } from './admin/notifications.js';
import { pruneChallenges } from './admin/passkeys.js';
import { pruneSessions } from './admin/sessions.js';
import {
  refreshAssistantCopy,
  refreshLegalCopy,
  seedContent,
  upgradeHomeSplit,
} from './content/seed.js';
import { sweepMedia } from './media/services.js';
import { Analytics } from './analytics/service.js';
import { loadAssetResolver } from './lib/assets.js';
import { startKeepAlive, type KeepAlive } from './services/keepalive.js';
import { redactedError, snapshot } from './lib/runtime.js';

const CONNECT_ATTEMPTS = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A database that is still starting is common right after a deploy, so retry briefly. */
async function updateSchemaWithRetry(pool: pg.Pool, logger: Logger): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await ensureSchema(pool, { logger });
      return;
    } catch (error) {
      const isConnectionProblem = (error as { name?: string }).name !== 'SchemaError';
      if (!isConnectionProblem || attempt >= CONNECT_ATTEMPTS) throw error;
      logger.warn('Database not reachable yet, retrying', { attempt });
      await sleep(attempt * 2000);
    }
  }
}

async function main(): Promise<void> {
  let config: AppConfig;
  let warnings: string[];
  try {
    ({ config, warnings } = loadConfig());
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }

  const logger = createLogger({ level: config.logLevel });
  for (const warning of warnings) logger.warn(warning);

  const pool = createPool(config, logger);
  const store = new MemoryRateLimitStore({ maxKeys: config.rateLimit.maxKeys });

  if (config.runMigrations) {
    try {
      await updateSchemaWithRetry(pool, logger);
    } catch (error) {
      logger.error('Database schema update failed, refusing to start', { err: error });
      await pool.end().catch(() => undefined);
      process.exit(1);
    }
  } else {
    logger.info('RUN_MIGRATIONS is off, skipping the database schema update');
  }

  await upgradeHomeSplit(pool, logger);
  await seedContent(pool, logger);
  await refreshLegalCopy(pool, logger);
  await refreshAssistantCopy(pool, logger);

  const adminStore = new PostgresRateLimitStore(pool, { maxRows: 50_000 }, (error) =>
    logger.error('Admin rate limit store error', { err: error }),
  );
  const adminServices = createAdminServices({ config, logger, pool, store: adminStore });
  let sessionTimer: NodeJS.Timeout | undefined;
  let mediaTimer: NodeJS.Timeout | undefined;
  if (!adminServices) {
    // Loud, but not fatal: the public site keeps working and admin answers 503.
    logger.error(
      `${config.admin.secretKeyProblem ?? 'ADMIN_SECRET_KEY is unusable'}. The admin area is disabled until it is fixed. The public site is not affected.`,
    );
  } else {
    try {
      await bootstrapAdmin(adminServices);
    } catch (error) {
      logger.error('Admin bootstrap failed', { err: error });
    }
    sessionTimer = setInterval(() => {
      pruneSessions(pool).catch((error: unknown) =>
        logger.error('Session pruning failed', { err: error }),
      );
      pruneNotifications(pool).catch((error: unknown) =>
        logger.error('Notification pruning failed', { err: error }),
      );
      pruneChallenges(pool).catch((error: unknown) =>
        logger.error('Passkey challenge pruning failed', { err: error }),
      );
    }, 3_600_000);
    sessionTimer.unref();
    await adminServices.media.settings.refresh();
    // Finish uploads and deletions that a crash left half done. Bounded work, safe on many instances.
    mediaTimer = setInterval(() => {
      sweepMedia(adminServices.media).catch((error: unknown) =>
        logger.error('Media sweep failed', { err: error }),
      );
    }, 600_000);
    mediaTimer.unref();
  }

  const analytics = new Analytics(pool, config, loadAssetResolver(), logger);
  analytics.crawlers.start();
  const prune = (): void => {
    analytics.crawlers
      .prune()
      .catch((error: unknown) => logger.error('Crawler count pruning failed', { err: error }));
  };
  prune();
  const analyticsTimer = setInterval(prune, 6 * 3_600_000);
  analyticsTimer.unref();

  const app = createApp({
    analytics,
    config,
    logger,
    pool,
    rateLimitStore: store,
    adminRateLimitStore: adminStore,
    adminServices,
  });
  let keepAlive: KeepAlive | undefined;
  const server: Server = app.listen(config.port, () => {
    logger.info('Server listening', { port: config.port, env: config.nodeEnv });
    keepAlive = startKeepAlive({ config: config.keepAlive, logger });
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let shuttingDown = false;
  const shutdown = (signal: string, exitCode = 0): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    // The reason for every shutdown, with the numbers that help to explain it.
    logger.info('Shutting down', { signal, ...snapshot() });

    const force = setTimeout(() => {
      logger.error('Shutdown timed out, closing remaining connections');
      server.closeAllConnections();
    }, config.shutdownTimeoutMs);
    force.unref();

    keepAlive?.stop();
    clearInterval(analyticsTimer);
    server.close(() => {
      store.close();
      adminStore.close();
      if (sessionTimer) clearInterval(sessionTimer);
      if (mediaTimer) clearInterval(mediaTimer);
      adminServices?.media.close();
      analytics.crawlers
        .close()
        .catch(() => undefined)
        .then(() =>
          pool
            .end()
            .catch((error: unknown) => logger.error('Pool close failed', { err: error }))
            .finally(() => {
              clearTimeout(force);
              logger.info('Shutdown complete');
              process.exit(exitCode);
            }),
        );
    });
    server.closeIdleConnections();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // A crash is logged as one redacted line and then the server stops cleanly, so the host
  // restarts it from a known state instead of leaving it half broken.
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', { error: redactedError(reason), ...snapshot() });
    shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception', { error: redactedError(error), ...snapshot() });
    shutdown('uncaughtException', 1);
  });
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Fatal startup error: ${error instanceof Error ? error.message : 'unknown'}\n`,
  );
  process.exit(1);
});
