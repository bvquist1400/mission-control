#!/usr/bin/env node
// Ravelry 2a on a disposable LOCAL stack (CRAFT_TEST_*): migration 078 (apply, rollback, re-apply, re-run, the CHECK,
// existing rows left NULL), the needles/yarn read → preview → commit through the real routes as a signed-in user (RLS
// on): tokens stale / replayed / another project's / another user's, a concurrent edit held open in a second session
// while the commit's compare-and-set waits (refused, never overwritten), and the Ravelry import writing
// yards_needed_min while typed rows stay (a fake Ravelry: no network). Fake data only; local only.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const url = process.env.CRAFT_TEST_SUPABASE_URL, anon = process.env.CRAFT_TEST_ANON_KEY, key = process.env.CRAFT_TEST_SERVICE_ROLE_KEY, container = process.env.CRAFT_TEST_DB_CONTAINER;
if (!url || !anon || !key || container !== "supabase_db_mc-pace" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error("Set CRAFT_TEST_SUPABASE_URL, CRAFT_TEST_ANON_KEY, CRAFT_TEST_SERVICE_ROLE_KEY and CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace (disposable local stack only).");
  process.exit(2);
}
// The import's Ravelry calls go to a fake; anything else that tries the network fails the run.
globalThis.fetch = ((real) => async (input, init) => {
  const target = String(typeof input === "string" ? input : input.url);
  if (new URL(target).hostname === new URL(url).hostname) return real(input, init);
  throw new Error(`network is off except the local stack: ${target}`);
})(globalThis.fetch);
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const psql = (sql) => execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function connection(label) {
  const child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"]);
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  return {
    send: (sql) => child.stdin.write(sql + "\n"),
    async wait(marker) { for (let i = 0; i < 400; i++) { if (output.includes(marker) || output.includes("ERROR:")) return; await sleep(25); } throw new Error(`${label}: missing ${marker}: ${output}`); },
    async end() { child.stdin.end(); await closed; },
  };
}
async function someoneWaitsOnALock() {
  for (let i = 0; i < 200; i++) {
    if (Number(psql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock';")) > 0) return true;
    await sleep(25);
  }
  return false;
}
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e.message, e.stderr?.toString() ?? ""); }
}
const users = [];
async function user() {
  const password = randomUUID(), email = `ravelry-2a-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  return { id: data.user.id, client };
}
process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
process.env.MISSION_CONTROL_API_KEY = `ravelry-2a-test-${randomUUID()}`;
delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;
const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const gearRoute = await import("../src/app/api/craft/[projectId]/gear/route.ts");
const gearPreview = await import("../src/app/api/craft/[projectId]/gear/preview/route.ts");
const linkRoute = await import("../src/app/api/craft/[projectId]/ravelry/link/route.ts");
const http = await import("../src/lib/ravelry/http.ts");
const service = await import("../src/lib/ravelry/service.ts");

const lit = (t) => `$lit$${t}$lit$`;
const call = async (who, projectId, action, body, source = "session") => {
  const path = action === "preview" ? "gear/preview" : "gear";
  const r = new NextRequest(`http://localhost/api/craft/${projectId}/${path}`, { method: action === "read" ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(r, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: source });
  const handler = action === "read" ? gearRoute.GET : action === "preview" ? gearPreview.POST : gearRoute.POST;
  const res = await handler(r, { params: Promise.resolve({ projectId }) });
  return { status: res.status, body: await res.json() };
};
const commitOf = async (who, projectId, change) => {
  const p = await call(who, projectId, "preview", { change });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  return { preview: p.body, commit: await call(who, projectId, "commit", { change, token: p.body.token }) };
};
function seed(owner, name, gear = "US 8 bamboo") {
  const projectId = randomUUID(), partId = randomUUID(), taskId = randomUUID(), yarnId = randomUUID(), ravelryYarnId = randomUUID();
  let sql = `INSERT INTO projects (id, user_id, name, tags) VALUES ('${projectId}','${owner}',${lit(name)},ARRAY['personal']);
INSERT INTO craft_projects (project_id, user_id, craft, gear) VALUES ('${projectId}','${owner}','knit',${gear === null ? "NULL" : lit(gear)});
INSERT INTO tasks (id, user_id, project_id, title, status) VALUES ('${taskId}','${owner}','${projectId}','Scarf rows','In Progress');
INSERT INTO craft_parts (id, user_id, project_id, name, sort_order, total_rows, row_word) VALUES ('${partId}','${owner}','${projectId}','Scarf',0,4,'row');
UPDATE craft_projects SET active_part_id = '${partId}' WHERE project_id = '${projectId}';
INSERT INTO craft_yarns (id, user_id, project_id, name, color, skeins_on_hand) VALUES ('${yarnId}','${owner}','${projectId}','My leftover','Grey',1);
INSERT INTO craft_yarns (id, user_id, project_id, role, name, color, weight, yards_per_skein, skeins_on_hand, yards_needed) VALUES ('${ravelryYarnId}','${owner}','${projectId}','From Ravelry','Sueño Worsted','1350 Plum · lot 7H7749','Worsted',182,2,722);\n`;
  for (let n = 1; n <= 4; n++) sql += `INSERT INTO task_checklist_items (user_id, task_id, text, is_done, sort_order, craft_part_id, craft_row) VALUES ('${owner}','${taskId}','Row ${n}',${n <= 2},${n},'${partId}',${n});\n`;
  psql(sql);
  return { projectId, partId, yarnId, ravelryYarnId };
}
const yarnState = (projectId) => psql(`SELECT coalesce(string_agg(concat_ws('|', name, coalesce(role,'-'), coalesce(color,'-'), coalesce(weight,'-'), coalesce(skeins_on_hand::text,'-'), coalesce(yards_per_skein::text,'-'), coalesce(yards_needed::text,'-'), coalesce(yards_needed_min::text,'-')), E'\\n' ORDER BY created_at, id), '') FROM craft_yarns WHERE project_id='${projectId}';`);
const gearOf = (projectId) => psql(`SELECT coalesce(gear, '<null>') FROM craft_projects WHERE project_id='${projectId}';`);

