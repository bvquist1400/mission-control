#!/usr/bin/env node
// Craft interim fix (083) on a disposable LOCAL stack (CRAFT_TEST_*): Mark reached, Change total raise-only, the
// section's own number, Check round labels…, the stored pattern starts and 083's rollback. S1–S8 of
// prompts/build-craft-interim.md plus Astra's added tests. Fake data shaped like the 12/18 mittens only (no live ids).
// Destructive only to this local stack (S8 rolls 083 back and re-applies it).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createClient } from "@supabase/supabase-js";

const url = process.env.CRAFT_TEST_SUPABASE_URL, anon = process.env.CRAFT_TEST_ANON_KEY, key = process.env.CRAFT_TEST_SERVICE_ROLE_KEY, container = process.env.CRAFT_TEST_DB_CONTAINER;
if (!url || !anon || !key || container !== "supabase_db_mc-pace" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error("Set CRAFT_TEST_SUPABASE_URL, CRAFT_TEST_ANON_KEY, CRAFT_TEST_SERVICE_ROLE_KEY and CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace (disposable local stack only).");
  process.exit(2);
}
const root = new URL("../", import.meta.url);
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const psql = (sql) => execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
const psqlFile = (path) => psql(readFileSync(new URL(path, root), "utf8"));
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
/** Every number the screen shows for the current row and the next two (Astra: one numbering everywhere). */
function screenNumbers(view) {
  // One project on the screen (the switcher needs the app router, which a static render doesn't have).
  const html = renderToStaticMarkup(createElement(CraftScreen, { view: { ...view, projects: [] } }));
  const card = html.match(/<section class="craft-pf"[^>]*>([\s\S]*?)<\/section>/)?.[0] ?? "";
  const big = Number(card.match(/<span class="craft-pf-num">(\d+)<\/span>/)?.[1]);
  const of = Number(card.match(/<span class="craft-pf-of">of (\d+)/)?.[1]);
  const then = [...card.matchAll(/<li><span>(?:[^<·]+ · )?(?:round|row) (\d+)<\/span><p>([^<]*)<\/p><\/li>/g)].map((x) => [Number(x[1]), x[2]]);
  const button = html.match(/<small>(?:round|row) (\d+)(?: → (?:[^<\d]+ )?(\d+))?/);
  const now = card.match(/<p class="craft-pf-now">([^<]*)<\/p>/)?.[1] ?? "";
  // A number in the row words would be a second, different number (the 12/18 "Rnd 30" beside "ROUND 49").
  const wordNumbers = [now, ...then.map((t) => t[1])].map((text) => text.match(/^(?:Row|Rnd|Round)\s+(\d+)/i)?.[1]).map((n) => (n === undefined ? null : Number(n)));
  return { big, of, then: then.map((t) => t[0]), button: button ? [Number(button[1]), button[2] ? Number(button[2]) : null] : null, wordNumbers, html };
}
function assertOneNumbering(view, expected) {
  const s = screenNumbers(view);
  assert.equal(s.big, expected.n, "big number");
  assert.equal(s.of, expected.of, "of");
  assert.deepEqual(s.then.slice(0, 2), expected.next, "next two rows");
  assert.deepEqual(s.button, [expected.n, expected.next[0] ?? null], "Round done button");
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
      "Hand reached at 15 rounds.",
      "Removes rounds 16–21 of Hand (1 plain, 5 marked est.). They were never knitted. Their numbers stay free, so nothing after them moves.",
      "Ticks ‘hand 3 in above the thumb gap’.",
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

  await test("S1b the step must name a length target: equipment steps never offer Mark reached; three length steps do", async () => {
    for (const [text, offered] of [["Switch to 4 mm needles", false], ["Change to 3.5 mm hook", false], ["Use 40 cm circular", false], ["Place marker", false],
      ["Switch to 4 mm needles and work until 3 in", false], [CHECK, true], ["Work until cuff measures 4 in", true], ["Knit until piece measures 10 cm", true]]) {
      const m = seed(a.id);
      psql(`UPDATE task_checklist_items SET text = ${lit(text)} WHERE id = '${m.items.check}';`);
      const p = await reach(a, m, { action: "preview", part_id: m.m1 });
      assert.equal(p.body.result.offered, offered, text);
      assert.equal(Boolean((await getView(a, m.projectId)).reach), offered, `cue: ${text}`);
    }
  });

  // ── S2 ──────────────────────────────────────────────────────────────────────
  await test("S2 partly worked: round 16 partway in a saved sitting stays (named \"partly knitted, kept\"); exactly rounds 17–21 go; the place stays on Round 16", async () => {
    const m = seed(a.id);
    const s = await post(sittingsRoute, a, m.projectId, "sittings", { part_id: m.m1, use_timer: false, minutes: 20, date: "2026-12-18", from_row: 42, to_row: 42, expected_row: 43, idempotency_key: randomUUID(), in_progress: true });
    assert.ok([200, 201].includes(s.status), JSON.stringify(s.body).slice(0, 300));
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    assert.deepEqual([plan.offered, plan.partway, plan.rows.map((r) => r.n)], [true, true, [17, 18, 19, 20, 21]]);
    const lines = K.reachPreviewLines(plan, "Top decreases");
    assert.equal(lines[1], "Round 16 is partly knitted, kept: it stays your place.");
    assert.equal(lines[2], "Removes rounds 17–21 of Hand (5 marked est.). They were never knitted. Their numbers stay free, so nothing after them moves.");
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
    assert.equal(K.reachRefusalText(plan), "Mark reached can't remove round 19 of Hand: it is in a saved sitting. Nothing was changed.");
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
    const lp = (await relabel(a, m, { action: "preview" })).body.result;
    assert.equal((await relabel(a, m, { action: "commit", fingerprint: lp.fingerprint })).status, 200);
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
    // Raising still works exactly as 074.
    const up = await post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 56, expected_total: 54, text: "k2tog to end" });
    assert.equal(up.status, 200, JSON.stringify(up.body).slice(0, 200));
    assert.equal(rowsOf(m.m1).split(" | ").slice(-2).join(" | "), "55=Rnd 55 · k2tog to end/false | 56=Rnd 56 · k2tog to end/false");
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
    const lp = (await relabel(a, m, { action: "preview" })).body.result;
    psql(`UPDATE task_checklist_items SET text = 'Rnd 52 · k2tog around the markers, then purl' WHERE id='${m.items["m1:51"]}';`);
    const all = snapshot(m);
    const r = await relabel(a, m, { action: "commit", fingerprint: lp.fingerprint });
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
    const lp = (await relabel(a, m, { action: "preview" })).body.result;
    assert.deepEqual(lp.changes.filter((c) => c.part_id === m.m3), []);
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

  await test("S6b a 'straight' piece with the damaged \"Rnd 50–55\": the screen shows Top decreases 1–6; the label check previews exactly 6 changes, fixes the digits only, and Undo restores the words", async () => {
    const m = seed(a.id, { handTicked: 21 });
    psql(`UPDATE task_checklist_items SET is_done = true WHERE id='${m.items.check}';`);
    const v = await getView(a, m.projectId);
    assert.equal(v.active_part.row_label, "Top decreases · Round 1 of 6");
    assertOneNumbering(v, { n: 1, of: 6, next: [2, 3] });
    const p = await relabel(a, m, { action: "preview" });
    const plan = p.body.result;
    assert.deepEqual(plan.changes.map((c) => `${c.from_label} → ${c.to_label}`), ["Rnd 50 → Rnd 1", "Rnd 51 → Rnd 2", "Rnd 52 → Rnd 3", "Rnd 53 → Rnd 4", "Rnd 54 → Rnd 5", "Rnd 55 → Rnd 6"]);
    assert.deepEqual(K.relabelPreviewLines(plan, "round", 3), ["Mitten 1 · Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, Rnd 52 → Rnd 3, Rnd 53 → Rnd 4, Rnd 54 → Rnd 5, Rnd 55 → Rnd 6.", "Only the number in each label changes. Nothing else changes."]);
    const before = psql(`SELECT string_agg(id || ':' || craft_row || ':' || is_done || ':' || sort_order || ':' || coalesce(work_type, ''), ',' ORDER BY id) FROM task_checklist_items WHERE craft_part_id='${m.m1}';`);
    const words = rowsOf(m.m1), f = facts(m);
    const c = await relabel(a, m, { action: "commit", fingerprint: plan.fingerprint });
    assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
    assert.equal(rowsOf(m.m1).split(" | ").slice(-6).join(" | "), [1, 2, 3, 4, 5, 6].map((n, i) => `${49 + i}=Rnd ${n} · k2tog around the markers/false`).join(" | "));
    assert.equal(psql(`SELECT string_agg(id || ':' || craft_row || ':' || is_done || ':' || sort_order || ':' || coalesce(work_type, ''), ',' ORDER BY id) FROM task_checklist_items WHERE craft_part_id='${m.m1}';`), before, "ticks, numbers, order, types unchanged");
    assert.equal(facts(m), f, "segments, totals, row_numbering, notes unchanged");
    const again = (await relabel(a, m, { action: "preview" })).body.result;
    assert.deepEqual([again.changes.length, K.relabelPreviewLines(again, "round", 3)[0]], [0, "Every round label already matches its number. Nothing to fix."]);
    const u = await relabel(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.equal(u.status, 200);
    assert.equal(rowsOf(m.m1), words, "old words back");
  });

  await test("S6c label fix: word, case and separator kept; ranges and unnumbered rows left alone; Undo refused once a fixed row's words changed", async () => {
    const m = seed(a.id, { handTicked: 21 });
    psql(`UPDATE task_checklist_items SET text = CASE craft_row WHEN 49 THEN 'rnd 50: k2tog' WHEN 50 THEN 'ROUND 51 – ssk' WHEN 51 THEN 'Rnd 52–53 · k2tog' WHEN 52 THEN 'k2tog around' ELSE text END WHERE craft_part_id='${m.m1}' AND craft_row BETWEEN 49 AND 52;`);
    const plan = (await relabel(a, m, { action: "preview" })).body.result;
    assert.deepEqual(plan.changes.map((c) => c.after), ["rnd 1: k2tog", "ROUND 2 – ssk", "Rnd 5 · k2tog around the markers", "Rnd 6 · k2tog around the markers"]);
    const c = await relabel(a, m, { action: "commit", fingerprint: plan.fingerprint });
    assert.equal(c.status, 200);
    psql(`UPDATE task_checklist_items SET text = 'rnd 1: k2tog, tug yarn' WHERE id='${m.items["m1:49"]}';`);
    const u = await relabel(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.deepEqual([u.status, u.body.reason], [409, "text_changed"]);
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
    const lp = (await relabel(a, m, { action: "preview" })).body.result;
    const lc = await relabel(a, m, { action: "commit", fingerprint: lp.fingerprint });
    assert.equal((await relabel(a, m, { action: "undo", change_id: lc.body.result.change_id })).status, 200);
    assert.equal((await post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 55, expected_total: 54, text: "k2tog" })).status, 200);
    assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "fix", expected_row: 43, to_row: 40 })).status, 200);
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
    await step("Fix count", () => post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "fix", expected_row: 43, to_row: 42 }));
    await step("Ripped back", () => post(frogRoute, a, m.projectId, "frog", { part_id: m.m1, expected_row: 42, from_row: 41, to_row: 41, idempotency_key: randomUUID() }));
    await step("Round done x2", async () => { await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 41 }); return post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "done", expected_row: 42 }); });
    await step("raise", () => post(totalRoute, a, m.projectId, "total", { part_id: m.m1, total: 55, expected_total: 54, text: "break yarn, draw through" }));
    const plan = (await reach(a, m, { action: "preview", part_id: m.m1 })).body.result;
    const { r: rc, v: vr } = await step("Mark reached", () => reach(a, m, { action: "commit", part_id: m.m1, fingerprint: plan.fingerprint }));
    assert.equal(vr.active_part.row_label, "Top decreases · Round 1 of 7");
    await step("Undo Mark reached", () => reach(a, m, { action: "undo", change_id: rc.body.result.change_id }));
    assert.equal(topWords(), damaged, "the damage is still there until the label check");
    const lp = (await relabel(a, m, { action: "preview" })).body.result;
    const { r: lr } = await step("label fix", () => relabel(a, m, { action: "commit", fingerprint: lp.fingerprint }), { wordsMayChange: true });
    assert.equal(topWords(), [1, 2, 3, 4, 5, 6].map((n) => `Rnd ${n} · k2tog around the markers`).join("|"));
    await step("Undo label fix", () => relabel(a, m, { action: "undo", change_id: lr.body.result.change_id }), { wordsMayChange: true });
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
    assert.match(s.html, /<strong>Top decreases<\/strong>/);
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assertOneNumbering(u.body.view, { n: 16, of: 21, next: [17, 18] });
    v = u.body.view;
    assert.match(screenNumbers(v).html, /class="craft-cue"[\s\S]*<b>Measure<\/b><span>Hand 3 in above the thumb gap<\/span>[\s\S]*Mark reached<\/button>/);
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
    const m = seed(a.id);
    psqlFile("supabase/migrations/083_craft_interim.sql");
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
      assert.ok((await a.client.from("craft_counter_changes_083_kept").insert({ user_id: a.id, project_id: m.projectId, kind: "relabel", relabels: [], preview_fingerprint: "x", after_fingerprint: "x" })).error, "kept table is read-only");
      assert.equal((await a.client.from("craft_counter_changes_083_kept").select("id").eq("id", c.body.result.change_id)).data?.length, 1, "owner can still read it");
      psqlFile("supabase/rollbacks/083_craft_interim.down.sql");
    } finally {
      psqlFile("supabase/migrations/083_craft_interim.sql");
    }
    assert.equal(psql(`SELECT to_regclass('public.craft_counter_changes_083_kept') IS NULL;`), "t", "kept table moved back and dropped");
    await schemaReloaded(a);
    assert.equal(starts(m), startsBefore, "starts reused as they were");
    const u = await reach(a, m, { action: "undo", change_id: c.body.result.change_id });
    assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 200));
    assert.equal(u.body.view.active_part.section.name, "Hand");
  });
} finally {
  for (const id of users) psql(`DELETE FROM craft_timers WHERE user_id='${id}'; DELETE FROM work_sessions WHERE user_id='${id}'; DELETE FROM projects WHERE user_id='${id}';`);
  for (const id of users.reverse()) { const { error } = await admin.auth.admin.deleteUser(id); if (error) { failed++; console.error("cleanup failed", error.message); } }
}
console.log(`\nCraft interim DB: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
