-- 083: Craft counter, interim fix (Baseline e57209e0; Brent 12/19 "All 28 as recommended", Q22 = ship the interim
-- fix first; ship/craft-rules-draft.md "Interim fix, re-answered (Q22)" and Astra's four ship checks).
--
-- What changes (rules 2, 3, 4, 4b and 5 of the draft):
--  1. Mark reached (rules 2 and 3). craft_reach_preview / craft_reach / craft_reach_undo. On a stretch of unknitted
--     rounds that ends in a measuring step ("Check: hand 3 in above the thumb gap?"), one transaction removes every
--     round of the stretch (plain or "(est.)"), ticks the step and records the change, so Undo survives a reload.
--     It never touches a ticked round, a round in a sitting (finished or partway), another section, another piece,
--     any round's words or number, segments, notes, rip-backs, instructions, sittings or row_numbering. The removed
--     numbers stay a gap, so nothing later moves. The preview carries a fingerprint; the commit recomputes the plan
--     under craft_part_lock's order and refuses the whole change when anything differs (Astra 12/18 10:54).
--  2. Change total lowering is retired (rule 5; surprises 1 and 2). craft_set_total keeps 074's 7-argument signature
--     (so its grants and every caller stay) and raises exactly as 074 did. Any p_total below the part's total returns
--     { status: 'refused', reason: 'lowering_retired' } and changes nothing. The whole lowering branch is gone: no
--     label rewrite and no craft_row shift is left in this function.
--  3. Check round labels… (rule 4b), per section (fix round 2, Astra 12/19). On 'straight' / NULL pieces, each section
--     whose leading "Rnd/Round/Row N" labels differ from its counted number is listed with two opt-in choices, nothing
--     preselected: Fix labels (the digits become 1–N; word, case and separator kept; one-by-one preview) and Keep the
--     pattern's numbers (offered only when every label of the section is present, all different, in order and running
--     on from its stored start, with no range row; it changes no words). A section with a range row ("Rnd 2–3") is
--     offered neither. Each choice is fingerprinted per section, stored as its own change and undone on its own;
--     'label' pieces are never changed.
--  4. craft_counter_changes: the stored changes behind Undo (kind 'reached' | 'relabel' | 'numbers'). Owner-only RLS.
--     Written only by the functions above (a guard trigger refuses any other write; no DELETE right; undone_at is the
--     only update, set once). Slice 1 (084) decides whether this folds into its craft_counter_events.
--  5. craft_section_starts: a stable pattern start number per section (per task for rows in no segment), saved
--     before any internal shift (Astra 12/18 10:48). Backfilled here from today's data: craft_row of the section's
--     first row on 'label' pieces ('craft_row'); on 'straight' / NULL pieces the leading number of that row's label
--     when it parses ('label_text'), else 1 ('default_1'). The start number never changes after this migration (only a
--     later reviewed migration may). Fix round 2: the same row also records how the section is numbered, `numbering`
--     ('counted' = 1–N in the section, the default; 'pattern' = the pattern's numbers, start + position). It is written
--     only by Check round labels… (Keep the pattern's numbers) and its Undo, through a guard trigger; the screen reads
--     only this stored choice, never the words. A section with no row here (a piece set up after 083) is counted.
--
-- Helpers (all dropped by the rollback): craft_counter_rows (each row of a piece with its section and its number in
-- that section), craft_counter_label (the one leading-label rule: case, white space and ranges, used by the backfill and
-- by Check round labels…), craft_reach_measure / craft_reach_words (the measuring-step and same-words rules; they are
-- decided only here: the app asks the database and does not mirror them), craft_reach_plan, craft_reach_piece_fp,
-- craft_relabel_plan, craft_relabel_verify, craft_relabel_lock, craft_counter_changes_guard, craft_section_starts_guard.
--
-- Every new function is SECURITY INVOKER with search_path = public and lock_timeout 5s, checks
-- work_sessions_assert_caller(p_user_id), is revoked from PUBLIC/anon and granted to authenticated/service_role (074).
-- Write locks: craft_part_lock (the piece's tasks FOR NO KEY UPDATE in id order, the craft project, the piece) for
-- Mark reached and its Undo; Check round labels and its Undos take every task of the project's pieces in id order, then the
-- craft project, then the pieces in id order (074's craft_frog order) because a choice list can touch several pieces. Then,
-- last and in id order, FOR NO KEY UPDATE on the checklist rows the function reads (Mark reached: the section's rows and
-- the measuring step; the label choices: the chosen sections' rows; Undo label fix: the fixed rows), so a plain text edit
-- held open on one of them (the checklist PATCH route takes no piece lock) is waited for and read, never skipped or
-- deleted on its old words.
--
-- Rollback: supabase/rollbacks/083_craft_interim.down.sql. It keeps craft_set_total exactly as defined here (Astra
-- r3: the rollback must never restore 074's relabelling function), drops the new functions and keeps every stored
-- change and stored start in renamed tables. Re-applying this file moves the kept changes back and reuses the starts.
-- Deploy order: 083 before the interim app (the app calls craft_reach_* / craft_relabel_* and reads the new table).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── 4. craft_counter_changes ────────────────────────────────────────────────
-- No foreign key to the craft tables (071's rollback drops them without CASCADE); the owner and the project cascade, so
-- deleting an account or a project takes its stored changes too.
CREATE TABLE IF NOT EXISTS craft_counter_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CONSTRAINT craft_counter_changes_kind_check CHECK (kind IN ('reached', 'relabel', 'numbers')),
  -- The piece and its section (segment, else the task whose rows had no segment). Every kind is one section of one piece.
  part_id UUID,
  part_ids UUID[] NOT NULL DEFAULT '{}',
  segment_id UUID,
  task_id UUID,
  section_name TEXT,
  -- craft_counter_rows' section key ('s:<segment>' or 't:<task>'): a later change on the same section blocks an Undo.
  section_key TEXT,
  -- 'reached': every removed row exactly as it was (to_jsonb of the task_checklist_items row) and the measuring step
  -- with its state before the change ({ id, text, is_done, completed_at }).
  removed_rows JSONB,
  check_item JSONB,
  -- 'relabel': each row's words before and after ([{ id, part_id, before, after }]).
  relabels JSONB,
  -- 'numbers': the pattern numbers the section now shows ({ start_number, count, last_number }).
  numbers JSONB,
  preview_fingerprint TEXT NOT NULL,
  -- The piece (or pieces) after the change: Undo's "changed since" test.
  after_fingerprint TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  undone_at TIMESTAMPTZ
);
-- A table made by an earlier build of this file: its columns and its checks come up to date (nothing is lost).
ALTER TABLE craft_counter_changes ADD COLUMN IF NOT EXISTS section_key TEXT, ADD COLUMN IF NOT EXISTS numbers JSONB;
ALTER TABLE craft_counter_changes DROP CONSTRAINT IF EXISTS craft_counter_changes_kind_check;
ALTER TABLE craft_counter_changes DROP CONSTRAINT IF EXISTS craft_counter_changes_shape;
ALTER TABLE craft_counter_changes ADD CONSTRAINT craft_counter_changes_kind_check CHECK (kind IN ('reached', 'relabel', 'numbers'));
ALTER TABLE craft_counter_changes ADD CONSTRAINT craft_counter_changes_shape CHECK (
  (kind = 'reached' AND part_id IS NOT NULL AND removed_rows IS NOT NULL AND check_item IS NOT NULL AND relabels IS NULL AND numbers IS NULL)
  OR (kind = 'relabel' AND part_id IS NOT NULL AND section_key IS NOT NULL AND relabels IS NOT NULL AND removed_rows IS NULL AND check_item IS NULL AND numbers IS NULL)
  OR (kind = 'numbers' AND part_id IS NOT NULL AND section_key IS NOT NULL AND numbers IS NOT NULL AND removed_rows IS NULL AND check_item IS NULL AND relabels IS NULL));
COMMENT ON TABLE craft_counter_changes IS
  '083: the craft counter''s stored changes (Mark reached, Check round labels) behind Undo across reloads. Written only by craft_reach / craft_relabel and their Undo; undone_at is the only update; owner SELECT.';
CREATE INDEX IF NOT EXISTS idx_craft_counter_changes_project ON craft_counter_changes(user_id, project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_craft_counter_changes_part ON craft_counter_changes(part_id, created_at DESC);
-- A second commit of the same preview changes nothing (it answers 'duplicate'); after an Undo the same preview may be committed again.
CREATE UNIQUE INDEX IF NOT EXISTS idx_craft_counter_changes_once ON craft_counter_changes(user_id, kind, preview_fingerprint) WHERE undone_at IS NULL;

-- Re-apply after the rollback: the kept changes come back, so Undo history survives a down/up. Columns are matched by
-- name (a kept table from an earlier build has fewer).
DO $$
DECLARE
  v_cols TEXT;
BEGIN
  IF to_regclass('public.craft_counter_changes_083_kept') IS NOT NULL THEN
    SELECT string_agg(quote_ident(k.column_name), ', ' ORDER BY k.ordinal_position) INTO v_cols
      FROM information_schema.columns k JOIN information_schema.columns n
        ON n.table_schema = 'public' AND n.table_name = 'craft_counter_changes' AND n.column_name = k.column_name
      WHERE k.table_schema = 'public' AND k.table_name = 'craft_counter_changes_083_kept';
    PERFORM set_config('craft.counter_write', 'on', true);
    EXECUTE format('INSERT INTO craft_counter_changes (%s) SELECT %s FROM craft_counter_changes_083_kept ON CONFLICT (id) DO NOTHING', v_cols, v_cols);
    PERFORM set_config('craft.counter_write', '', true);
    DROP TABLE craft_counter_changes_083_kept;
  END IF;
END;
$$;

ALTER TABLE craft_counter_changes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own craft_counter_changes" ON craft_counter_changes;
CREATE POLICY "Users can view own craft_counter_changes"
  ON craft_counter_changes FOR SELECT USING ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users add own craft_counter_changes" ON craft_counter_changes;
CREATE POLICY "Users add own craft_counter_changes"
  ON craft_counter_changes FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users mark own craft_counter_changes undone" ON craft_counter_changes;
CREATE POLICY "Users mark own craft_counter_changes undone"
  ON craft_counter_changes FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "craft_counter_changes is never deleted" ON craft_counter_changes;
CREATE POLICY "craft_counter_changes is never deleted"
  ON craft_counter_changes FOR DELETE USING (false);
REVOKE ALL ON craft_counter_changes FROM PUBLIC, anon, authenticated, service_role;
-- The functions are SECURITY INVOKER (074), so the caller's role needs INSERT and UPDATE (undone_at); the guard
-- trigger refuses any write that doesn't come from them.
GRANT SELECT, INSERT ON craft_counter_changes TO authenticated, service_role;
GRANT UPDATE (undone_at) ON craft_counter_changes TO authenticated, service_role;

-- Writes only from the counter functions (they set the transaction-local flag around their own writes; PostgREST
-- can't set it), and only undone_at may change, once.
CREATE OR REPLACE FUNCTION craft_counter_changes_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('craft.counter_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'craft_counter_changes is written only by the craft counter functions' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL
      OR (to_jsonb(NEW) - 'undone_at') IS DISTINCT FROM (to_jsonb(OLD) - 'undone_at')) THEN
    RAISE EXCEPTION 'only undone_at can be set, once' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_craft_counter_changes_guard ON craft_counter_changes;
CREATE TRIGGER trg_craft_counter_changes_guard BEFORE INSERT OR UPDATE ON craft_counter_changes
  FOR EACH ROW EXECUTE FUNCTION craft_counter_changes_guard();

-- ── 5. craft_section_starts ─────────────────────────────────────────────────
-- Re-apply after the rollback reuses the kept starts as they were.
DO $$
BEGIN
  IF to_regclass('public.craft_section_starts_083_kept') IS NOT NULL AND to_regclass('public.craft_section_starts') IS NULL THEN
    ALTER TABLE craft_section_starts_083_kept RENAME TO craft_section_starts;
  END IF;
END;
$$;
CREATE TABLE IF NOT EXISTS craft_section_starts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  part_id UUID NOT NULL,
  -- The section: its segment, else (segment_id NULL) the rows of task_id in this piece that are in no segment. Keyed by
  -- task as well, so a Reset (new piece and segment ids, same tasks) can still be matched by slice 1.
  segment_id UUID,
  task_id UUID,
  first_item_id UUID,
  first_row INTEGER,
  start_number INTEGER NOT NULL,
  rule TEXT NOT NULL CHECK (rule IN ('craft_row', 'label_text', 'default_1')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  -- How the section is numbered on screen: 'counted' = 1–N in the section (the default), 'pattern' = the pattern's own
  -- numbers (start_number + position − 1). Set only by Check round labels… (Keep the pattern's numbers) and its Undo.
  numbering TEXT NOT NULL DEFAULT 'counted' CHECK (numbering IN ('counted', 'pattern'))
);
-- A starts table kept by an earlier build of this file gets the column (every section counted, as before).
ALTER TABLE craft_section_starts ADD COLUMN IF NOT EXISTS numbering TEXT NOT NULL DEFAULT 'counted';
ALTER TABLE craft_section_starts DROP CONSTRAINT IF EXISTS craft_section_starts_numbering_check;
ALTER TABLE craft_section_starts ADD CONSTRAINT craft_section_starts_numbering_check CHECK (numbering IN ('counted', 'pattern'));
COMMENT ON TABLE craft_section_starts IS
  '083: the pattern start number of each craft section as it was when 083 was applied (rule: craft_row on label pieces, else the first row''s label number, else 1), and how the section is numbered on screen (numbering: counted | pattern). start_number never changes; numbering changes only through craft_relabel / craft_relabel_undo; owner SELECT.';
CREATE UNIQUE INDEX IF NOT EXISTS idx_craft_section_starts_segment ON craft_section_starts(part_id, segment_id) WHERE segment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_craft_section_starts_task ON craft_section_starts(part_id, task_id) WHERE segment_id IS NULL;
ALTER TABLE craft_section_starts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own craft_section_starts" ON craft_section_starts;
CREATE POLICY "Users can view own craft_section_starts"
  ON craft_section_starts FOR SELECT USING ((SELECT auth.uid()) = user_id);
-- The functions are SECURITY INVOKER (074): the caller's role needs INSERT and UPDATE (numbering) on its own rows;
-- the guard trigger below refuses any write that doesn't come from the counter functions.
DROP POLICY IF EXISTS "Only a reviewed migration writes craft_section_starts" ON craft_section_starts;
DROP POLICY IF EXISTS "craft_section_starts is never updated" ON craft_section_starts;
DROP POLICY IF EXISTS "Users add own craft_section_starts" ON craft_section_starts;
CREATE POLICY "Users add own craft_section_starts"
  ON craft_section_starts FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "Users set own craft_section_starts numbering" ON craft_section_starts;
CREATE POLICY "Users set own craft_section_starts numbering"
  ON craft_section_starts FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
DROP POLICY IF EXISTS "craft_section_starts is never deleted" ON craft_section_starts;
CREATE POLICY "craft_section_starts is never deleted"
  ON craft_section_starts FOR DELETE USING (false);
REVOKE ALL ON craft_section_starts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON craft_section_starts TO authenticated, service_role;
GRANT UPDATE (numbering) ON craft_section_starts TO authenticated, service_role;

-- Writes only from the counter functions (flag 'on'; the migration's own backfill uses 'migration'). A function may
-- add a row only for a section that had none, from its first label ('label_text'); after that only `numbering` may change.
CREATE OR REPLACE FUNCTION craft_section_starts_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_flag TEXT := COALESCE(current_setting('craft.counter_write', true), '');
BEGIN
  IF v_flag = 'migration' THEN RETURN NEW; END IF;
  IF v_flag <> 'on' THEN
    RAISE EXCEPTION 'craft_section_starts is written only by the craft counter functions' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.rule <> 'label_text' THEN
    RAISE EXCEPTION 'a section start is added only from its first label' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'numbering') IS DISTINCT FROM (to_jsonb(OLD) - 'numbering') THEN
    RAISE EXCEPTION 'only numbering can change on a section start' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- ── Rows with their section and number (rule 4, "Today's projects") ─────────
-- A row's section: the first segment of its piece that holds its number (segments by sort order, then from_row, then
-- id: the screen's order), else the rows of its own task in that piece that are in no segment. Its number (fix round 2:
-- one rule for the whole screen): on a 'label' piece the row's craft_row (075 keeps it equal to its label; never read
-- from text), "of" = the section's last craft_row; in a section whose stored numbering is 'pattern' the stored start
-- number + its position − 1, "of" = start + row count − 1; otherwise its position among the section's rows in
-- craft_row order (gaps skipped), "of" = the section's row count. The numbering is read only from
-- craft_section_starts.numbering, never from the words. Rows above the piece's total are left out, as on the screen.
-- pos / count_n are always the counted position and count (the label rewrite uses them).
DROP FUNCTION IF EXISTS craft_counter_rows(UUID, UUID);
CREATE FUNCTION craft_counter_rows(p_user_id UUID, p_part_id UUID)
RETURNS TABLE (item_id UUID, craft_row INTEGER, task_id UUID, sort_order INTEGER, text TEXT, is_done BOOLEAN,
  segment_id UUID, section_key TEXT, section_name TEXT, n INTEGER, of_n INTEGER,
  pos INTEGER, count_n INTEGER, numbering TEXT, start_number INTEGER)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH p AS (
    SELECT id, total_rows, row_numbering FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id
  ), r AS (
    SELECT i.id, i.craft_row, i.task_id, i.sort_order, i.text, i.is_done,
      (SELECT s.id FROM craft_segments s WHERE s.part_id = p.id AND s.user_id = p_user_id AND i.craft_row BETWEEN s.from_row AND s.to_row
        ORDER BY s.sort_order, s.from_row, s.id LIMIT 1) AS seg
    FROM task_checklist_items i JOIN p ON i.craft_part_id = p.id
    WHERE i.user_id = p_user_id AND i.craft_row <= p.total_rows
  ), k AS (
    SELECT r.*, COALESCE('s:' || r.seg::text, 't:' || r.task_id::text) AS key FROM r
  ), m AS (
    SELECT k.*, (row_number() OVER (PARTITION BY k.key ORDER BY k.craft_row))::int AS pos,
      (count(*) OVER (PARTITION BY k.key))::int AS cnt, max(k.craft_row) OVER (PARTITION BY k.key) AS maxrow
    FROM k
  )
  SELECT m.id, m.craft_row, m.task_id, m.sort_order, m.text, m.is_done, m.seg, m.key,
    COALESCE((SELECT g.name FROM craft_segments g WHERE g.id = m.seg), (SELECT t.title FROM tasks t WHERE t.id = m.task_id AND t.user_id = p_user_id)),
    CASE WHEN p.row_numbering = 'label' THEN m.craft_row WHEN st.numbering = 'pattern' THEN st.start_number + m.pos - 1 ELSE m.pos END,
    CASE WHEN p.row_numbering = 'label' THEN m.maxrow WHEN st.numbering = 'pattern' THEN st.start_number + m.cnt - 1 ELSE m.cnt END,
    m.pos, m.cnt,
    CASE WHEN p.row_numbering = 'label' OR st.numbering = 'pattern' THEN 'pattern' ELSE 'counted' END,
    st.start_number
  FROM m CROSS JOIN p
  LEFT JOIN craft_section_starts st ON st.user_id = p_user_id AND st.part_id = p.id
    AND ((m.seg IS NOT NULL AND st.segment_id = m.seg) OR (m.seg IS NULL AND st.segment_id IS NULL AND st.task_id = m.task_id));
$$;

-- ── One label rule (fix round 3): the backfill, Check round labels'… eligibility and its label rewrite all read a
-- row's leading label here, so they can never disagree. A label is "Row", "Rnd" or "Round" in any case ("rnd 18",
-- "RND 18"), then white space, then digits not followed by a letter, digit or "_". It is a range ("Rnd 2–3", "Rnd 2 to
-- 3", "Rnd 2.5") when the rest starts with optional white space, a dash / tilde / slash / "&" / "," / "+" or "to /
-- through / thru / and", optional white space and a digit, or with ".<digit>". White space is 075's set: tab, newline,
-- vertical tab, form feed, return, space, no-break space U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, narrow no-break
-- space U+202F, U+205F, U+3000 and U+FEFF. They are written as regex escapes (\uXXXX), never as the characters
-- themselves, so no editor can turn them into plain spaces (that is how fix round 2's planner lost U+00A0 and U+202F).
--   head : the word and the white space after it ("Rnd ", "rnd" + a no-break space), kept as written by the rewrite;
--   num  : the label's number;  rest : the text after the number;  ranged : the label starts a range.
-- A row with no leading label gives NULLs (ranged false).
DROP FUNCTION IF EXISTS craft_counter_label(TEXT);
CREATE FUNCTION craft_counter_label(p_text TEXT)
RETURNS TABLE (head TEXT, num NUMERIC, rest TEXT, ranged BOOLEAN)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  WITH c AS (
    SELECT '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'::text AS ws
  ), m AS (
    SELECT c.ws, regexp_match(p_text, '^((?:Row|Rnd|Round)' || c.ws || '+)([0-9]+)(?![0-9A-Za-z_])', 'i') AS m FROM c
  ), r AS (
    SELECT m.ws, m.m, CASE WHEN m.m IS NULL THEN NULL ELSE substr(p_text, char_length(m.m[1]) + char_length(m.m[2]) + 1) END AS rest FROM m
  )
  SELECT r.m[1], r.m[2]::numeric, r.rest,
    COALESCE(r.rest ~* ('^(?:' || r.ws || '*(?:[-\u2010\u2011\u2012\u2013\u2014\u2015\u2212~/&,+]|(?:to|through|thru|and)(?![0-9A-Za-z_]))' || r.ws || '*[0-9]|\.[0-9])'), false)
  FROM r;
$$;

-- Backfill the stored starts (5) from today's data; re-apply only adds sections that have none. The label is read with
-- craft_counter_label (any case; a leading range is no label), the same rule as Check round labels…, so a section
-- labelled "rnd 18" before 083 stores 18 and can later be kept as the pattern's numbers.
DO $$ BEGIN PERFORM set_config('craft.counter_write', 'migration', true); END $$;
INSERT INTO craft_section_starts (user_id, project_id, part_id, segment_id, task_id, first_item_id, first_row, start_number, rule)
SELECT f.user_id, f.project_id, f.part_id, f.segment_id, f.task_id, f.item_id, f.craft_row,
  CASE WHEN f.row_numbering = 'label' THEN f.craft_row WHEN f.label IS NOT NULL AND f.label BETWEEN 1 AND 2147483647 THEN f.label::int ELSE 1 END,
  CASE WHEN f.row_numbering = 'label' THEN 'craft_row' WHEN f.label IS NOT NULL AND f.label BETWEEN 1 AND 2147483647 THEN 'label_text' ELSE 'default_1' END
FROM (
  SELECT DISTINCT ON (p.id, r.section_key) p.user_id, p.project_id, p.id AS part_id, p.row_numbering, r.segment_id,
    r.task_id, r.item_id, r.craft_row, CASE WHEN lb.ranged THEN NULL ELSE lb.num END AS label
  FROM craft_parts p
  CROSS JOIN LATERAL craft_counter_rows(p.user_id, p.id) r
  CROSS JOIN LATERAL craft_counter_label(r.text) lb
  ORDER BY p.id, r.section_key, r.craft_row
) f
ON CONFLICT DO NOTHING;
DO $$ BEGIN PERFORM set_config('craft.counter_write', '', true); END $$;
DROP TRIGGER IF EXISTS trg_craft_section_starts_guard ON craft_section_starts;
CREATE TRIGGER trg_craft_section_starts_guard BEFORE INSERT OR UPDATE ON craft_section_starts
  FOR EACH ROW EXECUTE FUNCTION craft_section_starts_guard();

-- ── The measuring step and the same-words rule (rule 2) ─────────────────────
-- A measuring step names a length target: a number (3, 2.5, 2½, 2 1/2) with a length unit (in, inch, inches, ", the
-- curly ” and ″ marks, cm, mm) together with a length cue (measure(s), until, long, above, from, length, or a "Check:"
-- step). "in" is the unit only when it ends the step or is followed by punctuation or a length word (from, above,
-- below, long, tall, high, past, beyond, less, shorter, longer, then, and, or, before, after, down, more, total, with,
-- at): "4 in pattern", "2 in next round" and "in the round" are not lengths. Never a length target (Astra 12/19, fix
-- round 2): equipment (a step naming needles, a hook, a cable/circular, DPNs, "US <n>", "size <n>", stitch markers or a
-- yarn change, even with a number in mm or cm), a gauge or swatch check, any "in pattern" phrase, a stitch or round
-- count ("12 sts", "4 rounds"), blocking, a rate ("sts per 4 in", "sts/in"), and a step that starts at "from here /
-- this point / now" ("Work 4 in from here" says what to knit next, not a length the piece has reached).
-- A step with both a length and any of these is not offered.
CREATE OR REPLACE FUNCTION craft_reach_measure(p_text TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_text IS NOT NULL
    AND p_text ~* ('[0-9½¼¾⅓⅔⅛⅜⅝⅞]([.,/0-9½¼¾⅓⅔⅛⅜⅝⅞]|[ \t]+[0-9]+/[0-9]+)*[ \t]*(inches|inch|cm|mm|["”″]|in(?=[ \t]*($|[.,;:!?)]|[ \t](from|above|below|long|tall|high|past|beyond|less|shorter|longer|then|and|or|before|after|down|more|total|with|at)($|[^A-Za-z0-9_]))))(?![A-Za-z])')
    AND (p_text ~* '(^|[^A-Za-z0-9_])(measures?|until|long|above|from|length)($|[^A-Za-z0-9_])' OR p_text ~* '^[[:space:]]*check:')
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])(needles?|hooks?|circulars?|cables?|dpns?|markers?)($|[^A-Za-z0-9_])'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])double[- ]?pointed'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])(us|size)[ \t]*[0-9]'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])(yarn|colou?r)[ \t]+change($|[^A-Za-z0-9_])'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])(change|switch|join)[a-z]*[ \t]+(to[ \t]+)?(a[ \t]+|the[ \t]+)?(new[ \t]+)?(yarn|colou?r)'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])(gauge|swatch|tension)($|[^A-Za-z0-9_])'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])in[ \t]+pattern($|[^A-Za-z0-9_])'
    AND NOT p_text ~* '[0-9][ \t]*(sts?|stitch(es)?|loops?|rnds?|rounds?|rows?|repeats?)($|[^A-Za-z0-9_])'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])block(s|ed|ing)?($|[^A-Za-z0-9_])'
    AND NOT p_text ~* '((^|[^0-9])/|(^|[^A-Za-z0-9_])per)[ \t]*[0-9]*[ \t]*(inches|inch|in|cm|mm)(?![A-Za-z])'
    AND NOT p_text ~* '(^|[^A-Za-z0-9_])from[ \t]+(here|this[ \t]+point|now|this[ \t]+row|this[ \t]+round)($|[^A-Za-z0-9_])';
