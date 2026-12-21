import type pg from 'pg';
import type { Logger } from '../lib/logger.js';

/**
 * The complete database schema, in one file.
 *
 * Every statement here is safe to run again and again. On each start the server runs the
 * whole file inside one transaction, so a database of any age (empty, or created by an
 * earlier version) is brought up to date without losing a row.
 *
 * To add a table, column, index or constraint later, add one entry to SCHEMA below. Never
 * add a new file. Rules for every entry:
 *   - create things with IF NOT EXISTS;
 *   - add columns with ADD COLUMN IF NOT EXISTS;
 *   - add a constraint only after checking it is not there already (see addConstraint);
 *   - never drop or rewrite data.
 */

/** Arbitrary constant shared by every instance, so only one updates the schema at a time. */
const ADVISORY_LOCK_KEY = 727_410_001;

/** SQL that adds a constraint only when no constraint of that name exists on the table. */
function addConstraint(table: string, name: string, definition: string): string {
  return `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = '${name}' AND conrelid = '${table}'::regclass
  ) THEN
    ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${definition});
  END IF;
END
$$;`;
}

/** SQL that adds a trigger only when none of that name exists on the table. */
function addTrigger(table: string, name: string, definition: string): string {
  return `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = '${name}' AND tgrelid = '${table}'::regclass
  ) THEN
    CREATE TRIGGER ${name} ${definition};
  END IF;
END
$$;`;
}

export interface SchemaEntry {
  /** Short name used in logs when an entry fails. */
  name: string;
  sql: string;
}

