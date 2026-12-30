-- 088: what Baseline last put in each Ravelry field, and what is waiting to go (Ravelry 2b Release A, Baseline
-- 7a6176f8; docs/ravelry-2b.md). Additive: two tables, three functions, three triggers. No existing table, column, row,
-- function or policy changes, and nothing old is queued (no backfill): a field starts with its first edit after this.
--
--  1. craft_ravelry_sync: one row per linked Ravelry project and field (needles, gauge, notes). It says where the field
--     stands (idle, waiting, failed, changed, ask), what Baseline last put there (sent), how Ravelry showed the field
--     after that (seen), what a send that is not yet checked is putting (sending), and what the needles line was before
--     the first edit that has not gone yet (was). note_ids are the craft notes Baseline carries to Ravelry: only notes
--     added (or changed) since this migration. For notes, was holds the piece of each carried note that was removed.
--     craft_ravelry_claims: one row while a send to a Ravelry project runs, whichever craft project it comes from. Only
--     the run that holds its token may write there, and only that run lets it go (until: when a cut-off run's ends).
--  2. craft_ravelry_target: which Ravelry project an edit belongs to. A note on a piece: that piece's link, else the
--     whole project's. Everything else: the whole project's link, else the only link there is. NULL: nowhere. A link
--     whose piece is gone (Reset, or the piece removed) never becomes the whole project's.
--  3. craft_ravelry_mark (triggers on craft_projects.gear / row_gauge and on craft_notes): an edit marks its field as
--     waiting in the same transaction as the edit, whoever made it (the screen or an assistant). It never stops the
--     edit: if marking fails, or would wait more than a second for a lock, the edit is still saved. Unlinked projects
--     are never marked, and a carried note marks only the Ravelry project its piece is linked to now.
--  4. craft_set_gear_from_ravelry: the import's own write of the needles line ("Use Ravelry's"). It is not an edit, so
--     it marks nothing, and it settles what was waiting for needles and gauge.
--
-- Order: 088 before the app. The live app on 088 works as before (edits are marked and wait; nothing sends them).
-- Re-running is safe. Rollback: supabase/rollbacks/088_craft_ravelry_edits.down.sql (app first).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS craft_ravelry_sync (
  project_id UUID NOT NULL REFERENCES craft_projects(project_id) ON DELETE CASCADE,
  ravelry_id BIGINT NOT NULL CHECK (ravelry_id > 0),
  field TEXT NOT NULL CHECK (field IN ('needles', 'gauge', 'notes')),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('idle', 'waiting', 'failed', 'changed', 'ask')),
  rev INTEGER NOT NULL DEFAULT 1,
  edited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  was JSONB,
  note_ids UUID[] NOT NULL DEFAULT '{}',
  sent JSONB,
  seen JSONB,
  sending JSONB,
  answer JSONB,
  accept JSONB,
  detail JSONB,
  warning JSONB,
  tries INTEGER NOT NULL DEFAULT 0 CHECK (tries >= 0),
  next_try_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, ravelry_id, field)
);
COMMENT ON TABLE craft_ravelry_sync IS
  'Ravelry 2b (088): per linked Ravelry project and field, what Baseline last put there and what is waiting to go.';

ALTER TABLE craft_ravelry_sync ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own craft_ravelry_sync" ON craft_ravelry_sync;
DROP POLICY IF EXISTS "Users can insert own craft_ravelry_sync" ON craft_ravelry_sync;
DROP POLICY IF EXISTS "Users can update own craft_ravelry_sync" ON craft_ravelry_sync;
DROP POLICY IF EXISTS "Users can delete own craft_ravelry_sync" ON craft_ravelry_sync;
CREATE POLICY "Users can view own craft_ravelry_sync" ON craft_ravelry_sync FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own craft_ravelry_sync" ON craft_ravelry_sync FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own craft_ravelry_sync" ON craft_ravelry_sync FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own craft_ravelry_sync" ON craft_ravelry_sync FOR DELETE USING (auth.uid() = user_id);
REVOKE ALL ON craft_ravelry_sync FROM anon, PUBLIC, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON craft_ravelry_sync TO authenticated, service_role;
DROP TRIGGER IF EXISTS trg_craft_ravelry_sync_updated ON craft_ravelry_sync;
CREATE TRIGGER trg_craft_ravelry_sync_updated BEFORE UPDATE ON craft_ravelry_sync FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_craft_ravelry_sync_ownership ON craft_ravelry_sync;
CREATE TRIGGER trg_craft_ravelry_sync_ownership BEFORE INSERT OR UPDATE ON craft_ravelry_sync FOR EACH ROW EXECUTE FUNCTION craft_check_ownership();

