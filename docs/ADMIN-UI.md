# Admin interface (1.6.0)

The admin area is light only and phone first. Everything below is built from the shared partials in `views/admin/partials/` and the classes in `src/styles/admin.css`.

## Layout

- Navigation has two levels: plain links (Dashboard, Inbox, Media, Analytics) and groups that open to their pages (Content, Team, Settings, which holds the AI assistant, analytics settings, media storage, activity and account). The page you are on is highlighted with its group open, and the groups you leave open are remembered in the browser. Team only shows when there is a team or something waiting for review. Wide screens keep a side column. Phones have a menu button in the top bar that opens a side panel (swipe left, tap outside or press Escape to close). There is no bottom bar.
- Wide screens: the same top bar and a grouped side navigation (Overview, Content, Workflow, Library, Team, System). Groups with nothing the person may open are hidden.
- Edit screens are focused on phones: a slim back bar, no tab bar, and the actions pinned at the bottom.
- Signed-out screens (sign in, two-step, recovery codes, forced password change, help) use a split layout with a quiet brand panel on wide screens.

## Components

- Page header: `page-header` (title, subtitle, breadcrumbs, one primary action).
- Lists: `list-row` inside `ul.list`. Each row has a lead icon or avatar, a title, a status chip, a relative time and an `actions-menu`. Wide screens show column headers; modifier classes `list--c1` to `list--c4` set the column widths.
- Toolbar: `list-toolbar` is a GET form with a search field and `chips`. `list.js` updates the list in place; without JavaScript the Apply button submits the form.
- Menus: `actions-menu` is a popover on wide screens and a bottom sheet on phones. Without JavaScript the items show inline.
- Status: `status-chip` maps a status key to an icon, a label and a colour. Colour is never the only signal.
- Avatars: `avatar` shows the picture or the initials on one of six soft colours chosen from the account id.
- Passwords: `password-field` adds show and hide and a caps lock note. `field` and `field-input` use it automatically for `type: 'password'`.
- Feedback: success messages from `?done=` become toasts (`toasts`); warnings and errors stay inline (`alert`).
- Time: `time` renders UTC text that `ui.js` upgrades to the viewer's local relative time.

## Search

`src/admin/search.ts` ranks candidates in application code (exact word, prefix, substring, then close words for words of four letters or more). It reads at most 1000 content items per section, 500 team members and 2000 library images; lists say so when a search was cut short.

## Profile pictures

A picture is a media asset with the purpose `avatar` and the variants `a192` and `a64`. It is uploaded through `POST /media/upload?purpose=avatar`, so it goes through the same checks as a library image. It never appears in the library or the image picker and cannot be used as a content image. Removing it or deleting the account removes its files.

## Audit log

Each event is one sentence built from `src/admin/audit-text.ts`. A test would fail if an action in `AUDIT_ACTIONS` had no entry. Sentences use names only, never field contents or secrets. The event code is shown only inside the open entry.

## Motion

Ease-out, about 200 ms, 150 ms on hover, entrance stagger of 30 ms on first load only. No bounce. Under reduced motion the entrances, the sign-in shake, the brand panel drift and the toast animation are removed.

## Control centre (1.6.0)

Order on every dashboard: greeting and date, quick actions (at most six, only what the person may do), key figure tiles, needs attention, charts and lists, getting started, your security. Tile tints mean something: primary for the role's main figure, success for live content, warning for things waiting on people or sent back, danger only for a real problem (storage full), neutral otherwise. State is never shown by colour alone: every tile has an icon and words.

- Figures count up once, rings and bars draw once. Reduced motion shows final values at once.
- The chart is inline SVG with a hidden table with the same figures. A bar shows its value on hover, tap or focus.
- No inline styles anywhere (the content security policy forbids them), so bar widths are SVG attributes and tints are classes.
- Quick find opens as a full-screen dialog on phones and a centred panel on wide screens. Arrow keys move, Enter opens, Escape closes and returns focus to the search button. Results are plain text built with `textContent`.
- Dashboard figures live in `src/admin/dashboard.ts` (queries), `src/admin/dashboard-model.ts` (view model), `src/admin/attention.ts` and `src/admin/checklist.ts`. Each dashboard uses at most `QUERY_BUDGET` (10) queries.
