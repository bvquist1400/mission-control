#!/usr/bin/env node
// Craft interim fix (083) on a disposable LOCAL stack (CRAFT_TEST_*): Mark reached, Change total raise-only, the
// section's own number, Check round labels…, the stored pattern starts and 083's rollback. S1–S8 of
// prompts/build-craft-interim.md plus Astra's added tests. Fake data shaped like the 12/18 mittens only (no live ids).
// Destructive only to this local stack (S8 rolls 083 back and re-applies it).
import { counter, rightPane } from "./fixtures/craft/counter-html.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createClient } from "@supabase/supabase-js";
import { put087Back, take087Off } from "./fixtures/craft/slice4-087.mjs";

const url = process.env.CRAFT_TEST_SUPABASE_URL, anon = process.env.CRAFT_TEST_ANON_KEY, key = process.env.CRAFT_TEST_SERVICE_ROLE_KEY, container = process.env.CRAFT_TEST_DB_CONTAINER;
if (!url || !anon || !key || container !== "supabase_db_mc-pace" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error("Set CRAFT_TEST_SUPABASE_URL, CRAFT_TEST_ANON_KEY, CRAFT_TEST_SERVICE_ROLE_KEY and CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace (disposable local stack only).");
  process.exit(2);
}
const root = new URL("../", import.meta.url);
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const psql = (sql) => execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
const psqlRaw = (path) => psql(readFileSync(new URL(path, root), "utf8"));
// Craft slice 1 (084) sits on 083: applying or rolling back 083 under it takes 084 off first, and 084 goes back on
// when 083 is applied again (so every test here runs on 083 + 084 as shipped, and 083's own steps run on 083).
const has084 = () => psql("SELECT to_regprocedure('craft_count(uuid,uuid,text,text,jsonb,integer)') IS NOT NULL;") === "t";
// Craft slice 2 (085) sits on 084 the same way: off before it, back on after it.
const has085 = () => psql("SELECT to_regprocedure('craft_timer_quiet(uuid,text,uuid,uuid,integer,text)') IS NOT NULL;") === "t";
let off084 = false, off085 = false;
const psqlFile = (path) => {
  if (!/083_craft_interim/.test(path)) return psqlRaw(path);
  take087Off(psql);
  if (has085()) { psqlRaw("supabase/rollbacks/085_craft_quiet_timer.down.sql"); off085 = true; }
  if (has084()) { psqlRaw("supabase/rollbacks/084_craft_structure.down.sql"); off084 = true; }
  psqlRaw(path);
  if (off084 && path.startsWith("supabase/migrations/")) { psqlRaw("supabase/migrations/084_craft_structure.sql"); off084 = false; }
  if (off085 && !off084 && path.startsWith("supabase/migrations/")) { psqlRaw("supabase/migrations/085_craft_quiet_timer.sql"); put087Back(psql); off085 = false; }
};
let passed = 0, failed = 0;
const only = process.env.CRAFT_INTERIM_ONLY ? new RegExp(process.env.CRAFT_INTERIM_ONLY) : null;
async function test(name, fn) {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, process.env.CRAFT_INTERIM_STACK ? e.stack : e.message, e.stderr?.toString() ?? ""); }
}
const users = [];
async function user() {
  const password = randomUUID(), email = `craft-interim-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  for (let i = 0; i < 20 && /issued at future/i.test((await client.from("craft_projects").select("project_id").limit(1)).error?.message ?? ""); i++) await new Promise((wait) => setTimeout(wait, 500)); // the stack's clock can run behind
  return { id: data.user.id, client };
}
process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
process.env.MISSION_CONTROL_API_KEY = `craft-interim-test-${randomUUID()}`;
delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;
registerHooks({ load(u, context, nextLoad) {
  if (u.startsWith("file:") && u.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (u.startsWith("file:") && u.endsWith("/components/ui/Modal.tsx")) {
    return { format: "module", shortCircuit: true, source: `import { jsx, jsxs } from "react/jsx-runtime";
export function Modal({ open, title, children }) { return open ? jsxs("div", { role: "dialog", "aria-modal": "true", "aria-label": title, children: [jsx("h2", { children: title }), children] }) : null; }` };
  }
  if (u.startsWith("file:") && u.endsWith(".tsx")) {
    const fileName = fileURLToPath(u);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(u, context);
} });
const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const rowRoute = await import("../src/app/api/craft/[projectId]/row/route.ts");
const totalRoute = await import("../src/app/api/craft/[projectId]/total/route.ts");
// 083's new modules load softly, so the same file shows each test failing on f68ab25 (before the fix), not one crash.
const soft = async (path) => { try { return await import(path); } catch (e) { console.error(`(not loaded: ${path}: ${e.message.split("\n")[0]})`); return {}; } };
const reachRoute = await soft("../src/app/api/craft/[projectId]/reach/route.ts");
const relabelRoute = await soft("../src/app/api/craft/[projectId]/relabel/route.ts");
const sittingsRoute = await import("../src/app/api/craft/[projectId]/sittings/route.ts");
const timerRoute = await import("../src/app/api/craft/[projectId]/timer/route.ts");
const frogRoute = await import("../src/app/api/craft/[projectId]/frog/route.ts");
const partRoute = await import("../src/app/api/craft/[projectId]/part/route.ts");
const detailRoute = await import("../src/app/api/craft/[projectId]/route.ts");
const K = await soft("../src/lib/craft/counter.ts");
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const { ChangeTotalSheet } = await import("../src/components/craft/CraftSheets.tsx");

const lit = (t) => `$lit$${t}$lit$`;
const ctx = (projectId) => ({ params: Promise.resolve({ projectId }) });
const req = (who, method, path, body) => {
  const r = new NextRequest(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(r, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: "session" });
  return r;
};
const post = async (route, who, projectId, path, body) => {
  const res = await route.POST(req(who, "POST", `/api/craft/${projectId}/${path}`, body), ctx(projectId));
  return { status: res.status, body: await res.json() };
};
const getView = async (who, projectId) => (await detailRoute.GET(req(who, "GET", `/api/craft/${projectId}`), ctx(projectId))).json();
const reach = (who, m, body) => post(reachRoute, who, m.projectId, "reach", body);
const relabel = (who, m, body) => post(relabelRoute, who, m.projectId, "relabel", body);
/** Check round labels…, per section (fix round 2): the plan, a section of it by segment, and a commit of chosen sections. */
const relabelPlanOf = async (who, m) => (await relabel(who, m, { action: "preview" })).body.result;
const secOf = (plan, m, segKey, part = m.m1) => plan.sections.find((x) => x.part_id === part && x.segment_id === m.segs[segKey]);
const pick = (...entries) => entries.map(([x, action]) => ({ part_id: x.part_id, key: x.key, action, fingerprint: x.fingerprint }));
const applyChoices = (who, m, ...entries) => relabel(who, m, { action: "commit", choices: pick(...entries) });
const changeIdOf = (reply, i = 0) => reply.body.result.changes[i].change_id;
const numberingOf = (m, segKey, part = m.m1) => psql(`SELECT coalesce(string_agg(numbering, ','), '-') FROM craft_section_starts WHERE part_id='${part}' AND segment_id='${m.segs[segKey]}';`);

const CHECK = "Check: hand 3 in above the thumb gap?";
/**
 * The 12/18 mittens. Mitten 1 (a 'straight' piece, total 54): Cuff rows 1–10 and Thumb gusset rows 11–27 ticked; Hand
 * rows 28–48 = 16 plain "Rnd N · knit" and 5 "Rnd N (est.) · knit" (labels 1–21), then the step "Check: hand 3 in above
 * the thumb gap?"; `handTicked` of them knitted (15 on 12/18); Top decreases rows 49–54 labelled "Rnd 50…55" (074's
 * damage). Mitten 2 (its own piece): Hand rows 1–21 and Top decreases 22–27, nothing knitted. Mitten 3 ('label', set up
 * from labels that ran on): Thumb gusset rows 1–17 ticked, Hand rows 18–45 (39–45 est.) "Rnd 18…45", then "Check: hand
 * 4 in above the thumb gap?"; 2 knitted.
 */
function seed(owner, { handTicked = 15, damaged = true, handLabelFrom = 1 } = {}) {
  const m = { projectId: randomUUID(), m1: randomUUID(), m2: randomUUID(), m3: randomUUID(), tasks: {}, items: {}, segs: {} };
  const section = randomUUID();
  let sql = `INSERT INTO projects (id, user_id, name, tags, unit_label) VALUES ('${m.projectId}','${owner}','Fake Mittens',ARRAY['knitting'],'stitches');
INSERT INTO project_sections (id, user_id, project_id, name, sort_order) VALUES ('${section}','${owner}','${m.projectId}','Mittens',0);
INSERT INTO craft_projects (project_id, user_id, craft) VALUES ('${m.projectId}','${owner}','knit');
INSERT INTO craft_parts (id, user_id, project_id, name, sort_order, total_rows, row_word, quarters, stitch_count, row_numbering) VALUES
  ('${m.m1}','${owner}','${m.projectId}','Mitten 1',0,54,'round',false,36,'straight'),
  ('${m.m2}','${owner}','${m.projectId}','Mitten 2',1,27,'round',false,36,'straight'),
  ('${m.m3}','${owner}','${m.projectId}','Mitten 3',2,45,'round',false,36,'label');\n`;
  const task = (k, title, i) => { const id = randomUUID(); m.tasks[k] = id; sql += `INSERT INTO tasks (id, user_id, project_id, section_id, title, status, created_at) VALUES ('${id}','${owner}','${m.projectId}','${section}',${lit(title)},'Planned','2026-12-01T00:00:0${i}Z');\n`; return id; };
  const seg = (k, part, taskId, name, from, to, sort) => { const id = randomUUID(); m.segs[k] = id; sql += `INSERT INTO craft_segments (id, user_id, part_id, task_id, name, from_row, to_row, sort_order) VALUES ('${id}','${owner}','${part}','${taskId}',${lit(name)},${from},${to},${sort});\n`; };
  const item = (k, taskId, text, sort, done, part = null, row = null, type = null) => {
    const id = randomUUID(); m.items[k] = id;
    sql += `INSERT INTO task_checklist_items (id, user_id, task_id, text, is_done, completed_at, sort_order, unit_count, work_type, craft_part_id, craft_row, created_at) VALUES ('${id}','${owner}','${taskId}',${lit(text)},${done},${done ? "'2026-12-10T23:00:00Z'" : "NULL"},${sort},${part ? 36 : "NULL"},${type ? lit(type) : "NULL"},${part ? `'${part}'` : "NULL"},${row ?? "NULL"},'2026-12-01T00:00:00Z');\n`;
  };
  const cuff = task("cuff", "Mitten 1 · Cuff", 1), gus = task("gus", "Mitten 1 · Thumb gusset", 2), hand = task("hand", "Mitten 1 · Hand", 3), top = task("top", "Mitten 1 · Top decreases", 4);
  seg("cuff", m.m1, cuff, "Cuff", 1, 10, 0); seg("gus", m.m1, gus, "Thumb gusset", 11, 27, 1); seg("hand", m.m1, hand, "Hand", 28, 48, 2); seg("top", m.m1, top, "Top decreases", 49, 54, 3);
  for (let r = 1; r <= 10; r++) item(`m1:${r}`, cuff, `Rnd ${r} · k1, p1 rib`, r, true, m.m1, r, "rib");
  for (let r = 11; r <= 27; r++) item(`m1:${r}`, gus, `Rnd ${r - 10} · gusset`, r, true, m.m1, r, "stockinette");
  for (let r = 28; r <= 48; r++) { const n = r - 27 + handLabelFrom - 1; item(`m1:${r}`, hand, n - handLabelFrom + 1 <= 16 ? `Rnd ${n} · knit` : `Rnd ${n} (est.) · knit`, r, r - 27 <= handTicked, m.m1, r, "stockinette"); }
  item("check", hand, CHECK, 100, false);
  item("thumbNote", hand, "Thumb: put 13 sts on waste yarn", 101, false);
  for (let r = 49; r <= 54; r++) item(`m1:${r}`, top, `Rnd ${damaged ? r + 1 : r - 48} · k2tog around the markers`, r, false, m.m1, r, "decrease");
  const hand2 = task("hand2", "Mitten 2 · Hand", 5), top2 = task("top2", "Mitten 2 · Top decreases", 6);
  seg("hand2", m.m2, hand2, "Hand", 1, 21, 0); seg("top2", m.m2, top2, "Top decreases", 22, 27, 1);
  for (let r = 1; r <= 21; r++) item(`m2:${r}`, hand2, r <= 16 ? `Rnd ${r} · knit` : `Rnd ${r} (est.) · knit`, r, false, m.m2, r, "stockinette");
  item("check2", hand2, CHECK, 100, false);
  for (let r = 22; r <= 27; r++) item(`m2:${r}`, top2, `Rnd ${r - 21} · k2tog around the markers`, r, false, m.m2, r, "decrease");
  const gus3 = task("gus3", "Mitten 3 · Thumb gusset", 7), hand3 = task("hand3", "Mitten 3 · Hand", 8);
  seg("gus3", m.m3, gus3, "Thumb gusset", 1, 17, 0); seg("hand3", m.m3, hand3, "Hand", 18, 45, 1);
  for (let r = 1; r <= 17; r++) item(`m3:${r}`, gus3, `Rnd ${r} · gusset`, r, true, m.m3, r, "stockinette");
  for (let r = 18; r <= 45; r++) item(`m3:${r}`, hand3, r <= 38 ? `Rnd ${r} · knit` : `Rnd ${r} (est.) · knit`, r, r <= 19, m.m3, r, "stockinette");
  item("check3", hand3, "Check: hand 4 in above the thumb gap?", 100, false);
  sql += `UPDATE craft_projects SET active_part_id = '${m.m1}' WHERE project_id = '${m.projectId}';\n`;
  psql(sql);
  return m;
}
const rowsOf = (part) => psql(`SELECT coalesce(string_agg(craft_row || '=' || text || '/' || is_done, ' | ' ORDER BY craft_row), '') FROM task_checklist_items WHERE craft_part_id='${part}';`);
/** Every item of the project's tasks, whole (what nothing but the action may change). */
const snapshot = (m, where = "true") => psql(`SELECT coalesce(md5(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id)), '-') FROM task_checklist_items i WHERE i.task_id IN (SELECT id FROM tasks WHERE project_id='${m.projectId}') AND ${where};`);
const facts = (m) => psql(`SELECT md5(coalesce((SELECT string_agg(to_jsonb(s)::text, ',' ORDER BY s.id) FROM craft_segments s WHERE s.part_id IN ('${m.m1}','${m.m2}','${m.m3}')), '') || coalesce((SELECT string_agg(id::text || ':' || total_rows || ':' || coalesce(row_numbering, '-') || ':' || quarter || ':' || coalesce(quarter_row, 0), ',' ORDER BY id) FROM craft_parts WHERE project_id='${m.projectId}'), '') || coalesce((SELECT string_agg(to_jsonb(n)::text, ',' ORDER BY n.id) FROM craft_notes n WHERE n.project_id='${m.projectId}'), '') || coalesce((SELECT string_agg(to_jsonb(f)::text, ',' ORDER BY f.id) FROM craft_frogs f WHERE f.part_id IN ('${m.m1}','${m.m2}','${m.m3}')), ''));`);
const itemRow = (id) => psql(`SELECT to_jsonb(i) - 'completed_at' FROM task_checklist_items i WHERE id='${id}';`);
const isDone = (id) => psql(`SELECT is_done FROM task_checklist_items WHERE id='${id}';`);
const handRows = (m) => Array.from({ length: 21 }, (_, i) => m.items[`m1:${28 + i}`]);
const starts = (m) => psql(`SELECT coalesce(string_agg(coalesce(segment_id::text, 't:' || task_id) || '=' || start_number || '/' || rule, ',' ORDER BY coalesce(segment_id::text, task_id::text)), '') FROM craft_section_starts WHERE project_id='${m.projectId}';`);

/** A second database session that holds a transaction open (fix round 1: overlapping edits, not edits that finished first). */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
function session(label) {
  const child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"]);
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  const closed = new Promise((done) => child.on("close", done));
  child.stdin.write(`SET application_name = '${label}';\n`);
  return {
    send: (sql) => child.stdin.write(sql + "\n"),
    async wait(marker) { for (let i = 0; i < 400; i++) { if (output.includes(marker)) return; if (output.includes("ERROR:")) throw new Error(`${label}: ${output}`); await sleep(25); } throw new Error(`${label}: missing ${marker}: ${output}`); },
    async end() { child.stdin.end(); await closed; return output; },
  };
}
/** Holds an uncommitted UPDATE of one item's words (the same direct item UPDATE the checklist PATCH route does). */
async function holdEdit(label, itemId, text) {
  const s = session(label);
  s.send(`BEGIN; UPDATE task_checklist_items SET text = ${lit(text)} WHERE id = '${itemId}'; SELECT 'held-${label}';`);
  await s.wait(`held-${label}`);
  return s;
}
/** True once a database backend (not the holder) is waiting on a lock inside one of the counter functions. */
async function counterWaiting(fn) {
  for (let i = 0; i < 400; i++) {
    if (Number(psql(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%${fn}%' AND application_name <> 'psql';`)) >= 1) return true;
    await sleep(25);
  }
  return false;
}