$$;

-- The words that decide "same instructions": the text after its leading "Rnd/Round/Row N" (a leading range too) and
-- an "(est.)" anywhere, without case or spaces (rowDescription in src/lib/craft/actions.ts, then the same steps).
CREATE OR REPLACE FUNCTION craft_reach_words(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT lower(regexp_replace(regexp_replace(
    btrim(regexp_replace(COALESCE(p_text, ''), '^(Row|Rnd|Round)[ \t]+[0-9]+(?:[–-][0-9]+)?(?:[ \t]+\(est\.\))?[ \t]*(?:[·:–-][ \t]*)?', '', 'i')),
    '\(est\.\)', '', 'gi'), '\s+', '', 'g'));
$$;

-- ── Mark reached: the plan (rules 2 and 3) ──────────────────────────────────
-- C = the piece's current round (lowest unticked). Its section = craft_counter_rows' section. M = the first unticked
-- plain item (no craft row) on C's task after C, in checklist order; nothing is offered unless M is a measuring step.
-- P = the last row of the section on that task before M. S runs back from P through every row of the section with the
-- same words that is not ticked and in no sitting (no work_session_items link, finished or partway, and not a
-- craft_sitting_details.in_progress_row); it stops at the first row that fails, or at the section's start. Offered when
-- S starts at C; also when C is partway in a saved sitting and S starts at the row after C (C stays). Never offered
-- when S would leave the piece with no rows. The fingerprint covers S, C, M, the section's bounds and its rows.
CREATE OR REPLACE FUNCTION craft_reach_plan(p_user_id UUID, p_part_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_cur INTEGER;
  v_rows JSONB;
  v_c JSONB;
  v_key TEXT;
  v_m RECORD;
  v_p JSONB;
  v_words TEXT;
  v_s JSONB := '[]'::jsonb;
  v_stop JSONB := NULL;
  v_row JSONB;
  v_why TEXT;
  v_offered BOOLEAN := false;
  v_partway BOOLEAN := false;
  v_reason TEXT := NULL;
  v_c_partway BOOLEAN;
  v_all INTEGER;
  v_notes INTEGER := 0;
  v_fp TEXT;
  v_section JSONB;
  v_base JSONB;
BEGIN
  SELECT * INTO v_part FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PART_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  v_cur := craft_current_row(p_user_id, p_part_id, v_part.total_rows);
  v_base := jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'part_name', v_part.name, 'row_word', v_part.row_word,
    'numbering', COALESCE(v_part.row_numbering, 'straight'), 'current_row', v_cur);
  IF v_cur > v_part.total_rows THEN
    RETURN v_base || jsonb_build_object('offered', false, 'reason', 'finished');
  END IF;
  SELECT r.section_key INTO v_key FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.craft_row = v_cur;
  -- The section's rows in craft_row order, each with its sitting marks.
  SELECT jsonb_agg(jsonb_build_object('id', r.item_id, 'row', r.craft_row, 'task_id', r.task_id, 'sort_order', r.sort_order,
      'text', r.text, 'done', r.is_done, 'n', r.n, 'of', r.of_n, 'segment_id', r.segment_id, 'section_name', r.section_name,
      'numbering', r.numbering, 'start', r.start_number,
      'words', craft_reach_words(r.text), 'est', position('(est.)' IN lower(r.text)) > 0,
      'linked', EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = r.item_id AND NOT w.in_progress),
      'in_progress', EXISTS (SELECT 1 FROM work_session_items w WHERE w.checklist_item_id = r.item_id AND w.in_progress),
      'detail', EXISTS (SELECT 1 FROM craft_sitting_details d WHERE d.part_id = p_part_id AND d.user_id = p_user_id AND d.in_progress_row = r.craft_row))
      ORDER BY r.craft_row)
    INTO v_rows FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = v_key;
  SELECT x INTO v_c FROM jsonb_array_elements(v_rows) x WHERE (x->>'row')::int = v_cur;
  v_section := jsonb_build_object('key', v_key, 'segment_id', v_c->'segment_id', 'task_id', v_c->'task_id', 'name', v_c->'section_name',
    'first_row', (v_rows->0->>'row')::int, 'last_row', (v_rows->(jsonb_array_length(v_rows) - 1)->>'row')::int, 'count', jsonb_array_length(v_rows),
    'numbering', v_rows->0->'numbering', 'start_number', v_rows->0->'start',
    'from_row', (SELECT s.from_row FROM craft_segments s WHERE s.id = (v_c->>'segment_id')::uuid),
    'to_row', (SELECT s.to_row FROM craft_segments s WHERE s.id = (v_c->>'segment_id')::uuid),
    'ticked', (SELECT count(*) FROM jsonb_array_elements(v_rows) x WHERE (x->>'done')::boolean));
  v_base := v_base || jsonb_build_object('section', v_section,
    'current', jsonb_build_object('id', v_c->'id', 'row', v_cur, 'n', v_c->'n', 'of', v_c->'of', 'text', v_c->'text'));
  SELECT i.id, i.text, i.is_done, i.sort_order INTO v_m FROM task_checklist_items i
    WHERE i.task_id = (v_c->>'task_id')::uuid AND i.user_id = p_user_id AND i.craft_part_id IS NULL AND NOT i.is_done
      AND (i.sort_order, i.id) > ((v_c->>'sort_order')::int, (v_c->>'id')::uuid)
    ORDER BY i.sort_order, i.id LIMIT 1;
  IF NOT FOUND THEN
    RETURN v_base || jsonb_build_object('offered', false, 'reason', 'no_step');
  END IF;
  v_base := v_base || jsonb_build_object('check', jsonb_build_object('id', v_m.id, 'text', v_m.text, 'done', v_m.is_done));
  IF NOT craft_reach_measure(v_m.text) THEN
    RETURN v_base || jsonb_build_object('offered', false, 'reason', 'not_measure');
  END IF;
  -- P: the piece's row right before M on that task; it must be a row of C's section at or after C (no other row between).
  SELECT x INTO v_p FROM jsonb_array_elements(v_rows) x
    WHERE (x->>'id')::uuid = (SELECT i.id FROM task_checklist_items i
      WHERE i.task_id = (v_c->>'task_id')::uuid AND i.user_id = p_user_id AND i.craft_part_id = p_part_id
        AND (i.sort_order, i.id) < (v_m.sort_order, v_m.id) ORDER BY i.sort_order DESC, i.id DESC LIMIT 1);
  IF v_p IS NULL OR (v_p->>'row')::int < v_cur THEN
    RETURN v_base || jsonb_build_object('offered', false, 'reason', 'no_stretch');
  END IF;
  v_words := v_p->>'words';
  FOR v_row IN SELECT x FROM jsonb_array_elements(v_rows) x WHERE (x->>'row')::int <= (v_p->>'row')::int ORDER BY (x->>'row')::int DESC LOOP
    v_why := CASE WHEN (v_row->>'done')::boolean THEN 'ticked'
      WHEN (v_row->>'linked')::boolean OR (v_row->>'in_progress')::boolean OR (v_row->>'detail')::boolean THEN 'in_sitting'
      WHEN v_row->>'words' IS DISTINCT FROM v_words THEN 'words' END;
    IF v_why IS NOT NULL THEN
      v_stop := jsonb_build_object('id', v_row->'id', 'row', v_row->'row', 'n', v_row->'n', 'text', v_row->'text', 'reason', v_why);
      EXIT;
    END IF;
    v_s := jsonb_build_array(v_row) || v_s;
  END LOOP;
  v_c_partway := (v_c->>'in_progress')::boolean OR (v_c->>'detail')::boolean;
  IF jsonb_array_length(v_s) > 0 AND (v_s->0->>'row')::int = v_cur THEN
    v_offered := true;
  ELSIF jsonb_array_length(v_s) > 0 AND v_stop IS NOT NULL AND (v_stop->>'row')::int = v_cur AND v_c_partway AND NOT (v_c->>'done')::boolean THEN
    v_offered := true; v_partway := true;
  ELSE
    v_reason := 'stopped';
  END IF;
  SELECT count(*) INTO v_all FROM task_checklist_items WHERE craft_part_id = p_part_id AND user_id = p_user_id;
  IF v_offered AND jsonb_array_length(v_s) >= v_all THEN
    v_offered := false; v_partway := false; v_reason := 'whole_piece';
  END IF;
  SELECT count(*) INTO v_notes FROM craft_notes c WHERE c.part_id = p_part_id AND c.user_id = p_user_id
    AND c.row IN (SELECT (x->>'row')::int FROM jsonb_array_elements(v_s) x);
  v_fp := encode(sha256(convert_to(concat_ws(E'\n',
    'craft-reach-v2|' || p_part_id::text || '|' || v_part.total_rows || '|' || COALESCE(v_part.row_numbering, ''),
    's|' || v_key || '|' || COALESCE(v_section->>'from_row', '') || '|' || COALESCE(v_section->>'to_row', '') || '|' || COALESCE(v_section->>'numbering', '') || '|' || COALESCE(v_section->>'start_number', ''),
    (SELECT string_agg(format('r|%s|%s', x->>'id', x->>'row'), E'\n' ORDER BY (x->>'row')::int) FROM jsonb_array_elements(v_rows) x),
    format('c|%s|%s|%s|%s|%s|%s', v_c->>'id', v_cur, v_c->>'done', v_c->>'linked', v_c->>'in_progress', v_c->>'detail'),
    format('m|%s|%s|%s', v_m.id, encode(sha256(convert_to(v_m.text, 'UTF8')), 'hex'), v_m.is_done),
    COALESCE((SELECT string_agg(format('x|%s|%s|%s|%s|%s|%s|%s', x->>'id', x->>'row', encode(sha256(convert_to(x->>'text', 'UTF8')), 'hex'),
      x->>'done', x->>'linked', x->>'in_progress', x->>'detail'), E'\n' ORDER BY (x->>'row')::int) FROM jsonb_array_elements(v_s) x), ''),
    'o|' || v_offered || '|' || v_partway || '|' || COALESCE(v_stop->>'row', '') || '|' || COALESCE(v_stop->>'reason', '')
  ), 'UTF8')), 'hex');
  RETURN v_base || jsonb_build_object('offered', v_offered, 'partway', v_partway, 'reason', v_reason, 'stop', v_stop,
    'rows', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x->'id', 'row', x->'row', 'n', x->'n', 'text', x->'text', 'est', x->'est')
      ORDER BY (x->>'row')::int), '[]'::jsonb) FROM jsonb_array_elements(v_s) x),
    'notes', v_notes, 'fingerprint', v_fp);
