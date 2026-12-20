// Craft slice 1 (migration 084) on a disposable LOCAL stack (CRAFT_TEST_*): the shared harness and fixtures for
// test-craft-structure-db.mjs and test-craft-counter-db.mjs. Fake data shaped like the 12/18 mittens, a sleeve with
// Astra's 10-step decrease table, a flat seed-stitch scarf, a sock and a hat (no live ids, no real text).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export const url = process.env.CRAFT_TEST_SUPABASE_URL, anon = process.env.CRAFT_TEST_ANON_KEY, key = process.env.CRAFT_TEST_SERVICE_ROLE_KEY, container = process.env.CRAFT_TEST_DB_CONTAINER;
if (!url || !anon || !key || container !== "supabase_db_mc-pace" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error("Set CRAFT_TEST_SUPABASE_URL, CRAFT_TEST_ANON_KEY, CRAFT_TEST_SERVICE_ROLE_KEY and CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace (disposable local stack only).");
  process.exit(2);
}
export const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
export const psql = (sql) => execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
export const lit = (t) => `$lit$${t}$lit$`;
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let passed = 0, failed = 0;
const only = process.env.CRAFT_SLICE1_ONLY ? new RegExp(process.env.CRAFT_SLICE1_ONLY) : null;
export async function test(name, fn) {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, process.env.CRAFT_SLICE1_STACK ? e.stack : e.message); }
}
export function finish(label) {
  console.log(`\n${label}: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

const users = [];
export async function user(tag = "craft-slice1") {
  const password = randomUUID(), email = `${tag}-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  return { id: data.user.id, client };
}
export async function dropUsers() { for (const id of users) await admin.auth.admin.deleteUser(id); }

/** Calls a function as the signed-in user (RLS and grants apply). Throws on an error, with its code. */
export async function rpc(who, fn, args) {
  const { data, error } = await who.client.rpc(fn, { p_user_id: who.id, ...args });
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code });
  return data;
}
export async function rpcError(who, fn, args) {
  const { error } = await who.client.rpc(fn, { p_user_id: who.id, ...args });
  assert.ok(error, `${fn} should fail`);
  return error;
}

/** Moves the project's recent taps and ticks back in time (the 3-second guard and "knitted since" read real time). */
export function age(projectId, seconds = 10) {
  psql(`SET session_replication_role = replica;
UPDATE craft_counter_changes SET created_at = created_at - interval '${seconds} seconds' WHERE project_id = '${projectId}';
UPDATE task_checklist_items SET completed_at = completed_at - interval '${seconds} seconds' WHERE completed_at IS NOT NULL AND task_id IN (SELECT id FROM tasks WHERE project_id = '${projectId}');`);
}

let tapNo = 0;
export const tapKey = () => `tap-${Date.now()}-${++tapNo}-${randomUUID().slice(0, 8)}`;
export const pos = (who, partId) => rpc(who, "craft_sections", { p_part_id: partId }).then((s) => s.position);
/** One Next from a screen showing the server's place (the normal tap), then the clock moves on 10 s. */
export async function next(who, projectId, partId, opts = {}) {
  const p = opts.position ?? (await pos(who, partId));
  const r = await rpc(who, "craft_rows", { p_part_id: partId, p_expected_row: null, p_to_row: null, p_mode: "next", p_client_key: opts.key ?? tapKey(),
    p_position: { section_key: p.section_key, done: p.done } });
  if (opts.age !== false) age(projectId);
  return r;
}
export async function nexts(who, projectId, partId, n) { let r; for (let i = 0; i < n; i++) { r = await next(who, projectId, partId); assert.equal(r.status, "ok", JSON.stringify(r)); } return r; }
export async function correct(who, partId, target, opts = {}) {
  const p = opts.position ?? (await pos(who, partId));
  return rpc(who, "craft_rows", { p_part_id: partId, p_expected_row: null, p_to_row: target, p_mode: "correct", p_client_key: opts.key ?? tapKey(),
    p_position: { section_key: p.section_key, done: p.done } });
}

