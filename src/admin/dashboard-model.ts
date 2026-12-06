import type { IconName } from '../lib/icons.js';
import { allDefinitions, getDefinition } from '../content/registry.js';
import { can } from '../security/permissions.js';
import { describe } from './audit-text.js';
import { ageText, computeAttention, percentOf, type AttentionItem } from './attention.js';
import { buildChecklist, type ChecklistView } from './checklist.js';
import {
  activitySeries,
  editorChangesRequested,
  editorDrafts,
  editorRows,
  editorSections,
  editorStats,
  editorSubmissionCounts,
  editorSubmissions,
  latestChanges,
  libraryFigures,
  sectionStatuses,
  sessionCount,
  siteFacts,
  teamChangesRequested,
  teamFigures,
  teamStrip,
  waitingStats,
  ACTIVITY_DAYS,
  type ActivityPoint,
  type DraftRow,
  type EditorRow,
  type EditorSection,
  type FeedRow,
  type Person,
  type SectionStatus,
  type SubmissionRow,
} from './dashboard.js';
import { SUBMISSION_LABELS, type SubmissionStatus } from './review.js';
import { allows, visibleSections, type SectionAccess } from './sections.js';
import type { Queryable } from './audit.js';
import type { TeamPolicy } from './team.js';
import type { AdminUser } from './users.js';

/**
 * Builds everything a dashboard page shows. The route passes in what the shell already loaded
 * (the viewer, their sections, unread count) so nothing is read twice, and this module runs the
 * rest of the queries in parallel. The result is plain data: no SQL rows, no HTML.
 */
export interface DashboardContext {
  /** Admin base path, for example "/secret". */
  base: string;
  now: Date;
  user: AdminUser;
  sections: SectionAccess;
  policy: TeamPolicy;
  unread: number;
  twoStepRequired: boolean;
  media: { enabled: boolean; configured: boolean; totalMb: number };
}

export type DashboardRole = 'owner' | 'admin' | 'editor';

export interface Tile {
  id: string;
  tone: 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
  icon: IconName;
  label: string;
  value: number;
  /** Text after the number, for example "of 3 admins". Not animated. */
  suffix: string;
  secondary: string;
  href: string;
  /** A small progress ring drawn inside the tile. */
  ring: { percent: number; label: string } | null;
}

export interface QuickAction {
  id: string;
  label: string;
  icon: IconName;
  href: string;
  count: number;
}

export interface ChartBar {
  x: number;
  y: number;
  height: number;
  count: number;
  /** For example "Sat 5 Dec". */
  label: string;
  text: string;
}

export interface ActivityModel {
  days: Array<{ day: string; count: number; label: string }>;
  bars: ChartBar[];
  total: number;
  max: number;
  thisWeek: number;
  lastWeek: number;
  /** Tick labels under the chart: first day, middle day and today. */
  ticks: Array<{ x: number; anchor: 'start' | 'middle' | 'end'; text: string }>;
  caption: string;
}

export interface StatusBarModel {
  id: string;
  label: string;
  href: string;
  live: number;
  drafts: number;
  review: number;
  total: number;
  /** Segment positions in percent of the bar, as numbers with one decimal. */
  liveX: number;
  liveW: number;
  draftsX: number;
  draftsW: number;
  reviewX: number;
  reviewW: number;
  summary: string;
}

export interface FeedItem {
  id: string;
  sentence: string;
  icon: IconName;
  actorName: string;
  actorId: string;
  avatarAssetId: string | null;
  at: Date;
  href: string | null;
}

export interface Security {
  twoStep: boolean;
  totp: boolean;
  passkeys: number;
  sessions: number;
  required: boolean;
}

export interface DashboardModel {
  role: DashboardRole;
  name: string;
  todayIso: string;
  quickActions: QuickAction[];
  tiles: Tile[];
  attention: AttentionItem[];
  activity: ActivityModel;
  checklist: ChecklistView;
  security: Security;
  /** Owner only. */
  statusBars: StatusBarModel[] | null;
  /** Owner and admin: latest content and review events. */
  feed: FeedItem[] | null;
  /** Owner and admin. */
  team: { people: Person[]; overflow: number; href: string } | null;
  /** Admin only. */
  editors: EditorRow[] | null;
  /** Editor only. */
  sections: EditorSection[] | null;
  drafts: Array<DraftRow & { href: string; section: string }> | null;
  submissions: Array<{
    title: string;
    section: string;
    statusKey: string;
    statusLabel: string;
    at: Date;
    href: string;
  }> | null;
  /** Whether the viewer may open the audit log, for the "View all activity" link. */
  canViewAudit: boolean;
}