/** PostgREST reloads its schema cache on NOTIFY, a moment after the migration commits. */
async function schemaReloaded(who) {
  for (let i = 0; i < 50; i++) {
    const r = await who.client.from("craft_counter_changes").select("id").limit(1);
    const f = await who.client.rpc("craft_reach_undo", { p_user_id: who.id, p_change_id: randomUUID() });
    if (!r.error && f.error?.code !== "PGRST202") return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error("schema cache did not reload");
}
/** Every number the screen shows for the current row and the next two (Astra: one numbering everywhere). Slice 2: the counter's own, and the pattern pane's rows. */
function screenNumbers(view) {
  const html = renderToStaticMarkup(createElement(CraftScreen, { view }));
  const c = counter(html);
  const big = Number(c.number), of = Number(c.of?.match(/^of ([\d,]+)/)?.[1]);
  // The inside screen's "Next rows" list: the same rows, so the same numbers (fix round 1: it showed the raw labels).
  const list = rightPane(html).match(/<ol class="craft-next">([\s\S]*?)<\/ol>/)?.[1] ?? "";
  const nextRows = [...list.matchAll(/<li(?: class="([^"]*)")?(?: data-section-start="")?>([\s\S]*?)<\/li>/g)].filter((x) => !/craft-next-check/.test(x[1] ?? "")).map((x) => {
    const span = x[2].match(/^(?:<b class="craft-then-sec">[^<]*<\/b>)?<span>(?:[^<]*? · )?(?:round|row) (\d+)<\/span><p>([^<]*)<\/p>$/i);
    if (span) return { n: Number(span[1]), words: span[2] };
    const raw = x[2].match(/^(?:Row|Rnd|Round)\s+(\d+)/i); // the old list: the raw words are the only number it shows
    return { n: raw ? Number(raw[1]) : null, words: x[2], raw: true };
  });
  const then = nextRows.slice(1);
  // A number in the row words would be a second, different number (the 12/18 "Rnd 30" beside "ROUND 49").
  const wordNumbers = [c.instruction, ...then.map((t) => t.words)].map((words) => words.match(/^(?:Row|Rnd|Round)\s+(\d+)/i)?.[1]).map((n) => (n === undefined ? null : Number(n)));
  return { big, of, then: then.map((t) => t.n), label: html.match(/<span class="ck-sr">(?:Round|Row) (\d+) of (\d+)<\/span>/)?.slice(1).map(Number), wordNumbers, nextRows, html };
}
function assertOneNumbering(view, expected) {
  const s = screenNumbers(view);
  assert.equal(s.big, expected.n, "big number");
  assert.equal(s.of, expected.of, "of");
  assert.deepEqual(s.then.slice(0, 2), expected.next, "next two rows");
  assert.deepEqual(s.label, [expected.n, expected.of], "what a screen reader hears");
  // Next rows (the whole counter screen, not only the Now card): the current row, then the next two, same numbers.
  assert.deepEqual(s.nextRows.slice(0, 3).map((r) => r.n), [expected.n, ...expected.next.slice(0, 2)], "Next rows numbers");
  assert.equal(s.nextRows.some((r) => r.raw), false, "Next rows is not the raw words");
  for (const r of s.nextRows.slice(0, 3)) {
    const lead = r.words.match(/^(?:Row|Rnd|Round)\s+(\d+)/i)?.[1];
    if (expected.label) assert.equal(Number(lead), r.n, `Next rows: a 'label' row's words carry the number it shows ("${r.words}")`);
    else assert.equal(lead, undefined, `Next rows: no second number in "${r.words}"`);
  }
  if (expected.label) assert.deepEqual(s.wordNumbers.slice(0, 3), [expected.n, ...expected.next.slice(0, 2)], "label words agree");
  else assert.deepEqual(s.wordNumbers.slice(0, 3).filter((n) => n !== null), [], "no second number in the words");
  return s;
}

