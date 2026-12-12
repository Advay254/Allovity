# Architecture

One deployable Node service. Presentation, routing, business logic and data access live in separate folders, and the Express app is built by a function so tests can use it without opening a port.

## Folder layout

```text
src/
  server.ts          Process entry: config, schema update, listen, graceful shutdown
  app.ts             createApp(deps): builds the Express app, never listens
  config/            env.ts (schema and validation), site.ts (brand copy), nav.ts (navigation)
  http/              Middleware: request context, security headers, rate limit, rendering, errors
  routes/            Thin route modules: public, health, seo, and admin/ (one file per admin area)
  admin/             Admin services: sign-in, sessions, users, limits, audit, middleware
  content/           Content engine: definitions, validation, markdown, store, read layer, seed
  services/          Business logic (health today; later features go here)
  db/                pool.ts (connection and TLS) and schema.ts (the whole database schema)
  security/          Rate limit stores (memory and Postgres), crypto, passwords, TOTP, permissions
  lib/               Small helpers: logger, client IP, icons, asset manifest, paths
  client/            Static browser scripts (no build step)
  styles/            Tailwind entry files and shared component CSS
views/               EJS layout, partials, pages and admin views
brand/               Official brand artwork (PNG sources)
deploy/              Optional example configuration for specific hosts
scripts/             Asset build and icon generation
tests/               Vitest suites; tests/browser holds the Chromium checks
docs/                This documentation
```

Dependencies point one way: routes call services, services call db, views receive plain data. Routes contain no SQL.

## Main decisions

- **One schema file, applied at startup.** `src/db/schema.ts` lists every table, column, index and constraint, each written to be safe to repeat. On start the server runs the whole list in one transaction under a database lock, so an empty database and a database from any earlier version both end up current, with data untouched. A failure rolls everything back and the server refuses to start. To change the schema, add an entry to that file.
- **Security does not depend on the host.** The content security policy, headers, rate limiting and error handling are all set by the app. Platform settings are an extra layer.
- **No inline scripts or styles.** The content security policy has no `unsafe-inline`. A small external script in the head adds the `js` class before first paint, for the no-JavaScript navigation fallback.
- **Hashed static files.** `scripts/build-assets.mjs` writes content-hashed files and a manifest, so static files can be cached for a year while HTML stays on a 60 second cache.
- **Sizes are built, not committed.** The official artwork is committed as three PNG files in `brand/`. The favicons, `favicon.ico`, app icons and the header mark are made from them during the build. Replacing the artwork means replacing those files.
- **Two CSS bundles, one token file.** `tailwind.theme.cjs` defines the palette once and generates the CSS variables. The site is light only, so there is one palette and no theme switching. Colours are RGB triplets so opacity utilities work.
- **Rate limit storage behind an interface.** `RateLimitStore` can be replaced by a shared store later without touching the middleware. The in-memory store is bounded by a key cap and scheduled pruning.
- **The admin path is an extra layer only.** It is hidden from robots.txt, logs and search engines, but nothing relies on its secrecy for protection.
- **Host-neutral.** Nothing in the application or the Dockerfile depends on a particular hosting platform. Host-specific files live in `deploy/` and are optional.

## Dependencies

Runtime:

| Package                | Why                                                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| express                | HTTP server and routing (version 4 as specified)                                                                                        |
| @simplewebauthn/server | Verifies passkey registration and sign-in (WebAuthn). Hand-rolling CBOR and signature checks would be riskier than a maintained library |
| ejs                    | Server-rendered views                                                                                                                   |
| pg                     | PostgreSQL driver and connection pool                                                                                                   |
| zod                    | Schema validation of environment variables                                                                                              |
| helmet                 | Security headers, including the content security policy                                                                                 |
| compression            | Response compression                                                                                                                    |
| @node-rs/argon2        | Argon2id password hashing (prebuilt binaries, no compiler needed)                                                                       |
| otpauth                | Time-based one-time codes (RFC 6238)                                                                                                    |
| qrcode                 | Draws the authenticator QR code as inline SVG on the server                                                                             |
| markdown-it            | Markdown rendering with raw HTML turned off (see `docs/CONTENT.md`)                                                                     |
| sharp                  | Reads, checks and re-encodes uploaded images (runtime, prebuilt binaries)                                                               |
| busboy                 | Reads multipart uploads as a stream, with hard limits                                                                                   |

Development and build:

| Package                                                   | Why                                                                                |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| typescript, tsx                                           | Strict compilation, and running TypeScript in development                          |
| tailwindcss                                               | CSS compiler (3.4)                                                                 |
| sharp                                                     | Makes the favicons, app icons and header mark from the brand artwork at build time |
| @fontsource-variable/space-grotesk, inter, jetbrains-mono | Font files that the build copies so fonts are self-hosted                          |
| lucide-static                                             | Source of the inline SVG icons (copied into code by `scripts/generate-icons.mjs`)  |
| vitest, supertest                                         | Test runner and HTTP assertions                                                    |
| playwright-core                                           | Browser checks, driven against an installed Chrome or Chromium                     |
| eslint, typescript-eslint, @eslint/js, prettier           | Linting and formatting                                                             |
| @types/*                                                  | Type definitions                                                                   |

## Admin area (1.1.0)

- `src/admin/` holds the services: `auth.ts` (sign-in, two-step, enrolment, password change), `sessions.ts`, `users.ts`, `user-admin.ts` (role and status changes with the last-owner lock), `limits.ts` (failure counting and waits), `csrf.ts`, `middleware.ts`, `bootstrap.ts`, `audit.ts` and `nav.ts`.
- `src/routes/admin/` holds the routes, one file per area. Every route sits behind the same chain: no-store headers, a general request limit, session loading, then `requireSignedIn` and `requirePermission` where needed.
- `src/security/` holds the building blocks: key derivation and AES-GCM (`crypto.ts`), Argon2id and the password rules (`password.ts`), TOTP (`totp.ts`), roles and permissions (`permissions.ts`) and the shared Postgres rate limit store.
- To add an admin section later: add one entry to `ADMIN_NAV`, add a route file that uses `requireSignedIn` and `requirePermission('<permission>')`, and add its permission to `permissions.ts`.

## Content engine (1.2.0)

See `docs/CONTENT.md` for how it works and how to add a content type. In short: `src/content/definitions/` describes types, `store.ts` is the only writer, `read.ts` is the only reader public code may use, and `src/routes/admin/content.ts` serves every type from one set of routes and views.

## Media library (1.3.0)

See `docs/MEDIA.md`. In short: `src/media/` holds the storage client (own Signature Version 4 signer, checked against AWS published examples), the outbound address guard, the image pipeline, the upload parser and the serving route; `src/routes/admin/media.ts` and `settings.ts` hold the screens. Nothing outside `src/media/` talks to the bucket.

## Team, review and passkeys (1.4.0)

See `docs/TEAM.md`. In short: `src/admin/team.ts` (policy), `sections.ts` (section access), `review.ts` (submissions and decisions), `notifications.ts`, `dashboard.ts`, `passkeys.ts` and the extended `user-admin.ts` and `permissions.ts`. Approval reuses `publishLockedVersion` from `src/content/store.ts`, so publishing has one implementation.

## Admin experience (1.5.0)

See `docs/ADMIN-UI.md`. In short: `views/admin/partials/` holds the shared components (page header, list row, actions menu, chips, toolbar, avatar, password field, status chip, empty state, toasts), `src/styles/admin.css` holds their styles, `src/client/admin/` holds `shell.js` (drawer, menus), `ui.js`, `list.js` and `avatar.js`. `src/admin/search.ts` is the single search utility, `src/admin/audit-text.ts` maps every audit action to a sentence, and `src/media/avatar.ts` handles profile pictures.

## Running the tests

`npm test` needs a Postgres server it can create databases on. It reads `TEST_DATABASE_ADMIN_URL` (default `postgres://postgres:postgres@127.0.0.1:5432/postgres`) and creates and drops one uniquely named database per suite. `npm run test:browser` needs Chrome or Chromium: set `CHROMIUM_PATH` to its binary.

## Spacing and shape rules

Corner radii are 6, 10, 16 and 24 px. A child inside a parent uses the next size down (for example 6 px options inside a 10 px control). The container is 1200 px wide with a 24 px gutter, 16 px below 400 px. Fast transitions are 150 ms, normal ones 250 ms, entrances use ease-out.

## Control centre (1.6.0)

Dashboards read bounded aggregates in parallel and scope them inside SQL by role (all, the admin's team, or the person alone). `GET <admin>/find` is the only new route: JSON, session required, limited to 30 requests per 15 seconds per person in the shared limit store, no audit entry. Migration `0007_dashboard_indexes.sql` adds partial indexes on `audit_log` for the activity chart and latest changes, and indexes on `content_items` and `content_submissions`.
