-- 0003_content_engine: content items, immutable versions and the public content revision counter.
-- Additive and safe to repeat. The runner wraps this file in a transaction, so it
-- contains no BEGIN or COMMIT. Earlier migrations are not touched.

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

-- A saved version never changes. Rows can be removed only by deleting the item (cascade)
-- or by pruning, both of which are deletes, never updates.
CREATE OR REPLACE FUNCTION content_versions_reject_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'content_versions rows are immutable';
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'content_versions_immutable' AND tgrelid = 'content_versions'::regclass
  ) THEN
    CREATE TRIGGER content_versions_immutable
      BEFORE UPDATE ON content_versions
      FOR EACH ROW EXECUTE FUNCTION content_versions_reject_update();
  END IF;
END
$$;

-- One cheap number that changes whenever the public site would show something different.
INSERT INTO site_settings (key, value) VALUES ('content_revision', '{"n": 0}'::jsonb)
ON CONFLICT (key) DO NOTHING;
