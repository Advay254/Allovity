-- 0006_admin_profile: profile pictures for admin users.
-- Additive and safe to repeat. The runner wraps this file in a transaction, so it contains no
-- BEGIN or COMMIT. Earlier migrations are not touched.
--
-- A profile picture is a media asset with the purpose "avatar". Such assets are never shown in
-- the media library or the image picker and can never be used as content images. The two
-- avatar sizes are the variants a64 and a192, so the variant checks are widened to allow them.

ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'library';

ALTER TABLE media_assets DROP CONSTRAINT IF EXISTS media_assets_purpose_valid;
ALTER TABLE media_assets
  ADD CONSTRAINT media_assets_purpose_valid CHECK (purpose IN ('library', 'avatar'));

ALTER TABLE media_variants DROP CONSTRAINT IF EXISTS media_variants_name_valid;
ALTER TABLE media_variants
  ADD CONSTRAINT media_variants_name_valid
  CHECK (name IN ('w480', 'w960', 'w1600', 'original', 'a64', 'a192'));

ALTER TABLE media_variants DROP CONSTRAINT IF EXISTS media_variants_key_format;
ALTER TABLE media_variants
  ADD CONSTRAINT media_variants_key_format CHECK (
    storage_key ~ '^allovity-media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(w480|w960|w1600|original|a64|a192)\.webp$'
  );

-- The picture of an admin user. Set to null when the image is removed.
ALTER TABLE admin_users
  ADD COLUMN IF NOT EXISTS avatar_asset_id uuid REFERENCES media_assets (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS admin_users_avatar_idx
  ON admin_users (avatar_asset_id) WHERE avatar_asset_id IS NOT NULL;

-- Library queries only look at library images, newest first.
CREATE INDEX IF NOT EXISTS media_assets_library_ready_idx
  ON media_assets (created_at DESC, id DESC) WHERE state = 'ready' AND purpose = 'library';
