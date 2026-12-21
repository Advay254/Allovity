# Version log

## 2.4.0: Steadier server, a lean and in-scope assistant, a new chat

This release is partly done. What is in, and what is not, is listed at the end of this entry.

- **Stability.** Every shutdown now logs its reason with uptime, memory and open chat streams. A crash (`uncaughtException`, `unhandledRejection`) logs one redacted line and stops cleanly. The hourly keep-alive summary carries memory. **Bug fixed:** a provider stream that stalled after its headers arrived never timed out (the request's total timer was cleared when the response began). Streams now have their own limit: 25 seconds to the first byte, 60 in all. Provider responses are capped at 256 KB, at most six chat streams run at once, and closing the chat aborts the upstream call.
- **Assistant, lean and in scope.** A free server-side scope gate runs before any model call: greetings, thanks and off-topic or instruction-override messages are answered by the server with no tokens. Two off-topic messages from one visitor stop further model calls for that visitor for 30 minutes (counted on the server, so a new chat does not reset it). The system prompt is static and byte-identical between turns (so a provider can cache it), speaks as the business ("we", brand from site settings) and repeats its three key rules last. The server pre-searches the index and passes up to three 350-character snippets with the question; `get_page` is gone; at most one tool round. Identical first questions are answered from a 24-hour memory cache (hash and answer only, cleared on publish). New diagnostics (counts only) and averages in the assistant counters.
- **New defaults:** reply length 450, creativity 0.2, visitor message 300, 15 messages per visitor per hour, 300 a day. A one-time step moves only values still equal to the old defaults; anything the owner chose is kept.
- **Settings.** New "Suggested questions" (up to four) and "Off-topic reply" fields, and a **Run checks** button that sends eight fixed questions to the live setup. Opening a provider by its bare address redirects to its edit page, and saving a provider returns to the edit page with a notice.
- **Chat.** Rebuilt: welcome with four prompt cards, streaming with a caret and no empty bubbles, Stop, Copy, Regenerate, New chat (with an in-page confirm), scroll-to-latest, safe bold, lists and links, link cards, steps, facts and call-to-action blocks, a "messages left" line, a clear message when the hourly limit is reached, a focus trap, Escape to close, keyboard-aware full-screen sheet on phones, and a gentle one-time nudge.
- **Public site.**
  - **Spacing tokens** (`src/styles/base.css`): scale 4, 8, 12, 16, 24, 32, 48, 64, 96, 128; section padding 56 / 88 / 120 px; gutters 20 / 24 / 32 px; card padding 24 / 32 px; 65 character measure; balanced headings. Alternating section tints. Audited at 360, 390, 768, 1024 and 1440 px on 10 pages: no horizontal overflow, no orphaned heading words.
  - **Icons.** Phosphor (MIT) duotone for feature, service and step icons, bold for controls. A build-time library of 146 icons; each page carries an inline sprite of only the icons it uses (about 0.5 to 8 KB). Old saved icon names still work through a mapping, with a neutral fallback. The admin has a searchable icon picker with keyboard support.
  - **Hero.** A layered CSS 3D scene (separate SVG layers at different depths, slow sway, pointer or tilt parallax). Three.js was tried and dropped: the smallest possible renderer bundle is 129.7 KB gzipped before any scene, so the 130 KB budget cannot be met (see "3D hero" below).
  - **Illustrations.** An original inline SVG for services, products, open source, about, contact and updates. How we work is a vertical timeline with step icons.
  - **Motion.** Found and fixed why so little moved: the scroll reveal only targeted classes the redesign no longer uses. Added word-by-word hero heading, reading progress bar, hero parallax, card tilt, icon hover, animated link underlines, counters (`data-count`) and a content-driven marquee (`data-marquee`). All off under reduced motion; layout shift 0.
- **Schema.** One idempotent step on the assistant settings. No new tables, environment variables or dependencies.

## 2.3.0: Assistant rebuild, admin navigation and fixes, public redesign

- **AI assistant.** Several providers with order, fallback, health and a circuit breaker; keys are never asked for again; a model picker that accepts any model name; a search index of published content with capped tools; a reply length setting that never cuts a sentence; safe rich blocks; a running note instead of dropped history; a full-height chat on phones. Details: `docs/ASSISTANT.md`.
- **Owner and review.** The owner and admins no longer have a "send for review" action (the phone's action bar showed it in place of Publish, which put the owner's changes on hold). Anything the owner left waiting is released to a draft on first start and listed in the server log. Nothing is published by that step.
- **Inbox message.** New header, details grid and message card. One Reply button, with Mark as replied, Archive and Delete in a menu (Delete asks to confirm).
- **Analytics settings.** The technical addresses are gone. They are made automatically and kept.
- **Logo.** The real logo artwork is used in the admin, the sign-in page and the public header and footer, at 1x, 2x and 3x.
- **Admin navigation.** Two levels with groups that remember their state, a side panel on phones, and no bottom bar.
- **Public site.** Redesigned home, services, header, footer and menu. The phone menu now lists Home, every page that exists, the call to action and the legal links.
- **Schema.** New tables `assistant_providers`, `assistant_pages` and `assistant_chunks`; `pg_trgm` is enabled when the host allows it. No new environment variables or dependencies.

## 2.2.0: Editor redesign, multi-page site, AI assistant, keep-alive fix

- **Editing screens.** Every long form is now app-style: one title (the slim bar shows it only once the large one has scrolled away), a status row, fields in grouped sections with hairlines, 44px inputs at 16px, "optional" as a quiet tag, hints and live character counts under each field (amber near the limit, red over it), text areas that grow with their content, Search and sharing and Change note as collapsible groups, "Next" and "Done" on the keyboard, the first invalid field scrolled into view and shaken, and an action bar fixed to the bottom edge with an "Unsaved changes" marker. On wide screens the form sits in a 720px column with the bar sticky inside it. The same fields and bar apply to the settings, team, media and ownership forms.
- **More sheet.** Scrolling the list up or down never closes it. It closes by dragging the handle or header, by dragging down when the list is already at the top at the moment the finger lands, by tapping outside, with Escape or the Close button. The same gesture code now serves the action menus.
- **Keep awake.** The self-ping now requests `/ping` with a plain request (default headers, redirects followed, 15 second limit), first after 10 seconds, then every 3 minutes, and prefers the host's own address. It logs its first five results, one summary an hour, and every failure or recovery. Settings shows the last result, the count, and an address to give an outside monitor.
- **Public site is now several pages.** The home page is a hero, an Explore grid and a closing call to action. New page How we work, a page per service, paged updates (9 a page), breadcrumbs everywhere, and richer update articles (reading time, table of contents, copy and share, previous and next, related). Sitemap, `llms.txt`, structured data, a web app manifest and print styles follow the new pages. The header tucks away while reading down.
- **Home content moved.** The six Home fields that no longer belong there were copied, once, into the new How we work and Section headings items (live content stays live, an unpublished draft stays a draft). `docs/ASSISTANT.md` and the migration note below have the details.
- **AI assistant.** An optional chat on the public pages that answers only from published content, using a provider and model you choose in Settings. Details: `docs/ASSISTANT.md`.
- **Fixes.** The Activity list names automatic changes "The site" with a gear icon. A deliberate maintenance 503 is no longer logged as an error. A page entrance animation that trapped fixed bars is fixed.
- **Tests and audit.** The suite is repaired and extended (328 tests, 0 failing), a test now compiles every template, and a new exposure test proves saved secrets never come back.
- New environment variable defaults: `SELF_PING_INTERVAL_SECONDS` is now 180 (range 60 to 600). New table `assistant_counters`. New content types How we work and Section headings. No new runtime dependency.

## 2.1.0: Layout, analytics and polish

- **Admin shell.** Under 1024px the admin works like a phone app: a quiet top bar whose large page title moves into the bar as you scroll, a bottom tab bar with a pill on the active tab, and a bottom sheet for More that closes by swiping down, tapping outside or the close button. From 1024px it is a sidebar layout with a quick find field in the top bar. The same shell, card style and gutters apply to every admin page.
- **Overview.** Section labels sit above grouped cards. Key figures are compact two-column tiles (a lone last tile goes sideways), quick actions are one scrolling row of pills, and long lists are tightened with truncation, chevrons on tappable rows and pressed feedback. On wide screens the cards use two columns.
- **Analytics (Umami).** Visit counting with no cookies, switched on in Settings, Analytics. The script and the data travel through this site on addresses you choose (defaults `/lib/p.js`, `/lib/t.js`, `/lib/c`), nothing is sent before the first real interaction, only `utm_` query parameters leave the page, and only the named events are accepted. A new Analytics page in the admin reads Umami with a read-only login stored encrypted on the server. Details and the event list: `docs/ANALYTICS.md`.
- **Crawler counter.** A daily total of visits by search and AI crawlers, by name and section, kept 400 days with no addresses, shown on the Analytics page. Crawlers are never counted as people and never produce server-side events.
- **404 and maintenance pages.** New designed pages with a built-in animation (static under reduced motion). The 404 links to every section that exists right now. Maintenance mode has an editable message and an optional return time that also drives `Retry-After`. Either page plays a Lottie file when you add `public/animations/not-found.json` or `public/animations/maintenance.json`; see `public/animations/README.md`.
- **Public touches.** Scroll reveal, a small pull on main buttons and a press ripple, all off under reduced motion, nothing changes layout. Calls to action carry labels for the `cta_click` event.
- **Keep awake.** `GET /health` returns `{"ok":true}`, is exempt from the rate limit and maintenance mode, and is logged at debug level. A self-ping requests it on a timer (default on, every 300 seconds plus a short random delay). Settings shows its status.
- **Privacy copy.** The Privacy and Cookies pages now say plainly what is measured. Pages you have not edited are updated once at startup; edited pages are left exactly as they are.
- New environment variables `SELF_PING`, `SELF_PING_URL`, `SELF_PING_INTERVAL_SECONDS` and `PUBLIC_BASE_URL` (all optional). New table `crawler_hits`, created by `src/db/schema.ts`. New dev dependency `lottie-web` (the light player, copied to the static folder at build). New audit actions for analytics settings, and 11 more icons. No new permissions.

## 2.0.0: Launch

- **One schema file.** The numbered migrations and their runner are gone. `src/db/schema.ts` holds the whole schema, safe to run on an empty database or on one from any earlier version. Existing data is untouched. See `DELETIONS.txt` in the release zip for the removed files.
- **Public site.** Home, Services, Products, Open source, About, Updates, Contact and three legal pages, all rendered from the content engine. Products, Open source and Updates only appear in the menu when switched on or when they have content. Each page has its own title, description, canonical link, share image and structured data. Pages keep working with built-in copy if the database does not answer.
- **Contact form and inbox.** Enquiries are stored, never emailed. A new Inbox in the admin lists, searches, marks, archives, deletes and exports them as CSV. The form uses a signed time token, a hidden field, a same-origin check and shared rate limits, and sets no cookies.
- **Editing.** New content types: Home, Services, Products, Open source, About, Updates, Legal. Each public type has a collapsible Search and sharing block with a live preview. Updates with a future publish date stay hidden until that day. The old Capabilities type is no longer defined; its rows stay in the database, unused.
- **Admin.** Team screens stay out of the menu until there is more than one account or something waiting for review. Settings gains Brand and footer, People and review, and a maintenance mode switch (public pages answer 503 with a short notice).
- **Search.** `robots.txt`, `sitemap.xml` with last-modified dates, `llms.txt`, `llms-full.txt` and `/.well-known/security.txt`. The private admin address is deliberately not listed in `robots.txt`.
- New permission `inbox.manage` (owner and admin), new audit actions for enquiries and maintenance mode, 24 more icons. No new environment variables or dependencies.

## 1.6.0: Control centre

- Three dashboards, one per role, chosen by permission and scoped on the server. Owner: live, draft, waiting, team and library figures, content by section, activity, latest changes, team strip. Admin: waiting for you, editors, changes requested, team activity. Editor: in review, changes requested, drafts, live, sections, drafts and submissions lists.
- Needs attention: prioritised rules built from real figures (changes requested with a note preview, submissions waiting more than 24 hours, storage at 80 percent or more, admin limit reached, storage not connected, accounts with no second step when it is not required, unread notifications). At most five, and a calm state when there is nothing.
- Getting started checklist, computed from real data on every visit and stored nowhere. Items are entries in `CHECKLIST` in `src/admin/checklist.ts`.
- Quick find: a search over pages, content, people and media from the top bar, with `/` or Ctrl/Cmd+K. Each group applies the same scope as its screen inside the query. Typo-forgiving, bounded, rate limited per person, and it writes no audit entry.
- Activity chart: saves and publishes per day for 14 days, grouped in the database.
- Dashboards no longer show sign-in or security events or the previous sign-in time. Those stay in the audit log. A compact "Your security" card shows two-step status, passkey count and active sessions.
- Migration 0007 adds indexes only. No data changes. No new permissions, audit actions or environment variables.
- Count-up, ring and bar animations run once and are off under reduced motion.

## 1.5.0: Admin experience

- The whole admin area was redesigned on one component system (`docs/ADMIN-UI.md`). It is phone first: a bottom bar, a menu drawer, focused edit screens with sticky actions, bottom sheets for row actions. Wide screens get a grouped side navigation and column headers on lists. The public site and its stylesheet are unchanged.
- Every list uses one row pattern with a status chip, a relative time and an actions menu. Tables are gone.
- Typo-forgiving search on content sections, the team and the media library (`src/admin/search.ts`), with filter chips that update in place and still work without JavaScript.
- A Content hub, reorder mode with move to top and move to bottom, and a media library list view.
- Account area split into short screens: profile, security, password, two-step, passkeys and sessions.
- Profile pictures (migration `0006_admin_profile.sql`). They are square crops stored as two small WebP sizes, use the existing upload route and its checks, and never appear in the media library or the image picker.
- Audit log rewritten as plain sentences in an accordion, with filters by type, person and date. Dashboards no longer list security events.
- Password fields everywhere have a show and hide control and a caps lock note. Success messages are toasts. A signed-out Help page was added.
- Fix: the audit log now applies the team restriction in its query, so an admin sees only their own events and those of the editors they manage, as 1.4.0 documented.
- Added about 30 icons to the generated icon set.

## 1.4.0: Team, review and passkeys

- A team hierarchy with one owner. Every admin and editor has a manager. Admins manage only the editors they manage. New screens and rules are in `docs/TEAM.md`.
- Editors work in sections (content types) chosen for them, and submit drafts for review instead of publishing. Owners and admins approve, request changes or reject. Approving publishes exactly the submitted version.
- A review queue, a review screen that compares live and submitted values, My submissions, in-app notifications and one dashboard per role.
- Team policy (owner only): most admins, most editors, and who can review.
- Hand over ownership with the password and a fresh second step.
- Passkeys as an alternative to authenticator codes, for sign-in and for handing over ownership. Each person chooses which methods to set up and which to use at sign-in.
- Admins see only the audit events about themselves and the editors they manage.
- Emergency recovery and "Reset two-step" now also remove passkeys.
- New dependency: `@simplewebauthn/server` (passkey verification). Migration `0005_team_review.sql`. No new environment variables.

## 1.3.1: Official brand artwork

- The header, footer, admin, favicons, `favicon.ico`, app icons and social image now use the official Allovity artwork instead of the placeholders. Sources are three PNG files in `brand/`: `mark.png`, `logo-on-light.png` (wordmark recoloured to dark navy for the light site) and `og-image.png`.
- App icons are the mark on the brand's dark navy square. The SVG favicon link was removed in favour of PNG links.
- The capability icons now match the brand banner: chat bubbles, a cube in a hexagon, stacked layers and a heart. New icons: layers, heart and hexagon-box (drawn from Lucide shapes). The icon choices for Capabilities include them.
- Removed the placeholder SVG files `symbol.svg`, `app-icon.svg`, `og-image.svg` and `wordmark-on-light.svg`.

## 1.3.0: Media library

- An image library at Media in the admin: upload, search, edit title and alt text, see where an image is used, delete unused images. Images live in a bucket the owner controls (any S3-compatible service); the database holds only records.
- Storage settings at Settings, Media storage (Owner only): endpoint, bucket, region, keys, optional public address, size and space limits, a switch for uploads, and a connection test with plain explanations. The secret key is encrypted and never shown again.
- Every upload is identified from its first bytes, checked from its header (pixel limit), de-duplicated by content hash, and re-encoded by the server into WebP sizes (480, 960 and 1600 wide when the source is at least that wide, plus an original capped at 2400). Metadata, including location data, is dropped. The uploaded file itself is never stored.
- Images are served through the site (`/media/<id>/<size>.webp`) with a locked-down policy, or straight from the bucket when a public address is set. The security policy gains only that one origin, for images.
- A new `image` field kind, an image picker on content forms, a default share image on Site settings, and an image tag helper that writes a responsive `img` with width, height, alt text and a placeholder colour.
- References: which content uses which image, for the current and the published version, kept in the same transaction as every content write. An image in use cannot be deleted. Changing alt text or title of an image that published content uses raises the content revision.
- Crash safety: uploads and deletions are two-step, and a sweeper finishes anything stuck for over an hour.
- Safe outbound connections: the bucket address is checked on every connection (no private, loopback, link-local or metadata addresses), redirects are never followed, and time and size are limited.
- New permissions: `media.upload` (Owner, Admin, Editor), `media.delete` (Owner, Admin), `storage.manage` (Owner).
- Migration `0004_media_library.sql` adds `media_assets`, `media_variants` and `media_references`.
- New runtime dependencies: sharp (moved from build-time to runtime) and busboy 1.6.0. Six new settings, all optional: `MEDIA_MAX_UPLOAD_MB`, `MEDIA_MAX_PIXELS`, `MEDIA_CONCURRENCY`, `MEDIA_UPLOADS_PER_HOUR`, `MEDIA_CACHE_MB`, `MEDIA_ALLOW_PRIVATE_ENDPOINTS`.
- Icons added to the set: image, settings, upload, trash-2.
- Public pages are unchanged.

## 1.2.0: Content engine

- A generic content engine in `src/content/`: a definition file describes a content type (fields, title, address rules, who may edit, publish and delete), and the admin screens, validation, versions and read layer follow from it.
- Two types ship, both seeded once and published from the existing copy: site settings (single item) and capabilities (hand-ordered list).
- Drafts and published content are separate. Saving creates an immutable version; publishing points the public site at a version; the public site never reads drafts or archived items.
- History per item with who, when, an optional note and the fields that changed; restoring an old version saves a new one. Versions are pruned to `CONTENT_MAX_VERSIONS` (default 50), never losing the current or published one.
- Archive and restore, and permanent delete (archived items only, asks for the current password, Owner and Admin).
- Safe markdown: no raw HTML, no images, only http, https, mailto and relative links. The only renderer is `renderMarkdown`.
- Admin preview endpoint for markdown with its own rate limit.
- A public read layer (`src/content/read.ts`) and a content revision number that rises whenever public output would change.
- New permissions `content.publish` and `content.delete` (Owner and Admin). Editors can write drafts only.
- Migration `0003_content_engine.sql` adds `content_items` and `content_versions` (versions cannot be updated).
- New dependency: markdown-it 15.0.3. New setting: `CONTENT_MAX_VERSIONS`.
- Public pages are unchanged. Wiring them to the read layer is the next step.

## 1.1.0: Admin sign-in and security

- Admin accounts in the database with Argon2id passwords, three roles (owner, admin, editor) and a single permission list that denies by default.
- Sign-in with identical responses for unknown email, wrong password and inactive account; failure limits per account and address, per account, and per network, stored in Postgres so they hold across restarts and instances; throttled attempts never check the password.
- Two-step verification (authenticator app, 30 second codes, replay refused), ten single-use recovery codes, mandatory in production by default.
- Server-side sessions: random token, only its hash stored, rotated on sign-in, after two-step, after a password change; idle and absolute expiry; sign out and revoke from the account page.
- Forgery protection on every state-changing admin request (per-session token plus a same-site check using fetch metadata or Origin).
- Account page (password, two-step, recovery codes, sessions), Users page (create, change role, deactivate, reactivate, reset two-step) and Audit log page.
- First owner from environment variables, and an emergency recovery switch. Admin switches itself off (503) if its secret is missing, without affecting the public site.
- Migration `0002_admin_auth.sql` adds the admin tables and the rate limit table, and blocks `TRUNCATE` on the audit log.
- Fix found while testing: the admin pages send `Referrer-Policy: no-referrer`, which makes browsers send `Origin: null` on form posts. The same-site check now relies on fetch metadata first, so sign-in works in real browsers.

## 1.0.1: Light theme only

- Removed the dark palette, the theme control and all theme scripts. The site has one light design.
- Browsers are told the site is light only (`color-scheme: only light`, plus a meta tag on both layouts), so a visitor with a dark phone setting still sees the light design.
- One `theme-color` value (the light background) on both layouts.
- `theme-init.js` became `page-init.js`; it only adds the `js` class used by the no-JavaScript navigation fallback.
- Social sharing image redrawn on the light background; app icon is now the brand blue square with a white symbol. Dark wordmark file removed.
- Nothing about theme is stored in the browser.

## 1.0.0: Foundation

- Single Node application: TypeScript, Express 4, EJS, Tailwind 3.4 with separate public and admin bundles built from one token file.
- Configuration validated at startup, structured JSON logging with request identifiers, graceful shutdown.
- Postgres schema that creates itself through numbered migrations (site settings and audit log).
- Security baseline: strict content security policy with no inline allowances, security headers, rate limiter, safe client IP handling.
- Design system, shared layout, header with mobile drawer, footer, theme control (system, light, dark). The theme control was removed in 1.0.1.
- Public pages: home, custom 404 and 500, liveness and readiness endpoints, robots.txt and a minimal sitemap.xml.
- Admin entrance placeholder at a secret path (4 to 20 characters, set by the owner).
- Dockerfile, host-neutral deployment guide, optional example Render blueprint, environment reference, placeholder brand assets.
