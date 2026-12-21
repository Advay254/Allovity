import { Router, type Response } from 'express';
import type pg from 'pg';
import type { AppConfig } from '../config/env.js';
import {
  loadAbout,
  loadHome,
  loadHowWeWork,
  loadLegal,
  loadOpenSource,
  loadProducts,
  loadServices,
  loadSite,
  loadUpdates,
} from '../public/model.js';
import { htmlToText } from '../public/text.js';

const xml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** robots.txt, sitemap.xml, llms.txt, llms-full.txt and security.txt. */
export function seoRouter(
  config: Pick<AppConfig, 'publicSiteUrl'>,
  pool: pg.Pool,
  asset: (name: string) => string,
): Router {
  const router = Router();
  const origin = config.publicSiteUrl;
  const abs = (path: string): string => new URL(path, `${origin}/`).toString();
  const text = (res: Response, body: string, maxAge = 3600): void => {
    res.setHeader('Cache-Control', `public, max-age=${maxAge}`);
    res.type('text/plain; charset=utf-8').send(body);
  };

  // The private admin address is deliberately not listed here: robots.txt is public, so
  // naming it would give it away. Admin pages are never linked and always send noindex.
  // An RSS feed of the published updates. Plain text summaries only, newest first, at most 30.
  router.get('/updates/feed.xml', async (_req, res) => {
    const [site, updates] = await Promise.all([loadSite(pool), loadUpdates(pool)]);
    if (updates.length === 0) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    const items = updates.slice(0, 30).map(
      (u) =>
        `<item><title>${xml(u.title)}</title><link>${xml(abs(`/updates/${u.slug}`))}</link><guid isPermaLink="true">${xml(abs(`/updates/${u.slug}`))}</guid><pubDate>${u.date.toUTCString()}</pubDate><description>${xml(u.summary)}</description></item>`,
    );
    res.setHeader('Cache-Control', 'public, max-age=900');
    res
      .type('application/rss+xml; charset=utf-8')
      .send(
        `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xml(site.name)} updates</title><link>${xml(abs('/updates'))}</link><description>${xml(site.description)}</description><language>en</language><lastBuildDate>${(updates[0]?.modified ?? new Date()).toUTCString()}</lastBuildDate>${items.join('')}</channel></rss>`,
      );
  });

  router.get('/robots.txt', (_req, res) => {
    text(
      res,
      [
        'User-agent: *',
        'Allow: /',
        'Disallow: /media/',
        'Disallow: /assistant/',
        '',
        '# AI crawlers are welcome to read the public site.',
        'User-agent: GPTBot',
        'Allow: /',
        'User-agent: ClaudeBot',
        'Allow: /',
        'User-agent: PerplexityBot',
        'Allow: /',
        'User-agent: Google-Extended',
        'Allow: /',
        '',
        `Sitemap: ${abs('/sitemap.xml')}`,
        '',
      ].join('\n'),
    );
  });

  router.get('/.well-known/security.txt', (_req, res) => {
    const expires = new Date(Date.now() + 365 * 24 * 3600_000).toISOString();
    loadSite(pool)
      .then((site) =>
        text(
          res,
          [
            `Contact: ${site.contactEmail ? `mailto:${site.contactEmail}` : abs('/contact')}`,
            `Expires: ${expires}`,
            'Preferred-Languages: en',
            `Canonical: ${abs('/.well-known/security.txt')}`,
            '',
          ].join('\n'),
          86400,
        ),
      )
      .catch(() => res.status(503).end());
  });

  router.get('/site.webmanifest', (_req, res, next) => {
    (async () => {
      const site = await loadSite(pool);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.type('application/manifest+json').send(
        JSON.stringify({
          name: site.name,
          short_name: site.name.slice(0, 12),
          description: site.description,
          start_url: '/',
          display: 'browser',
          background_color: '#f7f9fc',
          theme_color: site.themeColor,
          icons: [
            { src: asset('brand.apple-touch-icon.png'), sizes: '180x180', type: 'image/png' },
            { src: asset('brand.favicon-32.png'), sizes: '32x32', type: 'image/png' },
          ],
        }),
      );
    })().catch(next);
  });

  router.get('/sitemap.xml', (_req, res, next) => {
    (async () => {
      const site = await loadSite(pool);
      const [services, products, projects, updates, legal] = await Promise.all([
        loadServices(pool),
        site.flags.products ? loadProducts(pool) : [],
        site.flags.openSource ? loadOpenSource(pool) : [],
        loadUpdates(pool),
        loadLegal(pool),
      ]);
      const entries: Array<{ path: string; modified?: Date }> = [
        { path: '/' },
        { path: '/services' },
        { path: '/how-we-work' },
        { path: '/about' },
        { path: '/contact' },
      ];
      for (const item of services) entries.push({ path: `/services/${item.slug}` });
      if (site.flags.products) {
        entries.push({ path: '/products' });
        for (const item of products)
          entries.push({ path: `/products/${item.slug}`, modified: item.modified });
      }
      if (projects.length > 0 || site.flags.openSource) entries.push({ path: '/open-source' });
      if (updates.length > 0) {
        entries.push({ path: '/updates', modified: updates[0]?.modified as Date });
        const pageCount = Math.ceil(updates.length / 9);
        for (let n = 2; n <= pageCount; n++) entries.push({ path: `/updates?page=${n}` });
        for (const item of updates)
          entries.push({ path: `/updates/${item.slug}`, modified: item.modified });
      }
      for (const item of legal)
        entries.push({ path: `/legal/${item.slug}`, modified: item.modified });
      const urls = entries
        .map(
          (entry) =>
            `  <url><loc>${xml(abs(entry.path))}</loc>${
              entry.modified ? `<lastmod>${entry.modified.toISOString()}</lastmod>` : ''
            }</url>`,
        )
        .join('\n');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res
        .type('application/xml')
        .send(
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
        );
    })().catch(next);
  });

  router.get('/llms.txt', (_req, res, next) => {
    (async () => {
      const site = await loadSite(pool);
      const [services, products, projects, updates, legal] = await Promise.all([
        loadServices(pool),
        site.flags.products ? loadProducts(pool) : [],
        site.flags.openSource ? loadOpenSource(pool) : [],
        loadUpdates(pool),
        loadLegal(pool),
      ]);
      const lines = [`# ${site.name}`, '', `> ${site.description}`, '', '## Pages', ''];
      lines.push(`- [Home](${abs('/')}): ${site.tagline}`);
      lines.push(`- [Services](${abs('/services')}): ${services.map((s) => s.title).join(', ')}`);
      lines.push(`- [How we work](${abs('/how-we-work')}): The process and why clients choose us`);
      lines.push(`- [About](${abs('/about')}): The studio and its founder`);
      lines.push(`- [Contact](${abs('/contact')}): Start a project`);
      if (products.length > 0) {
        lines.push('', '## Products', '');
        for (const p of products)
          lines.push(`- [${p.name}](${abs(`/products/${p.slug}`)}): ${p.pitch}`);
      }
      if (projects.length > 0) {
        lines.push('', '## Open source', '');
        for (const p of projects) lines.push(`- [${p.name}](${p.repoUrl}): ${p.description}`);
      }
      if (updates.length > 0) {
        lines.push('', '## Updates', '');
        for (const u of updates.slice(0, 20))
          lines.push(`- [${u.title}](${abs(`/updates/${u.slug}`)}): ${u.summary}`);
      }
      lines.push('', '## Legal', '');
      for (const l of legal) lines.push(`- [${l.title}](${abs(`/legal/${l.slug}`)})`);
      lines.push('', `Full text: ${abs('/llms-full.txt')}`, '');
      text(res, lines.join('\n'));
    })().catch(next);
  });

  router.get('/llms-full.txt', (_req, res, next) => {
    (async () => {
      const site = await loadSite(pool);
      const [home, about, services, products, projects, updates] = await Promise.all([
        loadHome(pool),
        loadAbout(pool),
        loadServices(pool),
        site.flags.products ? loadProducts(pool) : [],
        site.flags.openSource ? loadOpenSource(pool) : [],
        loadUpdates(pool),
      ]);
      const hww = await loadHowWeWork(pool);
      const out: string[] = [`# ${site.name}`, '', `> ${site.description}`, '', home.heroLead, ''];
      out.push('## How we work', '');
      for (const step of hww.steps) out.push(`- ${step.title}: ${step.text}`);
      for (const point of hww.proof) out.push(`- ${point.title}: ${point.text}`);
      out.push('');
      out.push('## Services', '');
      for (const s of services) {
        out.push(`### ${s.title}`, '', s.outcome, '');
        for (const item of s.included) out.push(`- ${item}`);
        out.push('');
      }
      out.push('## About', '', htmlToText(about.storyHtml), '');
      if (about.location) out.push(about.location, '');
      if (products.length > 0) {
        out.push('## Products', '');
        for (const p of products) {
          out.push(`### ${p.name}`, '', `${p.pitch} (${p.statusLabel})`, '', p.descriptionText, '');
          for (const f of p.features) out.push(`- ${f}`);
          out.push('', abs(`/products/${p.slug}`), '');
        }
      }
      if (projects.length > 0) {
        out.push('## Open source', '');
        for (const p of projects) out.push(`- ${p.name}: ${p.description} ${p.repoUrl}`);
        out.push('');
      }
      if (updates.length > 0) {
        out.push('## Updates', '');
        for (const u of updates.slice(0, 20)) {
          out.push(
            `### ${u.title}`,
            '',
            u.date.toISOString().slice(0, 10),
            '',
            htmlToText(u.bodyHtml) || u.summary,
            '',
          );
        }
      }
      text(res, out.join('\n'));
    })().catch(next);
  });

  return router;
}
