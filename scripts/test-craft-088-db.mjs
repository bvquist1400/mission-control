#!/usr/bin/env node
// Migration 088 (Ravelry 2b Release A) on a disposable LOCAL stack: apply, a second run, the rollback, re-apply; grants
// and RLS; the triggers mark an edit only on a linked project and only what was edited, and never stop the edit; and the
// real routes and runner against a fake Ravelry as a signed-in user. Fake data only, no network. Local only; leaves 088 on.
//   CRAFT_TEST_* as for test:ravelry-2a-db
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
globalThis.fetch = ((real) => async (input, init) => {
  const target = String(typeof input === "string" ? input : input.url);
  if (new URL(target).hostname === new URL(url).hostname) return real(input, init);
  throw new Error(`network is off except the local stack: ${target}`);
})(globalThis.fetch);
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: key, RAVELRY_USERNAME: "testknitter", RAVELRY_KEY_USER: "u-SECRET", RAVELRY_KEY_PASSWORD: "p-SECRET" });
delete process.env.RAVELRY_AUTO_SEND; delete process.env.RAVELRY_TEST_API_BASE;
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const psql = (sql) => execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
const file = (path) => readFileSync(new URL(`../supabase/${path}`, import.meta.url), "utf8");
const UP = file("migrations/088_craft_ravelry_edits.sql"), DOWN = file("rollbacks/088_craft_ravelry_edits.down.sql");
const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const http = await import("../src/lib/ravelry/http.ts"), service = await import("../src/lib/ravelry/service.ts");
const edits = await import("../src/lib/ravelry/edits.ts"), later = await import("../src/lib/ravelry/edits-later.ts");
const route = (path) => import(`../src/app/api/craft/[projectId]/${path}/route.ts`);
const R = { notes: await route("notes"), gear: await route("gear"), preview: await route("gear/preview"), rowGauge: await route("row-gauge"), edits: await route("ravelry/edits"), link: await route("ravelry/link") };

