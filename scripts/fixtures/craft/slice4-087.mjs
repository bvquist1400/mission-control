// Craft slice 4 (087) sits on 084's sections and Switch back. A suite that rolls 085/084 off takes 087 off first and
// puts it back once they are on again. `psql` is the suite's own: it runs a string of SQL.
import { readFileSync } from "node:fs";

const up = readFileSync(new URL("../../../supabase/migrations/087_craft_convert_lines.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("../../../supabase/rollbacks/087_craft_convert_lines.down.sql", import.meta.url), "utf8");
let off = false;

export function take087Off(psql) {
  if (psql("SELECT to_regprocedure('craft_convert_lines(uuid,uuid,jsonb)') IS NOT NULL;") !== "t") return;
  psql(down);
  off = true;
}

export function put087Back(psql) {
  if (!off) return;
  psql(up);
  off = false;
}
