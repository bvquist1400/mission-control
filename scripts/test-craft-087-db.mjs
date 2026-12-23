// Migration 087 (Convert with the repeat's lines, and Switch back listing them) on a local stack: apply, a second run, the
// down file, drift refusal both ways, and who may call the new function. What it does is in test:craft-kinds-db.
// Local only; leaves the stack as it found it (087 or 084's two Switch back functions).
//   CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace npm run test:craft-087-db
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, summary, assert } from "./fixtures/craft/kinds-harness.mjs";

const container = process.env.CRAFT_TEST_DB_CONTAINER;
if (!container) { console.error("CRAFT_TEST_DB_CONTAINER is not set (a local stack's database container)."); process.exit(1); }
const ARGS = ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-Atq"];
const sql = (text) => execFileSync("docker", ARGS, { input: text, encoding: "utf8" }).trim();
const run = (file) => spawnSync("docker", ARGS, { input: readFileSync(new URL(`../supabase/${file}`, import.meta.url), "utf8"), encoding: "utf8" });
const UP = "migrations/087_craft_convert_lines.sql", DOWN = "rollbacks/087_craft_convert_lines.down.sql";

const PLAN = "public.craft_switch_back_plan(uuid,uuid)", BACK = "public.craft_switch_back(uuid,uuid,text)", LINES = "public.craft_convert_lines(uuid,uuid,jsonb)";
const md5 = (fn) => sql(`SELECT coalesce((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('${fn}')), 'none');`);
const bodies = () => `${md5(PLAN)} ${md5(BACK)}`;
const grants = (fns) => sql(`SELECT string_agg(coalesce(proacl::text, 'default') || ' ' || prosecdef::text || ' ' || coalesce(proconfig::text, ''), ' | ' ORDER BY proname)
  FROM pg_proc WHERE oid IN (${fns.map((fn) => `to_regprocedure('${fn}')`).join(", ")});`);
const B084 = "8a25a5e704aa61fa75735bb99f6f168d 4f4ff13e339db4607edffdd14703f0e6";
const B087 = "bdde2be54406c0afc16edecacda484cb 22f485a6b8ccbd8ec6e7d929f9ed3a9e";
const ok = (result) => assert.equal(result.status, 0, result.stderr);
const may = (role) => sql(`SELECT has_function_privilege('${role}', '${LINES}', 'EXECUTE');`);

const found = bodies();
if (found !== B084 && found !== B087) { console.error(`This stack's Switch back functions are neither 084's nor 087's: ${found}`); process.exit(1); }

await test("087 · applies over 084, and a second run changes nothing", () => {
  ok(run(DOWN));
  assert.deepEqual([bodies(), md5(LINES)], [B084, "none"]);
  const before = grants([PLAN, BACK]);
  ok(run(UP));
  const first = [bodies(), md5(LINES), grants([PLAN, BACK, LINES])];
  assert.equal(first[0], B087);
  assert.notEqual(first[1], "none");
  ok(run(UP));
  assert.deepEqual([bodies(), md5(LINES), grants([PLAN, BACK, LINES])], first);
  assert.equal(grants([PLAN, BACK]), before, "the two replaced functions keep 084's grants, rights and settings");
});

await test("087 · signed-in people and the service role may call the new function; nobody else, and it runs as the caller", () => {
  assert.deepEqual([may("authenticated"), may("service_role"), may("anon")], ["t", "t", "f"]);
  assert.equal(sql(`SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('${LINES}');`), "f");
});

await test("087 · the down file drops the new function and puts 084's two bodies back byte for byte, twice over", () => {
  ok(run(UP));
  ok(run(DOWN));
  assert.deepEqual([bodies(), md5(LINES)], [B084, "none"]);
  ok(run(DOWN));
  assert.deepEqual([bodies(), md5(LINES)], [B084, "none"]);
});

await test("087 · a Switch back function changed since is never overwritten: both files refuse and change nothing", () => {
  ok(run(DOWN));
  const original = sql(`SELECT pg_get_functiondef(to_regprocedure('${PLAN}'));`);
  try {
    sql(`${original.replace("BEGIN\n", "BEGIN\n  -- changed by hand\n")};`);
    const drifted = bodies();
    assert.notEqual(drifted, B084);
    for (const file of [UP, DOWN]) {
      const result = run(file);
      assert.notEqual(result.status, 0, `${file} should refuse`);
      assert.match(result.stderr, /nothing was changed/);
      assert.deepEqual([bodies(), md5(LINES)], [drifted, "none"], `${file} changed something`);
    }
  } finally {
    sql(`${original};`);
  }
  assert.equal(bodies(), B084);
});

await test(`087 · the stack is left as it was found (${found === B087 ? "087" : "084"})`, () => {
  ok(run(found === B087 ? UP : DOWN));
  assert.equal(bodies(), found);
  sql("NOTIFY pgrst, 'reload schema';");
});

summary("test:craft-087-db");