export const SCHEMA: readonly SchemaEntry[] = [
  // ---------------------------------------------------------------- settings and audit
  {
    name: 'site settings',
    sql: `
CREATE TABLE IF NOT EXISTS site_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);`,
  },
  {
    name: 'audit log',
    sql: `
CREATE TABLE IF NOT EXISTS audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb
              CONSTRAINT audit_log_metadata_small
              CHECK (jsonb_typeof(metadata) = 'object' AND pg_column_size(metadata) <= 8192),
  ip_address  inet,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_created_at_idx ON audit_log (created_at);
CREATE INDEX IF NOT EXISTS audit_log_activity_idx
  ON audit_log (created_at, actor)
  WHERE action IN ('content.saved', 'content.published');
-- The list below must match FEED_ACTIONS in src/admin/dashboard.ts, because Postgres only
-- uses a partial index when the query repeats a subset of its condition.
CREATE INDEX IF NOT EXISTS audit_log_feed_idx
  ON audit_log (id DESC)
  WHERE action IN (
    'content.created', 'content.saved', 'content.published', 'content.unpublished',
    'content.archived', 'content.restored', 'content.version_restored', 'content.reordered',
    'content.deleted', 'review.submitted', 'review.withdrawn', 'review.approved',
    'review.changes_requested', 'review.rejected'
  );
CREATE INDEX IF NOT EXISTS audit_log_action_id_idx ON audit_log (action, id DESC);

-- The audit log only ever grows: rows cannot be changed, removed or truncated.
CREATE OR REPLACE FUNCTION audit_log_reject_change() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION audit_log_reject_truncate() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$fn$ LANGUAGE plpgsql;
${addTrigger('audit_log', 'audit_log_append_only', 'BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_reject_change()')}
${addTrigger('audit_log', 'audit_log_no_truncate', 'BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_reject_truncate()')}`,
  },

  // ---------------------------------------------------------------------- admin accounts
  {
    name: 'admin users',
    sql: `
CREATE TABLE IF NOT EXISTS admin_users (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                  text NOT NULL,
  display_name           text NOT NULL,
  password_hash          text NOT NULL,
  role                   text NOT NULL,
  active                 boolean NOT NULL DEFAULT true,
  must_change_password   boolean NOT NULL DEFAULT false,
  totp_secret_encrypted  text,
  totp_enabled_at        timestamptz,
  totp_last_step         bigint,
  last_login_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_users_email_lowercase CHECK (email = lower(email)),
  CONSTRAINT admin_users_email_length CHECK (char_length(email) BETWEEN 3 AND 254),
  CONSTRAINT admin_users_name_length CHECK (char_length(display_name) BETWEEN 1 AND 80),
  CONSTRAINT admin_users_role_valid CHECK (role IN ('owner', 'admin', 'editor'))
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_users_email_key ON admin_users (email);
CREATE INDEX IF NOT EXISTS admin_users_role_active_idx ON admin_users (role, active);

-- Who manages whom, and how an editor's sections are chosen.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS manager_id uuid REFERENCES admin_users (id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'admin_users' AND column_name = 'section_mode'
  ) THEN
    ALTER TABLE admin_users ADD COLUMN section_mode text NOT NULL DEFAULT 'selected';
    -- First run only: nobody who could edit before this column existed is locked out by it.
    UPDATE admin_users SET section_mode = 'all' WHERE role = 'editor';
  END IF;
END
$$;
${addConstraint('admin_users', 'admin_users_section_mode_valid', "section_mode IN ('all', 'selected')")}
${addConstraint('admin_users', 'admin_users_manager_not_self', 'manager_id IS NULL OR manager_id <> id')}
CREATE INDEX IF NOT EXISTS admin_users_manager_idx ON admin_users (manager_id);

-- With exactly one owner, that owner manages everyone else who has no manager yet.
UPDATE admin_users
SET manager_id = (SELECT id FROM admin_users WHERE role = 'owner' LIMIT 1)
WHERE manager_id IS NULL
  AND role <> 'owner'
  AND (SELECT count(*) FROM admin_users WHERE role = 'owner') = 1;

-- A single owner. The unique index is created only when at most one owner exists, so a
-- database with several owners still starts. A warning is raised in that case.
DO $$
DECLARE
  owners integer;
BEGIN
  SELECT count(*) INTO owners FROM admin_users WHERE role = 'owner';
  IF owners <= 1 THEN
    CREATE UNIQUE INDEX IF NOT EXISTS admin_users_single_owner_key ON admin_users ((role)) WHERE role = 'owner';
  ELSE
    RAISE WARNING 'Allovity: % owner accounts exist, so the single-owner index was not created. Reduce this to one owner, then restart.', owners;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS admin_user_sections (
  user_id       uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  content_type  text NOT NULL,
  PRIMARY KEY (user_id, content_type),
  CONSTRAINT admin_user_sections_type_format CHECK (content_type ~ '^[a-z][a-z0-9-]{0,39}$')
);`,
  },
  {
    name: 'admin sessions and recovery codes',
    sql: `
CREATE TABLE IF NOT EXISTS admin_sessions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  token_hash           text NOT NULL,
  stage                text NOT NULL DEFAULT 'active',
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  ip_address           inet,
  user_agent           text,
  revoked_at           timestamptz,
  reauthenticated_at   timestamptz,
  CONSTRAINT admin_sessions_stage_valid CHECK (stage IN ('pending', 'active')),
  CONSTRAINT admin_sessions_user_agent_short CHECK (user_agent IS NULL OR char_length(user_agent) <= 200)
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_sessions_token_hash_key ON admin_sessions (token_hash);
CREATE INDEX IF NOT EXISTS admin_sessions_user_idx ON admin_sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx ON admin_sessions (absolute_expires_at);

CREATE TABLE IF NOT EXISTS admin_recovery_codes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  code_hash   text NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_recovery_codes_user_idx ON admin_recovery_codes (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS admin_recovery_codes_hash_key ON admin_recovery_codes (user_id, code_hash);`,
  },
  {
    name: 'shared rate limits',
    sql: `
CREATE TABLE IF NOT EXISTS rate_limit_hits (
  key           text PRIMARY KEY,
  window_start  bigint NOT NULL,
  window_ms     integer NOT NULL,
  current_hits  integer NOT NULL DEFAULT 0,
  previous_hits integer NOT NULL DEFAULT 0,
  expires_at    timestamptz NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rate_limit_hits_key_length CHECK (char_length(key) <= 200),
  CONSTRAINT rate_limit_hits_window_valid CHECK (window_ms > 0)
);
CREATE INDEX IF NOT EXISTS rate_limit_hits_expires_idx ON rate_limit_hits (expires_at);
CREATE INDEX IF NOT EXISTS rate_limit_hits_updated_idx ON rate_limit_hits (updated_at);`,
  },
  {
    name: 'passkeys',
    sql: `
CREATE TABLE IF NOT EXISTS admin_passkeys (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  credential_id  text NOT NULL,
  public_key     bytea NOT NULL,
  counter        bigint NOT NULL DEFAULT 0,
  transports     text NOT NULL DEFAULT '',
  device_type    text NOT NULL DEFAULT 'singleDevice',
  backed_up      boolean NOT NULL DEFAULT false,
  name           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  CONSTRAINT admin_passkeys_name_length CHECK (char_length(name) BETWEEN 1 AND 60),
  CONSTRAINT admin_passkeys_credential_length CHECK (char_length(credential_id) BETWEEN 16 AND 1400)
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_passkeys_credential_key ON admin_passkeys (credential_id);
CREATE INDEX IF NOT EXISTS admin_passkeys_user_idx ON admin_passkeys (user_id);

CREATE TABLE IF NOT EXISTS admin_webauthn_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  session_id  uuid NOT NULL REFERENCES admin_sessions (id) ON DELETE CASCADE,
  purpose     text NOT NULL,
  challenge   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  CONSTRAINT admin_webauthn_challenges_purpose_valid CHECK (purpose IN ('register', 'sign-in', 'confirm'))
);
CREATE INDEX IF NOT EXISTS admin_webauthn_challenges_lookup_idx ON admin_webauthn_challenges (session_id, purpose);
CREATE INDEX IF NOT EXISTS admin_webauthn_challenges_expiry_idx ON admin_webauthn_challenges (expires_at);`,
  },
  {
    name: 'notifications',
    sql: `
CREATE TABLE IF NOT EXISTS admin_notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  kind        text NOT NULL,
  title       text NOT NULL,
  body        text NOT NULL DEFAULT '',
  link        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz,
  CONSTRAINT admin_notifications_kind_length CHECK (char_length(kind) BETWEEN 1 AND 40),
  CONSTRAINT admin_notifications_title_length CHECK (char_length(title) BETWEEN 1 AND 120),
  CONSTRAINT admin_notifications_body_length CHECK (char_length(body) <= 300),
  CONSTRAINT admin_notifications_link_format CHECK (link = '' OR (link ~ '^/[A-Za-z0-9/_?=&-]*$' AND char_length(link) <= 200))
);
CREATE INDEX IF NOT EXISTS admin_notifications_list_idx ON admin_notifications (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS admin_notifications_unread_idx ON admin_notifications (user_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS admin_notifications_read_idx ON admin_notifications (created_at) WHERE read_at IS NOT NULL;`,
  },

  // ------------------------------------------------------------------------- content
  {
    name: 'content items and versions',
    sql: `
CREATE TABLE IF NOT EXISTS content_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type               text NOT NULL,
  slug               text NOT NULL,
  status             text NOT NULL DEFAULT 'draft',
  title              text NOT NULL DEFAULT '',
  sort_order         integer NOT NULL DEFAULT 0,
  current_version    integer NOT NULL DEFAULT 1,
  published_version  integer,
  created_by         text NOT NULL,
  updated_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  published_at       timestamptz,
  archived_at        timestamptz,
  CONSTRAINT content_items_type_format CHECK (type ~ '^[a-z][a-z0-9-]{0,39}$'),
  CONSTRAINT content_items_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80),
  CONSTRAINT content_items_status_valid CHECK (status IN ('draft', 'published', 'archived')),
  CONSTRAINT content_items_title_length CHECK (char_length(title) <= 300),
  CONSTRAINT content_items_versions_valid CHECK (
    current_version >= 1 AND (published_version IS NULL OR published_version BETWEEN 1 AND current_version)
  ),
  CONSTRAINT content_items_published_has_version CHECK (status <> 'published' OR published_version IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS content_items_type_slug_key ON content_items (type, slug);
CREATE INDEX IF NOT EXISTS content_items_list_idx ON content_items (type, status, sort_order, created_at DESC);
CREATE INDEX IF NOT EXISTS content_items_newest_idx ON content_items (type, created_at DESC);
CREATE INDEX IF NOT EXISTS content_items_created_by_idx ON content_items (created_by);
CREATE INDEX IF NOT EXISTS content_items_updated_by_idx ON content_items (updated_by, updated_at DESC);

CREATE TABLE IF NOT EXISTS content_versions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id     uuid NOT NULL REFERENCES content_items (id) ON DELETE CASCADE,
  version     integer NOT NULL,
  data        jsonb NOT NULL,
  title       text NOT NULL DEFAULT '',
  note        text NOT NULL DEFAULT '',
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_versions_version_positive CHECK (version >= 1),
  CONSTRAINT content_versions_data_object CHECK (jsonb_typeof(data) = 'object'),
  CONSTRAINT content_versions_data_size CHECK (octet_length(data::text) <= 262144),
  CONSTRAINT content_versions_note_length CHECK (char_length(note) <= 200),
  CONSTRAINT content_versions_title_length CHECK (char_length(title) <= 300)
);
CREATE UNIQUE INDEX IF NOT EXISTS content_versions_item_version_key ON content_versions (item_id, version);

-- A saved version never changes. Rows go away only when the item is deleted or pruned.
CREATE OR REPLACE FUNCTION content_versions_reject_update() RETURNS trigger AS $fn$
BEGIN
  RAISE EXCEPTION 'content_versions rows are immutable';
END;
$fn$ LANGUAGE plpgsql;
${addTrigger('content_versions', 'content_versions_immutable', 'BEFORE UPDATE ON content_versions FOR EACH ROW EXECUTE FUNCTION content_versions_reject_update()')}

-- One cheap number that changes whenever the public site would show something different.
INSERT INTO site_settings (key, value) VALUES ('content_revision', '{"n": 0}'::jsonb)
ON CONFLICT (key) DO NOTHING;`,
  },
  {
    name: 'review submissions',
    sql: `
CREATE TABLE IF NOT EXISTS content_submissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id       uuid NOT NULL REFERENCES content_items (id) ON DELETE CASCADE,
  version       integer NOT NULL,
  submitted_by  text NOT NULL,
  note          text NOT NULL DEFAULT '',
  live_version  integer,
  status        text NOT NULL DEFAULT 'pending',
  decided_by    text,
  decided_at    timestamptz,
  review_note   text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_submissions_version_positive CHECK (version >= 1),
  CONSTRAINT content_submissions_status_valid CHECK (
    status IN ('pending', 'approved', 'changes_requested', 'rejected', 'withdrawn', 'superseded')
  ),
  CONSTRAINT content_submissions_note_length CHECK (char_length(note) <= 500),
  CONSTRAINT content_submissions_review_note_length CHECK (char_length(review_note) <= 500)
);
CREATE UNIQUE INDEX IF NOT EXISTS content_submissions_one_pending_key
  ON content_submissions (item_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS content_submissions_pending_idx
  ON content_submissions (created_at, id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS content_submissions_submitter_idx
  ON content_submissions (submitted_by, created_at DESC);
CREATE INDEX IF NOT EXISTS content_submissions_item_idx ON content_submissions (item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS content_submissions_status_idx ON content_submissions (status, created_at);`,
  },

  // --------------------------------------------------------------------------- media
  {
    name: 'media library',
    sql: `
CREATE TABLE IF NOT EXISTS media_assets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state           text NOT NULL DEFAULT 'uploading',
  content_hash    text NOT NULL,
  display_name    text NOT NULL DEFAULT '',
  title           text NOT NULL DEFAULT '',
  alt_text        text NOT NULL DEFAULT '',
  decorative      boolean NOT NULL DEFAULT false,
  width           integer NOT NULL,
  height          integer NOT NULL,
  dominant_color  text NOT NULL DEFAULT '#e5e7eb',
  total_bytes     bigint NOT NULL DEFAULT 0,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT media_assets_state_valid CHECK (state IN ('uploading', 'ready', 'deleting')),
  CONSTRAINT media_assets_hash_format CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT media_assets_display_name_length CHECK (char_length(display_name) <= 200),
  CONSTRAINT media_assets_title_length CHECK (char_length(title) <= 200),
  CONSTRAINT media_assets_alt_length CHECK (char_length(alt_text) <= 200),
  CONSTRAINT media_assets_size_valid CHECK (width > 0 AND height > 0 AND total_bytes >= 0),
  CONSTRAINT media_assets_color_format CHECK (dominant_color ~ '^#[0-9a-f]{6}$')
);

-- A profile picture is an asset with the purpose "avatar". Such assets never appear in
-- the library or the image picker.
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'library';
${addConstraint('media_assets', 'media_assets_purpose_valid', "purpose IN ('library', 'avatar')")}

CREATE UNIQUE INDEX IF NOT EXISTS media_assets_hash_active_key
  ON media_assets (content_hash) WHERE state <> 'deleting';
CREATE INDEX IF NOT EXISTS media_assets_state_updated_idx ON media_assets (state, updated_at);
CREATE INDEX IF NOT EXISTS media_assets_ready_created_idx
  ON media_assets (created_at DESC, id DESC) WHERE state = 'ready';
CREATE INDEX IF NOT EXISTS media_assets_library_ready_idx
  ON media_assets (created_at DESC, id DESC) WHERE state = 'ready' AND purpose = 'library';

CREATE TABLE IF NOT EXISTS media_variants (
  asset_id     uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
  name         text NOT NULL,
  storage_key  text NOT NULL,
  width        integer NOT NULL,
  height       integer NOT NULL,
  byte_size    bigint NOT NULL,
  PRIMARY KEY (asset_id, name),
  CONSTRAINT media_variants_size_valid CHECK (width > 0 AND height > 0 AND byte_size >= 0)
);

-- The variant name and key checks were widened once (avatar sizes). Bring an older table
-- up to the final form only when it is not there yet.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'media_variants_name_valid' AND conrelid = 'media_variants'::regclass
      AND pg_get_constraintdef(oid) LIKE '%a192%'
  ) THEN
    ALTER TABLE media_variants DROP CONSTRAINT IF EXISTS media_variants_name_valid;
    ALTER TABLE media_variants ADD CONSTRAINT media_variants_name_valid
      CHECK (name IN ('w480', 'w960', 'w1600', 'original', 'a64', 'a192'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'media_variants_key_format' AND conrelid = 'media_variants'::regclass
      AND pg_get_constraintdef(oid) LIKE '%a192%'
  ) THEN
    ALTER TABLE media_variants DROP CONSTRAINT IF EXISTS media_variants_key_format;
    ALTER TABLE media_variants ADD CONSTRAINT media_variants_key_format CHECK (
      storage_key ~ '^allovity-media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(w480|w960|w1600|original|a64|a192)\\.webp$'
    );
  END IF;
END
$$;

-- Which content items use which image, for the current and the published version.
CREATE TABLE IF NOT EXISTS media_references (
  asset_id    uuid NOT NULL REFERENCES media_assets (id) ON DELETE RESTRICT,
  item_id     uuid NOT NULL REFERENCES content_items (id) ON DELETE CASCADE,
  field_name  text NOT NULL,
  scope       text NOT NULL,
  PRIMARY KEY (asset_id, item_id, field_name, scope),
  CONSTRAINT media_references_scope_valid CHECK (scope IN ('current', 'published'))
);
CREATE INDEX IF NOT EXISTS media_references_item_idx ON media_references (item_id);

-- The picture of an admin user. Set to null when the image is removed.
ALTER TABLE admin_users
  ADD COLUMN IF NOT EXISTS avatar_asset_id uuid REFERENCES media_assets (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS admin_users_avatar_idx
  ON admin_users (avatar_asset_id) WHERE avatar_asset_id IS NOT NULL;`,
  },

  // ------------------------------------------------------------------------- inbox
  {
    name: 'contact enquiries',
    sql: `
CREATE TABLE IF NOT EXISTS contact_enquiries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  email       text NOT NULL,
  need        text NOT NULL DEFAULT '',
  budget      text NOT NULL DEFAULT '',
  message     text NOT NULL,
  status      text NOT NULL DEFAULT 'new',
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_enquiries_status_valid CHECK (status IN ('new', 'replied', 'archived')),
  CONSTRAINT contact_enquiries_name_length CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT contact_enquiries_email_length CHECK (char_length(email) BETWEEN 3 AND 254),
  CONSTRAINT contact_enquiries_need_length CHECK (char_length(need) <= 120),
  CONSTRAINT contact_enquiries_budget_length CHECK (char_length(budget) <= 80),
  CONSTRAINT contact_enquiries_message_length CHECK (char_length(message) BETWEEN 1 AND 5000)
);
CREATE INDEX IF NOT EXISTS contact_enquiries_list_idx ON contact_enquiries (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS contact_enquiries_status_idx ON contact_enquiries (status, created_at DESC);`,
  },
  // -------------------------------------------------------------------- crawler counter
  {
    name: 'crawler hits',
    sql: `
CREATE TABLE IF NOT EXISTS crawler_hits (
  day         date    NOT NULL,
  crawler     text    NOT NULL,
  page_group  text    NOT NULL,
  hits        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, crawler, page_group),
  CONSTRAINT crawler_hits_crawler_length CHECK (char_length(crawler) BETWEEN 1 AND 40),
  CONSTRAINT crawler_hits_group_length CHECK (char_length(page_group) BETWEEN 1 AND 40),
  CONSTRAINT crawler_hits_not_negative CHECK (hits >= 0)
);
CREATE INDEX IF NOT EXISTS crawler_hits_day_idx ON crawler_hits (day DESC);`,
  },
  // -------------------------------------------------------------------- assistant counters
  {
    name: 'assistant counters',
    sql: `
CREATE TABLE IF NOT EXISTS assistant_counters (
  day     date    NOT NULL,
  metric  text    NOT NULL,
  count   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric),
  CONSTRAINT assistant_counters_metric_length CHECK (char_length(metric) BETWEEN 1 AND 40),
  CONSTRAINT assistant_counters_not_negative CHECK (count >= 0)
);`,
  },
  // ------------------------------------------- assistant providers and search index (2.3.0)
  {
    name: 'assistant providers',
    sql: `
CREATE TABLE IF NOT EXISTS assistant_providers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  base_url      text NOT NULL DEFAULT '',
  api_key_enc   text NOT NULL DEFAULT '',
  model         text NOT NULL DEFAULT '',
  enabled       boolean NOT NULL DEFAULT true,
  fallback      boolean NOT NULL DEFAULT false,
  position      integer NOT NULL DEFAULT 0,
  last_ok_at    timestamptz,
  last_error_at timestamptz,
  last_error    text NOT NULL DEFAULT '',
  fail_streak   integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assistant_providers_name_length CHECK (char_length(name) BETWEEN 1 AND 40),
  CONSTRAINT assistant_providers_model_length CHECK (char_length(model) <= 200),
  CONSTRAINT assistant_providers_url_length CHECK (char_length(base_url) <= 300)
);
CREATE UNIQUE INDEX IF NOT EXISTS assistant_providers_name_key ON assistant_providers (lower(name));
CREATE INDEX IF NOT EXISTS assistant_providers_order_idx ON assistant_providers (position, created_at);

-- The single provider saved by 2.2.0 becomes the first entry. The encrypted key is copied as it
-- is (same secret, same encryption), so nothing needs to be typed again. A marker keeps this
-- from running twice, so a provider the owner deletes later does not come back.
INSERT INTO assistant_providers (name, base_url, api_key_enc, model, enabled, position)
SELECT 'Main', value->>'baseUrl', COALESCE(value->>'apiKeyEnc', ''), COALESCE(value->>'model', ''), true, 0
FROM site_settings
WHERE key = 'assistant'
  AND NOT (value ? 'providersMigrated')
  AND COALESCE(value->>'baseUrl', '') <> ''
  AND NOT EXISTS (SELECT 1 FROM assistant_providers);
UPDATE site_settings
SET value = value || '{"providersMigrated": true}'::jsonb
WHERE key = 'assistant' AND NOT (value ? 'providersMigrated');`,
  },
  {
    name: 'assistant search index',
    sql: `
-- Typo tolerance needs pg_trgm. Where the extension cannot be created the search still works
-- through full text and a plain match, so this never stops the server from starting.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'pg_trgm is not available; assistant search will not tolerate typos';
END
$$;

-- One row per published item, the version that was indexed, and a one-line summary.
CREATE TABLE IF NOT EXISTS assistant_pages (
  item_id     uuid PRIMARY KEY REFERENCES content_items (id) ON DELETE CASCADE,
  version     integer NOT NULL,
  page_key    text NOT NULL,
  type        text NOT NULL,
  title       text NOT NULL DEFAULT '',
  url         text NOT NULL,
  summary     text NOT NULL DEFAULT '',
  sort_order  integer NOT NULL DEFAULT 0,
  indexed_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assistant_pages_key_length CHECK (char_length(page_key) <= 120)
);
CREATE UNIQUE INDEX IF NOT EXISTS assistant_pages_key_idx ON assistant_pages (page_key);

-- Small sections of published pages. Only published content is ever written here.
CREATE TABLE IF NOT EXISTS assistant_chunks (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id   uuid NOT NULL REFERENCES content_items (id) ON DELETE CASCADE,
  version   integer NOT NULL,
  ord       integer NOT NULL,
  heading   text NOT NULL DEFAULT '',
  body      text NOT NULL,
  tsv       tsvector GENERATED ALWAYS AS (
              setweight(to_tsvector('english', heading), 'A') ||
              setweight(to_tsvector('english', body), 'B')
            ) STORED,
  CONSTRAINT assistant_chunks_body_length CHECK (char_length(body) <= 4000)
);
CREATE INDEX IF NOT EXISTS assistant_chunks_item_idx ON assistant_chunks (item_id, ord);
CREATE INDEX IF NOT EXISTS assistant_chunks_tsv_idx ON assistant_chunks USING GIN (tsv);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS assistant_chunks_trgm_idx
      ON assistant_chunks USING GIN ((heading || ' ' || body) gin_trgm_ops);
  END IF;
END
$$;
INSERT INTO site_settings (key, value) VALUES ('assistant_index_revision', '{"n": -1}'::jsonb)
ON CONFLICT (key) DO NOTHING;`,
  },
  // ------------------------------------------------- owner submissions released (2.3.0)
  {
    name: 'release owner submissions',
    sql: `
-- Before 2.3.0 the owner could send their own work for review, and the phone's action bar
-- offered that instead of Publish. Anything the owner or an admin left waiting for review is
-- released back to a plain draft. Nothing is published by this step. Safe to run again.
DO $$
DECLARE
  released record;
BEGIN
  FOR released IN
    WITH moved AS (
      UPDATE content_submissions s
      SET status = 'withdrawn', updated_at = now()
      WHERE s.status = 'pending'
        AND s.submitted_by IN (
          SELECT 'user:' || u.id::text FROM admin_users u WHERE u.role IN ('owner', 'admin')
        )
      RETURNING s.item_id
    )
    SELECT i.type AS item_type, i.title AS item_title
    FROM moved JOIN content_items i ON i.id = moved.item_id
  LOOP
    -- Warnings are written to the server log, so the released items can be listed.
    RAISE WARNING 'Released from review back to draft: % "%"', released.item_type, released.item_title;
  END LOOP;
END
$$;`,
  },
  // ------------------------------------------------- leaner assistant defaults (2.4.0)
  {
    name: 'assistant lean defaults',
    sql: `
-- 2.4.0 lowers the assistant's defaults (reply length 450, creativity 0.2, visitor message 300,
-- 15 messages per visitor per hour, 300 a day). Only a value still equal to the old default is
-- moved, so anything the owner chose themselves is kept. The marker makes this run once.
UPDATE site_settings
SET value = (
  value
  || CASE WHEN (value->>'maxReplyChars') = '900' THEN '{"maxReplyChars": 450}'::jsonb ELSE '{}'::jsonb END
  || CASE WHEN (value->>'temperature') IN ('0.3') THEN '{"temperature": 0.2}'::jsonb ELSE '{}'::jsonb END
  || CASE WHEN (value->>'maxMessageChars') = '600' THEN '{"maxMessageChars": 300}'::jsonb ELSE '{}'::jsonb END
  || CASE WHEN (value->>'perHour') = '60' THEN '{"perHour": 15}'::jsonb ELSE '{}'::jsonb END
  || CASE WHEN (value->>'dailyCap') = '500' THEN '{"dailyCap": 300}'::jsonb ELSE '{}'::jsonb END
  || '{"defaultsV24": true}'::jsonb
)
WHERE key = 'assistant' AND NOT (value ? 'defaultsV24');`,
  },
];

export interface SchemaResult {
  entries: number;
}

/**
 * Brings the database up to the schema above. Runs everything in one transaction under an
 * advisory lock, so two instances starting together cannot clash: the second waits, then
 * finds nothing left to do. If anything fails the whole transaction rolls back.
 */
export async function ensureSchema(
  pool: pg.Pool,
  options: { logger: Logger; schema?: readonly SchemaEntry[] },
): Promise<SchemaResult> {
  const { logger } = options;
  const schema = options.schema ?? SCHEMA;
  const client = await pool.connect();
  let broken = false;
  try {
    client.on('notice', (notice) => {
      if (notice.severity === 'WARNING') logger.warn(notice.message ?? 'Schema warning');
    });
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '300s'");
    await client.query('SELECT pg_advisory_xact_lock($1)', [ADVISORY_LOCK_KEY]);
    let current = '';
    try {
      for (const entry of schema) {
        current = entry.name;
        await client.query(entry.sql);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {
        broken = true;
      });
      throw new SchemaError(`Database schema update failed at "${current}" and was rolled back`, {
        cause: error,
      });
    }
    logger.info('Database schema is up to date');
    return { entries: schema.length };
  } finally {
    client.release(broken);
  }
}

export class SchemaError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SchemaError';
  }
}