END;
$$;

-- The piece as Undo compares it: every row (number, task, tick), every sitting link to its rows and every saved
-- partway row. Words are left out (a later label fix is caught as a later change; a typed edit doesn't block Undo).
CREATE OR REPLACE FUNCTION craft_reach_piece_fp(p_user_id UUID, p_part_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT encode(sha256(convert_to(concat_ws(E'\n',
    'craft-piece-v1|' || p_part_id::text || '|' || COALESCE((SELECT total_rows::text FROM craft_parts WHERE id = p_part_id AND user_id = p_user_id), ''),
    COALESCE((SELECT string_agg(format('i|%s|%s|%s|%s', i.id, i.craft_row, i.task_id, CASE WHEN i.is_done THEN 1 ELSE 0 END), E'\n' ORDER BY i.id)
      FROM task_checklist_items i WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id), ''),
    COALESCE((SELECT string_agg(format('w|%s|%s|%s', w.checklist_item_id, w.session_id, CASE WHEN w.in_progress THEN 1 ELSE 0 END), E'\n' ORDER BY w.checklist_item_id, w.session_id)
      FROM work_session_items w JOIN task_checklist_items i ON i.id = w.checklist_item_id WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id), ''),
    COALESCE((SELECT string_agg(format('d|%s|%s', d.session_id, d.in_progress_row), E'\n' ORDER BY d.session_id)
      FROM craft_sitting_details d WHERE d.part_id = p_part_id AND d.user_id = p_user_id AND d.in_progress_row IS NOT NULL), '')
  ), 'UTF8')), 'hex');
$$;

CREATE OR REPLACE FUNCTION craft_reach_preview(p_user_id UUID, p_part_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_part_id IS NULL THEN
    RAISE EXCEPTION 'part id is required' USING ERRCODE = '22023';
  END IF;
  RETURN craft_reach_plan(p_user_id, p_part_id);
END;
$$;

-- Mark reached (rule 3; ship checks 1–3). One transaction under craft_part_lock: the plan is rebuilt from the locked
-- rows; a plan that isn't offered is { status: 'refused' } and one whose fingerprint differs from the preview's is
-- { status: 'stale' }, with nothing changed (the step stays unticked). The same preview committed again is
-- { status: 'duplicate' } with the first change. Then: the stretch's rows are deleted (each kept whole in the change),
-- the step is ticked and the change is recorded.
CREATE OR REPLACE FUNCTION craft_reach(p_user_id UUID, p_part_id UUID, p_fingerprint TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_plan JSONB;
  v_dup UUID;
  v_ids UUID[];
  v_removed JSONB;
  v_check RECORD;
  v_count INTEGER;
  v_change UUID;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_part_id IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'part id and the preview fingerprint are required' USING ERRCODE = '22023';
  END IF;
  v_part := craft_part_lock(p_user_id, p_part_id);
  SELECT id INTO v_dup FROM craft_counter_changes
    WHERE user_id = p_user_id AND kind = 'reached' AND part_id = p_part_id AND preview_fingerprint = p_fingerprint AND undone_at IS NULL;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'duplicate', 'part_id', p_part_id, 'change_id', v_dup,
      'current_row', craft_current_row(p_user_id, p_part_id, v_part.total_rows));
  END IF;
  v_plan := craft_reach_plan(p_user_id, p_part_id);
  IF NOT (v_plan->>'offered')::boolean THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', v_plan->>'reason', 'part_id', p_part_id, 'plan', v_plan);
  END IF;
  IF v_plan->>'fingerprint' <> p_fingerprint THEN
    RETURN jsonb_build_object('status', 'stale', 'part_id', p_part_id, 'plan', v_plan);
  END IF;
  -- The plan above was read without row locks, and a plain checklist edit (the checklist PATCH route's direct item UPDATE
  -- takes no piece or task lock) can be open at this moment. So lock every row the fingerprint covers: the section's rows
  -- and the measuring step, in id order (FOR NO KEY UPDATE: a sitting's foreign-key check on a row isn't held up), then
  -- read the plan again. Each statement of this READ COMMITTED function sees what the waited-for edit committed, so an
  -- edited, ticked, moved or deleted row changes the fingerprint and the whole change is refused as stale; a row nobody
  -- can touch any more cannot change between this check and the DELETE below. Lock order: tasks, craft project, piece
  -- (craft_part_lock), then these rows by id. Every other writer of one of these rows either takes craft_part_lock first
  -- (the craft functions) or holds just this one row and only ever NOWAITs the parents (the 071/075 triggers), so it can
  -- wait for us but never the other way round: no cycle.
  PERFORM 1 FROM task_checklist_items i
    WHERE i.user_id = p_user_id
      AND (i.id = (v_plan->'check'->>'id')::uuid
        OR i.id IN (SELECT r.item_id FROM craft_counter_rows(p_user_id, p_part_id) r WHERE r.section_key = v_plan->'section'->>'key'))
    ORDER BY i.id FOR NO KEY UPDATE;
  v_plan := craft_reach_plan(p_user_id, p_part_id);
  IF NOT (v_plan->>'offered')::boolean THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', v_plan->>'reason', 'part_id', p_part_id, 'plan', v_plan);
  END IF;
  IF v_plan->>'fingerprint' <> p_fingerprint THEN
    RETURN jsonb_build_object('status', 'stale', 'part_id', p_part_id, 'plan', v_plan);
  END IF;
  SELECT i.id, i.text, i.is_done, i.completed_at INTO v_check FROM task_checklist_items i
    WHERE i.id = (v_plan->'check'->>'id')::uuid AND i.user_id = p_user_id FOR UPDATE;
  v_ids := ARRAY(SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_plan->'rows') x);
  SELECT jsonb_agg(to_jsonb(i) ORDER BY i.craft_row) INTO v_removed FROM task_checklist_items i
    WHERE i.id = ANY (v_ids) AND i.user_id = p_user_id AND i.craft_part_id = p_part_id AND NOT i.is_done;
  DELETE FROM task_checklist_items WHERE id = ANY (v_ids) AND user_id = p_user_id AND craft_part_id = p_part_id AND NOT is_done;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
  END IF;
  UPDATE task_checklist_items SET is_done = true WHERE id = v_check.id AND user_id = p_user_id AND NOT is_done;
  PERFORM set_config('craft.counter_write', 'on', true);
  INSERT INTO craft_counter_changes (user_id, project_id, kind, part_id, part_ids, segment_id, task_id, section_name, section_key,
    removed_rows, check_item, preview_fingerprint, after_fingerprint)
  VALUES (p_user_id, v_part.project_id, 'reached', p_part_id, ARRAY[p_part_id], (v_plan->'section'->>'segment_id')::uuid,
    (v_plan->'section'->>'task_id')::uuid, v_plan->'section'->>'name', v_plan->'section'->>'key', v_removed,
    jsonb_build_object('id', v_check.id, 'text', v_check.text, 'is_done', v_check.is_done, 'completed_at', v_check.completed_at,
      'total_rows', v_part.total_rows),
    p_fingerprint, craft_reach_piece_fp(p_user_id, p_part_id))
  RETURNING id INTO v_change;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'change_id', v_change, 'removed', v_plan->'rows',
    'check_id', v_check.id, 'partway', v_plan->'partway', 'section', v_plan->'section', 'kept', v_plan->'section'->'ticked',
    'current_row', craft_current_row(p_user_id, p_part_id, v_part.total_rows));
END;
$$;

-- Undo of Mark reached (rule 3). Reads only the stored change. Refused, with nothing changed, when it was already
-- undone, a later change on the piece is still in effect, the step was edited, unticked or deleted, a removed number
-- (or id) is in use, a removed row's task is gone, or the piece changed since: "You've knitted 2 rounds of Top
-- decreases since." (rounds ticked), 'total_changed' (the total was raised), else 'changed_since'. Else every removed row is put back exactly (same id,
-- task, craft_row, words, sort order, units, work type, created_at) and the step is unticked.
CREATE OR REPLACE FUNCTION craft_reach_undo(p_user_id UUID, p_change_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_ch craft_counter_changes%ROWTYPE;
  v_part craft_parts%ROWTYPE;
  v_check RECORD;
  v_rows INTEGER[];
  v_ids UUID[];
  v_knit INTEGER;
  v_where TEXT;
  v_count INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_change_id IS NULL THEN
    RAISE EXCEPTION 'change id is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id AND kind = 'reached';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_CHANGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF v_ch.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_undone', 'change_id', p_change_id);
  END IF;
  PERFORM 1 FROM craft_parts WHERE id = v_ch.part_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'piece_gone', 'change_id', p_change_id);
  END IF;
  v_part := craft_part_lock(p_user_id, v_ch.part_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id FOR UPDATE;
  IF v_ch.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_undone', 'change_id', p_change_id);
  END IF;
  IF EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.id <> v_ch.id AND c.undone_at IS NULL
             AND v_ch.part_id = ANY (c.part_ids) AND (c.created_at, c.id) > (v_ch.created_at, v_ch.id)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'later_change', 'change_id', p_change_id, 'part_id', v_ch.part_id);
  END IF;
  SELECT i.text, i.is_done INTO v_check FROM task_checklist_items i
    WHERE i.id = (v_ch.check_item->>'id')::uuid AND i.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_check.text IS DISTINCT FROM v_ch.check_item->>'text' OR NOT v_check.is_done THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'check_changed', 'change_id', p_change_id, 'part_id', v_ch.part_id);
  END IF;
  v_rows := ARRAY(SELECT (x->>'craft_row')::int FROM jsonb_array_elements(v_ch.removed_rows) x);
  v_ids := ARRAY(SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_ch.removed_rows) x);
  IF EXISTS (SELECT 1 FROM task_checklist_items WHERE (craft_part_id = v_ch.part_id AND craft_row = ANY (v_rows)) OR id = ANY (v_ids)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'number_in_use', 'change_id', p_change_id, 'part_id', v_ch.part_id,
      'rows', to_jsonb(ARRAY(SELECT craft_row FROM task_checklist_items WHERE craft_part_id = v_ch.part_id AND craft_row = ANY (v_rows) ORDER BY craft_row)));
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_ch.removed_rows) x
             WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = (x->>'task_id')::uuid AND t.user_id = p_user_id)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'task_gone', 'change_id', p_change_id, 'part_id', v_ch.part_id);
  END IF;
  IF craft_reach_piece_fp(p_user_id, v_ch.part_id) <> v_ch.after_fingerprint THEN
    SELECT count(*), (array_agg(r.section_name ORDER BY r.craft_row))[1] INTO v_knit, v_where
      FROM craft_counter_rows(p_user_id, v_ch.part_id) r JOIN task_checklist_items i ON i.id = r.item_id
      WHERE i.is_done AND i.completed_at > v_ch.created_at;
    IF v_knit > 0 THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'knitted_since', 'change_id', p_change_id, 'part_id', v_ch.part_id,
        'count', v_knit, 'section_name', v_where);
    END IF;
    -- The total moved since (a raise adds rounds): say so, never "rounds were ticked or saved".
    IF v_ch.check_item ? 'total_rows' AND (v_ch.check_item->>'total_rows')::int IS DISTINCT FROM v_part.total_rows THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'total_changed', 'change_id', p_change_id, 'part_id', v_ch.part_id,
        'total', v_part.total_rows, 'was', (v_ch.check_item->>'total_rows')::int);
    END IF;
    RETURN jsonb_build_object('status', 'refused', 'reason', 'changed_since', 'change_id', p_change_id, 'part_id', v_ch.part_id);
  END IF;
  INSERT INTO task_checklist_items SELECT * FROM jsonb_populate_recordset(NULL::task_checklist_items, v_ch.removed_rows);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  UPDATE task_checklist_items SET is_done = false WHERE id = (v_ch.check_item->>'id')::uuid AND user_id = p_user_id AND is_done
    AND NOT COALESCE((v_ch.check_item->>'is_done')::boolean, false);
  PERFORM set_config('craft.counter_write', 'on', true);
  UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE id = v_ch.id AND user_id = p_user_id;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'change_id', p_change_id, 'part_id', v_ch.part_id, 'restored', v_count,
    'current_row', craft_current_row(p_user_id, v_ch.part_id, v_part.total_rows));
