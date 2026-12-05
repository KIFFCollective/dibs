-- Archiving hides a retired resource from lists and keeps its history (docs/DESIGN.md section 6.7).
-- NULL means listed.

ALTER TABLE resources ADD COLUMN archived_at INTEGER;