/** Convert this project…: the preview, then a commit of the chosen sections with their fingerprints. */
export async function convert(who, projectId, picks, first = null) {
  const plan = await rpc(who, "craft_convert_preview", { p_project_id: projectId, p_first: first });
  const choices = picks.map((segId) => {
    const s = plan.sections.find((x) => x.segment_id === segId);
    assert.ok(s, `section ${segId} in the plan`);
    assert.equal(s.offered, true, `offered: ${JSON.stringify(s).slice(0, 300)}`);
    return { part_id: s.part_id, key: s.key, fingerprint: s.fingerprint, ...(first && first[s.key] !== undefined ? { first_row: first[s.key] } : {}) };
  });
  const out = await rpc(who, "craft_convert", { p_project_id: projectId, p_choices: choices });
  return { plan, out };
}

export const CHECK = "Check: hand 3 in above the thumb gap?";
/**
 * The 12/18 mittens (as 083's tests): Mitten 1 ('straight', 54): Cuff 1–10 and Thumb gusset 11–27 ticked; Hand 28–48 =
 * 16 plain "Rnd N · knit" + 5 "Rnd N (est.) · knit", then the Check; `handTicked` knitted; Top decreases 49–54
 * labelled "Rnd 50…55" (074's damage). Mitten 2: Hand 1–21 + Check and Top decreases 22–27, nothing knitted. Mitten 3
 * ('label'): Thumb gusset 1–17 ticked, Hand 18–45 (39–45 est.) "Rnd 18…45" + Check; 2 knitted. `handRows` /
 * `handPlain` change Mitten 1's hand size (the Switch back test: 26 rows, 20 plain).
 */
