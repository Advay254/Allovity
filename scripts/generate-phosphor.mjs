// Regenerates src/lib/phosphor-data.ts from Phosphor Icons (MIT licence, @phosphor-icons/core).
// Run with: node scripts/generate-phosphor.mjs   (needs the dev dependency installed)
// Edit LIBRARY below, regenerate, commit the result. Only these icons ever reach a page.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const here = dirname(new URL(import.meta.url).pathname);
const root = join(here, '..', 'node_modules', '@phosphor-icons', 'core');

/** [name, label, keywords, group]. Duotone weight, used for features, services and steps. */
const LIBRARY = [
  // Web and apps
  ['browser', 'Web app', 'website browser page', 'Web and apps'],
  ['app-window', 'App window', 'application window desktop', 'Web and apps'],
  ['device-mobile', 'Mobile app', 'phone ios android', 'Web and apps'],
  ['devices', 'Responsive', 'devices multi screen', 'Web and apps'],
  ['laptop', 'Laptop', 'computer notebook', 'Web and apps'],
  ['desktop', 'Desktop', 'computer monitor', 'Web and apps'],
  ['layout', 'Layout', 'design grid template', 'Web and apps'],
  ['cube', 'Product', 'box 3d object', 'Web and apps'],
  ['stack', 'Platform', 'layers stack', 'Web and apps'],
  ['squares-four', 'Dashboard', 'grid modules', 'Web and apps'],
  ['storefront', 'Online shop', 'store ecommerce retail', 'Web and apps'],
  ['shopping-cart', 'Cart', 'checkout buy', 'Web and apps'],
  ['paint-brush', 'Design', 'brush style art', 'Web and apps'],
  ['pen-nib', 'Brand', 'logo vector', 'Web and apps'],
  ['cursor-click', 'Interaction', 'click pointer', 'Web and apps'],
  ['globe', 'Global', 'world international web', 'Web and apps'],
  // Code and engineering
  ['code', 'Code', 'develop programming', 'Code'],
  ['terminal-window', 'Terminal', 'command line shell', 'Code'],
  ['git-branch', 'Branch', 'version control git', 'Code'],
  ['git-merge', 'Merge', 'git pull request', 'Code'],
  ['bug', 'Bug fixing', 'debug defect', 'Code'],
  ['wrench', 'Maintenance', 'repair tools fix', 'Code'],
  ['hammer', 'Build', 'make construct', 'Code'],
  ['package', 'Package', 'release deliver', 'Code'],
  ['brackets-curly', 'API', 'json endpoint', 'Code'],
  ['function', 'Function', 'logic formula', 'Code'],
  ['test-tube', 'Testing', 'quality lab', 'Code'],
  ['flask', 'Experiment', 'prototype lab', 'Code'],
  // Automation
  ['gear-six', 'Automation', 'settings cog process', 'Automation'],
  ['flow-arrow', 'Workflow', 'flow route steps', 'Automation'],
  ['arrows-clockwise', 'Sync', 'refresh repeat loop', 'Automation'],
  ['clock-clockwise', 'Scheduled', 'timer recurring', 'Automation'],
  ['timer', 'Timer', 'stopwatch time', 'Automation'],
  ['lightning', 'Instant', 'fast power energy', 'Automation'],
  ['robot', 'Bot', 'automation ai machine', 'Automation'],
  ['recycle', 'Reuse', 'repeat loop', 'Automation'],
  ['funnel', 'Filter', 'pipeline sort', 'Automation'],
  ['path', 'Route', 'journey path', 'Automation'],
  // AI
  ['brain', 'AI', 'intelligence model', 'AI'],
  ['sparkle', 'Smart', 'magic ai generate', 'AI'],
  ['chat-circle-text', 'Chat assistant', 'message conversation bot', 'AI'],
  ['chats-circle', 'Conversations', 'messages dialogue', 'AI'],
  ['microphone', 'Voice', 'speech audio', 'AI'],
  ['magnifying-glass', 'Search', 'find look', 'AI'],
  ['lightbulb', 'Idea', 'insight tip', 'AI'],
  ['graph', 'Knowledge graph', 'network nodes', 'AI'],
  // Integrations and data
  ['plugs-connected', 'Integration', 'connect plug api', 'Integrations'],
  ['plug', 'Plug in', 'connector', 'Integrations'],
  ['link', 'Link', 'url connect', 'Integrations'],
  ['cloud', 'Cloud', 'hosting online', 'Integrations'],
  ['cloud-arrow-up', 'Deploy', 'upload publish', 'Integrations'],
  ['database', 'Database', 'data storage sql', 'Integrations'],
  ['hard-drives', 'Server', 'hosting infrastructure', 'Integrations'],
  ['webhooks-logo', 'Webhook', 'event callback', 'Integrations'],
  ['share-network', 'Network', 'share connect', 'Integrations'],
  ['arrows-left-right', 'Exchange', 'transfer swap', 'Integrations'],
  ['table', 'Spreadsheet', 'table rows data', 'Integrations'],
  ['chart-line-up', 'Growth', 'analytics trend', 'Integrations'],
  ['chart-bar', 'Reports', 'analytics bars', 'Integrations'],
  ['chart-pie-slice', 'Insights', 'analytics pie', 'Integrations'],
  // Security
  ['shield-check', 'Secure', 'safe protection', 'Security'],
  ['lock-key', 'Access control', 'password lock', 'Security'],
  ['fingerprint', 'Identity', 'biometric login', 'Security'],
  ['key', 'Keys', 'secret access', 'Security'],
  ['eye', 'Visibility', 'monitor view', 'Security'],
  ['detective', 'Privacy', 'anonymous spy', 'Security'],
  ['seal-check', 'Verified', 'trust badge quality', 'Security'],
  ['first-aid-kit', 'Backup', 'recovery rescue', 'Security'],
  ['warning', 'Warning', 'alert caution', 'Security'],
  ['shield-warning', 'Risk', 'threat alert', 'Security'],
  // Speed and quality
  ['rocket-launch', 'Launch', 'start release fast', 'Speed'],
  ['gauge', 'Performance', 'speed meter', 'Speed'],
  ['speedometer', 'Speed', 'fast quick', 'Speed'],
  ['trend-up', 'Improve', 'increase grow', 'Speed'],
  ['target', 'Goal', 'aim focus', 'Speed'],
  ['medal', 'Quality', 'award best', 'Speed'],
  ['trophy', 'Results', 'win success', 'Speed'],
  ['star', 'Rated', 'favourite quality', 'Speed'],
  ['leaf', 'Lightweight', 'green efficient', 'Speed'],
  ['feather', 'Light', 'simple small', 'Speed'],
  // Support and people
  ['lifebuoy', 'Support', 'help rescue', 'Support'],
  ['headset', 'Customer care', 'support call', 'Support'],
  ['handshake', 'Partnership', 'deal agreement', 'Support'],
  ['users-three', 'Team', 'people group', 'Support'],
  ['user-circle', 'Person', 'profile account', 'Support'],
  ['users', 'Users', 'people', 'Support'],
  ['heart', 'Care', 'love favourite', 'Support'],
  ['hand-heart', 'Service', 'help give', 'Support'],
  ['graduation-cap', 'Training', 'learn teach', 'Support'],
  ['chalkboard-teacher', 'Workshop', 'teach present', 'Support'],
  ['question', 'Questions', 'help faq', 'Support'],
  ['smiley', 'Friendly', 'happy human', 'Support'],
  // Process steps
  ['compass', 'Discover', 'explore direction', 'Process'],
  ['list-checks', 'Plan', 'checklist tasks', 'Process'],
  ['pencil-ruler', 'Design phase', 'draft measure', 'Process'],
  ['blueprint', 'Blueprint', 'plan architecture', 'Process'],
  ['kanban', 'Board', 'tasks sprint', 'Process'],
  ['calendar-check', 'Schedule', 'date plan', 'Process'],
  ['flag-checkered', 'Finish', 'done complete', 'Process'],
  ['arrows-in-line-horizontal', 'Align', 'agree focus', 'Process'],
  ['number-circle-one', 'Step one', 'first', 'Process'],
  ['number-circle-two', 'Step two', 'second', 'Process'],
  ['number-circle-three', 'Step three', 'third', 'Process'],
  ['number-circle-four', 'Step four', 'fourth', 'Process'],
  ['binoculars', 'Research', 'look discover', 'Process'],
  ['puzzle-piece', 'Fit', 'component piece', 'Process'],
  // Contact channels
  ['envelope-simple', 'Email', 'mail message', 'Contact'],
  ['phone', 'Phone', 'call', 'Contact'],
  ['chat-circle', 'Message', 'chat text', 'Contact'],
  ['map-pin', 'Location', 'place address', 'Contact'],
  ['paper-plane-tilt', 'Send', 'submit message', 'Contact'],
  ['calendar-blank', 'Book a call', 'meeting date', 'Contact'],
  ['video-camera', 'Video call', 'meeting', 'Contact'],
  ['at', 'Address', 'email at', 'Contact'],
  ['whatsapp-logo', 'WhatsApp', 'chat messaging', 'Contact'],
  ['telegram-logo', 'Telegram', 'chat messaging', 'Contact'],
  // Social
  ['github-logo', 'GitHub', 'code repository', 'Social'],
  ['linkedin-logo', 'LinkedIn', 'professional network', 'Social'],
  ['x-logo', 'X', 'social twitter', 'Social'],
  ['youtube-logo', 'YouTube', 'video channel', 'Social'],
  ['instagram-logo', 'Instagram', 'photos social', 'Social'],
  ['facebook-logo', 'Facebook', 'social', 'Social'],
  ['tiktok-logo', 'TikTok', 'video social', 'Social'],
  ['discord-logo', 'Discord', 'community chat', 'Social'],
  ['rss', 'Feed', 'rss subscribe', 'Social'],
  // Files and content
  ['file-text', 'Document', 'file page', 'Content'],
  ['file-code', 'Source file', 'code file', 'Content'],
  ['file-pdf', 'PDF', 'file download', 'Content'],
  ['folder-open', 'Folder', 'files library', 'Content'],
  ['newspaper', 'Updates', 'news article', 'Content'],
  ['book-open', 'Guide', 'docs read', 'Content'],
  ['article', 'Article', 'post blog', 'Content'],
  ['image', 'Image', 'photo picture', 'Content'],
  ['download-simple', 'Download', 'save get', 'Content'],
  ['scroll', 'Contract', 'terms scroll', 'Content'],
  ['scales', 'Legal', 'law fair', 'Content'],
  ['clipboard-text', 'Notes', 'checklist brief', 'Content'],
  // Status
  ['check-circle', 'Done', 'success ok', 'Status'],
  ['x-circle', 'Failed', 'error no', 'Status'],
  ['info', 'Information', 'note about', 'Status'],
  ['hourglass-medium', 'In progress', 'wait pending', 'Status'],
  ['bell', 'Notify', 'alert reminder', 'Status'],
  ['pulse', 'Live', 'pulse heartbeat monitor', 'Status'],
  ['wifi-high', 'Online', 'connected network', 'Status'],
  ['battery-charging', 'Always on', 'power uptime', 'Status'],
];

