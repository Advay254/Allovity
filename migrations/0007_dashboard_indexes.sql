-- 0007_dashboard_indexes: indexes for the v1.6.0 control centre dashboards and quick find.
-- Additive and safe to repeat. The runner wraps this file in a transaction, so it contains no
-- BEGIN or COMMIT. Earlier migrations are not touched. Nothing here changes any data.

-- The 14 day activity chart counts saves and publishes by day. A partial index keeps that count
-- small however large the audit log grows.
CREATE INDEX IF NOT EXISTS audit_log_activity_idx
  ON audit_log (created_at, actor)
  WHERE action IN ('content.saved', 'content.published');

-- "Latest changes" reads the newest content and review events. The list below must match
-- FEED_ACTIONS in src/admin/dashboard.ts, because Postgres only uses a partial index when the
-- query repeats a subset of its condition.
CREATE INDEX IF NOT EXISTS audit_log_feed_idx
  ON audit_log (id DESC)
  WHERE action IN (
    'content.created', 'content.saved', 'content.published', 'content.unpublished',
    'content.archived', 'content.restored', 'content.version_restored', 'content.reordered',
    'content.deleted', 'review.submitted', 'review.withdrawn', 'review.approved',
    'review.changes_requested', 'review.rejected'
  );

-- The checklist asks for the newest storage connection test.
CREATE INDEX IF NOT EXISTS audit_log_action_id_idx ON audit_log (action, id DESC);

-- An editor's drafts and sections are found by who created or last changed an item.
CREATE INDEX IF NOT EXISTS content_items_created_by_idx ON content_items (created_by);
CREATE INDEX IF NOT EXISTS content_items_updated_by_idx ON content_items (updated_by, updated_at DESC);

-- Submissions by status, for the oldest-waiting and waiting-too-long figures.
CREATE INDEX IF NOT EXISTS content_submissions_status_idx ON content_submissions (status, created_at);
