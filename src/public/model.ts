import type pg from 'pg';
import { site as brand } from '../config/site.js';
import type { SectionFlags } from '../config/nav.js';
import { about } from '../content/definitions/about.js';
import { home } from '../content/definitions/home.js';
import { howWeWork } from '../content/definitions/how-we-work.js';
import { pageIntros } from '../content/definitions/page-intros.js';
import { siteSettings } from '../content/definitions/site-settings.js';
import { renderMarkdown } from '../content/markdown.js';
import {
  getContentRevision,
  getPublishedBySlug,
  getPublishedSingleton,
  listPublished,
  type PublishedItem,
} from '../content/read.js';
import type { ContentDefinition, FieldValues } from '../content/types.js';
import { dayOf, parseLines, parsePairs, shorten, str, type Pair } from './text.js';

type Db = Pick<pg.Pool, 'query'>;

/** Everything the layout needs on every page. */
export interface SiteInfo {
  name: string;
  descriptor: string;
  tagline: string;
  description: string;
  introduction: string;
  footerText: string;
  contactEmail: string;
  shareImageId: string;
  social: Array<{ label: string; url: string }>;
  flags: SectionFlags;
  themeColor: string;
}

/** The starting values of a singleton, used when the owner has not published one. */
function fallback(def: ContentDefinition): FieldValues {
  return (def.seed?.()[0]?.values ?? {}) as FieldValues;
}

/**
 * The public site keeps working when the database does not answer: reads fall back to the
 * built-in starting copy or to an empty list, and the failure is not shown to visitors.
 */
async function safely<T>(read: () => Promise<T>, otherwise: T): Promise<T> {
  try {
    return await read();
  } catch {
    return otherwise;
  }
}

const published = (db: Db, type: string): Promise<PublishedItem[]> =>
  safely(() => listPublished(db, type), []);

async function singleton(db: Db, def: ContentDefinition): Promise<FieldValues> {
  const item = await safely(() => getPublishedSingleton(db, def.id), null);
  return item ? item.data : fallback(def);
}

const today = (): string => new Date().toISOString().slice(0, 10);

export interface UpdateView {
  slug: string;
  title: string;
  summary: string;
  kind: 'update' | 'release';
  kindLabel: string;
  date: Date;
  modified: Date;
  imageId: string;
  bodyHtml: string;
  seoTitle: string;
  seoDescription: string;
  shareImageId: string;
}

function toUpdate(item: PublishedItem): UpdateView {
  const kind = item.data.kind === 'release' ? 'release' : 'update';
  return {
    slug: item.slug,
    title: item.title,
    summary: str(item.data.summary),
    kind,
    kindLabel: kind === 'release' ? 'Release note' : 'Update',
    date: dayOf(item.data.publishDate) ?? item.publishedAt,
    modified: item.updatedAt,
    imageId: str(item.data.image),
    bodyHtml: renderMarkdown(str(item.data.body)),
    seoTitle: str(item.data.seoTitle),
    seoDescription: str(item.data.seoDescription),
    shareImageId: str(item.data.shareImage),
  };
}

/** Published updates whose date has arrived, newest first. A future date keeps one hidden. */
export async function loadUpdates(db: Db): Promise<UpdateView[]> {
  const cutoff = today();
  const items = await published(db, 'updates');
  return items
    .filter((item) => {
      const day = typeof item.data.publishDate === 'string' ? item.data.publishDate : '';
      return day === '' || day <= cutoff;
    })
    .map(toUpdate)
    .sort((a, b) => b.date.getTime() - a.date.getTime());
}

export async function loadUpdate(db: Db, slug: string): Promise<UpdateView | null> {
  const item = await safely(() => getPublishedBySlug(db, 'updates', slug), null);
  if (!item) return null;
  const view = toUpdate(item);
  const day = typeof item.data.publishDate === 'string' ? item.data.publishDate : '';
  return day !== '' && day > today() ? null : view;
}

let siteCache: { revision: number; flagsKey: string; info: SiteInfo } | null = null;