CREATE TABLE IF NOT EXISTS craft_ravelry_claims (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ravelry_id BIGINT NOT NULL CHECK (ravelry_id > 0),
  token UUID NOT NULL,
  until TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, ravelry_id)
);
COMMENT ON TABLE craft_ravelry_claims IS
  'Ravelry 2b (088): the send now running to a Ravelry project. One at a time, whichever craft project it comes from.';
ALTER TABLE craft_ravelry_claims ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view own craft_ravelry_claims" ON craft_ravelry_claims;
DROP POLICY IF EXISTS "Users can insert own craft_ravelry_claims" ON craft_ravelry_claims;
DROP POLICY IF EXISTS "Users can update own craft_ravelry_claims" ON craft_ravelry_claims;
DROP POLICY IF EXISTS "Users can delete own craft_ravelry_claims" ON craft_ravelry_claims;
CREATE POLICY "Users can view own craft_ravelry_claims" ON craft_ravelry_claims FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own craft_ravelry_claims" ON craft_ravelry_claims FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own craft_ravelry_claims" ON craft_ravelry_claims FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own craft_ravelry_claims" ON craft_ravelry_claims FOR DELETE USING (auth.uid() = user_id);
REVOKE ALL ON craft_ravelry_claims FROM anon, PUBLIC, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON craft_ravelry_claims TO authenticated, service_role;