/** UI glyphs, bold weight, for arrows and controls. The key is the old (Lucide) name or a new one. */
const UI = [
  'arrow-right', 'arrow-left', 'arrow-up', 'arrow-down', 'caret-right', 'caret-left', 'caret-down', 'caret-up',
  'x', 'list', 'plus', 'minus', 'check', 'arrow-square-out', 'copy', 'printer', 'share-network', 'magnifying-glass',
  'arrow-up-right', 'caret-double-up',
];

/** Old icon names (the earlier set) to the new family. Anything unknown falls back to squares-four. */
const LEGACY = {
  'app-window': 'browser', workflow: 'flow-arrow', plug: 'plugs-connected', bot: 'robot', wrench: 'wrench',
  server: 'hard-drives', database: 'database', 'shield-check': 'shield-check', zap: 'lightning', 'code-xml': 'code',
  globe: 'globe', rocket: 'rocket-launch', 'messages-square': 'chats-circle', lock: 'lock-key', house: 'house-line',
  user: 'user-circle', users: 'users-three', 'scroll-text': 'scroll', 'key-round': 'key', fingerprint: 'fingerprint',
  layers: 'stack', heart: 'heart', bell: 'bell', inbox: 'envelope-simple', 'clipboard-check': 'clipboard-text',
  package: 'package', newspaper: 'newspaper', mail: 'envelope-simple', 'map-pin': 'map-pin', gauge: 'gauge',
  'git-branch': 'git-branch', star: 'star', scale: 'scales', download: 'download-simple', shield: 'shield-check',
  'file-text': 'file-text', terminal: 'terminal-window', sparkles: 'sparkle', route: 'path', 'badge-check': 'seal-check',
  hammer: 'hammer', activity: 'pulse', bug: 'bug', 'mouse-pointer-click': 'cursor-click', 'trending-up': 'trend-up',
  compass: 'compass', 'message-circle': 'chat-circle', 'share-2': 'share-network', link: 'link', rss: 'rss',
  'book-open': 'book-open', handshake: 'handshake', lightbulb: 'lightbulb', smartphone: 'device-mobile', laptop: 'laptop',
  image: 'image', clock: 'timer', 'list-checks': 'list-checks', 'layout-grid': 'squares-four', 'hexagon-box': 'cube',
  'chart-no-axes-column': 'chart-bar', 'circle-help': 'question', info: 'info', 'circle-check': 'check-circle',
  'circle-alert': 'warning', 'triangle-alert': 'warning', eye: 'eye', search: 'magnifying-glass', send: 'paper-plane-tilt',
  camera: 'video-camera', 'file-check': 'seal-check', settings: 'gear-six', 'monitor-smartphone': 'devices',
  // UI glyphs
  menu: 'list', x: 'x', 'arrow-right': 'arrow-right', 'arrow-left': 'arrow-left', 'arrow-up': 'arrow-up',
  'arrow-down': 'arrow-down', 'chevron-right': 'caret-right', 'chevron-left': 'caret-left', 'chevron-down': 'caret-down',
  'chevron-up': 'caret-up', plus: 'plus', minus: 'minus', check: 'check', 'external-link': 'arrow-square-out',
  copy: 'copy', printer: 'printer',
};