END;
$$;

-- ── Check round labels… (rules 4 / 4b), per section ─────────────────────────
-- On 'straight' / NULL pieces only ('label' pieces are never changed; a 'label' row that doesn't read as its number is
-- only reported). A section is listed when a leading "Rnd/Round/Row N" (any case, a number, not a leading range) on one
-- of its rows differs from that row's counted number in the section (craft_counter_rows.pos), or when it is already
-- kept as the pattern's numbers (read-only). Each listed section has two opt-in choices, nothing preselected:
--   fix  : each such label gets its counted number (only the digits change; the word, its case, the separator and the
--          rest stay; rows with no number are left alone);
--   keep : the section is stored as numbered by the pattern (craft_section_starts.numbering = 'pattern'); no words
--          change. Offered only when every row has a leading label that is not a range, the labels run on one after
--          another in order (start, start+1, …) and the first is the stored start (a section with no stored start gets
--          one from its first label, rule 'label_text'). A damaged "Rnd 50…55" also passes this test, which is why it
--          is the person's opt-in and never automatic.
-- A section with a range row ("Rnd 2–3") is offered neither (its counted number would be wrong for the rows after it).
-- Each section carries its own fingerprint (row ids, craft_rows and words, the numbering and the stored start).
CREATE OR REPLACE FUNCTION craft_relabel_plan(p_user_id UUID, p_project_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_sections JSONB;
  v_mismatch JSONB;
  v_fp TEXT;
BEGIN
  PERFORM 1 FROM craft_projects WHERE project_id = p_project_id AND user_id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  WITH r AS (
    -- craft_counter_label: the one label rule (any case, 075's white space, a leading range is no plain label).
    SELECT p.id AS part_id, p.name AS part_name, p.sort_order AS part_sort, p.row_numbering, x.*, lb.head, lb.num, lb.rest, lb.ranged
    FROM craft_parts p CROSS JOIN LATERAL craft_counter_rows(p_user_id, p.id) x CROSS JOIN LATERAL craft_counter_label(x.text) lb
    WHERE p.project_id = p_project_id AND p.user_id = p_user_id
  ), f AS (
    SELECT r.*, (r.num IS NOT NULL) AS labelled,
      first_value(r.num) OVER (PARTITION BY r.part_id, r.section_key ORDER BY r.pos) AS fl
    FROM r WHERE r.row_numbering IS DISTINCT FROM 'label'
  ), s AS (
    SELECT f.part_id, f.section_key, min(f.part_name) AS part_name, min(f.part_sort) AS part_sort, min(f.section_name) AS section_name,
      (array_agg(f.segment_id ORDER BY f.pos))[1] AS segment_id, (array_agg(f.task_id ORDER BY f.pos))[1] AS task_id,
      (array_agg(f.item_id ORDER BY f.pos))[1] AS first_item_id, min(f.craft_row) AS first_row,
      min(f.count_n) AS cnt, bool_or(f.numbering = 'pattern') AS is_pattern, min(f.start_number) AS start_number,
      bool_or(f.ranged) AS has_range,
      bool_and(f.labelled AND NOT f.ranged) AS all_labelled,
      bool_or(f.labelled AND NOT f.ranged AND f.num <> f.pos) AS mismatch,
      COALESCE(bool_and(f.labelled AND NOT f.ranged AND f.num = f.fl + f.pos - 1), false) AS running,
      min(f.fl) AS first_label,
      max(CASE WHEN f.labelled AND NOT f.ranged THEN f.num END) AS last_label,
      jsonb_agg(f.item_id ORDER BY f.pos) AS item_ids,
      jsonb_agg(jsonb_build_object('id', f.item_id, 'row', f.craft_row, 'n', f.pos, 'before', f.text,
        'after', CASE WHEN f.labelled AND NOT f.ranged AND f.num <> f.pos THEN f.head || f.pos::text || f.rest END,
        'from_label', CASE WHEN f.labelled THEN f.head || f.num::text END, 'to_label', CASE WHEN f.labelled THEN f.head || f.pos::text END)
        ORDER BY f.pos) AS rows,
      encode(sha256(convert_to(concat_ws(E'\n',
        'craft-relabel-v2|' || f.part_id::text || '|' || f.section_key,
        (array_agg(CASE WHEN f.numbering = 'pattern' THEN 'pattern' ELSE 'counted' END))[1] || '|' || COALESCE(min(f.start_number)::text, ''),
        string_agg(format('r|%s|%s|%s', f.item_id, f.craft_row, encode(sha256(convert_to(f.text, 'UTF8')), 'hex')), E'\n' ORDER BY f.pos)
      ), 'UTF8')), 'hex') AS fingerprint
    FROM f GROUP BY f.part_id, f.section_key
  ), t AS (
    SELECT s.*, (SELECT count(*) FROM jsonb_array_elements(s.rows) x WHERE x->>'after' IS NOT NULL) AS n_changes,
      CASE WHEN s.is_pattern THEN 'pattern_stored' WHEN s.has_range THEN 'range' WHEN NOT s.all_labelled THEN 'not_all_labelled'
        WHEN NOT s.running THEN 'not_in_order' WHEN s.start_number IS NOT NULL AND s.start_number <> s.first_label THEN 'start_differs'
        WHEN s.first_label < 1 OR s.first_label + s.cnt - 1 > 2000000000 THEN 'out_of_range' END AS keep_reason
    FROM s WHERE s.is_pattern OR s.mismatch
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'key', t.section_key, 'part_id', t.part_id, 'part_name', t.part_name, 'section_name', t.section_name,
      'segment_id', t.segment_id, 'task_id', t.task_id, 'first_item_id', t.first_item_id, 'first_row', t.first_row,
      'count', t.cnt, 'numbering', CASE WHEN t.is_pattern THEN 'pattern' ELSE 'counted' END, 'start_number', t.start_number,
      'state', CASE WHEN t.is_pattern THEN 'kept' ELSE 'offer' END, 'has_range', t.has_range,
      'first_label', t.first_label, 'last_label', t.last_label,
      'fix', jsonb_build_object('available', NOT t.is_pattern AND NOT t.has_range AND t.n_changes > 0,
        'reason', CASE WHEN t.is_pattern THEN 'pattern_stored' WHEN t.has_range THEN 'range' END,
        'changes', CASE WHEN t.is_pattern OR t.has_range THEN '[]'::jsonb
          ELSE (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM jsonb_array_elements(t.rows) x WHERE x->>'after' IS NOT NULL) END),
      'keep', jsonb_build_object('available', t.keep_reason IS NULL, 'reason', t.keep_reason,
        'start', t.first_label, 'last', CASE WHEN t.keep_reason IS NULL THEN t.first_label + t.cnt - 1 END),
      'item_ids', t.item_ids, 'fingerprint', t.fingerprint) ORDER BY t.part_sort, t.part_id, t.first_row), '[]'::jsonb)
  INTO v_sections FROM t;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', f.item_id, 'part_id', f.part_id, 'part_name', f.part_name, 'row', f.craft_row,
      'label', f.num) ORDER BY f.part_sort, f.part_id, f.craft_row), '[]'::jsonb)
  INTO v_mismatch
  FROM (
    SELECT p.id AS part_id, p.name AS part_name, p.sort_order AS part_sort, x.item_id, x.craft_row, x.n, lb.num, lb.ranged
    FROM craft_parts p CROSS JOIN LATERAL craft_counter_rows(p_user_id, p.id) x CROSS JOIN LATERAL craft_counter_label(x.text) lb
    WHERE p.project_id = p_project_id AND p.user_id = p_user_id AND p.row_numbering = 'label'
  ) f
  WHERE f.num IS NOT NULL AND f.num <> f.n AND NOT f.ranged;
  v_fp := encode(sha256(convert_to(concat_ws(E'\n', 'craft-relabel-plan-v2|' || p_project_id::text,
    COALESCE((SELECT string_agg(x->>'part_id' || '|' || (x->>'key') || '|' || (x->>'fingerprint'), E'\n' ORDER BY x->>'part_id', x->>'key')
      FROM jsonb_array_elements(v_sections) x), '')), 'UTF8')), 'hex');
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'sections', v_sections, 'label_mismatches', v_mismatch, 'fingerprint', v_fp);
END;
$$;