/** Site-wide data, kept until the content revision changes or the day turns over. */
export async function loadSite(db: Db): Promise<SiteInfo> {
  const revision = await safely(() => getContentRevision(db), -1);
  const key = today();
  if (revision >= 0 && siteCache && siteCache.revision === revision && siteCache.flagsKey === key) {
    return siteCache.info;
  }
  const values = await singleton(db, siteSettings);
  const updates = await loadUpdates(db);
  const social = [
    { label: 'GitHub', url: str(values.githubUrl) },
    { label: 'LinkedIn', url: str(values.linkedinUrl) },
    { label: 'X', url: str(values.xUrl) },
    { label: 'YouTube', url: str(values.youtubeUrl) },
  ].filter((entry) => entry.url !== '');
  const info: SiteInfo = {
    name: str(values.siteName) || brand.name,
    descriptor: str(values.descriptor) || brand.descriptor,
    tagline: str(values.tagline) || brand.tagline,
    description: str(values.metaDescription) || brand.description,
    introduction: str(values.studioIntro) || str(fallback(siteSettings).studioIntro),
    footerText: str(values.footerText),
    contactEmail: str(values.contactEmail),
    shareImageId: str(values.defaultShareImage),
    social,
    flags: {
      products: values.showProducts === true,
      openSource: values.showOpenSource === true,
      updates: updates.length > 0,
    },
    themeColor: brand.themeColor,
  };
  if (revision >= 0) siteCache = { revision, flagsKey: key, info };
  return info;
}

export interface Seo {
  seoTitle: string;
  seoDescription: string;
  shareImageId: string;
}

const seoOf = (data: FieldValues): Seo => ({
  seoTitle: str(data.seoTitle),
  seoDescription: str(data.seoDescription),
  shareImageId: str(data.shareImage),
});

export interface HomeView extends Seo {
  heroTitle: string;
  heroLead: string;
  primaryCtaLabel: string;
  secondaryCtaLabel: string;
  exploreHeading: string;
  explore: {
    services: string;
    products: string;
    openSource: string;
    process: string;
    about: string;
    updates: string;
    contact: string;
  };
  ctaHeading: string;
  ctaText: string;
  ctaLabel: string;
}

/** Used when an editor clears a card text. Every one can still be changed in the admin. */
const EXPLORE_DEFAULTS = {
  services: 'Five kinds of work, each with a clear outcome.',
  products: 'Software we build and run ourselves.',
  openSource: 'Code we maintain in the open.',
  process: 'Listen, design, build, then look after it.',
  about: 'Who we are and how we think.',
  updates: 'News, releases and notes from the studio.',
  contact: 'Tell us what you need to build.',
};

export async function loadHome(db: Db): Promise<HomeView> {
  const data = await singleton(db, home);
  return {
    ...seoOf(data),
    heroTitle: str(data.heroTitle) || brand.tagline,
    heroLead: str(data.heroLead),
    primaryCtaLabel: str(data.primaryCtaLabel) || 'Start a project',
    secondaryCtaLabel: str(data.secondaryCtaLabel) || 'See what we do',
    exploreHeading: str(data.exploreHeading) || 'Explore',
    explore: {
      services: str(data.exploreServices) || EXPLORE_DEFAULTS.services,
      products: str(data.exploreProducts) || EXPLORE_DEFAULTS.products,
      openSource: str(data.exploreOpenSource) || EXPLORE_DEFAULTS.openSource,
      process: str(data.exploreProcess) || EXPLORE_DEFAULTS.process,
      about: str(data.exploreAbout) || EXPLORE_DEFAULTS.about,
      updates: str(data.exploreUpdates) || EXPLORE_DEFAULTS.updates,
      contact: str(data.exploreContact) || EXPLORE_DEFAULTS.contact,
    },
    ctaHeading: str(data.ctaHeading) || 'Have something to build?',
    ctaText: str(data.ctaText),
    ctaLabel: str(data.ctaLabel) || 'Start a project',
  };
}

export interface HowWeWorkView extends Seo {
  heroTitle: string;
  heroLead: string;
  processHeading: string;
  steps: Pair[];
  whyHeading: string;
  proof: Pair[];
}

export async function loadHowWeWork(db: Db): Promise<HowWeWorkView> {
  const data = await singleton(db, howWeWork);
  return {
    ...seoOf(data),
    heroTitle: str(data.heroTitle) || 'How we work',
    heroLead: str(data.heroLead),
    processHeading: str(data.processHeading) || 'From first call to launch',
    steps: parsePairs(data.processSteps),
    whyHeading: str(data.whyHeading) || 'Why Allovity',
    proof: parsePairs(data.proofPoints),
  };
}

export interface PageIntros {
  services: { heading: string; lead: string };
  products: { heading: string; lead: string };
  openSource: { heading: string; lead: string };
  updates: { heading: string; lead: string };
}