const body = (weight, name) => {
  const file = weight === 'regular' ? `${name}.svg` : `${name}-${weight}.svg`;
  let svg;
  try {
    svg = readFileSync(join(root, 'assets', weight, file), 'utf8');
  } catch {
    throw new Error(`Phosphor has no ${weight} icon named "${name}"`);
  }
  return svg
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<rect[^>]*fill="none"[^>]*\/>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
};

// Every icon an old name can map to is also pickable, so a saved icon always shows in the picker.
const UI_SET = new Set(UI);
for (const target of new Set(Object.values(LEGACY))) {
  if (UI_SET.has(target) || LIBRARY.some(([n]) => n === target)) continue;
  LIBRARY.push([target, target.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), target.replace(/-/g, ' '), 'More']);
}
const names = new Set();
for (const [n] of LIBRARY) {
  if (names.has(n)) throw new Error(`Duplicate library icon ${n}`);
  names.add(n);
}
const duo = {};
for (const [n] of LIBRARY) duo[n] = body('duotone', n);
const bold = {};
for (const n of UI) bold[n] = body('bold', n);
for (const target of Object.values(LEGACY)) {
  if (!(target in duo) && !(target in bold) && !LIBRARY.some(([n]) => n === target)) {
    // legacy targets outside the library are added as duotone so they always resolve
    duo[target] = body('duotone', target);
  }
}