let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e.message, e.stderr?.toString() ?? ""); } }
const users = [];
async function user() {
  const password = randomUUID(), email = `ravelry-2b-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  return { id: data.user.id, client };
}
const lit = (t) => (t === null ? "NULL" : `$lit$${t}$lit$`);
const PAGE = "https://www.ravelry.com/projects/testknitter/my-scarf#id=";
function seed(owner, { gear = "US 8", links = [[null, 900005]] } = {}) {
  const p = randomUUID(), parts = [randomUUID(), randomUUID()];
  psql(`INSERT INTO projects (id, user_id, name, tags) VALUES ('${p}','${owner}','Fake 088 scarf',ARRAY['personal']);
INSERT INTO craft_projects (project_id, user_id, craft, gear) VALUES ('${p}','${owner}','knit',${lit(gear)});
${parts.map((id, i) => `INSERT INTO craft_parts (id, user_id, project_id, name, sort_order, total_rows, row_word) VALUES ('${id}','${owner}','${p}','Piece ${i + 1}',${i},4,'row');`).join("\n")}
INSERT INTO craft_notes (user_id, project_id, text) VALUES ('${owner}','${p}','Old note');`);
  // Linked after the old note, as his projects are; the pattern row is never a target.
  psql(links.map(([part, id], i) => `INSERT INTO craft_links (user_id, project_id, part_id, kind, title, url, sort_order) VALUES ('${owner}','${p}',${part === null ? "NULL" : `'${parts[part]}'`},'ravelry','Scarf','${PAGE}${id}',${i});`).join("\n")
    + `INSERT INTO craft_links (user_id, project_id, kind, title, url, sort_order) VALUES ('${owner}','${p}','ravelry','Pattern','https://www.ravelry.com/patterns/library/x#id=77',9);`);
  return { p, parts };
}
const rows = (p) => psql(`SELECT coalesce(string_agg(concat_ws(' ', field, ravelry_id, state, rev, coalesce(was->>'gear','-'), cardinality(note_ids)), '; ' ORDER BY field, ravelry_id), '') FROM craft_ravelry_sync WHERE project_id='${p}';`);
const has = () => psql("SELECT concat_ws(' ', to_regclass('craft_ravelry_sync') IS NOT NULL, to_regclass('craft_ravelry_claims') IS NOT NULL, (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('craft_ravelry_target','craft_ravelry_mark','craft_set_gear_from_ravelry')), (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_craft_projects_ravelry','trg_craft_notes_ravelry','trg_craft_notes_ravelry_text')));");
const others = () => psql(`SELECT md5(string_agg(x, ',' ORDER BY x)) FROM (SELECT row_to_json(n)::text x FROM craft_notes n UNION ALL SELECT row_to_json(c)::text FROM craft_projects c UNION ALL SELECT row_to_json(l)::text FROM craft_links l
  UNION ALL SELECT proname || md5(prosrc) || coalesce(proacl::text,'') FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'craft_%' AND proname NOT IN ('craft_ravelry_target','craft_ravelry_mark','craft_set_gear_from_ravelry')
  UNION ALL SELECT tablename || policyname || coalesce(qual,'') || coalesce(with_check,'') FROM pg_policies WHERE schemaname='public' AND tablename NOT IN ('craft_ravelry_sync','craft_ravelry_claims')) t;`);
async function seen(there = true) {
  for (let i = 0; i < 60; i++) { const { error } = await admin.from("craft_ravelry_sync").select("field").limit(1); if (Boolean(error) !== there) return; await new Promise((r) => setTimeout(r, 250)); }
  throw new Error("the API never caught up with 088");
}
if (has() !== "t t 3 3") psql(UP);
await seen();
const A = await user(), B = await user();
process.env.RAVELRY_OWNER_ID = A.id;

await test("088 · rollback takes off its table, functions and triggers and nothing else; re-apply and second runs of both are clean; nothing old is queued", async () => {
  const { p } = seed(A.id);
  psql(DOWN); assert.equal(has(), "f f 0 0");
  const before = others();
  psql(DOWN); assert.equal(others(), before);
  psql(UP); assert.equal(has(), "t t 3 3");
  assert.equal(others(), before, "no other row, function, grant or policy changed");
  assert.equal(psql("SELECT count(*) FROM craft_ravelry_sync;"), "0", "no backfill");
  psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${p}';`);
  const one = rows(p);
  psql(UP); assert.equal(rows(p), one, "a second run keeps what is waiting");
  assert.equal(has(), "t t 3 3");
  await seen();
});
await test("088 · without it (a rolled-back database) an edit is saved as before", () => {
  const { p } = seed(A.id);
  psql(DOWN);
  try { psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${p}'; INSERT INTO craft_notes (user_id, project_id, text) VALUES ('${A.id}','${p}','x');`); } finally { psql(UP); }
  assert.equal(psql(`SELECT gear FROM craft_projects WHERE project_id='${p}';`), "US 7");
});
await test("088 · grants, RLS and ownership like its neighbours: signed-in owner only, nothing for anon, functions run as the caller", async () => {
  await seen();
  assert.equal(psql("SELECT string_agg(grantee || ':' || p, ' ' ORDER BY grantee) FROM (SELECT grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) p FROM information_schema.role_table_grants WHERE table_name='craft_ravelry_sync' AND grantee IN ('anon','authenticated','service_role','PUBLIC') GROUP BY grantee) t;"), "authenticated:DELETE,INSERT,SELECT,UPDATE service_role:DELETE,INSERT,SELECT,UPDATE");
  assert.equal(psql("SELECT relrowsecurity || ' ' || (SELECT count(*) FROM pg_policies WHERE tablename='craft_ravelry_sync') FROM pg_class WHERE oid='craft_ravelry_sync'::regclass;"), "true 4");
  assert.equal(psql("SELECT bool_or(prosecdef) || ' ' || bool_or(has_function_privilege('anon', oid, 'EXECUTE')) || ' ' || bool_and(has_function_privilege('authenticated', oid, 'EXECUTE')) FROM pg_proc WHERE proname IN ('craft_ravelry_target','craft_ravelry_mark','craft_set_gear_from_ravelry');"), "false false true");
  assert.equal(psql("SELECT string_agg(grantee || ':' || p, ' ' ORDER BY grantee) FROM (SELECT grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) p FROM information_schema.role_table_grants WHERE table_name='craft_ravelry_claims' AND grantee IN ('anon','authenticated','service_role','PUBLIC') GROUP BY grantee) t;"), "authenticated:DELETE,INSERT,SELECT,UPDATE service_role:DELETE,INSERT,SELECT,UPDATE");
  for (const name of ["craft_ravelry_sync", "craft_ravelry_claims"]) assert.equal(psql(`SELECT (SELECT relrowsecurity FROM pg_class WHERE oid='${name}'::regclass) || ' ' || string_agg(cmd, ',' ORDER BY cmd) FROM pg_policies WHERE tablename='${name}';`), "true DELETE,INSERT,SELECT,UPDATE", `${name}: the four policies`);
  const claim = { user_id: A.id, ravelry_id: 42, token: randomUUID(), until: new Date().toISOString() };
  assert.ok((await B.client.from("craft_ravelry_claims").insert(claim)).error, "not in someone else's name");
  assert.equal((await A.client.from("craft_ravelry_claims").insert(claim)).error, null);
  assert.equal((await A.client.from("craft_ravelry_claims").insert({ ...claim, token: randomUUID() })).error.code, "23505", "one at a time");
  assert.deepEqual((await B.client.from("craft_ravelry_claims").select("token")).data, []);
  assert.deepEqual((await B.client.from("craft_ravelry_claims").update({ until: claim.until }).eq("ravelry_id", 42).select("token")).data, []);
  assert.deepEqual((await B.client.from("craft_ravelry_claims").delete().eq("ravelry_id", 42).select("token")).data, []);
  assert.equal((await A.client.from("craft_ravelry_claims").delete().eq("token", claim.token).select("token")).data.length, 1);
  const { p } = seed(A.id);
  psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${p}';`);
  assert.equal((await A.client.from("craft_ravelry_sync").select("field").eq("project_id", p)).data.length, 2);
  assert.deepEqual((await B.client.from("craft_ravelry_sync").select("field").eq("project_id", p)).data, []);
  assert.deepEqual((await B.client.from("craft_ravelry_sync").update({ state: "idle" }).eq("project_id", p).select("field")).data, []);
  assert.ok((await B.client.from("craft_ravelry_sync").insert({ project_id: p, ravelry_id: 1, field: "notes", user_id: B.id })).error, "not on someone else's project");
  assert.equal((await B.client.rpc("craft_set_gear_from_ravelry", { p_user_id: A.id, p_project_id: p, p_gear: "x" })).error.code, "42501");
  assert.equal((await B.client.rpc("craft_ravelry_target", { p_user_id: A.id, p_project_id: p, p_part_id: null })).data, null);
});
await test("088 · an edit marks only what was edited, once per field; the line before the first unsent edit is kept; another column marks nothing", () => {
  const { p } = seed(A.id);
  psql(`UPDATE craft_projects SET active_part_id=NULL, gear='US 8' WHERE project_id='${p}';`); assert.equal(rows(p), "", "the same words are no edit");
  psql(`UPDATE craft_projects SET row_gauge=7 WHERE project_id='${p}';`); assert.equal(rows(p), "gauge 900005 waiting 1 US 8 0");
  psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${p}'; UPDATE craft_projects SET gear='US 6' WHERE project_id='${p}';`);
  assert.equal(rows(p), "gauge 900005 waiting 3 US 8 0; needles 900005 waiting 2 US 8 0");
});
await test("088 · notes: a new one is carried; changed or removed it marks again; an old note marks only when its words change; moving a note's row marks nothing", () => {
  const { p } = seed(A.id);
  psql(`DELETE FROM craft_notes WHERE project_id='${p}' AND text='Old note' AND false; UPDATE craft_notes SET row=2 WHERE project_id='${p}';`); assert.equal(rows(p), "");
  psql(`INSERT INTO craft_notes (user_id, project_id, text) VALUES ('${A.id}','${p}','New');`); assert.equal(rows(p), "notes 900005 waiting 1 - 1");
  psql(`DELETE FROM craft_notes WHERE project_id='${p}' AND text='Old note';`); assert.equal(rows(p), "notes 900005 waiting 1 - 1", "an old note was never there");
  psql(`UPDATE craft_notes SET text='New words' WHERE project_id='${p}';`); assert.equal(rows(p), "notes 900005 waiting 2 - 1");
  psql(`DELETE FROM craft_notes WHERE project_id='${p}';`); assert.equal(rows(p), "notes 900005 waiting 3 - 1");
});
await test("088 · the Ravelry project an edit belongs to: a piece's own, the whole project's, the only one, or none; the newest link per scope; a pattern page or a link without a number never", () => {
  const target = (p, part) => psql(`SELECT coalesce(craft_ravelry_target('${A.id}','${p}',${part ? `'${part}'` : "NULL"})::text,'-');`);
  const both = seed(A.id, { links: [[null, 1], [1, 2]] });
  assert.deepEqual([target(both.p), target(both.p, both.parts[0]), target(both.p, both.parts[1])], ["1", "1", "2"]);
  const pieces = seed(A.id, { links: [[0, 3], [1, 4]] });
  assert.deepEqual([target(pieces.p), target(pieces.p, pieces.parts[1])], ["-", "4"]);
  const one = seed(A.id, { links: [[0, 5]] });
  assert.deepEqual([target(one.p), target(one.p, one.parts[1])], ["5", "-"]);
  const none = seed(A.id, { links: [] });
  psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${none.p}'; INSERT INTO craft_notes (user_id, project_id, text) VALUES ('${A.id}','${none.p}','x');`);
  assert.deepEqual([target(none.p), rows(none.p)], ["-", ""]);
  psql(`INSERT INTO craft_links (user_id, project_id, kind, title, url, sort_order, created_at) VALUES ('${A.id}','${one.p}','ravelry','No number','https://www.ravelry.com/projects/testknitter/other',0,now());`);
  assert.equal(target(one.p, one.parts[1]), "-");
});
await test("088 · a piece removed, or a Reset that has no new piece for it: its link never becomes the whole project's, however new it is; the only link stays the only link", () => {
  const target = (p, part) => psql(`SELECT coalesce(craft_ravelry_target('${A.id}','${p}',${part ? `'${part}'` : "NULL"})::text,'-');`);
  for (const lose of [(s) => `DELETE FROM craft_parts WHERE id='${s.parts[0]}';`, (s) => `UPDATE craft_links SET part_id=NULL WHERE part_id='${s.parts[0]}';`]) {
    const whole = seed(A.id, { links: [[null, 111]] });
    psql(`INSERT INTO craft_links (user_id, project_id, part_id, kind, title, url, sort_order) VALUES ('${A.id}','${whole.p}','${whole.parts[0]}','ravelry','Newer','${PAGE}222',1);`);
    psql(lose(whole)); assert.deepEqual([target(whole.p), target(whole.p, whole.parts[1])], ["111", "111"]);
    const pieces = seed(A.id, { links: [[0, 3], [1, 4]] });
    psql(lose(pieces)); assert.deepEqual([target(pieces.p), target(pieces.p, pieces.parts[1])], ["-", "4"]);
    psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${pieces.p}';`); assert.equal(rows(pieces.p), "");
    const one = seed(A.id, { links: [[0, 5]] });
    psql(lose(one)); assert.deepEqual([target(one.p), target(one.p, one.parts[1])], ["5", "-"]);
  }
});
await test("088 · a piece linked to another Ravelry project: its note, changed, marks the new one only; removed, it leaves the old one as it is; a removed note's piece is kept with the mark", () => {
  const s = seed(A.id, { links: [[0, 1], [1, 1]] }), note = (part, text) => psql(`INSERT INTO craft_notes (user_id, project_id, part_id, text) VALUES ('${A.id}','${s.p}','${s.parts[part]}','${text}') RETURNING id;`);
  const [a, b, c] = [note(0, "a"), note(0, "b"), note(1, "c")];
  assert.equal(rows(s.p), "notes 1 waiting 3 - 3");
  psql(`DELETE FROM craft_links WHERE part_id='${s.parts[0]}'; INSERT INTO craft_links (user_id, project_id, part_id, kind, title, url, sort_order) VALUES ('${A.id}','${s.p}','${s.parts[0]}','ravelry','Other','${PAGE}2',0);`);
  psql(`UPDATE craft_notes SET text='a2' WHERE id='${a}';`); assert.equal(rows(s.p), "notes 1 waiting 3 - 3; notes 2 waiting 1 - 1");
  psql(`UPDATE craft_notes SET text='a3' WHERE id='${a}';`); assert.equal(rows(s.p), "notes 1 waiting 3 - 3; notes 2 waiting 2 - 1", "marked again, not carried twice");
  psql(`DELETE FROM craft_notes WHERE id='${b}';`); assert.equal(rows(s.p), "notes 1 waiting 3 - 2; notes 2 waiting 2 - 1");
  psql(`DELETE FROM craft_notes WHERE id='${c}';`); assert.equal(rows(s.p), "notes 1 waiting 4 - 2; notes 2 waiting 2 - 1");
  assert.equal(psql(`SELECT was->>'${c}' FROM craft_ravelry_sync WHERE project_id='${s.p}' AND ravelry_id=1;`), s.parts[1]);
});
/** A second database session that holds a lock until it is ended. */
async function holding(sql, work) {
  const name = `hold-${randomUUID().slice(0, 8)}`, child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-q"], { stdio: ["pipe", "ignore", "ignore"] });
  child.stdin.end(`SET application_name='${name}'; BEGIN; ${sql}; SELECT pg_sleep(60); ROLLBACK;`);
  try {
    for (let i = 0; psql(`SELECT count(*) FROM pg_stat_activity WHERE application_name='${name}' AND query LIKE '%pg_sleep%' AND wait_event='PgSleep';`) !== "1"; i++) { if (i > 40) throw new Error("the second session never held its lock"); await new Promise((r) => setTimeout(r, 100)); }
    return await work();
  } finally { psql(`SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name='${name}';`); }
}
await test("088 · a second session that holds the row, or the whole table: the edit is still saved, well inside the API's time limit", async () => {
  const { p } = seed(A.id);
  psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${p}'; INSERT INTO craft_notes (user_id, project_id, text) VALUES ('${A.id}','${p}','first');`);
  const before = rows(p); let n = 0;
  for (const lock of [`SELECT 1 FROM craft_ravelry_sync WHERE project_id='${p}' FOR UPDATE`, "LOCK TABLE craft_ravelry_sync IN ACCESS EXCLUSIVE MODE"]) {
    await holding(lock, async () => {
      const gear = `US 6 try ${++n}`, at = Date.now();
      const line = await A.client.from("craft_projects").update({ gear }).eq("project_id", p).select("gear");
      assert.deepEqual([line.error, line.data?.[0]?.gear], [null, gear], lock);
      const note = await A.client.from("craft_notes").insert({ user_id: A.id, project_id: p, text: `kept ${n}` }).select("id").single();
      assert.equal(note.error, null, lock);
      const gone = await A.client.from("craft_notes").delete().eq("id", note.data.id).select("id");
      assert.deepEqual([gone.error, gone.data?.length], [null, 1], lock);
      assert.ok(Date.now() - at < 7000, `three edits took ${Date.now() - at} ms`);
    });
  }
  assert.equal(rows(p), before, "saved, only not queued");
  psql(`UPDATE craft_projects SET gear='US 5' WHERE project_id='${p}';`); assert.notEqual(rows(p), before, "the next one marks as usual");
});
await test("088 · marking never stops an edit: with the table out of the way the edit is still saved; deleting the project takes its rows along", () => {
  const { p } = seed(A.id);
  const saved = psql(`BEGIN; ALTER TABLE craft_ravelry_sync RENAME TO gone; UPDATE craft_projects SET gear='US 7' WHERE project_id='${p}'; INSERT INTO craft_notes (user_id, project_id, text) VALUES ('${A.id}','${p}','kept'); SELECT gear || (SELECT count(*) FROM craft_notes WHERE project_id='${p}') FROM craft_projects WHERE project_id='${p}'; ROLLBACK;`);
  assert.equal(saved, "US 72");
  psql(`UPDATE craft_projects SET gear='US 7' WHERE project_id='${p}'; INSERT INTO craft_notes (user_id, project_id, text) VALUES ('${A.id}','${p}','x'); DELETE FROM projects WHERE id='${p}';`);
  assert.equal(psql(`SELECT count(*) FROM craft_ravelry_sync WHERE project_id='${p}';`), "0");
});

// ── The real routes and the runner, a fake Ravelry ───────────────────────────
const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures/ravelry/${name}.json`, import.meta.url), "utf8"));
const sizes = fx("needle_sizes").needle_sizes;
function fakeRavelry(extra = {}) {
  const fake = { posts: [], down: false, project: { ...fx("project").project, private_notes: "Gift", needle_sizes: sizes.filter((s) => s.id === 8), ...extra } };
  http.setRavelryFetchForTests(async (target, init = {}) => {
    await fake.gate?.();
    if (fake.down) return new Response("", { status: 503 });
    const path = new URL(target).pathname, reply = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (path === "/needles/sizes.json") return reply({ needle_sizes: sizes });
    if (path.startsWith("/patterns/")) return reply(fx("pattern"));
    if (init.method === "POST") { const data = JSON.parse(new URLSearchParams(String(init.body)).get("data")); fake.posts.push(data); fake.project = { ...fake.project, ...data, ...(data.needle_sizes ? { needle_sizes: sizes.filter((s) => data.needle_sizes.includes(s.id)) } : {}) }; }
    return reply({ project: fake.project });
  });
  service.clearRavelryCaches(); edits.clearRavelrySizes();
  return fake;
}
let planned = [];
later.setLaterForTests((work) => planned.push(work), 0);
service.setCheckRetryMsForTests(0);
// The container's clock can run a little ahead of this one: an edit must not look newer than now (the app allows 3 s).
const settle = async () => { await new Promise((r) => setTimeout(r, 400)); const work = planned; planned = []; for (const one of work) await one(); };
const call = async (handler, method, p, body, who = A) => {
  const r = new NextRequest(`http://localhost/api/craft/${p}/x`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  writeInternalAuthContext(r, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: "session" });
  const res = await handler(r, { params: Promise.resolve({ projectId: p }) });
  return { status: res.status, body: await res.json() };
};
const setGear = async (p, needles) => {
  const change = { kind: "needles", needles }, preview = await call(R.preview.POST, "POST", p, { change });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const saved = await call(R.gear.POST, "POST", p, { change, token: preview.body.token });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
};
await test("088 with the app: needles, row gauge and a note go as one write; undo goes too; the old note never does; the copy is on the project's notes", async () => {
  const { p } = seed(A.id, { gear: "US 8 / 5 mm · 20 sts = 4 in" }), fake = fakeRavelry({ gauge: 20, gauge_divisor: 4 });
  await setGear(p, "US 7 / 4.5 mm · 20 sts = 4 in");
  assert.equal((await call(R.rowGauge.POST, "POST", p, { rows_per_inch: 7 })).status, 200);
  const note = await call(R.notes.POST, "POST", p, { text: "Used 2 skeins" });
  assert.equal(note.status, 201, JSON.stringify(note.body));
  await settle();
  assert.deepEqual(fake.posts, [{ needle_sizes: [7], row_gauge: 28, private_notes: "Gift\n\nUsed 2 skeins" }]);
  assert.match(rows(p), /^gauge 900005 idle .*; needles 900005 idle .*; notes 900005 idle /);
  assert.equal(psql(`SELECT n.status FROM notes n JOIN note_links l ON l.note_id=n.id WHERE l.entity_id='${p}' AND n.title LIKE 'Ravelry copy before an edit%';`), "archived");
  await setGear(p, "US 8 / 5 mm · 20 sts = 4 in");
  assert.equal((await call(R.notes.DELETE, "DELETE", p, { id: note.body.note.id })).status, 200);
  await settle();
  assert.deepEqual(fake.posts[1], { needle_sizes: [8], private_notes: "Gift" });
});
await test("088 with the app: down is saved and retried; changed on Ravelry is asked; Import again settles the line and marks nothing; no other user sees or runs it", async () => {
  const { p } = seed(A.id), fake = fakeRavelry();
  fake.down = true; await setGear(p, "US 7"); await settle();
  assert.match(rows(p), /needles 900005 failed/);
  fake.down = false; await call(R.edits.POST, "POST", p, { action: "run", force: true });
  assert.deepEqual(fake.posts, [{ needle_sizes: [7] }]);
  fake.project = { ...fake.project, needle_sizes: sizes.filter((s) => s.id === 10) };
  await setGear(p, "US 6"); await settle();
  assert.match(rows(p), /needles 900005 changed/);
  assert.equal(fake.posts.length, 1);
  assert.equal((await call(R.edits.POST, "POST", p, { action: "run", force: true }, B)).status, 503);
  const again = await call(R.link.POST, "POST", p, { ravelry_id: 900005, part_id: null, gear: "ravelry" });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.match(psql(`SELECT gear FROM craft_projects WHERE project_id='${p}';`), /^US 10/);
  assert.match(rows(p), /^gauge 900005 idle .*; needles 900005 idle /);
  await call(R.edits.POST, "POST", p, { action: "run", force: true });
  assert.equal(fake.posts.length, 1);
});
await test("088 with the app: two runs at once make one write", async () => {
  const { p } = seed(A.id), fake = fakeRavelry();
  await setGear(p, "US 7"); planned = [];
  await Promise.all([1, 2, 3].map(() => call(R.edits.POST, "POST", p, { action: "run", force: true })));
  assert.equal(fake.posts.length, 1);
});
await test("088 with the app: two craft projects on one Ravelry project, sent at the same moment: one write at a time, and both notes are there in the end", async () => {
  const one = seed(A.id), two = seed(A.id), fake = fakeRavelry(); let inside = 0, most = 0;
  fake.gate = async () => { most = Math.max(most, ++inside); await new Promise((r) => setTimeout(r, 40)); inside--; };
  for (const [s, text] of [[one, "From one"], [two, "From two"]]) assert.equal((await call(R.notes.POST, "POST", s.p, { text })).status, 201);
  planned = []; await new Promise((r) => setTimeout(r, 400));
  const run = (s) => call(R.edits.POST, "POST", s.p, { action: "run", force: true });
  await Promise.all([run(one), run(two)]);
  assert.equal(most, 1, "their calls never overlap");
  await run(one); await run(two);
  assert.deepEqual([fake.posts.length, fake.project.private_notes.split("\n\n").sort()], [2, ["From one", "From two", "Gift"]]);
  assert.equal(psql("SELECT count(*) FROM craft_ravelry_claims;"), "0", "nothing left behind");
});
await test("088 with the app: relinked or unlinked while an edit waits: the old Ravelry project gets nothing, and what waited is settled", async () => {
  for (const next of [`INSERT INTO craft_links (user_id, project_id, kind, title, url, sort_order) SELECT user_id, project_id, 'ravelry', 'Other', '${PAGE}900077', 0 FROM craft_projects WHERE project_id=`, ""]) {
    const { p } = seed(A.id), fake = fakeRavelry();
    await setGear(p, "US 7"); assert.equal((await call(R.notes.POST, "POST", p, { text: "x" })).status, 201);
    psql(`DELETE FROM craft_links WHERE project_id='${p}'; ${next ? `${next}'${p}';` : ""}`);
    await settle();
    assert.deepEqual([fake.posts.length, rows(p).match(/idle/g)?.length, rows(p).includes("900077")], [0, 3, false], rows(p));
  }
});
for (const id of users.reverse()) { const { error } = await admin.auth.admin.deleteUser(id); if (error) { failed++; console.error("cleanup failed", error.message); } }
console.log(`\ntest:craft-088-db: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