-- True when every choice ({ part_id, key, action, fingerprint }) names a listed section whose fingerprint is the one
-- the person previewed and whose action (fix | keep) is offered. One that is not makes the whole commit 'stale'.
CREATE OR REPLACE FUNCTION craft_relabel_verify(p_plan JSONB, p_choices JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_choices) c
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_plan->'sections') s
      WHERE s->>'part_id' = c->>'part_id' AND s->>'key' = c->>'key' AND s->>'fingerprint' = c->>'fingerprint'
        AND ((c->>'action' = 'fix' AND (s->'fix'->>'available')::boolean) OR (c->>'action' = 'keep' AND (s->'keep'->>'available')::boolean))));
$$;

-- Every task of the project's pieces (rows and segments) FOR NO KEY UPDATE in id order, then the craft project FOR NO
-- KEY UPDATE, then the pieces FOR UPDATE in id order (074's craft_frog order; craft_part_lock's for one piece).
CREATE OR REPLACE FUNCTION craft_relabel_lock(p_user_id UUID, p_project_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_tasks UUID[];
BEGIN
  SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[]) INTO v_tasks FROM (
    SELECT i.task_id AS x FROM task_checklist_items i JOIN craft_parts p ON p.id = i.craft_part_id
      WHERE p.project_id = p_project_id AND p.user_id = p_user_id AND i.user_id = p_user_id
    UNION
    SELECT s.task_id FROM craft_segments s JOIN craft_parts p ON p.id = s.part_id
      WHERE p.project_id = p_project_id AND p.user_id = p_user_id AND s.task_id IS NOT NULL
  ) t;
  PERFORM work_sessions_lock_tasks(p_user_id, v_tasks);
  PERFORM 1 FROM craft_projects WHERE project_id = p_project_id AND user_id = p_user_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM craft_parts WHERE project_id = p_project_id AND user_id = p_user_id ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM task_checklist_items i JOIN craft_parts p ON p.id = i.craft_part_id
             WHERE p.project_id = p_project_id AND p.user_id = p_user_id AND NOT (i.task_id = ANY (v_tasks))) THEN
    RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION craft_relabel_preview(p_user_id UUID, p_project_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'project id is required' USING ERRCODE = '22023';
  END IF;
  RETURN craft_relabel_plan(p_user_id, p_project_id);
END;
$$;

-- The choices: p_choices is [{ part_id, key, action: 'fix' | 'keep', fingerprint }]. Under the lock the plan is rebuilt;
-- any choice whose section is gone, whose fingerprint differs or whose action is not offered makes the whole commit
-- { status: 'stale' } with nothing changed; a commit whose every choice is already in effect is { status: 'duplicate' }
-- (one already in effect beside a new one is 'stale', fix round 3). Then, one change per
-- chosen section: fix rewrites that section's words (kind 'relabel'), keep stores 'pattern' for it (kind 'numbers').
-- Sections not chosen are untouched.
DROP FUNCTION IF EXISTS craft_relabel(UUID, UUID, TEXT);
CREATE OR REPLACE FUNCTION craft_relabel(p_user_id UUID, p_project_id UUID, p_choices JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_plan JSONB;
  v_c JSONB;
  v_s JSONB;
  v_dups UUID[];
  v_ids UUID[];
  v_count INTEGER;
  v_change UUID;
  v_out JSONB := '[]'::jsonb;
  v_changed INTEGER;
  v_rel JSONB;
  v_start INTEGER;
  v_updated INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_project_id IS NULL OR p_choices IS NULL OR jsonb_typeof(p_choices) <> 'array' OR jsonb_array_length(p_choices) = 0
     OR jsonb_array_length(p_choices) > 200 THEN
    RAISE EXCEPTION 'project id and at least one choice are required' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_choices) c
             WHERE jsonb_typeof(c) <> 'object' OR c->>'part_id' !~ '^[0-9a-f-]{36}$' OR COALESCE(c->>'key', '') = ''
               OR c->>'action' NOT IN ('fix', 'keep') OR COALESCE(c->>'fingerprint', '') !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'each choice needs a section, fix or keep, and its preview fingerprint' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT (c->>'part_id') || (c->>'key')) FROM jsonb_array_elements(p_choices) c) <> jsonb_array_length(p_choices) THEN
    RAISE EXCEPTION 'one choice per section' USING ERRCODE = '22023';
  END IF;
  PERFORM craft_relabel_lock(p_user_id, p_project_id);
  -- Fix round 3: 'duplicate' (a quiet success) only when EVERY chosen section is already applied exactly as asked (same
  -- piece, section, action and preview fingerprint, not undone): a retry of the same commit. A mix of applied and new
  -- (another screen applied one of them first) is refused whole as 'stale' with the fresh plan, nothing changed, so the
  -- other sections are never skipped behind a "Saved".
  SELECT array_agg(d.id ORDER BY c.ord) INTO v_dups
    FROM jsonb_array_elements(p_choices) WITH ORDINALITY AS c(x, ord)
    JOIN LATERAL (SELECT cc.id FROM craft_counter_changes cc
      WHERE cc.user_id = p_user_id AND cc.project_id = p_project_id AND cc.undone_at IS NULL
        AND cc.kind = CASE WHEN c.x->>'action' = 'fix' THEN 'relabel' ELSE 'numbers' END
        AND cc.preview_fingerprint = c.x->>'fingerprint' AND cc.part_id = (c.x->>'part_id')::uuid AND cc.section_key = c.x->>'key'
      LIMIT 1) d ON true;
  IF COALESCE(array_length(v_dups, 1), 0) = jsonb_array_length(p_choices) THEN
    RETURN jsonb_build_object('status', 'duplicate', 'project_id', p_project_id, 'change_id', v_dups[1], 'change_ids', to_jsonb(v_dups));
  ELSIF COALESCE(array_length(v_dups, 1), 0) > 0 THEN
    RETURN jsonb_build_object('status', 'stale', 'reason', 'partly_applied', 'project_id', p_project_id, 'plan', craft_relabel_plan(p_user_id, p_project_id));
  END IF;
  v_plan := craft_relabel_plan(p_user_id, p_project_id);
  IF NOT craft_relabel_verify(v_plan, p_choices) THEN
    RETURN jsonb_build_object('status', 'stale', 'project_id', p_project_id, 'plan', v_plan);
  END IF;
  -- The plan was read without row locks, and a plain checklist edit (the checklist PATCH route takes no piece or task
  -- lock) can be open on one of the chosen sections' rows. Lock those rows in id order (after craft_relabel_lock's tasks,
  -- project and pieces), then read the plan again: an edit that committed meanwhile changes the section's fingerprint and
  -- the whole commit is refused as stale; a row nobody can touch any more cannot change before the writes below.
  v_ids := ARRAY(SELECT DISTINCT y::uuid FROM jsonb_array_elements(p_choices) c
    JOIN jsonb_array_elements(v_plan->'sections') s ON s->>'part_id' = c->>'part_id' AND s->>'key' = c->>'key'
    CROSS JOIN LATERAL jsonb_array_elements_text(s->'item_ids') y);
  PERFORM 1 FROM task_checklist_items i WHERE i.user_id = p_user_id AND i.id = ANY (v_ids) ORDER BY i.id FOR NO KEY UPDATE;
  v_plan := craft_relabel_plan(p_user_id, p_project_id);
  IF NOT craft_relabel_verify(v_plan, p_choices) THEN
    RETURN jsonb_build_object('status', 'stale', 'project_id', p_project_id, 'plan', v_plan);
  END IF;
  PERFORM set_config('craft.counter_write', 'on', true);
  FOR v_c IN SELECT x FROM jsonb_array_elements(p_choices) x ORDER BY x->>'part_id', x->>'key' LOOP
    SELECT s INTO v_s FROM jsonb_array_elements(v_plan->'sections') s WHERE s->>'part_id' = v_c->>'part_id' AND s->>'key' = v_c->>'key';
    IF v_c->>'action' = 'fix' THEN
      UPDATE task_checklist_items i SET text = x->>'after'
        FROM jsonb_array_elements(v_s->'fix'->'changes') x
        WHERE i.id = (x->>'id')::uuid AND i.user_id = p_user_id AND i.text = x->>'before';
      GET DIAGNOSTICS v_count = ROW_COUNT;
      IF v_count <> jsonb_array_length(v_s->'fix'->'changes') THEN
        RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
      END IF;
      v_changed := v_count;
      SELECT jsonb_agg(jsonb_build_object('id', x->'id', 'part_id', v_s->'part_id', 'before', x->'before', 'after', x->'after'))
        INTO v_rel FROM jsonb_array_elements(v_s->'fix'->'changes') x;
      INSERT INTO craft_counter_changes (user_id, project_id, kind, part_id, part_ids, segment_id, task_id, section_name, section_key,
        relabels, preview_fingerprint, after_fingerprint)
      VALUES (p_user_id, p_project_id, 'relabel', (v_s->>'part_id')::uuid, ARRAY[(v_s->>'part_id')::uuid],
        (v_s->>'segment_id')::uuid, (v_s->>'task_id')::uuid, v_s->>'section_name', v_s->>'key', v_rel, v_c->>'fingerprint',
        craft_reach_piece_fp(p_user_id, (v_s->>'part_id')::uuid))
      RETURNING id INTO v_change;
    ELSE
      v_start := (v_s->'keep'->>'start')::int;
      UPDATE craft_section_starts st SET numbering = 'pattern'
        WHERE st.user_id = p_user_id AND st.part_id = (v_s->>'part_id')::uuid AND st.numbering <> 'pattern'
          AND ((v_s->>'segment_id' IS NOT NULL AND st.segment_id = (v_s->>'segment_id')::uuid)
            OR (v_s->>'segment_id' IS NULL AND st.segment_id IS NULL AND st.task_id = (v_s->>'task_id')::uuid));
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      IF v_updated = 0 THEN
        -- A section with no stored start (a piece set up after 083) records one from its first label.
        INSERT INTO craft_section_starts (user_id, project_id, part_id, segment_id, task_id, first_item_id, first_row, start_number, rule, numbering)
        VALUES (p_user_id, p_project_id, (v_s->>'part_id')::uuid, (v_s->>'segment_id')::uuid, (v_s->>'task_id')::uuid,
          (v_s->>'first_item_id')::uuid, (v_s->>'first_row')::int, v_start, 'label_text', 'pattern');
      END IF;
      v_changed := (v_s->>'count')::int;
      INSERT INTO craft_counter_changes (user_id, project_id, kind, part_id, part_ids, segment_id, task_id, section_name, section_key,
        numbers, preview_fingerprint, after_fingerprint)
      VALUES (p_user_id, p_project_id, 'numbers', (v_s->>'part_id')::uuid, ARRAY[(v_s->>'part_id')::uuid],
        (v_s->>'segment_id')::uuid, (v_s->>'task_id')::uuid, v_s->>'section_name', v_s->>'key',
        jsonb_build_object('start_number', v_start, 'count', (v_s->>'count')::int, 'last_number', (v_s->'keep'->>'last')::int, 'added_start', v_updated = 0),
        v_c->>'fingerprint', craft_reach_piece_fp(p_user_id, (v_s->>'part_id')::uuid))
      RETURNING id INTO v_change;
    END IF;
    v_out := v_out || jsonb_build_object('change_id', v_change, 'kind', CASE WHEN v_c->>'action' = 'fix' THEN 'relabel' ELSE 'numbers' END,
      'action', v_c->>'action', 'part_id', v_s->'part_id', 'key', v_s->'key', 'section_name', v_s->'section_name', 'changed', v_changed,
      'changes', CASE WHEN v_c->>'action' = 'fix' THEN v_s->'fix'->'changes' ELSE '[]'::jsonb END,
      'start', v_s->'keep'->'start', 'last', v_s->'keep'->'last');
  END LOOP;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'project_id', p_project_id, 'changes', v_out);
