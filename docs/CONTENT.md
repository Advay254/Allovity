# Content engine

The content engine lets people with the right role edit parts of the site from the admin area, with drafts, history and publishing. It stores content only. It does not change any public page yet: that is the next step, and it will use the read layer described below.

## The model

- A content type is described by one definition file in `src/content/definitions/`.
- An item belongs to a type and has a title, an address segment (slug), a status and a list of versions.
- A version is a saved copy of every field. Versions are never changed after they are saved; the database refuses updates to them.
- Saving a draft creates a new version. It never changes what the public site can read.
- Publishing points the item at one version. The public read layer returns that version only.
- Statuses: draft (never published or unpublished), published, and archived. The list also shows "Published, unpublished changes" when a newer draft version exists.
- Archiving removes an item from the public site and from the default list. Restoring brings it back as it was (published if it was published). Permanent delete works on archived items only and removes the item and all its versions.
- Singletons (site settings) have one item. They cannot be archived or deleted.

## Who can do what

| Action                                                     | Permission                        | Owner | Admin | Editor                  |
| ---------------------------------------------------------- | --------------------------------- | ----- | ----- | ----------------------- |
| See, create, save, preview, view history                   | the type's edit permission        | yes   | yes   | yes (not site settings) |
| Restore an old version (as a new draft)                    | the type's edit permission        | yes   | yes   | yes                     |
| Publish, unpublish, archive, restore from archive, reorder | `content.publish`                 | yes   | yes   | no                      |
| Delete permanently                                         | `content.delete` and the password | yes   | yes   | no                      |

Editors cannot publish. They use `content.submit` to send a saved version for review, and only in the sections they have. See `docs/TEAM.md`.

Site settings use `settings.manage` for editing, so editors cannot see it. Every route checks the permission on the server. Every change is a POST with the forgery token.

## Adding a content type

1. Create `src/content/definitions/<name>.ts` that exports a `ContentDefinition`. Copy `capabilities.ts` as a starting point.
2. Add it to the `DEFINITIONS` list in `src/content/registry.ts`.
3. Restart. The navigation entry, list, forms, history and validation appear on their own. No new route or view is needed.

A definition sets:

- `id`, `singular`, `plural`, `icon` (from the existing icon set), `singleton`
- `titleField`: a required text field that provides the item title
- `slug`: `{ kind: 'title' }` builds it from the title, `{ kind: 'fixed', value }` is for singletons
- `slugEditableAfterPublish`: off by default; slugs lock after the first publish so public links keep working
- `order`: `'manual'` (up and down in the list) or `'newest'`
- `permissions`: which permission edits, publishes and deletes
- `fields`: name, label, kind, help text, `required`, `maxLength`, `sensitive`, and kind-specific options
- `seed`: optional starting content, created once and published

Field kinds: `text`, `textarea`, `markdown`, `url`, `email`, `slug`, `select`, `icon`, `boolean`, `number`, `date`, `image`. Definitions are checked at startup, so a mistake stops the app from starting instead of reaching production.

Fields marked `sensitive` are never shown in version history and never returned by the read layer.

## Image fields

An `image` field stores the id of an image from the media library (see `docs/MEDIA.md`). On save the image must exist, be ready, and have alt text or be marked decorative. The editor shows a picker. Where content uses an image is tracked, so a used image cannot be deleted. The read layer returns the id; turn it into a tag with the image helper.

## Validation

Everything is checked on the server from the definition. Only declared fields are accepted, and a form carrying any other value is refused. Text has control characters removed and limits applied (text 200, textarea 2000, markdown 20,000 by default, raised per field up to 100,000). URLs must be http or https without a user name or password. Slugs use lowercase letters, digits and single hyphens, up to 80 characters, and reserved words are refused. One version holds at most 256 KB of data.

## Markdown

`renderMarkdown(text)` in `src/content/markdown.ts` is the only way markdown becomes HTML. Raw HTML is turned into plain text, images are not supported, and links may only be http, https, mailto or relative. External links get `rel="noopener noreferrer nofollow"`. Use it when printing a markdown field from the read layer, for example `<%- renderMarkdown(item.data.studioIntro) %>`.

## Reading content on public pages

Public code must use `src/content/read.ts` and nothing else:

- `getPublishedSingleton(db, type)`
- `listPublished(db, type)` in the type's order
- `getPublishedBySlug(db, type, slug)`
- `getContentRevision(db)`: a number that goes up whenever public output would change. Publish, unpublish, archive, restore from archive, a slug change on a published item, and a reorder that changes the published order all raise it. Saving a draft does not. Use it later for cache keys or the sitemap time.

Results hold the slug, title, typed data, and when the published version was saved. Drafts, archived items and sensitive fields are never returned.

## History and pruning

Each item keeps its most recent versions, 50 by default (`CONTENT_MAX_VERSIONS`, 5 to 500). The current and the published versions are always kept, even when older. Restoring a version saves a new one with the note "Restored from version N". Nothing is rewritten.

## Audit

Every change writes an audit event in the same transaction as the change: created, saved, published, unpublished, archived, restored, version restored, reordered, deleted. Events record the type, address segment and version number, never field contents.

## Starting content

On startup, after the schema update, each type with a `seed` is created once and published, using the current copy from `src/config/site.ts` and `src/config/nav.ts`. A marker row stops it from running again, so content someone deletes is not brought back. A seeding failure is logged as a warning and does not stop the server.

## Known limits

- The admin preview shows rendered markdown without the site's public styling.
- Conflicts are detected when saving (someone else saved a newer version). The second person sees their text and a link to reload; there is no merge.
- There is no scheduled publishing and no per-field permission.