const A = await user(), B = await user();
async function waitForSchema() {
  for (let i = 0; i < 40; i++) {
    const { error } = await admin.from("craft_gear_commits").select("id").limit(1);
    const { error: e2 } = await admin.from("craft_yarns").select("yards_needed_min").limit(1);
    if (!error && !e2) return;
    await sleep(250);
  }
  throw new Error("the API never saw 078");
}
const UP = readFileSync(new URL("../supabase/migrations/078_craft_yarn_yards_min.sql", import.meta.url), "utf8");
const DOWN = readFileSync(new URL("../supabase/rollbacks/078_craft_yarn_yards_min.down.sql", import.meta.url), "utf8");
const column = () => psql("SELECT coalesce((SELECT data_type || '|' || is_nullable || '|' || coalesce(column_default,'-') FROM information_schema.columns WHERE table_schema='public' AND table_name='craft_yarns' AND column_name='yards_needed_min'), 'none');");
// Fix round 1 (Fable P3-c): test:craft-db's re-apply ladder ends at 076, so make sure 078 is on the stack first.
if (column() === "none" || psql("SELECT to_regclass('public.craft_gear_commits') IS NULL;") === "t") { psql(UP); console.log("applied 078 (the stack didn't have it)"); }
await waitForSchema();
const tableHash = () => psql("SELECT md5(coalesce(string_agg(concat_ws('|', id, name, coalesce(color,''), coalesce(yards_needed::text,''), updated_at), ',' ORDER BY id), '')) FROM craft_yarns;");
try {
  await test("078: one nullable NUMERIC column, no default; the CHECK refuses a negative; existing rows stay NULL; rollback removes it, re-apply and a re-run are clean, no row rewritten", async () => {
    const s = seed(A.id, "Fake 078 scarf");
    assert.equal(column(), "numeric|YES|-");
    assert.equal(psql(`SELECT count(*) FROM craft_yarns WHERE project_id='${s.projectId}' AND yards_needed_min IS NULL;`), "2", "existing rows are left NULL");
    assert.throws(() => psql(`UPDATE craft_yarns SET yards_needed_min = -1 WHERE id='${s.yarnId}';`), /craft_yarns_yards_needed_min_check/);
    psql(`UPDATE craft_yarns SET yards_needed_min = 437 WHERE id='${s.ravelryYarnId}';`);
    const before = tableHash();
    psql(DOWN);
    assert.equal(column(), "none");
    assert.equal(psql("SELECT to_regclass('public.craft_gear_commits') IS NULL;"), "t", "the down drops the commit table too");
    assert.equal(psql("SELECT count(*) FROM pg_constraint WHERE conname='craft_yarns_yards_needed_min_check';"), "0");
    psql(DOWN); // re-running the down is safe
    assert.equal(tableHash(), before, "rows untouched by the rollback (apart from the dropped column)");
    psql(UP);
    psql(UP); // re-running the up is safe (the column constraint is skipped with the column)
    assert.equal(column(), "numeric|YES|-");
    assert.equal(psql("SELECT count(*) FROM pg_constraint WHERE conname='craft_yarns_yards_needed_min_check' AND contype='c';"), "1");
    assert.equal(psql("SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM information_schema.role_table_grants WHERE table_name='craft_gear_commits' AND grantee='authenticated';"), "DELETE,INSERT,SELECT", "rows are never updated");
    assert.equal(psql("SELECT count(*) FROM pg_policies WHERE tablename='craft_gear_commits';"), "4");
    assert.equal(psql("SELECT count(*) FROM information_schema.role_table_grants WHERE table_name='craft_gear_commits' AND grantee='anon';"), "0");
    await waitForSchema();
    assert.equal(tableHash(), before, "rows untouched by the re-apply");
    assert.equal(psql(`SELECT count(*) FROM craft_yarns WHERE project_id='${s.projectId}' AND yards_needed_min IS NULL;`), "2", "the old value went with the rollback; rows stay NULL until Import again");
    // The API roles can read and write it (071's grants), RLS still applies.
    let own;
    await waitForSchema();
    for (let i = 0; i < 40; i++) { // PostgREST reloads its schema cache on 078's NOTIFY, a moment later
      own = await A.client.from("craft_yarns").update({ yards_needed_min: 400 }).eq("id", s.ravelryYarnId).select("yards_needed_min");
      if (own.error?.code !== "PGRST204") break;
      await sleep(250);
    }
    assert.deepEqual([own.error, own.data], [null, [{ yards_needed_min: 400 }]]);
    const theirs = await B.client.from("craft_yarns").update({ yards_needed_min: 1 }).eq("id", s.ravelryYarnId).select("id");
    assert.deepEqual(theirs.data, [], "another user can't write it");
  });

  await test("Gear on a real database: read, then preview → commit for the needles line, add, edit (lot kept apart), remove; preview writes nothing", async () => {
    const s = seed(A.id, "Fake gear scarf");
    const read = await call(A, s.projectId, "read");
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual([read.body.needles, read.body.yarns.length, read.body.yarns.find((y) => y.id === s.ravelryYarnId).lot], ["US 8 bamboo", 2, "7H7749"]);
    const yarnsBefore = yarnState(s.projectId);
    const p = await call(A, s.projectId, "preview", { change: { kind: "needles", needles: "US 7 / 4.5 mm" } });
    assert.equal(p.status, 200);
    assert.deepEqual([gearOf(s.projectId), yarnState(s.projectId)], ["US 8 bamboo", yarnsBefore], "preview wrote nothing");
    const n = await call(A, s.projectId, "commit", { change: { kind: "needles", needles: "US 7 / 4.5 mm" }, token: p.body.token });
    assert.equal(n.status, 200, JSON.stringify(n.body));
    assert.equal(gearOf(s.projectId), "US 7 / 4.5 mm");
    assert.equal(n.body.view.gear, "US 7 / 4.5 mm");
    const add = await commitOf(A, s.projectId, { kind: "yarn_add", part_id: s.partId, yarn: { name: "Rios", colour: "Teal Feather", lot: "A12", weight: "worsted", skeins: 3, yards_per_skein: 210 } });
    assert.equal(add.commit.status, 200, JSON.stringify(add.commit.body));
    const added = add.commit.body.gear.yarns.find((y) => y.name === "Rios");
    assert.deepEqual([added.colour, added.lot, added.part, added.from_ravelry, added.skeins], ["Teal Feather", "A12", "Scarf", false, 3]);
    const edit = await commitOf(A, s.projectId, { kind: "yarn_edit", yarn_id: s.ravelryYarnId, yarn: { lot: "8J1100", skeins: 2.5 } });
    assert.equal(edit.commit.status, 200, JSON.stringify(edit.commit.body));
    // Edit the same row again: the real updated_at (microseconds) round-trips through the compare-and-set.
    const again = await commitOf(A, s.projectId, { kind: "yarn_edit", yarn_id: s.ravelryYarnId, yarn: { weight: "Aran" } });
    assert.equal(again.commit.status, 200, JSON.stringify(again.commit.body));
    const rm = await commitOf(A, s.projectId, { kind: "yarn_remove", yarn_id: s.yarnId });
    assert.equal(rm.commit.status, 200);
    assert.equal(yarnState(s.projectId), ["Sueño Worsted|From Ravelry|1350 Plum · lot 8J1100|Aran|2.5|182|722|-", "Rios|-|Teal Feather · lot A12|worsted|3|210|-|-"].join("\n"));
    const clear = await commitOf(A, s.projectId, { kind: "needles", needles: "" });
    assert.equal(clear.commit.status, 200);
    assert.equal(gearOf(s.projectId), "<null>");
    const set = await commitOf(A, s.projectId, { kind: "needles", needles: "US 6" });
    assert.equal(set.commit.status, 200, "a NULL line is compared with IS NULL");
  });

  await test("Gear tokens on a real database: stale, replayed, another project's and another user's are refused (409 / 404), nothing written", async () => {
    const s = seed(A.id, "Fake token scarf"), s2 = seed(A.id, "Fake token hat"), other = seed(B.id, "Fake other scarf");
    const change = { kind: "yarn_edit", yarn_id: s.yarnId, yarn: { skeins: 4 } };
    const p = await call(A, s.projectId, "preview", { change });
    psql(`UPDATE craft_yarns SET name = 'Renamed elsewhere' WHERE id='${s.yarnId}';`);
    const stale = await call(A, s.projectId, "commit", { change, token: p.body.token });
    assert.deepEqual([stale.status, stale.body.reason], [409, "changed"]);
    assert.equal(psql(`SELECT skeins_on_hand FROM craft_yarns WHERE id='${s.yarnId}';`), "1");
    const ok = await commitOf(A, s.projectId, change);
    assert.equal(ok.commit.status, 200);
    const replay = await call(A, s.projectId, "commit", { change, token: ok.preview.token });
    assert.deepEqual([replay.status, replay.body.reason], [409, "changed"]);
    const needles = { kind: "needles", needles: "US 9" };
    const p1 = await call(A, s.projectId, "preview", { change: needles });
    const cross = await call(A, s2.projectId, "commit", { change: needles, token: p1.body.token });
    assert.deepEqual([cross.status, cross.body.reason, gearOf(s2.projectId)], [409, "changed", "US 8 bamboo"]);
    // Another user: their project and rows don't exist for A (RLS + user filter), and B can't touch A's.
    assert.equal((await call(A, other.projectId, "read")).status, 404);
    assert.equal((await call(B, s.projectId, "preview", { change: needles })).status, 404);
    const bRemove = await call(B, other.projectId, "preview", { change: { kind: "yarn_remove", yarn_id: s.ravelryYarnId } });
    assert.deepEqual([bRemove.status, bRemove.body.reason], [404, "no_yarn"], "A's row id on B's project is not B's row");
    assert.equal(gearOf(s.projectId), "US 8 bamboo");
  });

  await test("Gear race on a real database: another session edits the row and holds it open; the commit's compare-and-set waits, then is refused when the edit commits (never overwritten)", async () => {
    const s = seed(A.id, "Fake race scarf");
    const change = { kind: "yarn_edit", yarn_id: s.yarnId, yarn: { weight: "dk" } };
    const p = await call(A, s.projectId, "preview", { change });
    const other = connection("editor");
    other.send(`BEGIN; UPDATE craft_yarns SET weight = 'aran' WHERE id='${s.yarnId}'; SELECT 'held';`);
    await other.wait("held");
    const pending = call(A, s.projectId, "commit", { change, token: p.body.token });
    assert.ok(await someoneWaitsOnALock(), "the commit waits on the open edit");
    other.send("COMMIT; SELECT 'done';");
    await other.wait("done");
    await other.end();
    const res = await pending;
    assert.deepEqual([res.status, res.body.reason], [409, "changed"]);
    assert.equal(psql(`SELECT weight FROM craft_yarns WHERE id='${s.yarnId}';`), "aran", "the other edit stays");
    // Same for the needles line.
    const n = { kind: "needles", needles: "US 4" };
    const pn = await call(A, s.projectId, "preview", { change: n });
    const other2 = connection("editor2");
    other2.send(`BEGIN; UPDATE craft_projects SET gear = 'typed elsewhere' WHERE project_id='${s.projectId}'; SELECT 'held';`);
    await other2.wait("held");
    const pending2 = call(A, s.projectId, "commit", { change: n, token: pn.body.token });
    assert.ok(await someoneWaitsOnALock());
    other2.send("COMMIT; SELECT 'done';");
    await other2.wait("done");
    await other2.end();
    assert.equal((await pending2).status, 409);
    assert.equal(gearOf(s.projectId), "typed elsewhere");
  });

  await test("FR1 (Fable P2-1 / Codex F1) on a real database: four commits of one yarn_add token at once → exactly one 200 and one new row; the others 409 changed", async () => {
    const s = seed(A.id, "Fake concurrent add");
    const change = { kind: "yarn_add", yarn: { name: "Rios", skeins: 3 } };
    const p = await call(A, s.projectId, "preview", { change });
    const replies = await Promise.all([1, 2, 3, 4].map(() => call(A, s.projectId, "commit", { change, token: p.body.token })));
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409, 409, 409], JSON.stringify(replies.map((r) => r.body.reason ?? r.body.saved)));
    assert.equal(psql(`SELECT count(*) FROM craft_yarns WHERE project_id='${s.projectId}' AND name='Rios';`), "1");
    assert.equal(psql(`SELECT count(*) FROM craft_gear_commits WHERE project_id='${s.projectId}';`), "1");
    // Two different previews of the same state committed together: one goes in.
    const a = { kind: "yarn_add", yarn: { name: "A" } }, b = { kind: "needles", needles: "US 2" };
    const pa = await call(A, s.projectId, "preview", { change: a }), pb = await call(A, s.projectId, "preview", { change: b });
    const both = await Promise.all([call(A, s.projectId, "commit", { change: a, token: pa.body.token }), call(A, s.projectId, "commit", { change: b, token: pb.body.token })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });

  await test("FR1 (Codex F2) on a real database: needles US 6 → back to the old line → the US 6 token replayed is refused; a fresh preview of US 6 works; RLS keeps the commit record private", async () => {
    const s = seed(A.id, "Fake ABA scarf");
    const six = { kind: "needles", needles: "US 6" };
    const first = await commitOf(A, s.projectId, six);
    assert.equal(first.commit.status, 200);
    const back = await commitOf(A, s.projectId, { kind: "needles", needles: "US 8 bamboo" });
    assert.equal(back.commit.status, 200);
    const replay = await call(A, s.projectId, "commit", { change: six, token: first.preview.token });
    assert.deepEqual([replay.status, replay.body.reason, gearOf(s.projectId)], [409, "changed", "US 8 bamboo"]);
    const fresh = await commitOf(A, s.projectId, six);
    assert.equal(fresh.commit.status, 200);
    assert.equal(gearOf(s.projectId), "US 6");
    const seen = await B.client.from("craft_gear_commits").select("id").eq("project_id", s.projectId);
    assert.deepEqual(seen.data, [], "another user sees no commit rows");
    const update = await A.client.from("craft_gear_commits").update({ base_rev: 99 }).eq("project_id", s.projectId).select("id");
    assert.ok(update.error, "rows can't be updated (no UPDATE grant)");
  });

  await test("Import on a real database (fake Ravelry): the first yarn gets yards_needed 722 and yards_needed_min 437; Import again keeps typed rows (also ones added through the gear tools)", async () => {
    const s = seed(A.id, "Fake import scarf");
    const added = await commitOf(A, s.projectId, { kind: "yarn_add", yarn: { name: "Hand-typed spare", skeins: 1 } });
    assert.equal(added.commit.status, 200);
    process.env.RAVELRY_USERNAME = "testknitter"; process.env.RAVELRY_KEY_USER = "u-SECRET"; process.env.RAVELRY_KEY_PASSWORD = "p-SECRET"; process.env.RAVELRY_OWNER_ID = A.id;
    const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures/ravelry/${name}.json`, import.meta.url), "utf8"));
    const project = { ...fx("project").project, packs: [{ id: 1, yarn_name: "Sueño Worsted", colorway: "1350 Plum", dye_lot: "7H7749", skeins: "2", yards_per_skein: 182 }] };
    const pattern = { ...fx("pattern").pattern, yardage: 437, yardage_max: 722 };
    http.setRavelryFetchForTests(async (target) => {
      const path = new URL(target).pathname;
      if (path.startsWith("/projects/testknitter/")) return new Response(JSON.stringify({ project }), { status: 200 });
      if (path === `/patterns/${pattern.id}.json`) return new Response(JSON.stringify({ pattern }), { status: 200 });
      return new Response("{}", { status: 404 });
    });
    service.clearRavelryCaches();
    const link = async () => {
      const r = new NextRequest(`http://localhost/api/craft/${s.projectId}/ravelry/link`, { method: "POST", body: JSON.stringify({ ravelry_id: 900005, part_id: null, gear: "keep" }), headers: { "content-type": "application/json" } });
      writeInternalAuthContext(r, { supabase: A.client, userId: A.id, user: { id: A.id }, authSource: "session" });
      const res = await linkRoute.POST(r, { params: Promise.resolve({ projectId: s.projectId }) });
      return { status: res.status, body: await res.json() };
    };
    const first = await link();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal((await link()).status, 200, "Import again");
    assert.equal(yarnState(s.projectId), ["My leftover|-|Grey|-|1|-|-|-", "Hand-typed spare|-|-|-|1|-|-|-", "Sueño Worsted|From Ravelry|1350 Plum · lot 7H7749|-|2|182|722|437"].join("\n"));
    const read = await call(A, s.projectId, "read");
    assert.equal(read.body.yarns.find((y) => y.from_ravelry).pattern_needs, "pattern needs 437–722 yd");
    const view = first.body.view.ravelry.yarns.find((y) => y.from_ravelry);
    assert.deepEqual([view.yards_needed, view.yards_needed_min], [722, 437], "the screen's view carries the range");
    for (const name of ["RAVELRY_USERNAME", "RAVELRY_KEY_USER", "RAVELRY_KEY_PASSWORD", "RAVELRY_OWNER_ID"]) delete process.env[name];
  });
} finally {
  console.log(`fake users made: ${users.length}`);
}
console.log(`\nRavelry 2a DB: ${passed} passed${failed ? `, ${failed} failed` : ""}`);
if (failed) process.exit(1);
