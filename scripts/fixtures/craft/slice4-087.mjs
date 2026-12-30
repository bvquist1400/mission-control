// Craft slice 4 (087) sits on 084's sections and Switch back. A suite that rolls 085/084 off takes 087 off first and
// puts it back once they are on again. `psql` is the suite's own: it runs a string of SQL.
// Ravelry 2b (088) is newer still and its table points at 071's craft_projects, so the same two calls take it off first
// and put it back last.
import { readFileSync } from "node:fs";

const up = readFileSync(new URL("../../../supabase/migrations/087_craft_convert_lines.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("../../../supabase/rollbacks/087_craft_convert_lines.down.sql", import.meta.url), "utf8");
const up088 = readFileSync(new URL("../../../supabase/migrations/088_craft_ravelry_edits.sql", import.meta.url), "utf8");
const down088 = readFileSync(new URL("../../../supabase/rollbacks/088_craft_ravelry_edits.down.sql", import.meta.url), "utf8");
let off = false, off088 = false;

export function take087Off(psql) {
  if (psql("SELECT to_regclass('craft_ravelry_sync') IS NOT NULL;") === "t") { psql(down088); off088 = true; }
  if (psql("SELECT to_regprocedure('craft_convert_lines(uuid,uuid,jsonb)') IS NOT NULL;") !== "t") return;
  psql(down);
  off = true;
}

export function put087Back(psql) {
  if (off) { psql(up); off = false; }
  if (off088) { psql(up088); off088 = false; }
}