const q = (s) => JSON.stringify(s);
let out = `// Generated by scripts/generate-phosphor.mjs from Phosphor Icons (https://phosphoricons.com, MIT licence).
// Do not edit by hand.
export const PH_DUOTONE: Record<string, string> = {
${Object.entries(duo).map(([k, v]) => `  ${q(k)}: ${q(v)},`).join('\n')}
};
export const PH_BOLD: Record<string, string> = {
${Object.entries(bold).map(([k, v]) => `  ${q(k)}: ${q(v)},`).join('\n')}
};
export interface LibraryIcon { name: string; label: string; keywords: string; group: string }
export const PH_LIBRARY: readonly LibraryIcon[] = [
${LIBRARY.map(([name, label, keywords, group]) => `  { name: ${q(name)}, label: ${q(label)}, keywords: ${q(keywords)}, group: ${q(group)} },`).join('\n')}
];
export const PH_LEGACY: Record<string, string> = {
${Object.entries(LEGACY).map(([k, v]) => `  ${q(k)}: ${q(v)},`).join('\n')}
};
`;
writeFileSync(join(dirname(new URL(import.meta.url).pathname), '..', 'src', 'lib', 'phosphor-data.ts'), out);
console.log(`library ${LIBRARY.length}, duotone ${Object.keys(duo).length}, bold ${Object.keys(bold).length}`);