-- The same reading of a link as the app's (storedRavelryLink, buildRavelryState): the newest project page per scope,
-- its number in "#id=". A pattern page is not a project. The app only ever inserts and deletes links, so a link with no
-- piece that was updated after it was made had one, and lost it (ON DELETE SET NULL, Reset). It stays a link of its own:
-- it still counts as the only link, but it is not the whole project's.
CREATE OR REPLACE FUNCTION craft_ravelry_target(p_user_id UUID, p_project_id UUID, p_part_id UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH newest AS (
    SELECT DISTINCT ON (l.part_id, g.lost) l.part_id, g.lost, (substring(l.url FROM '#id=([1-9][0-9]{0,15})$'))::bigint AS id
    FROM craft_links l
    CROSS JOIN LATERAL (SELECT CASE WHEN l.part_id IS NULL AND l.updated_at <> l.created_at THEN l.id END AS lost) g
    WHERE l.user_id = p_user_id AND l.project_id = p_project_id AND l.kind = 'ravelry'
      AND l.url ~ '^https?://(www\.)?ravelry\.com/projects/[^/?#]+/[^/?#]+'
    ORDER BY l.part_id, g.lost, l.created_at DESC, l.id DESC
  )
  SELECT COALESCE(
    (SELECT id FROM newest WHERE part_id = p_part_id),
    (SELECT id FROM newest WHERE part_id IS NULL AND lost IS NULL),
    CASE WHEN p_part_id IS NULL AND (SELECT count(*) FROM newest) = 1 THEN (SELECT id FROM newest) END);
$$;

CREATE OR REPLACE FUNCTION craft_ravelry_mark()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
-- Shorter than any statement limit: a held row or table ends in the exception below, not in the edit being cancelled.
SET lock_timeout = '1s'
AS $$
DECLARE
  v_target BIGINT;
  v_fields TEXT[];
BEGIN
  IF current_setting('craft.from_ravelry', true) = 'on' THEN RETURN NULL; END IF;
  -- Marking never stops the edit itself (Brent's rule: an edit in Baseline is never held up by Ravelry).
  BEGIN
    IF TG_TABLE_NAME = 'craft_projects' THEN
      v_target := craft_ravelry_target(NEW.user_id, NEW.project_id, NULL);
      IF v_target IS NULL THEN RETURN NULL; END IF;
      v_fields := CASE WHEN NEW.gear IS DISTINCT FROM OLD.gear THEN ARRAY['needles', 'gauge'] ELSE ARRAY['gauge'] END;
      INSERT INTO craft_ravelry_sync AS s (project_id, ravelry_id, field, user_id, was)
        SELECT NEW.project_id, v_target, f, NEW.user_id, jsonb_build_object('gear', OLD.gear, 'row_gauge', OLD.row_gauge) FROM unnest(v_fields) f
      ON CONFLICT (project_id, ravelry_id, field) DO UPDATE SET
        state = 'waiting', rev = s.rev + 1, edited_at = now(), tries = 0, next_try_at = NULL, detail = NULL,
        was = CASE WHEN s.was IS NULL THEN EXCLUDED.was ELSE s.was END;
      RETURN NULL;
    END IF;
    IF TG_OP = 'DELETE' THEN
      v_target := craft_ravelry_target(OLD.user_id, OLD.project_id, OLD.part_id);
      -- Carried to a Ravelry project its piece is no longer linked to: that one is left as it is.
      UPDATE craft_ravelry_sync s SET note_ids = array_remove(s.note_ids, OLD.id)
        WHERE s.project_id = OLD.project_id AND s.user_id = OLD.user_id AND s.field = 'notes' AND OLD.id = ANY (s.note_ids) AND s.ravelry_id IS DISTINCT FROM v_target;
    ELSE
      v_target := craft_ravelry_target(NEW.user_id, NEW.project_id, NEW.part_id);
    END IF;
    IF v_target IS NULL THEN RETURN NULL; END IF;
    -- A note already carried there, changed or removed.
    IF TG_OP <> 'INSERT' THEN
      UPDATE craft_ravelry_sync s SET state = 'waiting', rev = s.rev + 1, edited_at = now(), tries = 0, next_try_at = NULL, detail = NULL,
          was = CASE WHEN TG_OP = 'DELETE' THEN COALESCE(s.was, '{}') || jsonb_build_object(OLD.id::text, OLD.part_id) ELSE s.was END
        WHERE s.project_id = OLD.project_id AND s.user_id = OLD.user_id AND s.ravelry_id = v_target AND s.field = 'notes' AND OLD.id = ANY (s.note_ids);
      IF FOUND OR TG_OP = 'DELETE' THEN RETURN NULL; END IF;
    END IF;
    INSERT INTO craft_ravelry_sync AS s (project_id, ravelry_id, field, user_id, note_ids)
      VALUES (NEW.project_id, v_target, 'notes', NEW.user_id, ARRAY[NEW.id])
    ON CONFLICT (project_id, ravelry_id, field) DO UPDATE SET
      state = 'waiting', rev = s.rev + 1, edited_at = now(), tries = 0, next_try_at = NULL, detail = NULL,
      note_ids = s.note_ids || NEW.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'craft_ravelry_mark: the edit is saved but was not queued for Ravelry (%)', SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_craft_projects_ravelry ON craft_projects;
CREATE TRIGGER trg_craft_projects_ravelry AFTER UPDATE OF gear, row_gauge ON craft_projects
  FOR EACH ROW WHEN (OLD.gear IS DISTINCT FROM NEW.gear OR OLD.row_gauge IS DISTINCT FROM NEW.row_gauge)
  EXECUTE FUNCTION craft_ravelry_mark();
DROP TRIGGER IF EXISTS trg_craft_notes_ravelry ON craft_notes;
CREATE TRIGGER trg_craft_notes_ravelry AFTER INSERT OR DELETE ON craft_notes
  FOR EACH ROW EXECUTE FUNCTION craft_ravelry_mark();
DROP TRIGGER IF EXISTS trg_craft_notes_ravelry_text ON craft_notes;
CREATE TRIGGER trg_craft_notes_ravelry_text AFTER UPDATE OF text ON craft_notes
  FOR EACH ROW WHEN (OLD.text IS DISTINCT FROM NEW.text)
  EXECUTE FUNCTION craft_ravelry_mark();

CREATE OR REPLACE FUNCTION craft_set_gear_from_ravelry(p_user_id UUID, p_project_id UUID, p_gear TEXT)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public
SET lock_timeout = '5s'
AS $$
BEGIN
  PERFORM work_sessions_assert_caller(p_user_id);
  PERFORM set_config('craft.from_ravelry', 'on', true);
  UPDATE craft_projects SET gear = p_gear WHERE project_id = p_project_id AND user_id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRAFT_PROJECT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  PERFORM set_config('craft.from_ravelry', 'off', true);
  UPDATE craft_ravelry_sync SET state = 'idle', rev = rev + 1, was = NULL, sent = NULL, seen = NULL, sending = NULL, answer = NULL,
      accept = NULL, detail = NULL, tries = 0, next_try_at = NULL
    WHERE project_id = p_project_id AND user_id = p_user_id AND field IN ('needles', 'gauge');
END;
$$;

REVOKE ALL ON FUNCTION craft_ravelry_target(UUID, UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_ravelry_mark() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION craft_set_gear_from_ravelry(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION craft_ravelry_target(UUID, UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_ravelry_mark() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION craft_set_gear_from_ravelry(UUID, UUID, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
