-- Rollback of 088: drops its triggers, functions and tables, and nothing else. Roll the app back first: the 088 app
-- writes the import's needles line through craft_set_gear_from_ravelry. Baseline forgets what it put on Ravelry and what
-- was waiting; nothing changes on Ravelry, and no needles line, row gauge or note changes in Baseline. Applied again
-- later, it starts afresh: only new edits go, and notes sent before are no longer found or removed on Ravelry.
-- Re-running is safe.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS trg_craft_projects_ravelry ON craft_projects;
DROP TRIGGER IF EXISTS trg_craft_notes_ravelry ON craft_notes;
DROP TRIGGER IF EXISTS trg_craft_notes_ravelry_text ON craft_notes;
DROP FUNCTION IF EXISTS craft_set_gear_from_ravelry(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS craft_ravelry_mark();
DROP FUNCTION IF EXISTS craft_ravelry_target(UUID, UUID, UUID);
DROP TABLE IF EXISTS craft_ravelry_sync;
DROP TABLE IF EXISTS craft_ravelry_claims;

NOTIFY pgrst, 'reload schema';
COMMIT;
