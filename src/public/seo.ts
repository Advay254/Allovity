import type { SiteInfo } from './model.js';

type Json = Record<string, unknown>;

export interface Crumb {
  name: string;
  path: string;
}

/** Structured data builders. Only facts that are on the page or in the site settings. */
export function seoBuilder(origin: string, site: SiteInfo) {
  const abs = (path: string): string => new URL(path, `${origin}/`).toString();
  const organization = (): Json => ({
    '@type': 'Organization',
    '@id': abs('/#organization'),
    name: site.name,
    url: abs('/'),
    description: site.description,
    logo: abs('/favicon.ico'),
    ...(site.social.length > 0 ? { sameAs: site.social.map((s) => s.url) } : {}),
    ...(site.contactEmail ? { email: site.contactEmail } : {}),
  });
  const website = (): Json => ({
    '@type': 'WebSite',
    '@id': abs('/#website'),
    url: abs('/'),
    name: site.name,
    description: site.description,
    publisher: { '@id': abs('/#organization') },
    inLanguage: 'en',
  });
  const breadcrumbs = (crumbs: Crumb[]): Json => ({
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((crumb, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: crumb.name,
      item: abs(crumb.path),
    })),
  });
  return {
    abs,
    organization,
    website,
    breadcrumbs,
    home: (): object[] => [organization(), website()],
    page: (type: string, path: string, name: string, description: string, crumbs: Crumb[]): object[] => [
      {
        '@type': type,
        '@id': abs(`${path}#page`),
        url: abs(path),
        name,
        description,
        isPartOf: { '@id': abs('/#website') },
      },
      breadcrumbs([{ name: 'Home', path: '/' }, ...crumbs]),
    ],
    article: (input: {
      path: string;
      title: string;
      description: string;
      published: Date;
      modified: Date;
      image?: string;
    }): object[] => [
      {
        '@type': 'Article',
        headline: input.title,
        description: input.description,
        datePublished: input.published.toISOString(),
        dateModified: input.modified.toISOString(),
        mainEntityOfPage: abs(input.path),
        author: { '@id': abs('/#organization') },
        publisher: { '@id': abs('/#organization') },
        ...(input.image ? { image: abs(input.image) } : {}),
      },
      breadcrumbs([
        { name: 'Home', path: '/' },
        { name: 'Updates', path: '/updates' },
        { name: input.title, path: input.path },
      ]),
    ],
    product: (input: {
      path: string;
      name: string;
      description: string;
      url: string;
      image?: string;
    }): object[] => [
      {
        '@type': 'SoftwareApplication',
        name: input.name,
        description: input.description,
        applicationCategory: 'BusinessApplication',
        url: abs(input.path),
        ...(input.url ? { sameAs: [input.url] } : {}),
        ...(input.image ? { image: abs(input.image) } : {}),
        publisher: { '@id': abs('/#organization') },
      },
      breadcrumbs([
        { name: 'Home', path: '/' },
        { name: 'Products', path: '/products' },
        { name: input.name, path: input.path },
      ]),
    ],
  };
}