END;
$$;

-- Undo of one section's label fix or kept numbers: from the stored change. Refused when it was already undone, or a later
-- change on the same section of the same piece is still in effect. Label fix: all rows or none (any row gone or no longer
-- reading as the fix left it refuses the whole Undo). Kept numbers: the section goes back to being counted in the
-- section; no words change (its stored start stays, as it was).
CREATE OR REPLACE FUNCTION craft_relabel_undo(p_user_id UUID, p_change_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_ch craft_counter_changes%ROWTYPE;
  v_bad JSONB;
  v_count INTEGER;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_change_id IS NULL THEN
    RAISE EXCEPTION 'change id is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id AND kind IN ('relabel', 'numbers');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CRAFT_CHANGE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF v_ch.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_undone', 'change_id', p_change_id);
  END IF;
  PERFORM craft_relabel_lock(p_user_id, v_ch.project_id);
  SELECT * INTO v_ch FROM craft_counter_changes WHERE id = p_change_id AND user_id = p_user_id FOR UPDATE;
  IF v_ch.undone_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'already_undone', 'change_id', p_change_id);
  END IF;
  IF EXISTS (SELECT 1 FROM craft_counter_changes c WHERE c.user_id = p_user_id AND c.id <> v_ch.id AND c.undone_at IS NULL
             AND c.part_id = v_ch.part_id AND c.section_key IS NOT DISTINCT FROM v_ch.section_key
             AND (c.created_at, c.id) > (v_ch.created_at, v_ch.id)) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'later_change', 'change_id', p_change_id, 'section_name', v_ch.section_name);
  END IF;
  IF v_ch.kind = 'relabel' THEN
    -- Lock the fixed rows (id order, after craft_relabel_lock's tasks, project and pieces) before reading their words: a
    -- plain text edit held open on one of them is waited for, and the check below then reads what it committed. Without
    -- this the check could pass on the old words and the UPDATE skip the edited row, leaving five of six restored and the
    -- change marked undone.
    PERFORM 1 FROM task_checklist_items i
      WHERE i.user_id = p_user_id AND i.id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_ch.relabels) x)
      ORDER BY i.id FOR NO KEY UPDATE;
    SELECT COALESCE(jsonb_agg(x->'id'), '[]'::jsonb) INTO v_bad FROM jsonb_array_elements(v_ch.relabels) x
      WHERE NOT EXISTS (SELECT 1 FROM task_checklist_items i WHERE i.id = (x->>'id')::uuid AND i.user_id = p_user_id AND i.text = x->>'after');
    IF jsonb_array_length(v_bad) > 0 THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'text_changed', 'change_id', p_change_id, 'section_name', v_ch.section_name, 'items', v_bad);
    END IF;
    UPDATE task_checklist_items i SET text = x->>'before'
      FROM jsonb_array_elements(v_ch.relabels) x
      WHERE i.id = (x->>'id')::uuid AND i.user_id = p_user_id AND i.text = x->>'after';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    -- All or none: the full stored set is restored, or this transaction (and the "undone" mark) is rolled back.
    IF v_count <> jsonb_array_length(v_ch.relabels) THEN
      RAISE EXCEPTION 'CRAFT_BUSY: the rows changed while saving; try again' USING ERRCODE = '40001';
    END IF;
  ELSE
    PERFORM set_config('craft.counter_write', 'on', true);
    UPDATE craft_section_starts st SET numbering = 'counted'
      WHERE st.user_id = p_user_id AND st.part_id = v_ch.part_id AND st.numbering = 'pattern'
        AND ((v_ch.segment_id IS NOT NULL AND st.segment_id = v_ch.segment_id)
          OR (v_ch.segment_id IS NULL AND st.segment_id IS NULL AND st.task_id = v_ch.task_id));
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 1 THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'numbers_changed', 'change_id', p_change_id, 'section_name', v_ch.section_name);
    END IF;
  END IF;
  PERFORM set_config('craft.counter_write', 'on', true);
  UPDATE craft_counter_changes SET undone_at = clock_timestamp() WHERE id = v_ch.id AND user_id = p_user_id;
  PERFORM set_config('craft.counter_write', '', true);
  RETURN jsonb_build_object('status', 'ok', 'change_id', p_change_id, 'kind', v_ch.kind, 'part_id', v_ch.part_id, 'section_name', v_ch.section_name, 'restored', v_count);
