-- 0005_team_review: team hierarchy, editor section access, review submissions,
-- in-app notifications and passkeys (an alternative second step to authenticator codes).
-- Additive and safe to repeat. The runner wraps this file in a transaction, so it
-- contains no BEGIN or COMMIT. Earlier migrations are not touched.

-- 1. Who manages whom, and how an editor's sections are chosen.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS manager_id uuid REFERENCES admin_users (id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'admin_users' AND column_name = 'section_mode'
  ) THEN
    ALTER TABLE admin_users ADD COLUMN section_mode text NOT NULL DEFAULT 'selected';
    -- First run only: nobody who could edit before this upgrade is locked out by it.
    UPDATE admin_users SET section_mode = 'all' WHERE role = 'editor';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_users_section_mode_valid') THEN
    ALTER TABLE admin_users
      ADD CONSTRAINT admin_users_section_mode_valid CHECK (section_mode IN ('all', 'selected'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'admin_users_manager_not_self') THEN
    ALTER TABLE admin_users
      ADD CONSTRAINT admin_users_manager_not_self CHECK (manager_id IS NULL OR manager_id <> id);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS admin_users_manager_idx ON admin_users (manager_id);

-- Backfill: with exactly one owner, that owner manages everyone else who has no manager yet.
UPDATE admin_users
SET manager_id = (SELECT id FROM admin_users WHERE role = 'owner' LIMIT 1)
WHERE manager_id IS NULL
  AND role <> 'owner'
  AND (SELECT count(*) FROM admin_users WHERE role = 'owner') = 1;

-- 2. Selected sections: a section is a content type id.
CREATE TABLE IF NOT EXISTS admin_user_sections (
  user_id       uuid NOT NULL REFERENCES admin_users (id) ON DELETE CASCADE,
  content_type  text NOT NULL,
  PRIMARY KEY (user_id, content_type),
  CONSTRAINT admin_user_sections_type_format CHECK (content_type ~ '^[a-z][a-z0-9-]{0,39}$')
);

-- 3. Submissions for review. Actors are stored as "user:<id>" text, like content versions,
-- so history stays readable after an account is deleted.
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

-- At most one pending submission per item.
CREATE UNIQUE INDEX IF NOT EXISTS content_submissions_one_pending_key
  ON content_submissions (item_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS content_submissions_pending_idx
  ON content_submissions (created_at, id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS content_submissions_submitter_idx
  ON content_submissions (submitted_by, created_at DESC);
CREATE INDEX IF NOT EXISTS content_submissions_item_idx ON content_submissions (item_id, created_at DESC);

-- 4. Notifications.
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
CREATE INDEX IF NOT EXISTS admin_notifications_read_idx ON admin_notifications (created_at) WHERE read_at IS NOT NULL;

-- 5. Passkeys. A passkey is an alternative to an authenticator code at the second step.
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

-- One-time challenges for passkey ceremonies, tied to the session that asked for them.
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
CREATE INDEX IF NOT EXISTS admin_webauthn_challenges_expiry_idx ON admin_webauthn_challenges (expires_at);

-- 6. A single owner. The unique index is created only when at most one owner exists, so a
-- database with several owners still starts. In that case a warning is raised (the runner
-- logs it) and the application rule keeps new owners from being created.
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