export async function loadPageIntros(db: Db): Promise<PageIntros> {
  const data = await singleton(db, pageIntros);
  const pick = (
    heading: unknown,
    lead: unknown,
    fallback: string,
  ): { heading: string; lead: string } => ({
    heading: str(heading) || fallback,
    lead: str(lead),
  });
  return {
    services: pick(data.servicesHeading, data.servicesLead, 'What we build, and what you get.'),
    products: pick(data.productsHeading, data.productsLead, 'Software we build and run.'),
    openSource: pick(data.openSourceHeading, data.openSourceLead, 'Code we share.'),
    updates: pick(data.updatesHeading, data.updatesLead, 'News and release notes.'),
  };
}

export interface ServiceView {
  slug: string;
  title: string;
  icon: string;
  outcome: string;
  included: string[];
}

export async function loadServices(db: Db): Promise<ServiceView[]> {
  const items = await published(db, 'services');
  return items.map((item) => ({
    slug: item.slug,
    title: item.title,
    icon: str(item.data.icon) || 'app-window',
    outcome: str(item.data.outcome),
    included: parseLines(item.data.included),
  }));
}

export const PRODUCT_STATUS: Record<string, string> = {
  live: 'Live',
  beta: 'Beta',
  'in-development': 'In development',
  'coming-soon': 'Coming soon',
};

export interface ProductView extends Seo {
  slug: string;
  name: string;
  pitch: string;
  status: string;
  statusLabel: string;
  imageId: string;
  descriptionHtml: string;
  descriptionText: string;
  features: string[];
  websiteUrl: string;
  repoUrl: string;
  modified: Date;
}

function toProduct(item: PublishedItem): ProductView {
  const status = str(item.data.status) || 'live';
  const description = str(item.data.description);
  return {
    ...seoOf(item.data),
    slug: item.slug,
    name: item.title,
    pitch: str(item.data.pitch),
    status,
    statusLabel: PRODUCT_STATUS[status] ?? 'Live',
    imageId: str(item.data.image),
    descriptionHtml: renderMarkdown(description),
    descriptionText: description,
    features: parseLines(item.data.features),
    websiteUrl: str(item.data.websiteUrl),
    repoUrl: str(item.data.repoUrl),
    modified: item.updatedAt,
  };
}

export async function loadProducts(db: Db): Promise<ProductView[]> {
  return (await published(db, 'products')).map(toProduct);
}

export async function loadProduct(db: Db, slug: string): Promise<ProductView | null> {
  const item = await safely(() => getPublishedBySlug(db, 'products', slug), null);
  return item ? toProduct(item) : null;
}

export interface OpenSourceView {
  slug: string;
  name: string;
  description: string;
  language: string;
  repoUrl: string;
}

export async function loadOpenSource(db: Db): Promise<OpenSourceView[]> {
  const items = await published(db, 'open-source');
  return items.map((item) => ({
    slug: item.slug,
    name: item.title,
    description: str(item.data.description),
    language: str(item.data.language),
    repoUrl: str(item.data.repoUrl),
  }));
}

export interface AboutView extends Seo {
  heading: string;
  storyHtml: string;
  founderName: string;
  founderRole: string;
  founderBioHtml: string;
  founderImageId: string;
  values: Pair[];
  location: string;
}

export async function loadAbout(db: Db): Promise<AboutView> {
  const data = await singleton(db, about);
  return {
    ...seoOf(data),
    heading: str(data.heading) || 'About',
    storyHtml: renderMarkdown(str(data.story)),
    founderName: str(data.founderName),
    founderRole: str(data.founderRole),
    founderBioHtml: renderMarkdown(str(data.founderBio)),
    founderImageId: str(data.founderImage),
    values: parsePairs(data.values),
    location: str(data.location),
  };
}

export interface LegalView {
  slug: string;
  title: string;
  updatedOn: Date | null;
  modified: Date;
  bodyHtml: string;
  excerpt: string;
}

export async function loadLegal(db: Db): Promise<LegalView[]> {
  const items = await published(db, 'legal');
  return items.map((item) => ({
    slug: item.slug,
    title: item.title,
    updatedOn: dayOf(item.data.updatedOn),
    modified: item.updatedAt,
    bodyHtml: renderMarkdown(str(item.data.body)),
    excerpt: shorten(str(item.data.body).replace(/[#*_`>-]/g, ''), 150),
  }));
}
