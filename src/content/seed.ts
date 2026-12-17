import type pg from 'pg';
import type { Logger } from '../lib/logger.js';
import { allDefinitions } from './registry.js';
import { home } from './definitions/home.js';
import { howWeWork } from './definitions/how-we-work.js';
import { legal } from './definitions/legal.js';
import { pageIntros } from './definitions/page-intros.js';
import { createItem, getItem, getVersion, publishItem, saveDraft, type Ctx } from './store.js';

const SYSTEM: Ctx = { actor: 'system', ip: null, maxVersions: 50 };

/**
 * Creates the starting content for each type once. A marker row is written the first time
 * a type is seeded, so content that someone later deletes is never brought back. A failure
 * is logged as a warning and never stops the server.
 */
export async function seedContent(pool: pg.Pool, logger: Logger): Promise<void> {
  for (const def of allDefinitions()) {
    if (!def.seed) continue;
    const marker = `content_seeded:${def.id}`;
    try {
      const seeded = await pool.query('SELECT 1 FROM site_settings WHERE key = $1', [marker]);
      if (seeded.rows.length > 0) continue;
      const items = def.seed();
      for (const [index, item] of items.entries()) {
        const result = await createItem(
          pool,
          def,
          SYSTEM,
          { values: item.values, slug: item.slug ?? '', note: 'Initial content' },
          { published: true, sortOrder: (index + 1) * 10 },
        );
        if (!result.ok) {
          // A slug already taken means someone created content first: leave it alone.
          if (result.kind === 'invalid' && result.errors?.slug) continue;
          throw new Error(`${result.message} ${JSON.stringify(result.errors ?? {})}`);
        }
      }
      await pool.query(
        `INSERT INTO site_settings (key, value) VALUES ($1, '{"seeded": true}'::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [marker],
      );
      logger.info('Content seeded', { type: def.id });
    } catch (error) {
      logger.warn('Content seeding failed', { type: def.id, err: error });
    }
  }
}

const LEGAL_REFRESH_MARKER = 'content_updated:legal-visit-counting-v1';

const PRIVACY_BODY = [
  'This page explains what information this website collects and what we do with it.',
  '## What we collect',
  'If you use the contact form, we store the name, email address, project details and message you send. We use them to reply to you and for nothing else.',
  'When you visit, our servers keep ordinary technical logs, such as the page requested and the time. These help us keep the site secure and working.',
  '## How we count visits',
  'We count visits to understand which pages are useful. The count uses no cookies and builds no profile of you. It records the pages you view, where you came from (the referring site and any campaign tags in the address), your country, your device type, browser and operating system, how far you scroll, which buttons and links you select, whether you start or send the contact form, and how fast pages load. It does not record your name, your email address, anything you type, or your full IP address, and it does not follow you to other sites.',
  'Your browser may send a Do Not Track signal. This count does not act on it, because it holds no personal data.',
  'We also keep a daily total of visits by search engine and AI crawlers, by crawler name and section of the site. It holds no addresses.',
  '## Chat assistant',
  'If a chat assistant is shown on this site, the messages you type are sent to the AI service we use in order to write an answer. We do not store the text of your messages. Please do not include personal or confidential details in a chat.',
  '## What we do not do',
  'We do not run advertising scripts. We do not sell or share your details with advertisers.',
  '## How long we keep it',
  'We keep enquiries for as long as we need them to deal with your request and any work that follows. You can ask us to delete yours at any time. Crawler totals are kept for 400 days.',
  '## Your choices',
  'You can ask what we hold about you, ask us to correct it, or ask us to delete it. Use the contact page to reach us.',
].join('\n\n');

const COOKIES_BODY = [
  'This website does not set tracking cookies and does not use advertising cookies. Our visit count is cookieless.',
  'The only cookies we may set are strictly necessary ones. For example, the secure cookie that keeps the site owner signed in to the private admin area. Visitors to the public pages receive none of these.',
  'Because we set no tracking cookies, there is no cookie banner to accept or decline.',
].join('\n\n');

/**
 * Brings the two seeded legal pages up to date with how visits are counted. Only a page that
 * still holds its original text is changed. A page the owner has edited is left exactly as it
 * is, and this runs once.
 */
export async function refreshLegalCopy(pool: pg.Pool, logger: Logger): Promise<void> {
  try {
    const done = await pool.query('SELECT 1 FROM site_settings WHERE key = $1', [
      LEGAL_REFRESH_MARKER,
    ]);
    if (done.rows.length > 0) return;
    const originals = new Map(
      (legal.seed?.() ?? []).map((item) => [item.slug ?? '', item.values] as const),
    );
    const next: Record<string, string> = { privacy: PRIVACY_BODY, cookies: COOKIES_BODY };
    for (const [slug, body] of Object.entries(next)) {
      const row = await pool.query(
        `SELECT id FROM content_items WHERE type = 'legal' AND slug = $1
          AND current_version = 1 AND published_version = 1 AND status = 'published'`,
        [slug],
      );
      const id = row.rows[0]?.id as string | undefined;
      if (!id) continue;
      const item = await getItem(pool, 'legal', id);
      const original = originals.get(slug);
      if (!item || !original) continue;
      const first = await getVersion(pool, id, 1);
      const text = JSON.stringify(first?.data ?? {});
      // A fresh install already carries the new wording from its seed.
      if (text.includes('How we count visits') || text.includes('Our visit count is cookieless'))
        continue;
      const result = await saveDraft(pool, legal, SYSTEM, id, 1, {
        values: { ...original, body, updatedOn: new Date().toISOString().slice(0, 10) },
        slug,
        note: 'Describes how visits are counted',
      });
      if (result.ok) await publishItem(pool, legal, SYSTEM, id, result.item.currentVersion);
    }
    await pool.query(
      `INSERT INTO site_settings (key, value) VALUES ($1, '{"done": true}'::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [LEGAL_REFRESH_MARKER],
    );
    logger.info('Legal pages updated for visit counting');
  } catch (error) {
    logger.warn('Legal page refresh failed', { err: error });
  }
}

const HOME_SPLIT_MARKER = 'content_updated:home-split-v1';

const MOVED_FROM_HOME = [
  'servicesHeading',
  'servicesLead',
  'processHeading',
  'processSteps',
  'whyHeading',
  'proofPoints',
] as const;

/**
 * v2.2.0 split the long home page into pages. The Home editor lost six fields: the process and
 * "why us" text now belongs to How we work, and the services heading and introduction to the
 * section headings. This copies whatever the owner has (the live version for the live page, a
 * pending draft for a draft) into the new items, so nothing they wrote is lost, and gives Home
 * its new Explore texts. It runs once, before any seeding, and only when a Home page exists.
 */
export async function upgradeHomeSplit(pool: pg.Pool, logger: Logger): Promise<void> {
  try {
    const done = await pool.query('SELECT 1 FROM site_settings WHERE key = $1', [
      HOME_SPLIT_MARKER,
    ]);
    if (done.rows.length > 0) return;
    const finish = async (): Promise<void> => {
      await pool.query(
        `INSERT INTO site_settings (key, value) VALUES ($1, '{"done": true}'::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [HOME_SPLIT_MARKER],
      );
    };
    const row = await pool.query(
      `SELECT id, current_version, published_version FROM content_items
        WHERE type = 'home' AND slug = 'home'`,
    );
    const homeRow = row.rows[0] as
      { id: string; current_version: number; published_version: number | null } | undefined;
    if (!homeRow) {
      await finish();
      return;
    }
    const liveVersion = homeRow.published_version
      ? await getVersion(pool, homeRow.id, homeRow.published_version)
      : null;
    const currentVersion = await getVersion(pool, homeRow.id, homeRow.current_version);
    const live = (liveVersion?.data ?? currentVersion?.data ?? {}) as Record<string, unknown>;
    const draft = (currentVersion?.data ?? {}) as Record<string, unknown>;
    const hasDraft = Boolean(liveVersion) && homeRow.current_version !== homeRow.published_version;
    const text = (data: Record<string, unknown>, key: string): string =>
      typeof data[key] === 'string' ? (data[key] as string) : '';

    const place = async (
      def: typeof howWeWork | typeof pageIntros,
      base: Record<string, string>,
      liveValues: Record<string, string>,
      draftValues: Record<string, string>,
    ): Promise<void> => {
      const exists = await pool.query(`SELECT 1 FROM content_items WHERE type = $1`, [def.id]);
      const marker = `content_seeded:${def.id}`;
      if (exists.rows.length === 0) {
        const seed = def.seed?.()[0];
        if (seed) {
          const created = await createItem(
            pool,
            def,
            SYSTEM,
            {
              values: { ...seed.values, ...base, ...liveValues },
              slug: seed.slug ?? '',
              note: 'Moved from the Home page',
            },
            { published: Boolean(liveVersion), sortOrder: 10 },
          );
          if (created.ok && hasDraft) {
            await saveDraft(pool, def, SYSTEM, created.item.id, created.item.currentVersion, {
              values: { ...seed.values, ...base, ...draftValues },
              slug: seed.slug ?? '',
              note: 'Unpublished edits moved from the Home page',
            });
          }
        }
      }
      await pool.query(
        `INSERT INTO site_settings (key, value) VALUES ($1, '{"seeded": true}'::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [marker],
      );
    };

    const pick = (data: Record<string, unknown>, keys: string[]): Record<string, string> =>
      Object.fromEntries(keys.map((k) => [k, text(data, k)]).filter(([, v]) => v !== ''));

    await place(
      howWeWork,
      {},
      pick(live, ['processHeading', 'processSteps', 'whyHeading', 'proofPoints']),
      pick(draft, ['processHeading', 'processSteps', 'whyHeading', 'proofPoints']),
    );
    const servicesOnly = (data: Record<string, unknown>): Record<string, string> => {
      const out = pick(data, ['servicesLead']);
      const heading = text(data, 'servicesHeading');
      // The old services page heading was fixed text, so only a changed Home heading is carried over.
      if (heading && heading !== 'What we build') out.servicesHeading = heading;
      return out;
    };
    await place(pageIntros, {}, servicesOnly(live), servicesOnly(draft));

    // Home itself: drop the moved fields and fill in the new Explore texts.
    const seedHome = home.seed?.()[0]?.values ?? {};
    const cleaned = (data: Record<string, unknown>): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(data)) {
        if ((MOVED_FROM_HOME as readonly string[]).includes(key)) continue;
        if (typeof value === 'string') out[key] = value;
      }
      for (const [key, value] of Object.entries(seedHome)) {
        if (key.startsWith('explore') && !out[key] && typeof value === 'string') out[key] = value;
      }
      return out;
    };
    const saved = await saveDraft(pool, home, SYSTEM, homeRow.id, homeRow.current_version, {
      values: cleaned(draft),
      slug: 'home',
      note: 'Split into pages',
    });
    if (saved.ok && liveVersion && !hasDraft) {
      await publishItem(pool, home, SYSTEM, homeRow.id, saved.item.currentVersion);
    }
    await finish();
    logger.info('Home page content moved to the new pages');
  } catch (error) {
    logger.warn('Home page upgrade failed', { err: error });
  }
}

const ASSISTANT_COPY_MARKER = 'content_updated:legal-assistant-v1';

/** Adds the chat assistant paragraph to a Privacy page that nobody has edited by hand. Runs once. */
export async function refreshAssistantCopy(pool: pg.Pool, logger: Logger): Promise<void> {
  try {
    const done = await pool.query('SELECT 1 FROM site_settings WHERE key = $1', [
      ASSISTANT_COPY_MARKER,
    ]);
    if (done.rows.length > 0) return;
    const row = await pool.query(
      `SELECT id, current_version, published_version FROM content_items
        WHERE type = 'legal' AND slug = 'privacy' AND status = 'published'
          AND NOT EXISTS (SELECT 1 FROM content_versions v
                           WHERE v.item_id = content_items.id AND v.created_by <> 'system')`,
    );
    const target = row.rows[0] as
      { id: string; current_version: number; published_version: number } | undefined;
    if (target) {
      const version = await getVersion(pool, target.id, target.current_version);
      const body = typeof version?.data.body === 'string' ? version.data.body : '';
      const original = (legal.seed?.() ?? []).find((item) => item.slug === 'privacy');
      if (version && original && !body.includes('Chat assistant')) {
        const result = await saveDraft(pool, legal, SYSTEM, target.id, target.current_version, {
          values: { ...original.values, body: PRIVACY_BODY },
          slug: 'privacy',
          note: 'Mentions the chat assistant',
        });
        if (result.ok && target.current_version === target.published_version) {
          await publishItem(pool, legal, SYSTEM, target.id, result.item.currentVersion);
        }
      }
    }
    await pool.query(
      `INSERT INTO site_settings (key, value) VALUES ($1, '{"done": true}'::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [ASSISTANT_COPY_MARKER],
    );
    logger.info('Privacy page updated for the chat assistant');
  } catch (error) {
    logger.warn('Privacy page assistant update failed', { err: error });
  }
}