let a;
try {
  a = await user();
  process.env.MISSION_CONTROL_USER_ID = a.id;

  // ── S1 ──────────────────────────────────────────────────────────────────────
  await test("S1 six-round early finish: Mark reached removes Hand rounds 16–21 (1 plain, 5 est.), ticks the Check, lands on Top decreases Round 1 of 6; nothing else changes", async () => {
    const m = seed(a.id);
    let v = await getView(a, m.projectId);
    assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of], ["Hand", 16, 21]);
    assert.equal(v.reach?.offered, true, "the Now card offers Mark reached");
    const p = await reach(a, m, { action: "preview", part_id: m.m1 });
    assert.equal(p.status, 200);
    const plan = p.body.result;
    assert.deepEqual(plan.rows.map((r) => r.n), [16, 17, 18, 19, 20, 21]);
    assert.deepEqual(plan.rows.map((r) => r.row), [43, 44, 45, 46, 47, 48]);
    const lines = K.reachPreviewLines(plan, "Top decreases");
    assert.deepEqual(lines, [
      "15 rounds recorded. Remove rounds 16–21?",
      "Hand: they were never knitted (1 plain, 5 estimated). Their numbers stay free, so nothing after them moves.",
      "Marks ‘hand 3 in above the thumb gap’ done.",
      "Top decreases and every other section are unchanged.",
    ]);
    const other = snapshot(m, `NOT (i.id = ANY (ARRAY['${handRows(m).slice(15).join("','")}','${m.items.check}']::uuid[]))`), f = facts(m), m2 = rowsOf(m.m2);
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE id = ANY (ARRAY['${handRows(m).slice(15).join("','")}']::uuid[]);`), "0");
    assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE id = ANY (ARRAY['${handRows(m).slice(0, 15).join("','")}']::uuid[]) AND is_done;`), "15", "every knitted round stays");
    assert.equal(isDone(m.items.check), "t");
    assert.equal(snapshot(m, `NOT (i.id = ANY (ARRAY['${handRows(m).slice(15).join("','")}','${m.items.check}']::uuid[]))`), other, "no other item changed (words, numbers, ticks, order)");
    assert.equal(facts(m), f, "segments, totals, row_numbering, notes, rip-backs unchanged");
    assert.equal(rowsOf(m.m2), m2, "Mitten 2 untouched");
    v = c.body.view;
    assert.equal(v.active_part.row_label, "Top decreases · Round 1 of 6");
    assert.deepEqual([v.active_part.current_row, v.active_part.section.n, v.active_part.section.of], [49, 1, 6]);
    assert.equal(v.active_part.total_rows, 54, "the total and the numbers after the gap stay");
    assert.equal(v.counter_undo.reached.id, c.body.result.change_id);
    assert.equal(psql(`SELECT jsonb_array_length(removed_rows) || '/' || kind FROM craft_counter_changes WHERE id='${c.body.result.change_id}';`), "6/reached");
  });

  await test("S1b (item 6) the step must name a length already reached: gauge, \"in pattern\", stitch-count, blocking and equipment steps never offer Mark reached; real lengths do", async () => {
    const offered = [CHECK, "Work until cuff measures 4 in", "Knit until piece measures 10 cm", "Work until 2½ in", "Knit until piece measures 3”", "Work until 2 1/2 in",
      "Work until ½ in", "Knit until piece measures 3.5 inches", "Measure 12 cm from the cast-on", "Work in the round until piece measures 8 in", "Knit until 3 in. then bind off"];
    // Astra's four, then the equipment and mixed steps (Fable's list file was not found: this is the builder's own 19 and more).
    const astra = ["Check: gauge 20 sts = 4 in?", "Repeat rounds 1–4 in pattern until 8 sts remain", "Check: 12 sts on each side? k 2 in next round", "Block until 60 in long"];
    const equipment = ["Switch to 4 mm needles", "Change to 3.5 mm hook", "Use 40 cm circular", "Place marker", "Switch to 4 mm needles and work until 3 in",
      "Change to a 3 mm hook, then work until piece measures 3 in", "Use 80 cm circular needle and knit until 4 in", "Swap to 2.5 mm double-pointed needles",
      "Switch to the 5 mm DPNs and knit until 2 in", "Put 13 sts on a holder, then knit 2 in", "Cast on 36 sts on 40 cm circular, work until 1 in", "Check gauge: 22 sts and 30 rows = 4 in",
      "Swatch 4 in square and measure", "Check: 20 sts = 4 in?", "Work 4 in from here", "Tension: 5 sts/in over 4 in", "Block to 12 in wide", "Wet block until 8 in",
      "Bind off 8 sts, work 2 in", "Pick up 24 sts along the edge, knit 1 in", "Use 3.5 mm needles until 4 in"];
    assert.ok(equipment.length >= 19);
    const bad = [], m = seed(a.id);
    for (const [list, want] of [[offered, true], [astra, false], [equipment, false]]) {
      for (const text of list) {
        psql(`UPDATE task_checklist_items SET text = ${lit(text)} WHERE id = '${m.items.check}';`);
        const p = await reach(a, m, { action: "preview", part_id: m.m1 });
        if (p.body.result.offered !== want) bad.push(`${want ? "should offer" : "must not offer"}: ${text}`);
        if (Boolean((await getView(a, m.projectId)).reach) !== want) bad.push(`cue ${want ? "missing" : "shown"}: ${text}`);
      }
    }
    assert.deepEqual(bad, []);
    // The pure side (the cue's words) reads the same fractions and marks as the database.
    assert.equal(psql(`SELECT craft_reach_measure('Work until 2½ in')::text || craft_reach_measure('Knit until piece measures 3”')::text || craft_reach_measure('Work 4 in from here')::text;`), "truetruefalse");
  });

  // ── S2 ──────────────────────────────────────────────────────────────────────
  await test("S2 partly worked: round 16 partway in a saved session stays (named \"partly knitted, kept\"); exactly rounds 17–21 go; the place stays on Round 16", async () => {
    const m = seed(a.id);
    const s = await post(sittingsRoute, a, m.projectId, "sittings", { part_id: m.m1, use_timer: false, minutes: 20, date: "2026-12-18", from_row: 42, to_row: 42, expected_row: 43, idempotency_key: randomUUID(), in_progress: true });
    assert.ok([200, 201].includes(s.status), JSON.stringify(s.body).slice(0, 300));
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.deepEqual([plan.offered, plan.partway, plan.rows.map((r) => r.n)], [true, true, [17, 18, 19, 20, 21]]);
    const lines = K.reachPreviewLines(plan, "Top decreases");
    assert.equal(lines[0], "15 rounds recorded. Keep Round 16 in progress and remove rounds 17–21?");
    assert.equal(lines[1], "Round 16 is partly knitted, kept: it stays your place.");
    assert.equal(lines[2], "Hand: they were never knitted (5 estimated). Their numbers stay free, so nothing after them moves.");
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE id='${m.items["m1:43"]}' AND NOT is_done;`), "1", "round 16 stays, unticked");
    assert.equal(psql(`SELECT count(*) FROM work_session_items WHERE checklist_item_id='${m.items["m1:43"]}' AND in_progress;`), "1", "its sitting link stays");
    assert.deepEqual([c.body.view.active_part.current_row, c.body.view.active_part.section.n, c.body.view.active_part.section.of], [43, 16, 16]);
  });

  await test("S2b a round in a sitting or a different round inside the stretch stops it: not offered, and the preview names that round", async () => {
    const m = seed(a.id);
    psql(`INSERT INTO work_sessions (id, user_id, project_id, session_date, minutes, source) VALUES ('${randomUUID()}','${a.id}','${m.projectId}','2026-12-17',10,'manual');
      INSERT INTO work_session_items (session_id, checklist_item_id, user_id) SELECT id, '${m.items["m1:46"]}', '${a.id}' FROM work_sessions WHERE project_id='${m.projectId}';`);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.deepEqual([plan.offered, plan.reason, plan.stop.n, plan.stop.reason], [false, "stopped", 19, "in_sitting"]);
    assert.equal(K.reachRefusalText(plan), "Mark reached can't remove round 19 of Hand: it is in a saved session. Nothing was changed.");
    assert.equal((await getView(a, m.projectId)).reach, null);
    const w = seed(a.id);
    psql(`UPDATE task_checklist_items SET text = 'Rnd 18 (est.) · k2tog, knit to end' WHERE id='${w.items["m1:45"]}';`);
    const wp = (await reach(a, w, { action: "preview", part_id: w.m1 })).body.result;
    assert.deepEqual([wp.offered, wp.stop.n, wp.stop.reason], [false, 18, "words"]);
  });

  // ── S3 ──────────────────────────────────────────────────────────────────────
  await test("S3 reload: a fresh load shows the same place; Undo by the change reference alone restores every row exactly and unticks the Check", async () => {
    const m = seed(a.id);
    const before = handRows(m).slice(15).map(itemRow), checkBefore = itemRow(m.items.check), all = snapshot(m);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    const fresh = await getView(a, m.projectId);
    assert.equal(fresh.active_part.row_label, "Top decreases · Round 1 of 6");
    assert.equal(fresh.counter_undo.reached.id, c.body.result.change_id, "⋯ → Undo Mark reached… after a reload");
    const u = await reach(a, m, { action: "undo", change_id: fresh.counter_undo.reached.id });
    assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
    assert.deepEqual(handRows(m).slice(15).map(itemRow), before, "same id, task, craft_row, words, sort order, units, work type, created_at");
    assert.equal(itemRow(m.items.check), checkBefore);
    assert.equal(snapshot(m), all, "the project's items are exactly as before");
    assert.deepEqual([u.body.view.active_part.section.name, u.body.view.active_part.section.n], ["Hand", 16]);
    assert.equal(u.body.view.counter_undo.reached, null);
  });

  await test("S3b after two Top decreases rounds and a reload, Undo is refused (\"You've knitted 2 rounds of Top decreases since. Undo those first.\") and the place stays Round 3 of 6", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    for (const row of [49, 50]) assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: row })).status, 200);
    const fresh = await getView(a, m.projectId);
    const all = snapshot(m);
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.deepEqual([u.status, u.body.reason, u.body.error], [409, "knitted_since", "You've knitted 2 rounds of Top decreases since. Undo those first."]);
    assert.equal(snapshot(m), all, "nothing changed");
    assert.equal(fresh.active_part.row_label, "Top decreases · Round 3 of 6");
    assert.equal((await getView(a, m.projectId)).active_part.row_label, "Top decreases · Round 3 of 6");
  });

  await test("S3c Undo is refused when the Check was unticked, or a later change on the piece is in effect; nothing changes", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    psql(`UPDATE task_checklist_items SET is_done = false WHERE id='${m.items.check}';`);
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.deepEqual([u.status, u.body.reason], [409, "check_changed"]);
    psql(`UPDATE task_checklist_items SET is_done = true WHERE id='${m.items.check}';`);
    const lp = await relabelPlanOf(a, m);
    assert.equal((await applyChoices(a, m, [secOf(lp, m, "top"), "fix"])).status, 200);
    const later = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.deepEqual([later.status, later.body.reason, later.body.error], [409, "later_change", "A later change on this piece is still in effect. Undo that first."]);
    // A removed number taken again (here written straight into the table) refuses Undo too.
    const n = seed(a.id);
    const np = (await reach(a, n, { action: "preview", part_id: n.m1 })).body.result;
    const nc = await reach(a, n, { action: "commit", part_id: n.m1, fingerprint: np.fingerprint });
    psql(`INSERT INTO task_checklist_items (user_id, task_id, text, is_done, sort_order, craft_part_id, craft_row) VALUES ('${a.id}','${n.tasks.hand}','Rnd 17 · knit',false,44,'${n.m1}',44);`);
    const all = snapshot(n);
    const inUse = await reach(a, n, { action: "undo", change_id: nc.body.result.change_id });
    assert.deepEqual([inUse.status, inUse.body.reason], [409, "number_in_use"]);
    assert.equal(snapshot(n), all, "nothing changed");
  });

  // ── S4 ──────────────────────────────────────────────────────────────────────
  await test("S4 the old lowering can't be invoked: the sheet is raise-only, the route refuses default and take_back (400 lowering_retired, before any database call), and 083's craft_set_total refuses it directly; no words change", async () => {
    const m = seed(a.id);
    const v = await getView(a, m.projectId);
    const html = renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose() {}, view: v, part: v.active_part, send: async () => ({ ok: true }) }));
    assert.doesNotMatch(html, /Last \(est\.\)|take back|Remove the last|Use total/i);
    assert.match(html, /id="craft-total" type="number" inputMode="numeric" min="54"/);
    assert.match(html, /Use <strong>Mark reached<\/strong> on its measuring step/);
    const all = snapshot(m);
    for (const body of [{ part_id: m.m1, total: 48, expected_total: 54 }, { part_id: m.m1, total: 48, expected_total: 54, how: "take_back" }, { part_id: m.m1, total: 54, expected_total: 54, how: "take_back" }]) {
      const r = await post(totalRoute, a, m.projectId, "total", body);
      assert.deepEqual([r.status, r.body.reason], [400, "lowering_retired"], JSON.stringify(body));
    }
    // Before any database call: the same refusal for a project id that doesn't exist.
    const ghost = await post(totalRoute, a, randomUUID(), "total", { part_id: m.m1, total: 1, expected_total: 2 });
    assert.deepEqual([ghost.status, ghost.body.reason], [400, "lowering_retired"]);
    for (const how of [null, "take_back", "after_row"]) {
      const d = await a.client.rpc("craft_set_total", { p_user_id: a.id, p_part_id: m.m1, p_total: 48, p_expected_total: 54, ...(how ? { p_how: how } : {}) });
      assert.deepEqual([d.error, d.data?.status, d.data?.reason], [null, "refused", "lowering_retired"], String(how));
    }
    // A stale screen (it showed 48, the part has 54) asking for 50 is a lowering too: the database refuses it.
    const stale = await post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 50, expected_total: 48 });
    assert.deepEqual([stale.status, stale.body.reason], [409, "lowering_retired"]);
    assert.equal(snapshot(m), all, "no row changed");
    // Raising still works; since 084 (slice 1 follow-up 1) the new rows are numbered by their section, so the
    // counted Top decreases (1–6) gets Rnd 7 and Rnd 8, not the piece's craft_row 55 and 56.
    const up = await post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 56, expected_total: 54, text: "k2tog to end" });
    assert.equal(up.status, 200, JSON.stringify(up.body).slice(0, 200));
    assert.equal(rowsOf(m.m1).split(" | ").slice(-2).join(" | "), "55=Rnd 7 · k2tog to end/false | 56=Rnd 8 · k2tog to end/false");
  });

  await test("S4b no database function rewrites a row's words except 083's craft_relabel / craft_relabel_undo", async () => {
    const fns = psql(`SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
      AND p.prosrc ~* 'update[[:space:]]+task_checklist_items[^;]*set[^;]*[[:space:],]text[[:space:]]*=';`);
    assert.equal(fns, "craft_relabel,craft_relabel_undo");
  });

  // ── S5 ──────────────────────────────────────────────────────────────────────
  await test("S5 another device ticks round 16 after the preview: the whole removal is refused, the Check stays unticked", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 43 })).status, 200);
    const all = snapshot(m);
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.deepEqual([c.status, c.body.reason], [409, "stale"]);
    assert.equal(snapshot(m), all, "nothing removed");
    assert.equal(isDone(m.items.check), "f");
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${m.projectId}';`), "0");
  });

  await test("S5b another device starts round 16 (a sitting saved partway on it) after the preview: refused whole, the Check untouched", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const s = await post(sittingsRoute, a, m.projectId, "sittings", { part_id: m.m1, use_timer: false, minutes: 15, date: "2026-12-18", from_row: 42, to_row: 42, expected_row: 43, idempotency_key: randomUUID(), in_progress: true });
    assert.ok([200, 201].includes(s.status));
    const all = snapshot(m);
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.deepEqual([c.status, c.body.reason], [409, "stale"]);
    assert.equal(snapshot(m), all);
    assert.equal(isDone(m.items.check), "f");
  });

  await test("S5c a label edited after the label preview refuses the fix whole; Round done for 16 from a pre-reach screen is refused stale; the same fingerprint twice changes nothing; a second Undo is refused", async () => {
    const m = seed(a.id);
    const lp = await relabelPlanOf(a, m);
    psql(`UPDATE task_checklist_items SET text = 'Rnd 52 · k2tog around the markers, then purl' WHERE id='${m.items["m1:51"]}';`);
    const all = snapshot(m);
    const r = await applyChoices(a, m, [secOf(lp, m, "top"), "fix"]);
    assert.deepEqual([r.status, r.body.reason], [409, "stale"]);
    assert.equal(snapshot(m), all, "no label changed");
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal(c.status, 200);
    const old = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 43 });
    assert.deepEqual([old.status, old.body.reason], [409, "stale"]);
    const after = snapshot(m);
    const again = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.deepEqual([again.status, again.body.result.status, again.body.result.change_id], [200, "duplicate", c.body.result.change_id]);
    assert.equal(snapshot(m), after, "the second commit changed nothing");
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${m.projectId}';`), "1");
    assert.equal((await reach(a, m, { action: "undo", change_id: c.body.result.change_id })).status, 200);
    const second = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.deepEqual([second.status, second.body.reason], [409, "already_undone"]);
  });

  await test("S5d the stored-change table: owner-only reads, no direct writes (insert, update, delete) even by the owner", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    const b = await user();
    assert.deepEqual((await b.client.from("craft_counter_changes").select("id").eq("id", c.body.result.change_id)).data, []);
    assert.equal((await a.client.from("craft_counter_changes").select("id").eq("id", c.body.result.change_id)).data.length, 1);
    const ins = await a.client.from("craft_counter_changes").insert({ user_id: a.id, project_id: m.projectId, kind: "relabel", relabels: [], preview_fingerprint: "x", after_fingerprint: "x" });
    assert.ok(ins.error, "insert refused");
    const upd = await a.client.from("craft_counter_changes").update({ undone_at: new Date().toISOString() }).eq("id", c.body.result.change_id).select("id");
    assert.ok(upd.error || !upd.data?.length, "update refused");
    await a.client.from("craft_counter_changes").delete().eq("id", c.body.result.change_id);
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE id='${c.body.result.change_id}' AND undone_at IS NULL;`), "1", "still there, not undone");
    assert.ok((await a.client.from("craft_section_starts").insert({ user_id: a.id, project_id: m.projectId, part_id: m.m1, start_number: 9, rule: "default_1" })).error, "starts: no inserts");
    // Fix round 2: the stored numbering choice is written only by craft_relabel / its Undo (the guard), even by the owner and even where the policy allows the row.
    assert.ok((await a.client.from("craft_section_starts").insert({ user_id: a.id, project_id: m.projectId, part_id: m.m1, segment_id: m.segs.top, start_number: 50, rule: "label_text", numbering: "pattern" })).error, "starts: no direct insert of a kept choice");
    const lp = await relabelPlanOf(a, m);
    assert.equal((await applyChoices(a, m, [secOf(lp, m, "top"), "keep"])).status, 200);
    const row = psql(`SELECT id FROM craft_section_starts WHERE part_id='${m.m1}' LIMIT 1;`);
    assert.ok(row, "Keep stored the section's start");
    {
      const flip = await a.client.from("craft_section_starts").update({ numbering: "pattern" }).eq("id", row).select("id");
      assert.ok(flip.error || !flip.data?.length, "starts: no direct update of the numbering");
      const other = await b.client.from("craft_section_starts").update({ numbering: "counted" }).eq("id", row).select("id");
      assert.ok(other.error || !other.data?.length, "starts: another user can't update it");
      assert.ok((await a.client.from("craft_section_starts").update({ start_number: 7 }).eq("id", row).select("id")).error, "starts: only numbering is updatable, and not directly");
      await a.client.from("craft_section_starts").delete().eq("id", row);
      assert.equal(psql(`SELECT count(*) FROM craft_section_starts WHERE id='${row}';`), "1", "starts: no deletes");
    }
    // Another user can't use the functions on this piece.
    const other = await b.client.rpc("craft_reach_undo", { p_user_id: a.id, p_change_id: c.body.result.change_id });
    assert.ok(other.error, "caller must be the owner");
  });

  // ── S6 ──────────────────────────────────────────────────────────────────────
  await test("S6 a 'label' piece numbers by craft_row (Hand Round 20 of 45), even with its words edited; Mark reached leaves craft_row and row_numbering = 'label'; the label check lists nothing for it", async () => {
    const m = seed(a.id);
    assert.equal((await post(partRoute, a, m.projectId, "part", { part_id: m.m3, expected_part_id: m.m1 })).status, 200);
    psql(`UPDATE task_checklist_items SET text = 'Rnd 19 · knit, try it on' WHERE id='${m.items["m3:19"]}';`);
    let v = await getView(a, m.projectId);
    assert.equal(psql(`SELECT row_numbering FROM craft_parts WHERE id='${m.m3}';`), "label");
    assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of, v.active_part.row_label], ["Hand", 20, 45, "Hand · Round 20 of 45"]);
    assertOneNumbering(v, { n: 20, of: 45, next: [21, 22], label: true });
    const lp = await relabelPlanOf(a, m);
    assert.deepEqual(lp.sections.filter((x) => x.part_id === m.m3), [], "a 'label' piece has no section to fix or keep");
    const before = psql(`SELECT string_agg(id || ':' || craft_row, ',' ORDER BY id) FROM task_checklist_items WHERE craft_part_id='${m.m3}' AND craft_row < 39;`);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m3 })).body.result;
    assert.deepEqual(plan.rows.map((r) => r.n), Array.from({ length: 26 }, (_, i) => 20 + i), "pattern numbers 20–45 (craft_row)");
    const c = await reach(a, m, { action: "commit", part_id: m.m3, fingerprint: plan.fingerprint });
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    assert.equal(psql(`SELECT row_numbering FROM craft_parts WHERE id='${m.m3}';`), "label");
    assert.equal(psql(`SELECT string_agg(id || ':' || craft_row, ',' ORDER BY id) FROM task_checklist_items WHERE craft_part_id='${m.m3}' AND craft_row < 39;`), before.split(",").filter((x) => !plan.rows.some((r) => x.startsWith(r.id))).join(","));
    v = c.body.view;
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.equal(u.status, 200);
    assert.equal(psql(`SELECT row_numbering FROM craft_parts WHERE id='${m.m3}';`), "label");
    assertOneNumbering(u.body.view, { n: 20, of: 45, next: [21, 22], label: true });
  });

  await test("S6b a 'straight' piece with the damaged \"Rnd 50–55\": the screen shows Top decreases 1–6; the label check lists that section alone, previews exactly 6 changes, fixes the digits only, and Undo restores the words", async () => {
    const m = seed(a.id, { handTicked: 21 });
    psql(`UPDATE task_checklist_items SET is_done = true WHERE id='${m.items.check}';`);
    const v = await getView(a, m.projectId);
    assert.equal(v.active_part.row_label, "Top decreases · Round 1 of 6");
    assertOneNumbering(v, { n: 1, of: 6, next: [2, 3] });
    const plan = await relabelPlanOf(a, m);
    assert.deepEqual(plan.sections.map((x) => x.section_name), ["Top decreases"], "only the section whose labels differ is listed");
    const top = secOf(plan, m, "top");
    assert.deepEqual([top.state, top.numbering, top.fix.available, top.keep.available], ["offer", "counted", true, true]);
    assert.deepEqual(top.fix.changes.map((c) => `${c.from_label} → ${c.to_label}`), ["Rnd 50 → Rnd 1", "Rnd 51 → Rnd 2", "Rnd 52 → Rnd 3", "Rnd 53 → Rnd 4", "Rnd 54 → Rnd 5", "Rnd 55 → Rnd 6"]);
    assert.equal(K.relabelFixLine(top, 3), "Mitten 1 · Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, Rnd 52 → Rnd 3, Rnd 53 → Rnd 4, Rnd 54 → Rnd 5, Rnd 55 → Rnd 6.");
    const before = psql(`SELECT string_agg(id || ':' || craft_row || ':' || is_done || ':' || sort_order || ':' || coalesce(work_type, ''), ',' ORDER BY id) FROM task_checklist_items WHERE craft_part_id='${m.m1}';`);
    const words = rowsOf(m.m1), f = facts(m);
    const c = await applyChoices(a, m, [top, "fix"]);
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    assert.deepEqual(c.body.result.changes.map((x) => [x.action, x.section_name, x.changed]), [["fix", "Top decreases", 6]]);
    assert.equal(rowsOf(m.m1).split(" | ").slice(-6).join(" | "), [1, 2, 3, 4, 5, 6].map((n, i) => `${49 + i}=Rnd ${n} · k2tog around the markers/false`).join(" | "));
    assert.equal(psql(`SELECT string_agg(id || ':' || craft_row || ':' || is_done || ':' || sort_order || ':' || coalesce(work_type, ''), ',' ORDER BY id) FROM task_checklist_items WHERE craft_part_id='${m.m1}';`), before, "ticks, numbers, order, types unchanged");
    assert.equal(facts(m), f, "segments, totals, row_numbering, notes unchanged");
    assert.notEqual(numberingOf(m, "top"), "pattern", "a fix never changes the numbering choice");
    const again = await relabelPlanOf(a, m);
    assert.deepEqual([again.sections.length, K.relabelPreviewLines(again, "round", 3)[0]], [0, "Every round label already matches its number. Nothing to fix."]);
    assert.deepEqual(c.body.view.counter_undo.relabel.map((x) => x.section_name), ["Top decreases"]);
    const u = await relabel(a, m, { action: "undo", change_id: changeIdOf(c) });
    assert.equal(u.status, 200);
    assert.equal(rowsOf(m.m1), words, "old words back");
  });

  await test("S6c label fix: word, case and separator kept; unnumbered rows left alone; a range row makes the section neither-offered; Undo refused once a fixed row's words changed", async () => {
    const m = seed(a.id, { handTicked: 21 });
    psql(`UPDATE task_checklist_items SET text = CASE craft_row WHEN 49 THEN 'rnd 50: k2tog' WHEN 50 THEN 'ROUND 51 – ssk' WHEN 52 THEN 'k2tog around' ELSE text END WHERE craft_part_id='${m.m1}' AND craft_row BETWEEN 49 AND 52;`);
    const plan = await relabelPlanOf(a, m);
    const top = secOf(plan, m, "top");
    assert.deepEqual(top.fix.changes.map((c) => c.after), ["rnd 1: k2tog", "ROUND 2 – ssk", "Rnd 3 · k2tog around the markers", "Rnd 5 · k2tog around the markers", "Rnd 6 · k2tog around the markers"]);
    assert.deepEqual([top.keep.available, top.keep.reason], [false, "not_all_labelled"], "an unnumbered row means the pattern's numbers can't be kept");
    const c = await applyChoices(a, m, [top, "fix"]);
    assert.equal(c.status, 200);
    assert.equal(psql(`SELECT text FROM task_checklist_items WHERE id='${m.items["m1:52"]}';`), "k2tog around", "the unnumbered row is untouched");
    psql(`UPDATE task_checklist_items SET text = 'rnd 1: k2tog, tug yarn' WHERE id='${m.items["m1:49"]}';`);
    const u = await relabel(a, m, { action: "undo", change_id: changeIdOf(c) });
    assert.deepEqual([u.status, u.body.reason], [409, "text_changed"]);
    // A range row: the section is listed with the reason and neither choice; asking for one anyway changes nothing.
    const r = seed(a.id, { handTicked: 21 });
    psql(`UPDATE task_checklist_items SET text = 'Rnd 52–53 · k2tog' WHERE id='${r.items["m1:51"]}';`);
    const rp = await relabelPlanOf(a, r);
    const rt = secOf(rp, r, "top");
    assert.deepEqual([rt.has_range, rt.fix.available, rt.fix.reason, rt.keep.available, rt.keep.reason], [true, false, "range", false, "range"]);
    assert.equal(K.relabelWhyNot(rt.keep.reason, "round"), "Not offered: it has a range row (like “Rnd 2–3”), so its rounds can't be recounted from their labels. Nothing changes here.");
    const all = snapshot(r);
    for (const action of ["fix", "keep"]) {
      const refused = await applyChoices(a, r, [rt, action]);
      assert.deepEqual([refused.status, refused.body.reason], [409, "stale"], action);
    }
    assert.equal(snapshot(r), all, "nothing changed");
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${r.projectId}';`), "0");
  });

  await test("S6d a row in no segment uses the rows of its own task in that piece as its section", async () => {
    const m = seed(a.id);
    psql(`DELETE FROM craft_segments WHERE id IN ('${m.segs.hand}','${m.segs.top}');`);
    const v = await getView(a, m.projectId);
    assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of], ["Mitten 1 · Hand", 16, 21]);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.deepEqual([plan.offered, plan.rows.map((r) => r.n).join(",")], [true, "16,17,18,19,20,21"]);
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal(c.body.view.active_part.row_label, "Mitten 1 · Top decreases · Round 1 of 6");
  });

  await test("S6e stored pattern starts: backfilled by 083 (hand \"Rnd 18–45\" after gusset 1–17 → 18; section-counted → 1; damaged \"Rnd 50–55\" → 50 by label_text); no interim action changes them", async () => {
    const m = seed(a.id);
    const scarfTask = randomUUID(), scarf = randomUUID();
    psql(`INSERT INTO craft_parts (id, user_id, project_id, name, sort_order, total_rows, row_word, row_numbering) VALUES ('${scarf}','${a.id}','${m.projectId}','Scarf',3,4,'row',NULL);
      INSERT INTO tasks (id, user_id, project_id, title, status) VALUES ('${scarfTask}','${a.id}','${m.projectId}','Scarf rows','Planned');
      INSERT INTO task_checklist_items (user_id, task_id, text, is_done, sort_order, craft_part_id, craft_row) SELECT '${a.id}','${scarfTask}','knit across', false, r, '${scarf}', r FROM generate_series(1, 4) r;`);
    psqlFile("supabase/migrations/083_craft_interim.sql");
    const s = starts(m);
    assert.ok(s.includes(`${m.segs.hand3}=18/craft_row`), s);
    assert.ok(s.includes(`${m.segs.gus3}=1/craft_row`), s);
    assert.ok(s.includes(`${m.segs.top}=50/label_text`), s);
    assert.ok(s.includes(`${m.segs.hand}=1/label_text`), s);
    assert.ok(s.includes(`t:${scarfTask}=1/default_1`), s);
    // Mark reached, Undo, label fix, Undo, raise, Fix count, Ripped back.
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal((await reach(a, m, { action: "undo", change_id: c.body.result.change_id })).status, 200);
    const lp = await relabelPlanOf(a, m);
    const lc = await applyChoices(a, m, [secOf(lp, m, "top"), "fix"]);
    assert.equal((await relabel(a, m, { action: "undo", change_id: changeIdOf(lc) })).status, 200);
    assert.equal((await post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 55, expected_total: 54, text: "k2tog" })).status, 200);
    // Slice 2 (085): the old part-wide Fix count is retired (refused, nothing changed); Undo takes the count back instead.
    assert.deepEqual(await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "fix", expected_row: 43, to_row: 40 }).then((r) => [r.status, r.body.reason]), [409, "fix_retired"]);
    assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "undo", expected_row: 43, to_row: 40 })).status, 200);
    const frog = await post(frogRoute, a, m.projectId, "frog", { part_id: m.m1, expected_row: 40, from_row: 38, to_row: 39, idempotency_key: randomUUID() });
    assert.ok([200, 201].includes(frog.status), JSON.stringify(frog.body).slice(0, 200));
    assert.equal(starts(m), s, "starts unchanged");
  });

  // ── S7 ──────────────────────────────────────────────────────────────────────
  await test("S7 12/18 regression: after Round done, Undo, Fix count, Ripped back, raise, Mark reached, Undo, label fix and Undo, Top decreases still reads 1–6 and only the label fix ever changes words", async () => {
    const m = seed(a.id);
    const topWords = () => psql(`SELECT string_agg(text, '|' ORDER BY craft_row) FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row BETWEEN 49 AND 54;`);
    // The words of every item of the project, by id: an action may add rows (a raise) or remove them (Mark reached),
    // but no item that is still there may have different words.
    const allWords = () => Object.fromEntries(psql(`SELECT id || '|' || md5(text) FROM task_checklist_items WHERE task_id IN (SELECT id FROM tasks WHERE project_id='${m.projectId}');`).split("\n").map((line) => line.split("|")));
    const sameWords = (before, after) => Object.entries(after).filter(([id, hash]) => id in before && before[id] !== hash).map(([id]) => id);
    const topNumbers = (v) => [49, 50, 51, 52, 53, 54].map((r) => v.row_numbers[r]?.n);
    const damaged = topWords();
    let words = allWords();
    const step = async (name, fn, { wordsMayChange = false } = {}) => {
      const r = await fn();
      assert.ok([200, 201].includes(r.status), `${name}: ${JSON.stringify(r.body).slice(0, 200)}`);
      const v = await getView(a, m.projectId);
      assert.deepEqual(topNumbers(v), [1, 2, 3, 4, 5, 6], `${name}: Top decreases numbers`);
      if (!wordsMayChange) assert.deepEqual(sameWords(words, allWords()), [], `${name}: no words changed`);
      words = allWords();
      return { r, v };
    };
    await step("Round done", () => post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 43 }));
    await step("Undo", () => post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "undo_one", expected_row: 44, to_row: 43 }));
    // Slice 2 (085): the old part-wide Fix count is retired (refused, nothing changed); Undo takes the count back instead.
    assert.deepEqual(await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "fix", expected_row: 43, to_row: 42 }).then((r) => [r.status, r.body.reason]), [409, "fix_retired"]);
    await step("Undo to 42", () => post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "undo", expected_row: 43, to_row: 42 }));
    await step("Ripped back", () => post(frogRoute, a, m.projectId, "frog", { part_id: m.m1, expected_row: 42, from_row: 41, to_row: 41, idempotency_key: randomUUID() }));
    await step("Round done x2", async () => { await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 41 }); return post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 42 }); });
    await step("raise", () => post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 55, expected_total: 54, text: "break yarn, draw through" }));
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const { r: rc, v: vr } = await step("Mark reached", () => reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint }));
    assert.equal(vr.active_part.row_label, "Top decreases · Round 1 of 7");
    await step("Undo Mark reached", () => reach(a, m, { action: "undo", change_id: rc.body.result.change_id }));
    assert.equal(topWords(), damaged, "the damage is still there until the label check");
    const lp = await relabelPlanOf(a, m);
    const { r: lr } = await step("label fix", () => applyChoices(a, m, [secOf(lp, m, "top"), "fix"]), { wordsMayChange: true });
    assert.equal(topWords(), [1, 2, 3, 4, 5, 6].map((n) => `Rnd ${n} · k2tog around the markers`).join("|"));
    await step("Undo label fix", () => relabel(a, m, { action: "undo", change_id: changeIdOf(lr) }), { wordsMayChange: true });
    assert.equal(topWords(), damaged);
  });

  await test("S7b one numbering everywhere on a 'straight' piece: Now card, next rows, Round done button and its toast agree after Round done, Mark reached and its Undo", async () => {
    const m = seed(a.id, { handLabelFrom: 1 });
    let v = await getView(a, m.projectId);
    assertOneNumbering(v, { n: 16, of: 21, next: [17, 18] });
    const done = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 43 });
    assertOneNumbering(done.body.view, { n: 17, of: 21, next: [18, 19] });
    assert.equal(done.body.view.row_numbers[43].n, 16, "the toast names round 16");
    await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "undo_one", expected_row: 44, to_row: 43 });
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.equal(plan.current.n, 16, "the cue and the preview use the same number");
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    const s = assertOneNumbering(c.body.view, { n: 1, of: 6, next: [2, 3] });
    assert.equal(counter(s.html).section, "Top decreases");
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assertOneNumbering(u.body.view, { n: 16, of: 21, next: [17, 18] });
    v = u.body.view;
    assert.deepEqual(counter(screenNumbers(v).html).cue, { kind: "measure", title: "Measure 3 in", text: "Above the thumb gap", button: "Mark reached" });
  });

  await test("S7c one numbering on the whole screen where labels run on: a straight piece whose Hand reads Rnd 18–38 (Rnd 33 is section round 16) and a 'label' piece, after Round done, Mark reached and its Undo", async () => {
    const m = seed(a.id, { handLabelFrom: 18 });
    let v = await getView(a, m.projectId);
    assert.equal(psql(`SELECT text FROM task_checklist_items WHERE id='${m.items["m1:43"]}';`), "Rnd 33 · knit");
    assertOneNumbering(v, { n: 16, of: 21, next: [17, 18] });
    const done = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 43 });
    assertOneNumbering(done.body.view, { n: 17, of: 21, next: [18, 19] });
    await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "undo_one", expected_row: 44, to_row: 43 });
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    assertOneNumbering(c.body.view, { n: 1, of: 6, next: [2, 3] });
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assertOneNumbering(u.body.view, { n: 16, of: 21, next: [17, 18] });
    // The label fix and its Undo: Undo label fix brings the damaged labels back, and the list must not follow them.
    const k = seed(a.id);
    const kp = (await reach(a, k, { action: "preview", part_id: k.m1 })).body.result;
    await reach(a, k, { action: "commit", part_id: k.m1, fingerprint: kp.fingerprint });
    const lp = await relabelPlanOf(a, k);
    const lc = await applyChoices(a, k, [secOf(lp, k, "top"), "fix"]);
    assertOneNumbering(lc.body.view, { n: 1, of: 6, next: [2, 3] });
    const lu = await relabel(a, k, { action: "undo", change_id: changeIdOf(lc) });
    assert.equal(lu.status, 200, JSON.stringify(lu.body).slice(0, 300));
    assertOneNumbering(lu.body.view, { n: 1, of: 6, next: [2, 3] });
    assert.equal(psql(`SELECT text FROM task_checklist_items WHERE id='${k.items["m1:49"]}';`), "Rnd 50 · k2tog around the markers", "the damaged label is back in the words");
    // A 'label' piece: pattern numbers, from craft_row, in every place.
    const l = seed(a.id);
    assert.equal((await post(partRoute, a, l.projectId, "part", { part_id: l.m3, expected_part_id: l.m1 })).status, 200);
    assertOneNumbering(await getView(a, l.projectId), { n: 20, of: 45, next: [21, 22], label: true });
    const d3 = await post(rowRoute, a, l.projectId, "row", { part_id: l.m3, mode: "done", expected_row: 20 });
    assertOneNumbering(d3.body.view, { n: 21, of: 45, next: [22, 23], label: true });
    const p3 = (await reach(a, l, { action: "preview", part_id: l.m3 })).body.result;
    const c3 = await reach(a, l, { action: "commit", part_id: l.m3, fingerprint: p3.fingerprint });
    assert.equal(c3.status, 200, JSON.stringify(c3.body).slice(0, 300));
    const u3 = await reach(a, l, { action: "undo", change_id: c3.body.result.change_id });
    assertOneNumbering(u3.body.view, { n: 21, of: 45, next: [22, 23], label: true });
  });

  // ── Fix round 2: per-section numbering and label repair (item 1) ────────────
  await test("R2-1 per section: Fix labels on Top decreases alone and Keep on a Hand that continues from Rnd 18; nothing is chosen for you; Hand shows Round 33 everywhere, Top decreases 1–6, nothing else changes", async () => {
    const m = seed(a.id, { handLabelFrom: 18 });
    const plan = await relabelPlanOf(a, m);
    assert.deepEqual(plan.sections.map((x) => [x.section_name, x.state, x.fix.available, x.keep.available]), [["Hand", "offer", true, true], ["Top decreases", "offer", true, true]]);
    const hand = secOf(plan, m, "hand"), top = secOf(plan, m, "top");
    assert.deepEqual([hand.keep.start, hand.keep.last, top.keep.start, top.keep.last], [18, 38, 50, 55]);
    assert.equal(K.relabelKeepLine(hand, "round"), "Keeps 18–38 as this section's round numbers (Round 18 to Round 38). No words change.");
    assert.equal(numberingOf(m, "hand"), "-", "nothing is stored until a choice is made");
    // Fix on Top decreases alone: Hand's labels and counting are untouched, and the Hand section is still offered.
    const handWords = psql(`SELECT string_agg(text, '|' ORDER BY craft_row) FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row BETWEEN 28 AND 48;`);
    const fix = await applyChoices(a, m, [top, "fix"]);
    assert.equal(fix.status, 200, JSON.stringify(fix.body).slice(0, 300));
    assert.equal(psql(`SELECT string_agg(text, '|' ORDER BY craft_row) FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row BETWEEN 28 AND 48;`), handWords, "Hand's words are untouched");
    assert.equal(numberingOf(m, "hand"), "-");
    assertOneNumbering(fix.body.view, { n: 16, of: 21, next: [17, 18] });
    const after = await relabelPlanOf(a, m);
    assert.deepEqual(after.sections.map((x) => x.section_name), ["Hand"], "Top decreases no longer differs; Hand still does");
    // Keep on Hand: the pattern's numbers, no words change, Round 33 of 38 in every place.
    const before = snapshot(m);
    const keep = await applyChoices(a, m, [secOf(after, m, "hand"), "keep"]);
    assert.equal(keep.status, 200, JSON.stringify(keep.body).slice(0, 300));
    assert.deepEqual(keep.body.result.changes.map((x) => [x.action, x.section_name, x.start, x.last]), [["keep", "Hand", 18, 38]]);
    assert.equal(snapshot(m), before, "Keep changes no words, ticks or numbers");
    assert.equal(numberingOf(m, "hand"), "pattern");
    assert.equal(psql(`SELECT rule || '/' || start_number FROM craft_section_starts WHERE part_id='${m.m1}' AND segment_id='${m.segs.hand}';`), "label_text/18", "a piece with no stored start gets one from its first label");
    const v = keep.body.view;
    assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of, v.active_part.row_label], ["Hand", 33, 38, "Hand · Round 33 of 38"]);
    assertOneNumbering(v, { n: 33, of: 38, next: [34, 35] });
    assert.equal(v.row_numbers[48].n, 38);
    assert.deepEqual([49, 54].map((r) => v.row_numbers[r].n), [1, 6]);
    // Round done: the toast and the next numbers follow the pattern's.
    const done = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 43 });
    assert.equal(done.body.view.row_numbers[43].n, 33, "the toast names round 33");
    assertOneNumbering(done.body.view, { n: 34, of: 38, next: [35, 36] });
    await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "undo_one", expected_row: 44, to_row: 43 });
    // The Mark reached preview, its numbers and its commit: one numbering again.
    const rp = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.deepEqual([rp.current.n, rp.current.of, rp.rows.map((r) => r.n), rp.section.ticked], [33, 38, [33, 34, 35, 36, 37, 38], 15]);
    assert.deepEqual(K.reachPreviewLines(rp, "Top decreases").slice(0, 2), ["15 rounds recorded. Remove rounds 33–38?", "Hand: they were never knitted (1 plain, 5 estimated). Their numbers stay free, so nothing after them moves."]);
    const rc = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: rp.fingerprint });
    assert.equal(rc.status, 200, JSON.stringify(rc.body).slice(0, 300));
    assert.equal(rc.body.view.active_part.row_label, "Top decreases · Round 1 of 6");
    const ru = await reach(a, m, { action: "undo", change_id: rc.body.result.change_id });
    assert.equal(ru.status, 200);
    assertOneNumbering(ru.body.view, { n: 33, of: 38, next: [34, 35] });
  });

  await test("R2-1b Mark reached lands in the next section's pattern numbers: a kept Top decreases (Rnd 50–55) reads Round 50 of 55 after Hand is marked reached, and counted again after Undo", async () => {
    const m = seed(a.id);
    const plan = await relabelPlanOf(a, m);
    const keep = await applyChoices(a, m, [secOf(plan, m, "top"), "keep"]);
    assert.equal(keep.status, 200, JSON.stringify(keep.body).slice(0, 300));
    assert.deepEqual([keep.body.view.row_numbers[49].n, keep.body.view.row_numbers[54].n, keep.body.view.row_numbers[54].of], [50, 55, 55]);
    const rp = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: rp.fingerprint });
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    assert.equal(c.body.view.active_part.row_label, "Top decreases · Round 50 of 55");
    assertOneNumbering(c.body.view, { n: 50, of: 55, next: [51, 52] });
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.equal(u.status, 200);
    assertOneNumbering(u.body.view, { n: 16, of: 21, next: [17, 18] });
    assert.deepEqual([u.body.view.row_numbers[49].n, u.body.view.row_numbers[54].n], [50, 55], "Top decreases is still kept");
    const ku = await relabel(a, m, { action: "undo", change_id: changeIdOf(keep) });
    assert.equal(ku.status, 200, JSON.stringify(ku.body).slice(0, 300));
    assert.deepEqual([ku.body.view.row_numbers[49].n, ku.body.view.row_numbers[54].of], [1, 6]);
    assert.equal(numberingOf(m, "top"), "counted");
  });

  await test("R2-1c Undo is per section: a fix on one section and a keep on another are two changes, each undone alone; a later change on the same section blocks its Undo, one on another section does not", async () => {
    const m = seed(a.id, { handLabelFrom: 18 });
    const plan = await relabelPlanOf(a, m);
    const both = await applyChoices(a, m, [secOf(plan, m, "hand"), "keep"], [secOf(plan, m, "top"), "fix"]);
    assert.equal(both.status, 200, JSON.stringify(both.body).slice(0, 300));
    assert.deepEqual(both.body.result.changes.map((x) => `${x.section_name}:${x.kind}`).sort(), ["Hand:numbers", "Top decreases:relabel"]);
    const view = both.body.view;
    assert.deepEqual([view.counter_undo.relabel.map((x) => x.section_name), view.counter_undo.numbers.map((x) => x.section_name)], [["Top decreases"], ["Hand"]]);
    const handChange = view.counter_undo.numbers[0].id, topChange = view.counter_undo.relabel[0].id;
    // Mark reached on Hand is a later change on Hand: Undo kept numbers is refused until it is undone; Top decreases' fix is unaffected.
    const rp = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const rc = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: rp.fingerprint });
    const all = snapshot(m);
    const blocked = await relabel(a, m, { action: "undo", change_id: handChange });
    assert.deepEqual([blocked.status, blocked.body.reason, blocked.body.error], [409, "later_change", "A later change to Hand is still in effect. Undo that first."]);
    assert.equal(snapshot(m), all);
    assert.equal(numberingOf(m, "hand"), "pattern");
    assert.equal((await reach(a, m, { action: "undo", change_id: rc.body.result.change_id })).status, 200);
    // Undo Top decreases' fix alone: Hand stays kept (Round 33), Top decreases' damaged labels are back.
    const ut = await relabel(a, m, { action: "undo", change_id: topChange });
    assert.equal(ut.status, 200, JSON.stringify(ut.body).slice(0, 300));
    assert.equal(psql(`SELECT text FROM task_checklist_items WHERE id='${m.items["m1:49"]}';`), "Rnd 50 · k2tog around the markers");
    assert.equal(numberingOf(m, "hand"), "pattern");
    assert.deepEqual([ut.body.view.counter_undo.relabel.length, ut.body.view.counter_undo.numbers.length], [0, 1]);
    // Then the keep: back to counted, the stored start row stays, no word changed.
    const words = rowsOf(m.m1);
    const uh = await relabel(a, m, { action: "undo", change_id: handChange });
    assert.equal(uh.status, 200, JSON.stringify(uh.body).slice(0, 300));
    assert.equal(numberingOf(m, "hand"), "counted");
    assert.equal(rowsOf(m.m1), words);
    assertOneNumbering(uh.body.view, { n: 16, of: 21, next: [17, 18] });
    assert.deepEqual([uh.body.view.counter_undo.relabel.length, uh.body.view.counter_undo.numbers.length], [0, 0]);
    const again = await relabel(a, m, { action: "undo", change_id: handChange });
    assert.deepEqual([again.status, again.body.reason], [409, "already_undone"]);
    // A change to another section does not block: keep Hand, fix Top decreases, undo Hand's keep first.
    const n = seed(a.id, { handLabelFrom: 18 });
    const np = await relabelPlanOf(a, n);
    const nk = await applyChoices(a, n, [secOf(np, n, "hand"), "keep"]);
    const np2 = await relabelPlanOf(a, n);
    assert.equal((await applyChoices(a, n, [secOf(np2, n, "top"), "fix"])).status, 200);
    assert.equal((await relabel(a, n, { action: "undo", change_id: changeIdOf(nk) })).status, 200, "a fix on another section is not a later change on Hand");
  });

  await test("R2-1d the display reads only the stored choice: edited words never change a section's numbers; a section with no choice is counted (existing mittens keep \"Top decreases · Round 1 of 6\"); a kept section whose words are edited still shows its number", async () => {
    const m = seed(a.id, { handTicked: 21, handLabelFrom: 18 });
    psql(`UPDATE task_checklist_items SET is_done = true WHERE id='${m.items.check}';`);
    psqlFile("supabase/migrations/083_craft_interim.sql");   // the backfill: every section gets its stored start, all counted
    await schemaReloaded(a);
    assert.equal(psql(`SELECT string_agg(DISTINCT numbering, ',') FROM craft_section_starts WHERE project_id='${m.projectId}';`), "counted", "the default for existing sections is counted");
    let v = await getView(a, m.projectId);
    assert.equal(v.active_part.row_label, "Top decreases · Round 1 of 6");
    psql(`UPDATE task_checklist_items SET text = 'Rnd 99 · k2tog around the markers' WHERE id='${m.items["m1:49"]}';`);
    assert.equal((await getView(a, m.projectId)).active_part.row_label, "Top decreases · Round 1 of 6", "words never decide");
    const plan = await relabelPlanOf(a, m);
    const hand = secOf(plan, m, "hand");
    assert.equal(hand.start_number, 18, "the backfill stored Hand's start");
    const keep = await applyChoices(a, m, [hand, "keep"]);
    assert.equal(keep.status, 200, JSON.stringify(keep.body).slice(0, 300));
    assert.equal(psql(`SELECT count(*) FROM craft_section_starts WHERE part_id='${m.m1}' AND segment_id='${m.segs.hand}';`), "1", "the stored row is switched, not duplicated");
    psql(`UPDATE task_checklist_items SET text = 'Rnd 3 · knit, snug' WHERE id='${m.items["m1:30"]}';`);
    v = await getView(a, m.projectId);
    assert.deepEqual([v.row_numbers[30].n, v.row_numbers[30].of, v.row_numbers[30].numbering], [20, 38, "pattern"], "a kept section's numbers come from the stored choice, whatever the words say");
    const listed = await relabelPlanOf(a, m);
    assert.deepEqual(listed.sections.filter((x) => x.state === "kept").map((x) => x.section_name), ["Hand"], "kept sections are listed read-only");
    assert.deepEqual([secOf(listed, m, "hand").fix.available, secOf(listed, m, "hand").keep.available], [false, false]);
  });

  await test("R2-1e a scarf chunk labelled Row 119–128 (no segment): Keep records the start from its first label, shows Row 119 of 128 everywhere, and Undo flips it back while the row stays", async () => {
    const m = seed(a.id);
    const scarfTask = randomUUID(), scarf = randomUUID();
    psql(`INSERT INTO craft_parts (id, user_id, project_id, name, sort_order, total_rows, row_word, row_numbering) VALUES ('${scarf}','${a.id}','${m.projectId}','Scarf',3,10,'row','straight');
      INSERT INTO tasks (id, user_id, project_id, title, status) VALUES ('${scarfTask}','${a.id}','${m.projectId}','Scarf chunk','Planned');
      INSERT INTO task_checklist_items (user_id, task_id, text, is_done, sort_order, craft_part_id, craft_row) SELECT '${a.id}','${scarfTask}','Row ' || (118 + r) || ' · knit across', r <= 2, r, '${scarf}', r FROM generate_series(1, 10) r;`);
    assert.equal((await post(partRoute, a, m.projectId, "part", { part_id: scarf, expected_part_id: m.m1 })).status, 200);
    let v = await getView(a, m.projectId);
    assert.deepEqual([v.active_part.section.n, v.active_part.section.of], [3, 10], "counted by default");
    const plan = await relabelPlanOf(a, m);
    const chunk = plan.sections.find((x) => x.part_id === scarf);
    assert.deepEqual([chunk.section_name, chunk.keep.available, chunk.keep.start, chunk.keep.last, chunk.task_id === scarfTask, chunk.segment_id], ["Scarf chunk", true, 119, 128, true, null]);
    assert.equal(psql(`SELECT count(*) FROM craft_section_starts WHERE part_id='${scarf}';`), "0", "a piece set up after 083 has no stored start yet");
    const keep = await relabel(a, m, { action: "commit", choices: [{ part_id: chunk.part_id, key: chunk.key, action: "keep", fingerprint: chunk.fingerprint }] });
    assert.equal(keep.status, 200, JSON.stringify(keep.body).slice(0, 300));
    assert.equal(psql(`SELECT rule || '/' || start_number || '/' || numbering FROM craft_section_starts WHERE part_id='${scarf}';`), "label_text/119/pattern");
    v = keep.body.view;
    assertOneNumbering(v, { n: 121, of: 128, next: [122, 123] });
    assert.equal(v.row_numbers[1].n, 119);
    assert.equal(v.active_part.row_label, "Scarf chunk · Row 121 of 128");
    const done = await post(rowRoute, a, m.projectId, "row", { part_id: scarf, mode: "done", expected_row: 3 });
    assert.equal(done.body.view.row_numbers[3].n, 121, "the toast names row 121");
    assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: scarf, mode: "undo_one", expected_row: 4, to_row: 3 })).status, 200);
    const u = await relabel(a, m, { action: "undo", change_id: changeIdOf(keep) });
    assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
    assert.equal(psql(`SELECT numbering FROM craft_section_starts WHERE part_id='${scarf}';`), "counted", "the stored row stays, set back to counted");
    assert.deepEqual([u.body.view.active_part.section.n, u.body.view.active_part.section.of], [3, 10]);
  });

  await test("R2-1f Undo Mark reached after a raise says the total changed (never that rounds were ticked or saved); Undo itself is refused whole", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal((await post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 56, expected_total: 54, text: "k2tog to end" })).status, 200);
    const all = snapshot(m);
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    // Since 084 the raise is a stored change with its own Undo (slice 1 follow-up 2), so Undo Mark reached names it
    // as the later change to undo first.
    assert.deepEqual([u.status, u.body.reason], [409, "later_change"]);
    assert.equal(u.body.error, "A later change on this piece is still in effect. Undo that first.");
    assert.doesNotMatch(u.body.error, /ticked|saved/);
    assert.equal(snapshot(m), all, "nothing changed");
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE id='${c.body.result.change_id}' AND undone_at IS NULL;`), "1");
  });

  // ── Fix round 3 ─────────────────────────────────────────────────────────────
  await test("R3-1 range rows whatever the spaces (nonbreaking / narrow nonbreaking before or after the dash, after the word, around \"to\"): the whole section gets neither choice, forced choices are refused and no row changes; the backfill reads a first-row range the same way", async () => {
    const variants = [
      ["NBSP before the dash", "Rnd 52\u00a0–53 · k2tog"], ["NBSP after the dash", "Rnd 52–\u00a053 · k2tog"],
      ["narrow NBSP before the dash", "Rnd 52\u202f–53 · k2tog"], ["narrow NBSP after the dash", "Rnd 52–\u202f53 · k2tog"],
      ["NBSP on both sides", "Rnd 52\u00a0–\u00a053 · k2tog"], ["NBSP after the word", "Rnd\u00a052–53 · k2tog"],
      ["narrow NBSP around 'to'", "rnd 52\u202fto\u202f53 · k2tog"],
    ];
    for (const [name, text] of variants) {
      const r = seed(a.id, { handTicked: 21 });
      psql(`UPDATE task_checklist_items SET text = ${lit(text)} WHERE id='${r.items["m1:51"]}';`);
      const top = secOf(await relabelPlanOf(a, r), r, "top");
      assert.ok(top, `${name}: the section is listed`);
      assert.deepEqual([top.has_range, top.fix.available, top.fix.reason, top.fix.changes.length, top.keep.available, top.keep.reason], [true, false, "range", 0, false, "range"], name);
      const all = snapshot(r);
      for (const action of ["fix", "keep"]) {
        const refused = await applyChoices(a, r, [top, action]);
        assert.deepEqual([refused.status, refused.body.reason], [409, "stale"], `${name}: ${action}`);
      }
      assert.equal(snapshot(r), all, `${name}: no row changed (the range's endpoint is never rewritten)`);
      assert.equal(psql(`SELECT text FROM task_checklist_items WHERE id='${r.items["m1:51"]}';`), text, name);
      assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${r.projectId}';`), "0", name);
      assert.equal(numberingOf(r, "top"), "-", `${name}: nothing stored`);
    }
    // The first row of a section is where the backfill reads its start: a range there (with a nonbreaking space) is no label.
    const f = seed(a.id, { handTicked: 21 });
    psql(`UPDATE task_checklist_items SET text = ${lit("Rnd 50\u00a0–51 · k2tog")} WHERE id='${f.items["m1:49"]}';`);
    psqlFile("supabase/migrations/083_craft_interim.sql");
    assert.equal(psql(`SELECT rule || '/' || start_number FROM craft_section_starts WHERE part_id='${f.m1}' AND segment_id='${f.segs.top}';`), "default_1/1");
    const ft = secOf(await relabelPlanOf(a, f), f, "top");
    assert.deepEqual([ft.has_range, ft.fix.available, ft.keep.available], [true, false, false]);
  });

  await test("R3-2 continuations labelled before 083 in lower or upper case (\"rnd 18\"…\"rnd 38\", \"RND 18\"…): the backfill stores start 18 (label_text), Keep is offered, Now reads Hand Round 33; a wrong start is still refused", async () => {
    // Seeded while 083 is rolled back, so applying 083 is what records their starts.
    psqlFile("supabase/rollbacks/083_craft_interim.down.sql");
    let lower, upper, wrong;
    try {
      lower = seed(a.id, { handLabelFrom: 18 }); upper = seed(a.id, { handLabelFrom: 18 }); wrong = seed(a.id, { handLabelFrom: 18 });
      psql(`UPDATE task_checklist_items SET text = regexp_replace(text, '^Rnd', 'rnd') WHERE craft_part_id IN ('${lower.m1}','${wrong.m1}') AND craft_row BETWEEN 28 AND 48;
        UPDATE task_checklist_items SET text = regexp_replace(text, '^Rnd', 'RND') WHERE craft_part_id='${upper.m1}' AND craft_row BETWEEN 28 AND 48;`);
    } finally {
      psqlFile("supabase/migrations/083_craft_interim.sql");
    }
    await schemaReloaded(a);
    for (const [name, m] of [["lower case", lower], ["upper case", upper]]) {
      assert.equal(psql(`SELECT rule || '/' || start_number || '/' || numbering FROM craft_section_starts WHERE part_id='${m.m1}' AND segment_id='${m.segs.hand}';`), "label_text/18/counted", `${name}: backfilled start`);
      assertOneNumbering(await getView(a, m.projectId), { n: 16, of: 21, next: [17, 18] });
      const hand = secOf(await relabelPlanOf(a, m), m, "hand");
      assert.deepEqual([hand.keep.available, hand.keep.reason, hand.keep.start, hand.keep.last], [true, null, 18, 38], `${name}: Keep offered`);
      const before = snapshot(m);
      const keep = await applyChoices(a, m, [hand, "keep"]);
      assert.equal(keep.status, 200, `${name}: ${JSON.stringify(keep.body).slice(0, 300)}`);
      assert.equal(snapshot(m), before, `${name}: no words change`);
      const v = keep.body.view;
      assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of], ["Hand", 33, 38], name);
      assertOneNumbering(v, { n: 33, of: 38, next: [34, 35] });
      assert.equal(psql(`SELECT rule || '/' || start_number || '/' || numbering FROM craft_section_starts WHERE part_id='${m.m1}' AND segment_id='${m.segs.hand}';`), "label_text/18/pattern", `${name}: the stored start never moves`);
    }
    // Negative control: the stored start (18) still decides. Labels now running "rnd 20"…"rnd 40" are refused, even forced.
    assert.equal(psql(`SELECT rule || '/' || start_number FROM craft_section_starts WHERE part_id='${wrong.m1}' AND segment_id='${wrong.segs.hand}';`), "label_text/18");
    psql(`UPDATE task_checklist_items SET text = regexp_replace(text, '^rnd [0-9]+', 'rnd ' || (craft_row - 8)) WHERE craft_part_id='${wrong.m1}' AND craft_row BETWEEN 28 AND 48;`);
    const wh = secOf(await relabelPlanOf(a, wrong), wrong, "hand");
    assert.deepEqual([wh.keep.available, wh.keep.reason, wh.first_label], [false, "start_differs", 20]);
    const all = snapshot(wrong);
    const forced = await applyChoices(a, wrong, [wh, "keep"]);
    assert.deepEqual([forced.status, forced.body.reason], [409, "stale"]);
    assert.equal(snapshot(wrong), all);
    assert.equal(numberingOf(wrong, "hand"), "counted");
  });

  await test("R3-3 a partly duplicate commit is refused whole: screen A keeps Hand, screen B then sends its old preview (Keep Hand + Fix Top decreases) → 409 stale with the fresh preview, Top decreases untouched; an exact retry is still a quiet duplicate", async () => {
    const m = seed(a.id, { handLabelFrom: 18 });
    const plan = await relabelPlanOf(a, m); // both screens show this preview
    const hand = secOf(plan, m, "hand"), top = secOf(plan, m, "top");
    const first = await applyChoices(a, m, [hand, "keep"]); // screen A
    assert.equal(first.status, 200, JSON.stringify(first.body).slice(0, 300));
    const all = snapshot(m);
    const changes = () => psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${m.projectId}';`);
    for (const order of [[[hand, "keep"], [top, "fix"]], [[top, "fix"], [hand, "keep"]]]) {
      const b = await applyChoices(a, m, ...order); // screen B, its old preview
      assert.deepEqual([b.status, b.body.reason, b.body.result?.status], [409, "stale", "stale"], JSON.stringify(b.body).slice(0, 300));
      assert.match(b.body.error, /Nothing was changed; check the new preview\./);
      const fresh = b.body.result.plan;
      assert.deepEqual(fresh.sections.map((x) => [x.section_name, x.state, x.fix.available]), [["Hand", "kept", false], ["Top decreases", "offer", true]], "the fresh preview");
      assert.equal(snapshot(m), all, "Top decreases keeps its labels; nothing changed");
      assert.equal(changes(), "1");
      assert.deepEqual([b.body.view.row_numbers[43].n, b.body.view.row_numbers[49].n], [33, 1]);
    }
    // An exact retry of A's commit: a quiet duplicate, nothing new.
    const again = await applyChoices(a, m, [hand, "keep"]);
    assert.deepEqual([again.status, again.body.duplicate, again.body.result.status], [200, true, "duplicate"]);
    assert.equal(changes(), "1");
    // From the fresh preview, Fix Top decreases goes through.
    const stale = await applyChoices(a, m, [hand, "keep"], [top, "fix"]);
    const fixTop = await applyChoices(a, m, [secOf(stale.body.result.plan, m, "top"), "fix"]);
    assert.equal(fixTop.status, 200, JSON.stringify(fixTop.body).slice(0, 300));
    assert.equal(changes(), "2");
    // A whole two-section commit sent twice: the second is a duplicate (every section already applied as asked).
    const w = seed(a.id, { handLabelFrom: 18 });
    const wp = await relabelPlanOf(a, w);
    const both = [[secOf(wp, w, "hand"), "keep"], [secOf(wp, w, "top"), "fix"]];
    assert.equal((await applyChoices(a, w, ...both)).status, 200);
    const wall = snapshot(w);
    const dup = await applyChoices(a, w, ...both);
    assert.deepEqual([dup.status, dup.body.duplicate, dup.body.result.status, dup.body.result.change_ids?.length], [200, true, "duplicate", 2]);
    assert.equal(snapshot(w), wall);
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${w.projectId}';`), "2");
  });

  // ── Fix round 1: overlapping edits (two sessions) ───────────────────────────
  await test("R1-2 Mark reached while a text edit on round 16 is held open: never deletes the edited row (refused whole, nothing changed), and a held edit of the measuring step is caught too", async () => {
    for (const [what, itemKey, text] of [["a stretch row", "m1:43", "Rnd 16 · knit, then k2tog twice"], ["the measuring step", "check", "Switch to 4 mm needles"]]) {
      const m = seed(a.id);
      const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
      const before = snapshot(m, `i.id <> '${m.items[itemKey]}'`), f = facts(m), m2 = rowsOf(m.m2);
      const hold = await holdEdit("hold-edit", m.items[itemKey], text);
      const pending = reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
      assert.equal(await counterWaiting("craft_reach"), true, `${what}: Mark reached waits on the held edit`);
      hold.send("COMMIT;");
      await hold.end();
      const c = await pending;
      if (c.status === 200 && itemKey === "m1:43") {
        // Mark reached serializing first is allowed, but what Undo would put back must be the edited words, never the old ones.
        assert.equal(psql(`SELECT x->>'text' FROM craft_counter_changes c, jsonb_array_elements(c.removed_rows) x WHERE c.project_id='${m.projectId}' AND x->>'id'='${m.items[itemKey]}';`), text, "an edited row's old words were stored");
      } else {
        // Refused whole: "stale" (the fingerprint differs) or the plan no longer offers it (the edited round now has different words,
        // or the step is now an equipment instruction): either way a 409 and nothing below changes.
        assert.equal(c.status, 409, `${what}: ${JSON.stringify(c.body).slice(0, 300)}`);
        assert.ok(["stale", "stopped", "not_measure"].includes(c.body.reason), `${what}: reason ${c.body.reason}`);
        assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE id = ANY (ARRAY['${handRows(m).slice(15).join("','")}']::uuid[]);`), "6", `${what}: no stretch row was deleted`);
        assert.equal(psql(`SELECT text FROM task_checklist_items WHERE id='${m.items[itemKey]}';`), text, `${what}: the edit stands`);
        assert.equal(isDone(m.items.check), "f", `${what}: the Check stays unticked`);
        assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${m.projectId}';`), "0", `${what}: nothing stored`);
        assert.equal(snapshot(m, `i.id <> '${m.items[itemKey]}'`), before, `${what}: no other item changed`);
        assert.equal(facts(m), f);
        assert.equal(rowsOf(m.m2), m2);
      }
    }
  });

  await test("R1-2b a text edit held open on a row outside the stretch's section (another section, another piece) does not hold Mark reached up, and Undo of it still works", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const hold = await holdEdit("hold-edit", m.items["m1:5"], "Rnd 5 · k1, p1 rib, snug");
    const hold2 = await holdEdit("hold-edit-2", m.items["m2:3"], "Rnd 3 · knit, snug");
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    hold.send("COMMIT;"); hold2.send("COMMIT;");
    await hold.end(); await hold2.end();
    assert.equal((await reach(a, m, { action: "undo", change_id: c.body.result.change_id })).status, 200);
  });

  await test("R1-2c lock order: on a 'label' piece an edit held open that would flip its numbering (075's deferred trigger NOWAITs the piece Mark reached holds) is waited for and ends cleanly, no deadlock; two commits of one preview at once give one change", async () => {
    const m = seed(a.id);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m3 })).body.result;
    const hold = await holdEdit("hold-edit", m.items["m3:30"], "Rnd 99 · knit");
    const pending = reach(a, m, { action: "commit", part_id: m.m3, fingerprint: plan.fingerprint });
    assert.equal(await counterWaiting("craft_reach"), true, "Mark reached waits on the held edit");
    hold.send("COMMIT;");
    const held = await hold.end();
    const c = await pending;
    assert.ok(!/deadlock/i.test(held + JSON.stringify(c.body)), `no deadlock: ${held}`);
    // Either the editor's commit lost to the busy piece (the trigger's NOWAIT: its tx is rolled back, so Mark reached goes ahead on the
    // unedited words), or the edit committed first and Mark reached refused whole. Never a half change, never the edited row deleted on old words.
    if (c.status === 200) assert.equal(psql(`SELECT row_numbering FROM craft_parts WHERE id='${m.m3}';`), "label", "the rolled-back edit never flipped the numbering");
    else assert.equal(c.status, 409);
    const n = seed(a.id);
    const np = (await reach(a, n, { action: "preview", part_id: n.m1 })).body.result;
    const both = await Promise.all([reach(a, n, { action: "commit", part_id: n.m1, fingerprint: np.fingerprint }), reach(a, n, { action: "commit", part_id: n.m1, fingerprint: np.fingerprint })]);
    assert.deepEqual(both.map((r) => r.status), [200, 200]);
    assert.deepEqual(both.map((r) => r.body.result.status).sort(), ["duplicate", "ok"]);
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${n.projectId}';`), "1");
  });

  await test("R1-3 Undo label fix while a text edit on one fixed row is held open: refused whole (text_changed), the other five rows keep the fixed labels and the change is not marked undone", async () => {
    const m = seed(a.id);
    const lp = await relabelPlanOf(a, m);
    const lc = await applyChoices(a, m, [secOf(lp, m, "top"), "fix"]);
    assert.equal(lc.status, 200);
    const fixed = rowsOf(m.m1);
    const edited = "Rnd 3 · k2tog around the markers, then purl";
    const hold = await holdEdit("hold-edit", m.items["m1:51"], edited);
    const pending = relabel(a, m, { action: "undo", change_id: changeIdOf(lc) });
    assert.equal(await counterWaiting("craft_relabel_undo"), true, "Undo waits on the held edit");
    hold.send("COMMIT;");
    await hold.end();
    const u = await pending;
    assert.deepEqual([u.status, u.body.reason], [409, "text_changed"], JSON.stringify(u.body).slice(0, 300));
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE id='${changeIdOf(lc)}' AND undone_at IS NULL;`), "1", "not marked undone");
    assert.equal(rowsOf(m.m1), fixed.replace("Rnd 3 · k2tog around the markers/", `${edited}/`), "only the edited row differs: the other five still read as fixed");
    // A held edit on a row the fix never touched doesn't stop Undo.
    const k = seed(a.id);
    const kp = await relabelPlanOf(a, k);
    const kc = await applyChoices(a, k, [secOf(kp, k, "top"), "fix"]);
    const hold2 = await holdEdit("hold-edit", k.items["m1:30"], "Rnd 3 · knit, snug");
    const ku = await relabel(a, k, { action: "undo", change_id: changeIdOf(kc) });
    hold2.send("COMMIT;");
    await hold2.end();
    assert.deepEqual([ku.status, ku.body.result?.restored], [200, 6], JSON.stringify(ku.body).slice(0, 300));
  });

  // ── Extras ──────────────────────────────────────────────────────────────────
  await test("Extra: a running timer started on round 16, then Mark reached: the sitting saves cleanly and links only real ticked rows", async () => {
    const m = seed(a.id);
    const t = await post(timerRoute, a, m.projectId, "timer", { action: "start", part_id: m.m1 });
    assert.equal(t.status, 200, JSON.stringify(t.body).slice(0, 200));
    psql(`UPDATE craft_timers SET running_since = running_since - interval '25 minutes', sitting_started_at = sitting_started_at - interval '25 minutes' WHERE project_id='${m.projectId}';`);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.equal((await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint })).status, 200);
    assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 49 })).status, 200);
    const v = await getView(a, m.projectId);
    const s = await post(sittingsRoute, a, m.projectId, "sittings", { part_id: m.m1, use_timer: true, timer_version: v.timer.version, to_row: 49, expected_row: 50, idempotency_key: randomUUID() });
    assert.ok([200, 201].includes(s.status), JSON.stringify(s.body).slice(0, 300));
    const linked = psql(`SELECT coalesce(string_agg(i.craft_row::text || ':' || i.is_done, ',' ORDER BY i.craft_row), '') FROM work_session_items w JOIN task_checklist_items i ON i.id = w.checklist_item_id WHERE i.craft_part_id='${m.m1}';`);
    assert.equal(linked, "49:true");
  });

  await test("Extra: pace reads real rows only: rows left drops by the removed rows (21 → 6 left after Mark reached on Mitten 1's Hand)", async () => {
    const m = seed(a.id);
    let v = await getView(a, m.projectId);
    const left = (view) => view.parts.find((p) => p.id === m.m1).row_count - view.parts.find((p) => p.id === m.m1).done_rows;
    assert.equal(left(v), 12);
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    v = (await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint })).body.view;
    assert.equal(left(v), 6);
  });

  // ── S8 ──────────────────────────────────────────────────────────────────────
  await test("S8 rollback: craft_set_total stays exactly 083's (never 074's), lowering stays refused, the new functions go, the stored changes and starts are kept; re-apply brings Undo back; rolling back twice is safe", async () => {
    // 083's own rollback proof runs on 083: 084 (whose rollback is proven in test-craft-structure-db.mjs) is off for it.
    const had085 = has085();
    take087Off(psql);
    if (had085) psqlRaw("supabase/rollbacks/085_craft_quiet_timer.down.sql");
    const had084 = has084();
    if (had084) { psqlRaw("supabase/rollbacks/084_craft_structure.down.sql"); await schemaReloaded(a); }
    try {
    const m = seed(a.id);
    psqlFile("supabase/migrations/083_craft_interim.sql");
    // Fix round 2: a kept section's stored choice rides through the rollback (renamed, never dropped) and back.
    const kp = await relabelPlanOf(a, m);
    const kept = await applyChoices(a, m, [secOf(kp, m, "top"), "keep"]);
    assert.equal(kept.status, 200, JSON.stringify(kept.body).slice(0, 300));
    assert.equal(numberingOf(m, "top"), "pattern");
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const c = await reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint });
    const def083 = psql(`SELECT md5(pg_get_functiondef('craft_set_total(uuid,uuid,integer,integer,text,text,text)'::regprocedure));`);
    const startsBefore = starts(m);
    psqlFile("supabase/rollbacks/083_craft_interim.down.sql");
    try {
      for (let i = 0; i < 50 && (await a.client.from("craft_counter_changes_083_kept").select("id").limit(1)).error; i++) await new Promise((done) => setTimeout(done, 200));
      assert.equal(psql(`SELECT md5(pg_get_functiondef('craft_set_total(uuid,uuid,integer,integer,text,text,text)'::regprocedure));`), def083, "craft_set_total byte-identical to 083");
      assert.doesNotMatch(psql(`SELECT pg_get_functiondef('craft_set_total(uuid,uuid,integer,integer,text,text,text)'::regprocedure);`), /1000000|text = CASE|craft_row = n\.new_row/, "not 074's relabelling body");
      const all = snapshot(m);
      for (const how of [null, "take_back"]) {
        const d = await a.client.rpc("craft_set_total", { p_user_id: a.id, p_part_id: m.m1, p_total: 48, p_expected_total: 54, ...(how ? { p_how: how } : {}) });
        assert.deepEqual([d.data?.status, d.data?.reason], ["refused", "lowering_retired"]);
      }
      assert.equal(snapshot(m), all, "no words changed");
      assert.equal(psql(`SELECT count(*) FROM pg_proc WHERE proname ~ '^craft_(reach|relabel|counter)'`), "0", "the new functions are gone");
      assert.equal(psql(`SELECT coalesce(string_agg(p.proname, ','), '') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname='public' AND p.prosrc ~* 'update[[:space:]]+task_checklist_items[^;]*set[^;]*[[:space:],]text[[:space:]]*=';`), "", "no function rewrites labels");
      assert.equal(psql(`SELECT count(*) FROM craft_counter_changes_083_kept WHERE id='${c.body.result.change_id}';`), "1");
      assert.equal(psql(`SELECT to_regclass('public.craft_counter_changes') IS NULL;`), "t");
      assert.ok(psql(`SELECT count(*) FROM craft_section_starts_083_kept WHERE project_id='${m.projectId}';`) !== "0");
      assert.equal(psql(`SELECT numbering FROM craft_section_starts_083_kept WHERE part_id='${m.m1}' AND segment_id='${m.segs.top}';`), "pattern", "the stored numbering choice is kept (renamed table), not dropped");
      assert.equal(psql(`SELECT count(*) FROM craft_counter_changes_083_kept WHERE project_id='${m.projectId}' AND kind='numbers';`), "1", "the kept-numbers change is kept too");
      assert.equal(psql(`SELECT count(*) FROM pg_proc WHERE proname IN ('craft_relabel','craft_relabel_verify','craft_section_starts_guard');`), "0", "no relabel function or guard is left");
      assert.ok((await a.client.from("craft_counter_changes_083_kept").insert({ user_id: a.id, project_id: m.projectId, kind: "relabel", relabels: [], preview_fingerprint: "x", after_fingerprint: "x" })).error, "kept table is read-only");
      assert.equal((await a.client.from("craft_counter_changes_083_kept").select("id").eq("id", c.body.result.change_id)).data?.length, 1, "owner can still read it");
      psqlFile("supabase/rollbacks/083_craft_interim.down.sql");
    } finally {
      psqlFile("supabase/migrations/083_craft_interim.sql");
    }
    assert.equal(psql(`SELECT to_regclass('public.craft_counter_changes_083_kept') IS NULL;`), "t", "kept table moved back and dropped");
    await schemaReloaded(a);
    assert.equal(starts(m), startsBefore, "starts reused as they were");
    assert.equal(numberingOf(m, "top"), "pattern", "the numbering choice came back with the starts");
    assert.deepEqual([(await getView(a, m.projectId)).row_numbers[49].n, (await getView(a, m.projectId)).row_numbers[54].n], [50, 55], "the screen still reads the pattern's numbers");
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 200));
    assert.equal(u.body.view.active_part.section.name, "Hand");
    } finally {
      if (had084) psqlRaw("supabase/migrations/084_craft_structure.sql");
      if (had085) psqlRaw("supabase/migrations/085_craft_quiet_timer.sql"); put087Back(psql);
      if (had084) await schemaReloaded(a);
    }
  });
} finally {
  for (const id of users) psql(`DELETE FROM craft_timers WHERE user_id='${id}'; DELETE FROM work_sessions WHERE user_id='${id}'; DELETE FROM projects WHERE user_id='${id}';`);
  for (const id of users.reverse()) { const { error } = await admin.auth.admin.deleteUser(id); if (error) { failed++; console.error("cleanup failed", error.message); } }
}
console.log(`\nCraft interim DB: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