/* Small helpers ----------------------------------------------------------------------------- */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayParts(day: string): { weekday: string; short: string } {
  const date = new Date(`${day}T00:00:00Z`);
  const short = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] as string}`;
  return { weekday: WEEKDAYS[date.getUTCDay()] as string, short };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

export function roleOf(user: Pick<AdminUser, 'role'>): DashboardRole {
  if (can(user.role, 'team.settings')) return 'owner';
  if (can(user.role, 'review.decide')) return 'admin';
  return 'editor';
}

const chartWidth = 336;
const slot = chartWidth / ACTIVITY_DAYS;
const baseline = 100;
const barArea = 84;

export function buildActivity(points: ActivityPoint[]): ActivityModel {
  const max = points.reduce((best, point) => Math.max(best, point.count), 0);
  const days = points.map((point) => {
    const parts = dayParts(point.day);
    return { day: point.day, count: point.count, label: `${parts.weekday} ${parts.short}` };
  });
  const bars = days.map((day, index): ChartBar => {
    const raw = max === 0 ? 0 : (day.count / max) * barArea;
    const height = day.count === 0 ? 2 : Math.max(4, Math.round(raw));
    return {
      x: Math.round(index * slot + (slot - 12) / 2),
      y: baseline - height,
      height,
      count: day.count,
      label: day.label,
      text: `${day.label}: ${day.count} ${plural(day.count, 'change', 'changes')}`,
    };
  });
  const lastIndex = days.length - 1;
  const midIndex = Math.floor(lastIndex / 2);
  const tick = (index: number, anchor: 'start' | 'middle' | 'end', text: string) => ({
    x: Math.round(index * slot + slot / 2),
    anchor,
    text,
  });
  const ticks =
    days.length === 0
      ? []
      : [
          tick(0, 'start', dayParts((days[0] as { day: string }).day).short),
          tick(midIndex, 'middle', dayParts((days[midIndex] as { day: string }).day).short),
          tick(lastIndex, 'end', 'Today'),
        ];
  const thisWeek = points.slice(-7).reduce((sum, point) => sum + point.count, 0);
  const lastWeek = points.slice(0, -7).reduce((sum, point) => sum + point.count, 0);
  const total = thisWeek + lastWeek;
  return {
    days,
    bars,
    total,
    max,
    thisWeek,
    lastWeek,
    ticks,
    caption: `Saves and publishes per day, last ${ACTIVITY_DAYS} days (UTC).`,
  };
}

export function weekComparison(thisWeek: number, lastWeek: number): string {
  const diff = thisWeek - lastWeek;
  if (diff === 0) return 'Same as last week';
  return diff > 0 ? `${diff} more than last week` : `${-diff} fewer than last week`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function buildStatusBar(status: SectionStatus, base: string): StatusBarModel {
  const live = status.live;
  const drafts = status.draft + status.changed;
  const review = status.inReview;
  const total = live + drafts + review;
  const share = (n: number): number => (total === 0 ? 0 : round1((n / total) * 100));
  const liveW = share(live);
  const draftsW = share(drafts);
  const reviewW = total === 0 ? 0 : round1(100 - liveW - draftsW);
  return {
    id: status.id,
    label: status.label,
    href: `${base}/content/${status.id}`,
    live,
    drafts,
    review,
    total,
    liveX: 0,
    liveW,
    draftsX: liveW,
    draftsW,
    reviewX: round1(liveW + draftsW),
    reviewW,
    summary:
      total === 0
        ? `${status.label}: no items yet`
        : `${status.label}: ${live} live, ${drafts} ${plural(drafts, 'draft or change', 'drafts and changes')}, ${review} in review`,
  };
}

function feedItems(rows: FeedRow[], ctx: DashboardContext): FeedItem[] {
  return rows.map((row): FeedItem => {
    const def = getDefinition(row.type);
    const label = row.title || row.slug || 'an item';
    const item = def ? (def.singleton ? def.plural : `${def.plural}: ${label}`) : label;
    const shown = describe(row.action, { actor: row.actorName, target: '', item, meta: {} });
    const open =
      row.exists &&
      def !== undefined &&
      can(ctx.user.role, def.permissions.edit) &&
      allows(ctx.sections, def.id);
    return {
      id: row.id,
      sentence: shown.sentence,
      icon: shown.icon,
      actorName: row.actorName,
      actorId: row.actor,
      avatarAssetId: row.avatarAssetId,
      at: row.at,
      href:
        open && def
          ? def.singleton
            ? `${ctx.base}/content/${def.id}`
            : `${ctx.base}/content/${def.id}/${row.itemId ?? ''}`
          : null,
    };
  });
}

function mediaUsable(ctx: DashboardContext): boolean {
  return ctx.media.enabled && ctx.media.configured;
}

interface ActionPlan {
  waiting: number;
  draft: { href: string } | null;
}

/** Up to six actions, built only from what the viewer may do. */
export function buildQuickActions(ctx: DashboardContext, plan: ActionPlan): QuickAction[] {
  const { base, user } = ctx;
  const role = roleOf(user);
  const list: QuickAction[] = [];
  const add = (action: QuickAction): void => {
    list.push(action);
  };
  const defs = visibleSections(ctx.sections, user.role);
  const creates = defs
    .filter((def) => !def.singleton)
    .map((def): QuickAction => ({
      id: `new:${def.id}`,
      label: `New ${def.singular.toLowerCase()}`,
      icon: 'plus',
      href: `${base}/content/${def.id}/new`,
      count: 0,
    }));
  const edits = defs
    .filter((def) => def.singleton)
    .map((def): QuickAction => ({
      id: `edit:${def.id}`,
      label: `Edit ${def.singular.toLowerCase()}`,
      icon: def.icon,
      href: `${base}/content/${def.id}`,
      count: 0,
    }));
  if (role === 'editor' && plan.draft) {
    add({
      id: 'continue',
      label: 'Continue draft',
      icon: 'pencil',
      href: plan.draft.href,
      count: 0,
    });
  }
  if (can(user.role, 'review.decide')) {
    add({
      id: 'review',
      label: 'Review queue',
      icon: 'clipboard-check',
      href: `${base}/review`,
      count: plan.waiting,
    });
  }
  creates.forEach(add);
  if (can(user.role, 'media.upload') && mediaUsable(ctx)) {
    add({ id: 'upload', label: 'Upload image', icon: 'upload', href: `${base}/media`, count: 0 });
  }
  if (can(user.role, 'users.manage')) {
    add({
      id: 'team',
      label: role === 'owner' ? 'Add team member' : 'Add editor',
      icon: 'users',
      href: `${base}/users/new`,
      count: 0,
    });
  }
  edits.forEach(add);
  if (can(user.role, 'content.submit')) {
    add({
      id: 'mine',
      label: 'My submissions',
      icon: 'inbox',
      href: `${base}/submissions`,
      count: 0,
    });
  }
  add({
    id: 'notifications',
    label: 'Notifications',
    icon: 'bell',
    href: `${base}/notifications`,
    count: ctx.unread,
  });
  return list.slice(0, 6);
}

function checklistFacts(ctx: DashboardContext, site: Awaited<ReturnType<typeof siteFacts>> | null) {
  return {
    me: {
      twoStepEnabled: ctx.user.twoStepEnabled,
      passkeyCount: ctx.user.passkeyCount,
      hasPicture: ctx.user.avatarAssetId !== null,
    },
    storageUsable: mediaUsable(ctx),
    site,
  };
}

function securityOf(ctx: DashboardContext, sessions: number): Security {
  return {
    twoStep: ctx.user.twoStepEnabled,
    totp: ctx.user.totpEnabled,
    passkeys: ctx.user.passkeyCount,
    sessions,
    required: ctx.twoStepRequired,
  };
}

const imagesExpected = (): boolean =>
  allDefinitions().some((def) => def.fields.some((field) => field.kind === 'image'));

/* Loader ------------------------------------------------------------------------------------ */

export async function loadDashboard(db: Queryable, ctx: DashboardContext): Promise<DashboardModel> {
  const role = roleOf(ctx.user);
  if (role === 'owner') return loadOwner(db, ctx);
  if (role === 'admin') return loadAdmin(db, ctx);
  return loadEditor(db, ctx);
}

async function loadOwner(db: Queryable, ctx: DashboardContext): Promise<DashboardModel> {
  const { user, base, now } = ctx;
  const [statuses, team, strip, waiting, library, activity, feed, site, sessions] =
    await Promise.all([
      sectionStatuses(db),
      teamFigures(db, user.id),
      teamStrip(db),
      waitingStats(db, user, ctx.policy, now),
      libraryFigures(db),
      activitySeries(db, { kind: 'all' }, now),
      latestChanges(db, { kind: 'all' }),
      siteFacts(db),
      sessionCount(db, user.id, now),
    ]);
  const chart = buildActivity(activity);
  const liveTotal = statuses.reduce((sum, row) => sum + row.liveTotal, 0);
  const drafts = statuses.reduce((sum, row) => sum + row.draft + row.changed, 0);
  const newDrafts = statuses.reduce((sum, row) => sum + row.draft, 0);
  const edits = statuses.reduce((sum, row) => sum + row.changed, 0);
  const limitBytes = ctx.media.totalMb * 1024 * 1024;
  const usable = mediaUsable(ctx);
  const storagePercent = percentOf(library.usedBytes, limitBytes);
  const adminPercent = percentOf(team.admins, ctx.policy.maxAdmins);

  const tiles: Tile[] = [
    {
      id: 'live',
      tone: 'success',
      icon: 'circle-check',
      label: 'Live items',
      value: liveTotal,
      suffix: '',
      secondary:
        edits > 0
          ? `${edits} with a newer draft`
          : `Across ${statuses.length} ${plural(statuses.length, 'section', 'sections')}`,
      href: `${base}/content`,
      ring: null,
    },
    {
      id: 'drafts',
      tone: 'neutral',
      icon: 'pencil',
      label: 'Drafts and changes',
      value: drafts,
      suffix: '',
      secondary: `${newDrafts} new, ${edits} ${plural(edits, 'edit', 'edits')} to live items`,
      href: `${base}/content`,
      ring: null,
    },
    {
      id: 'waiting',
      tone: waiting.waiting > 0 ? 'warning' : 'neutral',
      icon: 'clock',
      label: 'Waiting for review',
      value: waiting.waiting,
      suffix: '',
      secondary: waiting.oldest
        ? `Oldest waiting ${ageText(waiting.oldest, now)}`
        : 'Nothing is waiting',
      href: `${base}/review`,
      ring: null,
    },
    {
      id: 'team',
      tone: 'primary',
      icon: 'users',
      label: 'Team',
      value: team.admins,
      suffix: ` of ${ctx.policy.maxAdmins} ${plural(ctx.policy.maxAdmins, 'admin', 'admins')}`,
      secondary: `${team.editors} ${plural(team.editors, 'editor', 'editors')}${
        ctx.policy.maxEditors === null ? '' : ` of ${ctx.policy.maxEditors}`
      }, ${team.inactive} inactive`,
      href: `${base}/users`,
      ring: {
        percent: adminPercent,
        label: `${team.admins} of ${ctx.policy.maxAdmins} admin places used`,
      },
    },
    {
      id: 'library',
      tone: 'neutral',
      icon: 'image',
      label: 'Library',
      value: library.files,
      suffix: ` ${plural(library.files, 'image', 'images')}`,
      secondary: usable
        ? `${formatBytes(library.usedBytes)} of ${formatBytes(limitBytes)} used`
        : 'Storage is not connected',
      href: usable ? `${base}/media` : `${base}/settings/media-storage`,
      ring: usable
        ? {
            percent: storagePercent,
            label: `${formatBytes(library.usedBytes)} of ${formatBytes(limitBytes)} used, ${storagePercent} percent`,
          }
        : null,
    },
  ];

  const attention = computeAttention({
    base,
    now,
    staleSubmissions: waiting.stale,
    unread: ctx.unread,
    storage: {
      enabled: ctx.media.enabled,
      configured: ctx.media.configured,
      usedBytes: library.usedBytes,
      limitBytes,
      imagesExpected: imagesExpected(),
    },
    withoutTwoStep: team.withoutTwoStep,
    twoStepRequired: ctx.twoStepRequired,
    adminLimit: { admins: team.admins, max: ctx.policy.maxAdmins },
  });

  return {
    role: 'owner',
    name: user.displayName,
    todayIso: now.toISOString(),
    quickActions: buildQuickActions(ctx, { waiting: waiting.waiting, draft: null }),
    tiles,
    attention,
    activity: chart,
    checklist: buildChecklist(checklistFacts(ctx, site), 'owner', base),
    security: securityOf(ctx, sessions),
    statusBars: statuses.map((row) => buildStatusBar(row, base)),
    feed: feedItems(feed, ctx),
    team: {
      people: strip,
      overflow: Math.max(0, team.owners + team.admins + team.editors - strip.length),
      href: `${base}/users`,
    },
    editors: null,
    sections: null,
    drafts: null,
    submissions: null,
    canViewAudit: can(user.role, 'audit.view'),
  };
}

async function loadAdmin(db: Queryable, ctx: DashboardContext): Promise<DashboardModel> {
  const { user, base, now } = ctx;
  const [waiting, stats, rows, changes, activity, feed, sessions] = await Promise.all([
    waitingStats(db, user, ctx.policy, now),
    editorStats(db, user.id),
    editorRows(db, user.id),
    teamChangesRequested(db, user.id),
    activitySeries(db, { kind: 'team', adminId: user.id }, now),
    latestChanges(db, { kind: 'team', adminId: user.id }),
    sessionCount(db, user.id, now),
  ]);
  const chart = buildActivity(activity);
  const tiles: Tile[] = [
    {
      id: 'waiting',
      tone: waiting.waiting > 0 ? 'warning' : 'neutral',
      icon: 'clock',
      label: 'Waiting for you',
      value: waiting.waiting,
      suffix: '',
      secondary: waiting.oldest
        ? `Oldest waiting ${ageText(waiting.oldest, now)}`
        : 'Nothing is waiting',
      href: `${base}/review`,
      ring: null,
    },
    {
      id: 'editors',
      tone: 'primary',
      icon: 'users',
      label: 'Your editors',
      value: stats.active,
      suffix: ` of ${stats.total} active`,
      secondary:
        stats.total === 0
          ? 'No editors yet'
          : `${stats.total} ${plural(stats.total, 'editor', 'editors')} in your team`,
      href: `${base}/users`,
      ring: null,
    },
    {
      id: 'changes',
      tone: changes > 0 ? 'warning' : 'neutral',
      icon: 'circle-alert',
      label: 'Changes requested',
      value: changes,
      suffix: '',
      secondary: changes > 0 ? 'Waiting on your editors' : 'Nothing sent back',
      href: `${base}/users`,
      ring: null,
    },
    {
      id: 'week',
      tone: 'neutral',
      icon: 'history',
      label: 'This week',
      value: chart.thisWeek,
      suffix: ` ${plural(chart.thisWeek, 'change', 'changes')}`,
      secondary: weekComparison(chart.thisWeek, chart.lastWeek),
      href: can(user.role, 'audit.view') ? `${base}/audit?category=content` : `${base}/content`,
      ring: null,
    },
  ];
  const attention = computeAttention({
    base,
    now,
    staleSubmissions: waiting.stale,
    unread: ctx.unread,
    withoutTwoStep: stats.withoutTwoStep,
    twoStepRequired: ctx.twoStepRequired,
  });
  return {
    role: 'admin',
    name: user.displayName,
    todayIso: now.toISOString(),
    quickActions: buildQuickActions(ctx, { waiting: waiting.waiting, draft: null }),
    tiles,
    attention,
    activity: chart,
    checklist: buildChecklist(checklistFacts(ctx, null), 'everyone', base),
    security: securityOf(ctx, sessions),
    statusBars: null,
    feed: feedItems(feed, ctx),
    team: {
      people: rows.map((row) => ({
        id: row.id,
        name: row.name,
        active: row.active,
        role: 'editor',
        avatarAssetId: row.avatarAssetId,
      })),
      overflow: Math.max(0, stats.total - rows.length),
      href: `${base}/users`,
    },
    editors: rows,
    sections: null,
    drafts: null,
    submissions: null,
    canViewAudit: can(user.role, 'audit.view'),
  };
}

async function loadEditor(db: Queryable, ctx: DashboardContext): Promise<DashboardModel> {
  const { user, base, now } = ctx;
  const visible = visibleSections(ctx.sections, user.role);
  const typeIds = visible.map((def) => def.id);
  const labels = new Map(allDefinitions().map((def) => [def.id, def]));
  const [sections, drafts, submissions, counts, changes, activity, sessions] = await Promise.all([
    editorSections(db, user, ctx.sections, user.role),
    editorDrafts(db, user, typeIds),
    editorSubmissions(db, user, typeIds),
    editorSubmissionCounts(db, user, typeIds),
    editorChangesRequested(db, user, typeIds),
    activitySeries(db, { kind: 'self', userId: user.id }, now),
    sessionCount(db, user.id, now),
  ]);
  const chart = buildActivity(activity);
  const nameOf = (type: string, title: string): string =>
    title || labels.get(type)?.singular || 'Untitled';
  const draftRows = drafts.map((row) => ({
    ...row,
    title: nameOf(row.type, row.title),
    section: labels.get(row.type)?.plural ?? row.type,
    href: `${base}/content/${row.type}/${row.id}`,
  }));
  const pending = counts.pending ?? 0;
  const draftTotal = sections.reduce((sum, row) => sum + row.drafts, 0);
  const liveTotal = sections.reduce((sum, row) => sum + row.live, 0);
  const tiles: Tile[] = [
    {
      id: 'review',
      tone: pending > 0 ? 'warning' : 'neutral',
      icon: 'clock',
      label: 'In review',
      value: pending,
      suffix: '',
      secondary: pending > 0 ? 'Waiting for a reviewer' : 'Nothing waiting',
      href: `${base}/submissions`,
      ring: null,
    },
    {
      id: 'changes',
      tone: changes.count > 0 ? 'warning' : 'neutral',
      icon: 'circle-alert',
      label: 'Changes requested',
      value: changes.count,
      suffix: '',
      secondary: changes.count > 0 ? 'Sent back to you' : 'Nothing sent back',
      href: `${base}/submissions`,
      ring: null,
    },
    {
      id: 'drafts',
      tone: 'primary',
      icon: 'pencil',
      label: 'Drafts',
      value: draftTotal,
      suffix: '',
      secondary: draftTotal > 0 ? 'Yours, not yet live' : 'No drafts right now',
      href: `${base}/content`,
      ring: null,
    },
    {
      id: 'live',
      tone: 'success',
      icon: 'circle-check',
      label: 'Live',
      value: liveTotal,
      suffix: '',
      secondary: `In ${sections.length} ${plural(sections.length, 'section', 'sections')}`,
      href: `${base}/content`,
      ring: null,
    },
  ];
  const attention = computeAttention({
    base,
    now,
    unread: ctx.unread,
    twoStepRequired: ctx.twoStepRequired,
    changesRequested: changes.items.map((item) => ({
      href: `${base}/content/${item.type}/${item.itemId}`,
      title: nameOf(item.type, item.title),
      note: item.note,
    })),
  });
  const first = draftRows[0];
  return {
    role: 'editor',
    name: user.displayName,
    todayIso: now.toISOString(),
    quickActions: buildQuickActions(ctx, {
      waiting: 0,
      draft: first ? { href: first.href } : null,
    }),
    tiles,
    attention,
    activity: chart,
    checklist: buildChecklist(checklistFacts(ctx, null), 'everyone', base),
    security: securityOf(ctx, sessions),
    statusBars: null,
    feed: null,
    team: null,
    editors: null,
    sections,
    drafts: draftRows,
    submissions: submissions.map((row: SubmissionRow) => ({
      title: nameOf(row.type, row.title),
      section: labels.get(row.type)?.plural ?? row.type,
      statusKey: row.status,
      statusLabel: SUBMISSION_LABELS[row.status as SubmissionStatus] ?? row.status,
      at: row.at,
      href: `${base}/content/${row.type}/${row.itemId}`,
    })),
    canViewAudit: can(user.role, 'audit.view'),
  };
}