export function seedMittens(owner, { handTicked = 15, damaged = true, handRows = 21, handPlain = 16, oddWordsAt = null } = {}) {
  const m = { projectId: randomUUID(), m1: randomUUID(), m2: randomUUID(), m3: randomUUID(), tasks: {}, items: {}, segs: {} };
  const section = randomUUID();
  const handEnd = 27 + handRows, topFrom = handEnd + 1, topTo = handEnd + 6;
  let sql = `INSERT INTO projects (id, user_id, name, tags, unit_label) VALUES ('${m.projectId}','${owner}','Fake Mittens',ARRAY['knitting'],'stitches');
INSERT INTO project_sections (id, user_id, project_id, name, sort_order) VALUES ('${section}','${owner}','${m.projectId}','Mittens',0);
INSERT INTO craft_projects (project_id, user_id, craft) VALUES ('${m.projectId}','${owner}','knit');
INSERT INTO craft_parts (id, user_id, project_id, name, sort_order, total_rows, row_word, quarters, stitch_count, row_numbering) VALUES
  ('${m.m1}','${owner}','${m.projectId}','Mitten 1',0,${topTo},'round',false,36,'straight'),
  ('${m.m2}','${owner}','${m.projectId}','Mitten 2',1,27,'round',false,36,'straight'),
  ('${m.m3}','${owner}','${m.projectId}','Mitten 3',2,45,'round',false,36,'label');\n`;
  const task = (k, title, i) => { const id = randomUUID(); m.tasks[k] = id; sql += `INSERT INTO tasks (id, user_id, project_id, section_id, title, status, created_at) VALUES ('${id}','${owner}','${m.projectId}','${section}',${lit(title)},'Planned','2026-12-01T00:00:0${i}Z');\n`; return id; };
  const seg = (k, part, taskId, name, from, to, sort) => { const id = randomUUID(); m.segs[k] = id; sql += `INSERT INTO craft_segments (id, user_id, part_id, task_id, name, from_row, to_row, sort_order) VALUES ('${id}','${owner}','${part}','${taskId}',${lit(name)},${from},${to},${sort});\n`; };
  const item = (k, taskId, text, sort, done, part = null, row = null, type = null) => {
    const id = randomUUID(); m.items[k] = id;
    sql += `INSERT INTO task_checklist_items (id, user_id, task_id, text, is_done, completed_at, sort_order, unit_count, work_type, craft_part_id, craft_row, created_at) VALUES ('${id}','${owner}','${taskId}',${lit(text)},${done},${done ? "'2026-12-10T23:00:00Z'" : "NULL"},${sort},${part ? 36 : "NULL"},${type ? lit(type) : "NULL"},${part ? `'${part}'` : "NULL"},${row ?? "NULL"},'2026-12-01T00:00:00Z');\n`;
  };
  const cuff = task("cuff", "Mitten 1 · Cuff", 1), gus = task("gus", "Mitten 1 · Thumb gusset", 2), hand = task("hand", "Mitten 1 · Hand", 3), top = task("top", "Mitten 1 · Top decreases", 4);
  seg("cuff", m.m1, cuff, "Cuff", 1, 10, 0); seg("gus", m.m1, gus, "Thumb gusset", 11, 27, 1); seg("hand", m.m1, hand, "Hand", 28, handEnd, 2); seg("top", m.m1, top, "Top decreases", topFrom, topTo, 3);
  for (let r = 1; r <= 10; r++) item(`m1:${r}`, cuff, `Rnd ${r} · k1, p1 rib`, r, true, m.m1, r, "rib");
  for (let r = 11; r <= 27; r++) item(`m1:${r}`, gus, `Rnd ${r - 10} · gusset`, r, true, m.m1, r, "stockinette");
  for (let r = 28; r <= handEnd; r++) {
    const n = r - 27;
    const words = n === oddWordsAt ? "knit, place marker" : "knit";
    item(`m1:${r}`, hand, n <= handPlain ? `Rnd ${n} · ${words}` : `Rnd ${n} (est.) · ${words}`, r, n <= handTicked, m.m1, r, "stockinette");
  }
  item("check", hand, CHECK, 100, false);
  item("thumbNote", hand, "Thumb: put 13 sts on waste yarn", 101, false);
  for (let r = topFrom; r <= topTo; r++) item(`m1:${r}`, top, `Rnd ${damaged ? r - topFrom + 50 : r - topFrom + 1} · k2tog around the markers`, r, false, m.m1, r, "decrease");
  m.topRows = Array.from({ length: 6 }, (_, i) => m.items[`m1:${topFrom + i}`]);
  m.handRows = Array.from({ length: handRows }, (_, i) => m.items[`m1:${28 + i}`]);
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

/**
 * One-piece projects: `sections` = [{ name, word ('row'|'round'), rows: [text], ticked, flat?, measured? }]. Each
 * section gets its own task; a `check` text adds a plain step after the section's rows.
 */
export function seedPiece(owner, { name = "Fake Piece", craft = "knit", stitches = null, sections }) {
  const p = { projectId: randomUUID(), part: randomUUID(), segs: {}, tasks: {}, items: {} };
  const ps = randomUUID();
  const total = sections.reduce((n, s) => n + Math.max(s.rows.length, s.room ?? 0), 0);
  const word = sections[0].word;
  let sql = `INSERT INTO projects (id, user_id, name, tags, unit_label) VALUES ('${p.projectId}','${owner}',${lit(name)},ARRAY['knitting'],'stitches');
INSERT INTO project_sections (id, user_id, project_id, name, sort_order) VALUES ('${ps}','${owner}','${p.projectId}','Main',0);
INSERT INTO craft_projects (project_id, user_id, craft, active_part_id) VALUES ('${p.projectId}','${owner}','${craft}',NULL);
INSERT INTO craft_parts (id, user_id, project_id, name, sort_order, total_rows, row_word, quarters, stitch_count, row_numbering) VALUES ('${p.part}','${owner}','${p.projectId}',${lit(name)},0,${total},'${word}',false,${stitches ?? "NULL"},'straight');\n`;
  let row = 0;
  sections.forEach((s, si) => {
    const t = randomUUID(); p.tasks[s.key ?? s.name] = t;
    sql += `INSERT INTO tasks (id, user_id, project_id, section_id, title, status, created_at) VALUES ('${t}','${owner}','${p.projectId}','${ps}',${lit(`${name} · ${s.name}`)},'Planned','2026-12-01T00:00:0${si}Z');\n`;
    const from = row + 1, size = Math.max(s.rows.length, s.room ?? 0);
    const sid = randomUUID(); p.segs[s.key ?? s.name] = sid;
    sql += `INSERT INTO craft_segments (id, user_id, part_id, task_id, name, from_row, to_row, sort_order) VALUES ('${sid}','${owner}','${p.part}','${t}',${lit(s.name)},${from},${from + size - 1},${si});\n`;
    s.rows.forEach((text, i) => {
      const id = randomUUID(); p.items[`${s.key ?? s.name}:${i + 1}`] = id;
      const done = i < (s.ticked ?? 0);
      sql += `INSERT INTO task_checklist_items (id, user_id, task_id, text, is_done, completed_at, sort_order, unit_count, craft_part_id, craft_row) VALUES ('${id}','${owner}','${t}',${lit(text)},${done},${done ? "'2026-12-10T23:00:00Z'" : "NULL"},${i + 1},${stitches ?? "NULL"},'${p.part}',${from + i});\n`;
    });
    if (s.check) { const id = randomUUID(); p.items[`${s.key ?? s.name}:check`] = id; sql += `INSERT INTO task_checklist_items (id, user_id, task_id, text, is_done, sort_order) VALUES ('${id}','${owner}','${t}',${lit(s.check)},false,1000);\n`; }
    row += size;
  });
  sql += `UPDATE craft_projects SET active_part_id = '${p.part}' WHERE project_id = '${p.projectId}';\n`;
  psql(sql);
  return p;
}

/** Every item of the project's tasks, whole. */
export const snapshot = (projectId, where = "true") => psql(`SELECT coalesce(md5(string_agg(to_jsonb(i)::text, ',' ORDER BY i.id)), '-') FROM task_checklist_items i WHERE i.task_id IN (SELECT id FROM tasks WHERE project_id='${projectId}') AND ${where};`);
/** Words, ticks and order of the project's items (not the internal row numbers, which display never uses). */
export const shown = (projectId, where = "true") => psql(`SELECT coalesce(md5(string_agg(format('%s|%s|%s|%s|%s', i.id, i.text, i.is_done, i.sort_order, i.task_id), ',' ORDER BY i.id)), '-') FROM task_checklist_items i WHERE i.task_id IN (SELECT id FROM tasks WHERE project_id='${projectId}') AND ${where};`);
export const sittings = (projectId) => psql(`SELECT md5(concat_ws('|', (SELECT coalesce(string_agg(to_jsonb(w)::text, ',' ORDER BY w.id), '') FROM work_sessions w WHERE project_id='${projectId}'),
  (SELECT coalesce(string_agg(to_jsonb(l)::text, ',' ORDER BY l.session_id, l.checklist_item_id), '') FROM work_session_items l JOIN work_sessions w ON w.id = l.session_id WHERE w.project_id='${projectId}')));`);
/** The section's numbers as craft_counter_rows gives them (the screen's numbers). */
export const numbersOf = (partId, segId) => psql(`SELECT coalesce(string_agg(n::text, ',' ORDER BY craft_row), '') FROM craft_counter_rows((SELECT user_id FROM craft_parts WHERE id='${partId}'), '${partId}') WHERE section_key = 's:${segId}';`);
export const textsOf = (ids) => psql(`SELECT string_agg(text, '|' ORDER BY craft_row) FROM task_checklist_items WHERE id IN ('${ids.join("','")}');`);
export const doneIn = (partId, segId) => Number(psql(`SELECT count(*) FROM craft_counter_rows((SELECT user_id FROM craft_parts WHERE id='${partId}'), '${partId}') r JOIN task_checklist_items i ON i.id = r.item_id WHERE r.section_key = 's:${segId}' AND i.is_done;`));
/** A sitting over the given items (what 074's save would write), for "no sitting changed". */
export function sitting(owner, projectId, partId, itemIds, { minutes = 60, fromRow = 0, toRow = 1 } = {}) {
  const id = randomUUID();
  psql(`INSERT INTO work_sessions (id, user_id, project_id, session_date, started_at, ended_at, minutes, source) VALUES ('${id}','${owner}','${projectId}','2026-12-10','2026-12-10T21:00:00Z','2026-12-10T22:00:00Z',${minutes},'manual');
INSERT INTO craft_sitting_details (session_id, user_id, part_id, from_row, from_quarter, to_row, to_quarter, adjust_minutes) VALUES ('${id}','${owner}','${partId}',${fromRow},0,${toRow},0,0);
${itemIds.map((i) => `INSERT INTO work_session_items (session_id, checklist_item_id, user_id, in_progress) VALUES ('${id}','${i}','${owner}',false);`).join("\n")}`);
  return id;
}
