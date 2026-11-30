-- 0004_media_library: image assets, their stored variants, and where content uses them.
-- Additive and safe to repeat. The runner wraps this file in a transaction, so it
-- contains no BEGIN or COMMIT. Earlier migrations are not touched. No image bytes live
-- in the database: files are kept in the owner's bucket.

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

-- The same image is stored once. An asset that is being deleted no longer counts.
CREATE UNIQUE INDEX IF NOT EXISTS media_assets_hash_active_key
  ON media_assets (content_hash) WHERE state <> 'deleting';
CREATE INDEX IF NOT EXISTS media_assets_state_updated_idx ON media_assets (state, updated_at);
CREATE INDEX IF NOT EXISTS media_assets_ready_created_idx
  ON media_assets (created_at DESC, id DESC) WHERE state = 'ready';

CREATE TABLE IF NOT EXISTS media_variants (
  asset_id     uuid NOT NULL REFERENCES media_assets (id) ON DELETE CASCADE,
  name         text NOT NULL,
  storage_key  text NOT NULL,
  width        integer NOT NULL,
  height       integer NOT NULL,
  byte_size    bigint NOT NULL,
  PRIMARY KEY (asset_id, name),
  CONSTRAINT media_variants_name_valid CHECK (name IN ('w480', 'w960', 'w1600', 'original')),
  CONSTRAINT media_variants_key_format CHECK (
    storage_key ~ '^allovity-media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(w480|w960|w1600|original)\.webp$'
  ),
  CONSTRAINT media_variants_size_valid CHECK (width > 0 AND height > 0 AND byte_size >= 0)
);

-- Which content items use which image, for the current and the published version.
-- Kept in the same transaction as every content write.
CREATE TABLE IF NOT EXISTS media_references (
  asset_id    uuid NOT NULL REFERENCES media_assets (id) ON DELETE RESTRICT,
  item_id     uuid NOT NULL REFERENCES content_items (id) ON DELETE CASCADE,
  field_name  text NOT NULL,
  scope       text NOT NULL,
  PRIMARY KEY (asset_id, item_id, field_name, scope),
  CONSTRAINT media_references_scope_valid CHECK (scope IN ('current', 'published'))
);

CREATE INDEX IF NOT EXISTS media_references_item_idx ON media_references (item_id);
