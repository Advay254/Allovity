import type pg from 'pg';
import type { Logger } from '../lib/logger.js';
import { allDefinitions } from './registry.js';
import { legal } from './definitions/legal.js';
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
