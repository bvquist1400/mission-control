// Migration 086 (two functions) on a local stack: apply, a second run, the down file, drift refusal both ways, grants,
// and the piece-name rule the database and the app share. Local only; leaves the stack as it found it (086 or 084).
//   CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace npm run test:craft-086-db
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, summary, assert } from "./fixtures/craft/kinds-harness.mjs";

const { matchName } = await import("../src/lib/craft/measured.ts");

const container = process.env.CRAFT_TEST_DB_CONTAINER;
if (!container) { console.error("CRAFT_TEST_DB_CONTAINER is not set (a local stack's database container)."); process.exit(1); }
const ARGS = ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-Atq"];
const sql = (text) => execFileSync("docker", ARGS, { input: text, encoding: "utf8" }).trim();
const run = (file) => spawnSync("docker", ARGS, { input: readFileSync(new URL(`../supabase/${file}`, import.meta.url), "utf8"), encoding: "utf8" });
const UP = "migrations/086_craft_break_and_match.sql", DOWN = "rollbacks/086_craft_break_and_match.down.sql";

const BREAK = "public.craft_break_minutes(uuid,uuid,uuid,integer)", MATCH = "public.craft_match(uuid,uuid,uuid)";
const md5 = (fn) => sql(`SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('${fn}');`);
const bodies = () => `${md5(BREAK)} ${md5(MATCH)}`;
const grants = () => sql(`SELECT string_agg(coalesce(proacl::text, 'default') || ' ' || prosecdef::text || ' ' || coalesce(proconfig::text, ''), ' | ' ORDER BY proname)
  FROM pg_proc WHERE oid IN (to_regprocedure('${BREAK}'), to_regprocedure('${MATCH}'));`);
const B084 = "28ef7bef245ddfab20ee5a06f979e3ae 018603fb93888e8a7c23b85f594d755a";
const B086 = "8dcfb7055358aef95a3dfa483ed65927 958acb4bd30b5c17ae072c2174bb3f1b";
const ok = (result) => assert.equal(result.status, 0, result.stderr);

const found = bodies();
if (found !== B084 && found !== B086) { console.error(`This stack's functions are neither 084's nor 086's: ${found}`); process.exit(1); }

await test("086 · applies over 084, and a second run changes nothing", () => {
  ok(run(DOWN));
  assert.equal(bodies(), B084);
  const before = grants();
  ok(run(UP));
  assert.equal(bodies(), B086);
  ok(run(UP));
  assert.equal(bodies(), B086);
  assert.equal(grants(), before, "grants, invoker rights and settings are 084's");
});

await test("086 · the down file puts 084's two bodies back byte for byte, twice over", () => {
  ok(run(UP));
  const before = grants();
  ok(run(DOWN));
  assert.equal(bodies(), B084);
  ok(run(DOWN));
  assert.equal(bodies(), B084);
  assert.equal(grants(), before);
});

await test("086 · a function changed since is never overwritten: both files refuse and change nothing", () => {
  ok(run(DOWN));
  const original = sql(`SELECT pg_get_functiondef(to_regprocedure('${MATCH}'));`);
  try {
    sql(`${original.replace("BEGIN\n", "BEGIN\n  -- changed by hand\n")};`);
    const drifted = bodies();
    assert.notEqual(drifted, B084);
    for (const file of [UP, DOWN]) {
      const result = run(file);
      assert.notEqual(result.status, 0, `${file} should refuse`);
      assert.match(result.stderr, /nothing was changed/);
      assert.equal(bodies(), drifted, `${file} changed something`);
    }
  } finally {
    sql(`${original};`);
  }
  assert.equal(bodies(), B084);
});

await test("086 · the database drops a piece's own name from a section exactly as the app does", () => {
  ok(run(UP));
  // The two lines of the installed craft_match that name one section, run on their own for each case.
  const body = sql(`SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('${MATCH}');`);
  const own = body.slice(body.indexOf("v_name := lower(btrim(v_seg.name));"), body.indexOf("v_other := lower(btrim(v_m.name));"));
  assert.match(own, /regexp_replace/);
  const quote = (text) => `'${text.replace(/'/g, "''")}'`;
  const cases = [["Mitten 1 · Hand", "Mitten 1"], ["Mitten 1: Hand", "Mitten 1"], ["mitten 1 - hand", "Mitten 1"], ["Mitten 1 – Hand: rnds 18–45", "Mitten 1"],
    ["Mitten 1 | Thumb", "Mitten 1"], ["Mitten 1", "Mitten 1"], ["Mitten 1 ·", "Mitten 1"], ["Mitten 10 · Hand", "Mitten 1"], ["Mitten 1 Hand", "Mitten 1"],
    ["Hand", "Mitten 1"], ["Mitten 2 · Hand", "Mitten 1"], ["  Left sleeve: cuff  ", "Left sleeve"], ["Hand · Mitten 1", "Mitten 1"], ["A+B (1) · Body", "A+B (1)"]];
  const got = sql(`CREATE FUNCTION pg_temp.own(p_name text, p_part text) RETURNS text LANGUAGE plpgsql AS $f$
    DECLARE v_name text; v_piece text;
    BEGIN
      ${own.replace(/v_seg\.name/g, "p_name").replace(/v_p\.name/g, "p_part")}
      RETURN v_name;
    END $f$;
    SELECT json_agg(pg_temp.own(n, p) ORDER BY i) FROM (VALUES ${cases.map(([n, p], i) => `(${i}, ${quote(n)}, ${quote(p)})`).join(", ")}) AS c(i, n, p);`);
  assert.deepEqual(JSON.parse(got), cases.map(([n, p]) => matchName(n, p)));
});

await test(`086 · the stack is left as it was found (${found === B086 ? "086" : "084"})`, () => {
  ok(run(found === B086 ? UP : DOWN));
  assert.equal(bodies(), found);
  sql("NOTIFY pgrst, 'reload schema';");
});

summary("test:craft-086-db");
