-- Rollback for 083_craft_interim.sql.
--
-- craft_set_total is LEFT EXACTLY AS 083 DEFINED IT: no DROP, no CREATE OR REPLACE. Astra (12/18 10:48): "Rollback must
-- preserve open work and the interim safeguards, never restore 074's relabel bug." 074's version lowers a total by
-- deleting rows and rewriting the leading "Rnd N" of every later row; putting it back would bring back the 12/18
-- relabelling. The app of 074 to 082 still works with 083's function: raising is unchanged and lowering answers
-- { status: 'refused', reason: 'lowering_retired' }, which those apps show as a refusal (never as saved).
--
-- Drops: craft_reach_preview, craft_reach, craft_reach_undo, craft_relabel_preview, craft_relabel, craft_relabel_undo
-- and their helpers (craft_counter_rows, craft_counter_label, craft_reach_measure, craft_reach_words, craft_reach_plan, craft_reach_piece_fp,
-- craft_relabel_plan, craft_relabel_verify, craft_relabel_lock, craft_counter_changes_guard, craft_section_starts_guard).
-- Keeps, renamed, nothing deleted:
--  * craft_counter_changes → craft_counter_changes_083_kept: every stored change (Undo data). Its writes are revoked
--    (SELECT only; the INSERT and UPDATE policies go, the owner SELECT policy stays). Re-applying 083 moves its rows
--    back into a new craft_counter_changes and drops it, so Undo history survives a down/up.
--  * craft_section_starts → craft_section_starts_083_kept: the stored pattern starts and each section's stored
--    numbering choice (the `numbering` column rides along: renamed, never dropped), as they were. Its writes are
--    revoked (SELECT only; the INSERT and UPDATE policies and the write guard go). Re-applying 083 renames it back,
--    reuses them and re-creates the write policy, grant and guard.
--
-- ORDER: roll the app back first (to a build that doesn't call craft_reach_* / craft_relabel_* or read
-- craft_counter_changes), then run this. The ship kit checks that GitHub main and the production deployment don't call
-- craft_reach or craft_relabel before it runs this file.
--
-- Data after this rollback: rows that Mark reached removed stay removed (their numbers stay a gap; nothing after them
-- moved), its ticked "Check:" step stays ticked, labels that Check round labels fixed stay fixed, and a section kept as
-- the pattern's numbers keeps its stored choice (read by nothing until 083 is applied again). Undo of those
-- changes is not possible until 083 is applied again (the stored changes are kept for that).
--
-- Safe to re-run: each step checks what is there first. Busy tables (task_checklist_items is written by every Round
-- done): 10s lock timeout; re-run on 55P03.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS craft_reach_preview(UUID, UUID);
DROP FUNCTION IF EXISTS craft_reach(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS craft_reach_undo(UUID, UUID);
DROP FUNCTION IF EXISTS craft_relabel_preview(UUID, UUID);
DROP FUNCTION IF EXISTS craft_relabel(UUID, UUID, JSONB);
DROP FUNCTION IF EXISTS craft_relabel(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS craft_relabel_undo(UUID, UUID);
DROP FUNCTION IF EXISTS craft_reach_plan(UUID, UUID);
DROP FUNCTION IF EXISTS craft_reach_piece_fp(UUID, UUID);
DROP FUNCTION IF EXISTS craft_relabel_plan(UUID, UUID);
DROP FUNCTION IF EXISTS craft_relabel_verify(JSONB, JSONB);
DROP FUNCTION IF EXISTS craft_relabel_lock(UUID, UUID);
DROP FUNCTION IF EXISTS craft_reach_measure(TEXT);
DROP FUNCTION IF EXISTS craft_reach_words(TEXT);
DROP FUNCTION IF EXISTS craft_counter_rows(UUID, UUID);
DROP FUNCTION IF EXISTS craft_counter_label(TEXT);

DO $$
DECLARE
  v_con NAME;
BEGIN
  IF to_regclass('public.craft_counter_changes') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_craft_counter_changes_guard ON craft_counter_changes;
    IF to_regclass('public.craft_counter_changes_083_kept') IS NOT NULL THEN
      -- Both exist (a partial earlier run): keep every row in the kept table.
      INSERT INTO craft_counter_changes_083_kept SELECT * FROM craft_counter_changes ON CONFLICT (id) DO NOTHING;
      DROP TABLE craft_counter_changes;
    ELSE
      ALTER TABLE craft_counter_changes RENAME TO craft_counter_changes_083_kept;
      -- Index names are schema-wide: free them, so re-applying 083 can create the table again.
      ALTER INDEX IF EXISTS craft_counter_changes_pkey RENAME TO craft_counter_changes_083_kept_pkey;
      ALTER INDEX IF EXISTS idx_craft_counter_changes_project RENAME TO idx_craft_counter_changes_083_kept_project;
      ALTER INDEX IF EXISTS idx_craft_counter_changes_part RENAME TO idx_craft_counter_changes_083_kept_part;
      ALTER INDEX IF EXISTS idx_craft_counter_changes_once RENAME TO idx_craft_counter_changes_083_kept_once;
      -- The check and foreign-key names too, so a re-applied 083 gets its own names back (not "…_check1").
      FOR v_con IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.craft_counter_changes_083_kept'::regclass
          AND contype IN ('c', 'f') AND conname LIKE 'craft\_counter\_changes\_%' AND conname NOT LIKE 'craft\_counter\_changes\_083\_kept\_%' LOOP
        EXECUTE format('ALTER TABLE craft_counter_changes_083_kept RENAME CONSTRAINT %I TO %I', v_con,
          'craft_counter_changes_083_kept_' || substr(v_con, length('craft_counter_changes_') + 1));
      END LOOP;
    END IF;
  END IF;
  IF to_regclass('public.craft_counter_changes_083_kept') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users add own craft_counter_changes" ON craft_counter_changes_083_kept;
    DROP POLICY IF EXISTS "Users mark own craft_counter_changes undone" ON craft_counter_changes_083_kept;
    REVOKE ALL ON craft_counter_changes_083_kept FROM PUBLIC, anon, authenticated, service_role;
    GRANT SELECT ON craft_counter_changes_083_kept TO authenticated, service_role;
    COMMENT ON TABLE craft_counter_changes_083_kept IS
      '083 rollback: the craft counter''s stored changes, kept read-only. Re-applying 083 moves them back into craft_counter_changes.';
  END IF;
  IF to_regclass('public.craft_section_starts') IS NOT NULL AND to_regclass('public.craft_section_starts_083_kept') IS NULL THEN
    DROP TRIGGER IF EXISTS trg_craft_section_starts_guard ON craft_section_starts;
    ALTER TABLE craft_section_starts RENAME TO craft_section_starts_083_kept;
  END IF;
  IF to_regclass('public.craft_section_starts_083_kept') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_craft_section_starts_guard ON craft_section_starts_083_kept;
    DROP POLICY IF EXISTS "Users add own craft_section_starts" ON craft_section_starts_083_kept;
    DROP POLICY IF EXISTS "Users set own craft_section_starts numbering" ON craft_section_starts_083_kept;
    REVOKE ALL ON craft_section_starts_083_kept FROM PUBLIC, anon, authenticated, service_role;
    GRANT SELECT ON craft_section_starts_083_kept TO authenticated, service_role;
    COMMENT ON TABLE craft_section_starts_083_kept IS
      '083 rollback: the stored craft section pattern starts, kept as they were. Re-applying 083 renames this back and reuses them.';
  END IF;
END;
$$;
DROP FUNCTION IF EXISTS craft_counter_changes_guard();
DROP FUNCTION IF EXISTS craft_section_starts_guard();

COMMIT;
NOTIFY pgrst, 'reload schema';
