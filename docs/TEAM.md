# Team, review and passkeys (1.4.0)

How the owner, admins and editors relate, how content gets reviewed before it goes live, and how passkeys work next to authenticator codes.

## The hierarchy

- There is exactly one owner. The database enforces it with a partial unique index (`admin_users_single_owner_key`). If an older database already has several owners the index is not created, a warning is logged at startup, and the application still refuses to create a second owner. Reduce the owners to one and restart.
- Every admin and editor has a manager. The owner manages every admin. An admin manages the editors they create. The owner can create editors too and chooses who manages them (default: the owner).
- Rules live in `canManageUser` in `src/security/permissions.ts`. The owner can do anything to admins and editors, never to themselves. An admin can edit, reset the password or two-step, set sections, deactivate, reactivate and delete only the editors they manage. Only the owner changes roles, managers and the team policy.
- Deactivating or deleting an admin, or demoting one, moves their editors to the owner in the same transaction. Each move is audited and the editor is notified. Deleting is permanent, allowed only after deactivation, and keeps audit entries and authored content (attributed by identifier). Pending submissions of a deleted or promoted person are withdrawn.
- Every structural change (create, role, manager, deactivate, delete, ownership) runs in one transaction under one advisory lock, so limits and the single owner hold even when requests arrive together.

## Team policy (Settings, Team policy, owner only)

- Most admins (1 to 20, default 3) and most editors (1 to 5000, or no limit, the default). The limit counts every account with that role, active or not. Lowering a limit never removes anyone.
- Review policy: "Any admin can review" (default) or "Only the managing admin can review". The owner can always review. Nobody can review their own submission.
- Stored in `site_settings` under `team_settings`. Changes are audited.

## Handing over ownership

Team, Hand over ownership. The owner picks an active admin who has a second step set up, then enters their password (always asked, even if entered recently) and a fresh second step: an authenticator code or a passkey. One transaction demotes the owner to admin, promotes the chosen admin, makes the new owner manage every admin, and ends every session of both. The former owner keeps their editors. If any step fails nothing changes.

## Sections

A section is a content type. The owner and admins always have all sections. An editor has either "all sections" (including ones added later) or a list. New editors start with an empty list. Only sections whose edit permission an editor's role holds can be granted, so admin-only sections such as site settings are never offered.

The check is central (`src/admin/sections.ts`, loaded per request in `exposeNavState`, nothing stored in the session). A request for a section the person does not have gets the same redirect as a section that does not exist, in navigation, lists, item pages, preview, submitting and withdrawing. The media "used in" list hides items from sections the person cannot open.

## Review workflow

- Editors cannot publish, unpublish, archive, delete or reorder. They save drafts as before and use Submit for review on an item. A submission points at one saved version.
- Statuses shown to editors: Draft, In review, Changes requested, Live, Live (newer draft), Archived. Admins and owners see the same In review and Changes requested markers.
- One pending submission per item. Submitting again replaces the earlier one. Saving a newer draft does not change what was submitted. The submitted version is protected from history pruning while it is pending.
- Review queue (owner and admins, filtered by the review policy): oldest or newest first, 20 per page, with a "Live version changed" marker. The review screen shows each changed field with the live value above the submitted value, as plain text (markdown as source). Private fields are named but not shown.
- Approve publishes exactly the submitted version through the same routine the content engine uses for publishing (references, revision counter and the `content.published` audit event behave the same). If the live version changed since submission the reviewer must confirm having compared it. Request changes and Reject need a note (up to 500 characters). Two people deciding at once cannot both succeed: the item is locked first, then the submission.
- My submissions shows an editor's own history, with the reviewer's note, and Withdraw for pending ones.

## Notifications

In-app only, created by server code, plain text, never more than an item title. Types: submission waiting, submission decided, account created, role, sections and manager changes, ownership. Every query is scoped to the signed-in person's id. Unread notifications are capped at 200 per person, and read ones are removed after 60 days by the hourly cleanup.

## Dashboards and audit

Three dashboards (`dashboard-owner`, `dashboard-admin`, `dashboard-editor`) are chosen by permission. The audit log for admins shows only events where the actor or the target account is themselves or an editor they manage, enforced in the query. Events for an editor who was later deleted are no longer matched by an admin's view. The owner sees everything.

## Passkeys

- A passkey is an alternative to an authenticator code at the second step. It is always used after the password. User verification is required, so the device must confirm the person (screen lock, fingerprint, or security key PIN).
- Every person can set up an authenticator app, passkeys (up to 10), or both, in Account. At sign-in the second step page offers what they have: a code, a passkey, or a recovery code. Recovery codes are issued with the first second step of either kind and stay while any second step remains.
- When `ADMIN_REQUIRE_2FA` is on, a person can register a passkey on the setup page instead of an authenticator app. The last second step cannot be removed while it is required.
- Verification uses `@simplewebauthn/server`. Challenges are single use, tied to the session that asked, and expire after 5 minutes. Counters only move forward. Attestation is not requested (`none`).
- Passkeys are bound to the host of `PUBLIC_SITE_URL`. Open the admin on that address. Changing the site's domain means registering passkeys again; authenticator codes and recovery codes keep working.
- Resetting two-step verification (by the owner, an admin for their editors, or emergency recovery) removes the authenticator, all passkeys and recovery codes.
- Handing over ownership accepts a fresh authenticator code or a passkey.

## Database changes (migration 0005)

Adds `admin_users.manager_id` and `section_mode`, and the tables `admin_user_sections`, `content_submissions`, `admin_notifications`, `admin_passkeys` and `admin_webauthn_challenges`. Existing editors are set to "all sections" and everyone without a manager is placed under the single owner, so nobody loses access by upgrading. The migration is additive and safe to run twice.

## Known limits

- The team limits count accounts, not people.
- Notifications are in-app only. There is no email.
- A submission is for one version. Text conflicts between a long-lived draft and a newer live version are shown, not merged.
- Passkeys cannot be used on a different host than `PUBLIC_SITE_URL`.