END;
$$;

-- ── 2. craft_set_total: raise only (rule 5) ─────────────────────────────────
-- Same 7-argument signature as 074 (CREATE OR REPLACE keeps its grants; the S2 four-argument call still resolves).
-- Raising is 074's code unchanged: the new rows go right after the part's last row (p_how NULL / 'after_row'; a step
-- right after it with no p_how is refused 'where') or after every item of that task ('after_steps'), labelled with
-- their number, with the part's stitch count (else the last row's units) and the given work type (else the last
-- row's); the last segment grows and the part becomes the screen's part. Lowering is retired: any p_total below the
-- part's total is { status: 'refused', reason: 'lowering_retired' } and nothing changes (Mark reached replaces it). No
-- row's words or numbers are ever rewritten here. 'take_back' stays an accepted value only so a retired call gets that
-- plain refusal; with a raise it is still 22023.
CREATE OR REPLACE FUNCTION craft_set_total(p_user_id UUID, p_part_id UUID, p_total INTEGER, p_expected_total INTEGER,
  p_text TEXT DEFAULT NULL, p_work_type TEXT DEFAULT NULL, p_how TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
DECLARE
  v_part craft_parts%ROWTYPE;
  v_last RECORD;
  v_word TEXT;
  v_sep TEXT;
  v_text TEXT := NULLIF(btrim(regexp_replace(COALESCE(p_text, ''), '^[ \t]*(Row|Rnd|Round)[ \t]+[0-9]+[ \t]*([·:–-][ \t]*)?', '')), '');
  v_type TEXT;
  v_sort INTEGER;
  v_added INTEGER := 0;
  v_steps JSONB;
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  IF p_part_id IS NULL OR p_total IS NULL OR p_expected_total IS NULL THEN
    RAISE EXCEPTION 'part id, total and expected total are required' USING ERRCODE = '22023';
  END IF;
  IF p_total NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'total must be 1 to 2000' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_text) > 200 THEN
    RAISE EXCEPTION 'the text for new rows must be 200 characters or fewer' USING ERRCODE = '22023';
  END IF;
  IF p_how IS NOT NULL AND p_how NOT IN ('after_row', 'after_steps', 'take_back') THEN
    RAISE EXCEPTION 'how must be after_row, after_steps or take_back' USING ERRCODE = '22023';
  END IF;
  v_part := craft_part_lock(p_user_id, p_part_id);
  -- 083 (rule 5): lowering is retired; nothing changes.
  IF p_total < v_part.total_rows THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'lowering_retired', 'part_id', p_part_id, 'total', v_part.total_rows);
  END IF;
  IF v_part.total_rows <> p_expected_total THEN
    RETURN jsonb_build_object('status', 'stale', 'part_id', p_part_id, 'total', v_part.total_rows);
  END IF;
  IF p_total = v_part.total_rows THEN
    RETURN jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'total', p_total, 'added', 0, 'removed', 0, 'renumbered', 0, 'dropped', '[]'::jsonb);
  END IF;

  IF p_how = 'take_back' AND p_total > v_part.total_rows THEN
    RAISE EXCEPTION 'take_back only lowers a total; after_row and after_steps only raise one' USING ERRCODE = '22023';
  END IF;

  IF p_total > v_part.total_rows THEN
    SELECT i.id, i.task_id, i.text, i.work_type, i.unit_count, i.craft_row, i.sort_order INTO v_last FROM task_checklist_items i
      WHERE i.craft_part_id = p_part_id AND i.user_id = p_user_id ORDER BY i.craft_row DESC LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'no_rows', 'part_id', p_part_id, 'total', v_part.total_rows);
    END IF;
    v_word := COALESCE((regexp_match(v_last.text, '^(Row|Rnd|Round)[ \t]+[0-9]'))[1], CASE WHEN v_part.row_word = 'round' THEN 'Round' ELSE 'Row' END);
    v_sep := COALESCE((regexp_match(v_last.text, '^(?:Row|Rnd|Round)[ \t]+[0-9]+(?:[ \t]+\(est\.\))?([ \t]*[·:–-][ \t]*)[^ \t]'))[1], ' · ');
    v_type := COALESCE(NULLIF(btrim(p_work_type), ''), v_last.work_type);
    IF p_how IS NULL THEN
      -- FR5: an unticked step right after the last row (before the task's next row; a band's "Count …" item is the
      -- band close's, not a step): the caller must say before or after it.
      SELECT COALESCE(jsonb_agg(s.text ORDER BY s.sort_order, s.id), '[]'::jsonb) INTO v_steps FROM task_checklist_items s
        WHERE s.task_id = v_last.task_id AND s.user_id = p_user_id AND s.craft_part_id IS NULL AND NOT s.is_done
          AND (s.sort_order, s.id) > (v_last.sort_order, v_last.id)
          AND NOT EXISTS (SELECT 1 FROM task_checklist_items r WHERE r.task_id = v_last.task_id AND r.user_id = p_user_id
                          AND r.craft_part_id IS NOT NULL AND (r.sort_order, r.id) > (v_last.sort_order, v_last.id) AND (r.sort_order, r.id) < (s.sort_order, s.id))
          AND NOT (s.text ~* '^[[:space:]]*count' AND EXISTS (SELECT 1 FROM craft_segments g
                   WHERE g.task_id = s.task_id AND g.user_id = p_user_id AND g.close_check));
      IF jsonb_array_length(v_steps) > 0 THEN
        RETURN jsonb_build_object('status', 'refused', 'reason', 'where', 'steps', v_steps, 'after_row', v_last.craft_row,
          'part_id', p_part_id, 'total', v_part.total_rows);
      END IF;
    END IF;
    IF p_how = 'after_steps' THEN
      SELECT COALESCE(max(sort_order), 0) INTO v_sort FROM task_checklist_items WHERE task_id = v_last.task_id AND user_id = p_user_id;
    ELSE
      -- Right after the last row: the task's items after it move down to make room (their order is kept).
      v_sort := COALESCE(v_last.sort_order, 0);
      UPDATE task_checklist_items SET sort_order = sort_order + (p_total - v_part.total_rows)
        WHERE task_id = v_last.task_id AND user_id = p_user_id AND sort_order > v_sort;
    END IF;
    INSERT INTO task_checklist_items (user_id, task_id, text, is_done, sort_order, unit_count, work_type, craft_part_id, craft_row)
    SELECT p_user_id, v_last.task_id, v_word || ' ' || n || COALESCE(v_sep || v_text, ''), false, v_sort + (n - v_part.total_rows),
      COALESCE(v_part.stitch_count, v_last.unit_count), v_type, p_part_id, n
      FROM generate_series(v_part.total_rows + 1, p_total) AS n;
    GET DIAGNOSTICS v_added = ROW_COUNT;
    UPDATE craft_segments SET to_row = p_total
      WHERE id = (SELECT id FROM craft_segments WHERE part_id = p_part_id AND user_id = p_user_id AND to_row >= v_last.craft_row
                  ORDER BY to_row DESC, sort_order DESC, id DESC LIMIT 1);
    UPDATE craft_projects SET active_part_id = p_part_id
      WHERE project_id = v_part.project_id AND user_id = p_user_id AND active_part_id IS DISTINCT FROM p_part_id;
  END IF;
  UPDATE craft_parts SET total_rows = p_total WHERE id = p_part_id AND user_id = p_user_id;
  RETURN jsonb_build_object('status', 'ok', 'part_id', p_part_id, 'total', p_total, 'previous_total', v_part.total_rows,
    'added', v_added, 'removed', 0, 'renumbered', 0, 'dropped', '[]'::jsonb,
    'current_row', craft_current_row(p_user_id, p_part_id, p_total));
END;
$$;

-- ── Rights ─────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION craft_counter_rows(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_counter_label(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach_measure(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach_words(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach_plan(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach_piece_fp(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach_preview(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_reach_undo(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_relabel_plan(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_relabel_lock(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_relabel_preview(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_relabel(UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_relabel_verify(JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_relabel_undo(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_counter_changes_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION craft_section_starts_guard() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_counter_rows(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_counter_label(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach_measure(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach_words(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach_plan(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach_piece_fp(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach_preview(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_reach_undo(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_relabel_plan(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_relabel_lock(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_relabel_preview(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_relabel(UUID, UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_relabel_verify(JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_relabel_undo(UUID, UUID) TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';
