#!/usr/bin/env node
// Craft slice 2 Part A (migration 085) on a disposable LOCAL stack (CRAFT_TEST_*): the quiet timer (start, pause,
// settle; rule 6), the row gauge, the old part-wide Fix count retired, and Pace's "at least" (P3). Through the app's own
// route modules where the brief says "at the route" (auth as a signed-in user, RLS on), else the functions as the
// signed-in user. Fake data shaped like the 12/18 mittens, Astra's sleeve and a hat (no live ids, no real text).
// 085's modules load softly, so on c97dc8a (084 only) each test fails on its own instead of the file crashing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  url, anon, key, psql, sleep, test, finish, user, dropUsers, rpc, rpcError, age, tapKey, next, nexts, correct, seedMittens, seedPiece, snapshot, convert, doneIn,
} from "./fixtures/craft/slice1.mjs";

process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
process.env.MISSION_CONTROL_API_KEY = `craft-slice2-test-${randomUUID()}`;
delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;
const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const soft = async (path) => { try { return await import(path); } catch (e) { console.error(`(not loaded: ${path}: ${e.message.split("\n")[0]})`); return {}; } };
const rowRoute = await import("../src/app/api/craft/[projectId]/row/route.ts");
const addBackRoute = await import("../src/app/api/craft/[projectId]/add-back/route.ts");
const quietRoute = await soft("../src/app/api/craft/[projectId]/quiet-timer/route.ts");
const gaugeRoute = await soft("../src/app/api/craft/[projectId]/row-gauge/route.ts");
const { getCraftPace } = await import("../src/lib/craft/pace-service.ts");
const { getProjectForecast } = await import("../src/lib/work-sessions/service.ts");

const ctx = (projectId) => ({ params: Promise.resolve({ projectId }) });
const req = (who, path, body) => {
  const r = new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  writeInternalAuthContext(r, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: "session" });
  return r;
};
const post = async (route, who, projectId, path, body) => {
  assert.equal(typeof route.POST, "function", `POST /api/craft/[id]/${path} exists`);
  const res = await route.POST(req(who, `/api/craft/${projectId}/${path}`, body), ctx(projectId));
  return { status: res.status, body: await res.json() };
};

/** One quiet-timer call as the signed-in user (085's function). */
const quiet = (who, action, projectId, extra = {}) => rpc(who, "craft_timer_quiet", { p_action: action, p_project_id: projectId, p_client_key: extra.key ?? tapKey(),
  ...(extra.part ? { p_part_id: extra.part } : {}), ...(extra.version !== undefined ? { p_expected_version: extra.version } : {}) });
/** The timer began `sittingAgoMin` ago (and runs since then); the project's taps and ticks of the last hour moved to `lastTapAgoMin` ago. */
const timerAt = (who, projectId, { sittingAgoMin, lastTapAgoMin = null }) => psql(`SET session_replication_role = replica;
UPDATE craft_timers SET sitting_started_at = now() - interval '${sittingAgoMin} minutes', running_since = now() - interval '${sittingAgoMin} minutes' WHERE user_id = '${who.id}';
${lastTapAgoMin === null ? "" : `UPDATE craft_counter_changes SET created_at = now() - interval '${lastTapAgoMin} minutes' WHERE project_id = '${projectId}';
UPDATE task_checklist_items SET completed_at = now() - interval '${lastTapAgoMin} minutes' WHERE task_id IN (SELECT id FROM tasks WHERE project_id = '${projectId}') AND completed_at > now() - interval '1 hour';`}`);
const sessionsOf = (projectId) => psql(`SELECT count(*) FROM work_sessions WHERE project_id='${projectId}';`);
/** The project's sittings: minutes|ended_by|cut_minutes|finished rows (by row)|partway rows, oldest first. */
const savedOf = (projectId) => psql(`SELECT w.minutes || '|' || coalesce(d.ended_by, '-') || '|' || coalesce(d.cut_minutes::text, '-') || '|'
  || coalesce((SELECT string_agg(i.craft_row::text, ',' ORDER BY i.craft_row) FROM work_session_items x JOIN task_checklist_items i ON i.id = x.checklist_item_id WHERE x.session_id = w.id AND NOT x.in_progress), '') || '|'
  || coalesce((SELECT string_agg(i.craft_row::text, ',' ORDER BY i.craft_row) FROM work_session_items x JOIN task_checklist_items i ON i.id = x.checklist_item_id WHERE x.session_id = w.id AND x.in_progress), '')
  FROM work_sessions w LEFT JOIN craft_sitting_details d ON d.session_id = w.id WHERE w.project_id='${projectId}' ORDER BY w.started_at;`);
const timerOf = (who) => psql(`SELECT coalesce((SELECT project_id::text || '|' || (running_since IS NOT NULL) FROM craft_timers WHERE user_id='${who.id}'), 'none');`);
const clearTimer = (who) => psql(`DELETE FROM craft_timers WHERE user_id='${who.id}';`);

/** Astra's sleeve: Cuff 4 rounds ticked; Sleeve measured (72 est.), 60 sts, decreases 8×6 then 6×4, −2 each, to 40. */
async function seedSleeve(who) {
  const p = seedPiece(who.id, { name: "Fake Sleeve", stitches: 60, sections: [
    { name: "Cuff", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k2, p2`), ticked: 4 },
    { name: "Sleeve", word: "round", rows: [], room: 80, check: "Check: sleeve 17 in from the cuff?" },
  ] });
  const changes = { kind: "measured", measure_text: "sleeve 17 in from the cuff", measure_amount: 17, measure_unit: "in", estimate_repeats: 72, start_stitches: 60,
    lines: [{ words: "knit" }], steps: [{ every_rows: 8, times: 6, words: "dec 1 each side", stitch_change: -2 }, { every_rows: 6, times: 4, words: "dec 1 each side", stitch_change: -2 }] };
  const pv = await rpc(who, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "preview", p_changes: changes });
  await rpc(who, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
  return p;
}
/** A hat to switch to: Brim 4 rounds ticked, Body 6 rounds to knit. */
const seedHat = (who) => seedPiece(who.id, { name: "Fake Hat", stitches: 80, sections: [
  { name: "Brim", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k1, p1`), ticked: 4 },
  { name: "Body", word: "round", rows: Array.from({ length: 6 }, (_, i) => `Rnd ${i + 1} · knit`), ticked: 0 },
] });

const a = await user("craft-slice2");
// The local stack's clock can run behind this machine's ("JWT issued at future"): wait until the token is accepted.
for (let i = 0; i < 60; i += 1) {
  const probe = await a.client.from("craft_projects").select("project_id").limit(1);
  if (!probe.error || !/issued at future/i.test(probe.error.message ?? "")) break;
  await sleep(500);
}

try {
  // ── The quiet timer (rule 6) ───────────────────────────────────────────────
  await test("S2A 1 Pause at 20 min with 3 Nexts: one sitting, 20 min, those 3 rounds, ended_by 'pause', the timer cleared; the same key again gives the same reply and saves nothing new", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    const s = await quiet(a, "start", m.projectId, { part: m.m1 });
    assert.equal(s.status, "ok", JSON.stringify(s));
    assert.equal(timerOf(a), `${m.projectId}|true`);
    await nexts(a, m.projectId, m.m1, 3);
    timerAt(a, m.projectId, { sittingAgoMin: 20 });
    const k = tapKey();
    const p = await quiet(a, "pause", m.projectId, { part: m.m1, key: k });
    assert.equal(p.status, "ok", JSON.stringify(p));
    assert.deepEqual([p.saved.minutes, p.saved.ended_by, p.saved.cut_minutes, p.saved.rows, p.saved.partway], [20, "pause", null, 3, false]);
    assert.equal(p.timer, null);
    assert.equal(savedOf(m.projectId), "20|pause|-|43,44,45|");
    assert.equal(timerOf(a), "none");
    const again = await quiet(a, "pause", m.projectId, { part: m.m1, key: k });
    assert.equal(again.duplicate, true);
    assert.deepEqual(again.saved, p.saved, "the same reply");
    assert.equal(sessionsOf(m.projectId), "1", "nothing new");
  });

  await test("S2A 2 A 9:00 PM tap, then pause at 8:00 AM with break 60: the sitting ends 10:00 PM, 'break', cut_minutes 600; settle under the break changes nothing; settle past it saves the same way", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: m.projectId, p_minutes: 60 });
    await quiet(a, "start", m.projectId, { part: m.m1 });
    await next(a, m.projectId, m.m1);
    timerAt(a, m.projectId, { sittingAgoMin: 690, lastTapAgoMin: 660 });
    const p = await quiet(a, "pause", m.projectId, { part: m.m1 });
    assert.deepEqual([p.saved.minutes, p.saved.ended_by, p.saved.cut_minutes, p.saved.rows], [90, "break", 600, 1], JSON.stringify(p.saved));
    assert.equal(Math.round((Date.parse(p.server_now) - Date.parse(p.saved.ended_at)) / 60000), 600, "ends at the last tap + 60 (10 hours ago)");
    assert.equal(savedOf(m.projectId), "90|break|600|43|");
    assert.equal(timerOf(a), "none");
    // Settle under the break: nothing.
    const u = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: u.projectId, p_minutes: 60 });
    await quiet(a, "start", u.projectId, { part: u.m1 });
    await next(a, u.projectId, u.m1);
    timerAt(a, u.projectId, { sittingAgoMin: 40, lastTapAgoMin: 30 });
    const before = psql(`SELECT to_jsonb(t)::text FROM craft_timers t WHERE user_id='${a.id}';`);
    const st = await quiet(a, "settle", u.projectId, { part: u.m1 });
    assert.deepEqual([st.status, st.saved], ["ok", null]);
    assert.equal(sessionsOf(u.projectId), "0");
    assert.equal(psql(`SELECT to_jsonb(t)::text FROM craft_timers t WHERE user_id='${a.id}';`), before, "the timer is untouched");
    // Settle past the break (the screen loads the next morning): saved as 'break'.
    timerAt(a, u.projectId, { sittingAgoMin: 690, lastTapAgoMin: 660 });
    const st2 = await quiet(a, "settle", u.projectId, { part: u.m1 });
    assert.deepEqual([st2.saved?.ended_by, st2.saved?.cut_minutes, st2.saved?.minutes], ["break", 600, 90]);
    assert.equal(timerOf(a), "none");
  });

  await test("S2A 3 Start on the hat while the mittens run: the mittens' sitting is saved ('switch') and the hat is running", async () => {
    clearTimer(a);
    const m = seedMittens(a.id), h = seedHat(a);
    await quiet(a, "start", m.projectId, { part: m.m1 });
    await nexts(a, m.projectId, m.m1, 2);
    timerAt(a, m.projectId, { sittingAgoMin: 25 });
    const s = await quiet(a, "start", h.projectId, { part: h.part });
    assert.equal(s.status, "ok", JSON.stringify(s));
    assert.deepEqual([s.saved.project_id, s.saved.ended_by, s.saved.minutes, s.saved.rows], [m.projectId, "switch", 25, 2]);
    assert.deepEqual([s.timer?.project_id, s.timer?.running_since !== null], [h.projectId, true], JSON.stringify(s.timer));
    assert.equal(timerOf(a), `${h.projectId}|true`);
    assert.equal(savedOf(m.projectId), "25|switch|-|43,44|");
    // Start on the hat again: nothing changes (already running here).
    const again = await quiet(a, "start", h.projectId, { part: h.part });
    assert.deepEqual([again.status, again.saved], ["ok", null]);
    assert.equal(sessionsOf(h.projectId), "0");
    // Back to the mittens the next morning: the hat's sitting is cut at its last tap + its break time (knit 45), not 'switch'.
    await next(a, h.projectId, h.part);
    timerAt(a, h.projectId, { sittingAgoMin: 690, lastTapAgoMin: 660 });
    const back = await quiet(a, "start", m.projectId, { part: m.m1 });
    assert.deepEqual([back.saved?.project_id, back.saved?.ended_by, back.saved?.cut_minutes, back.saved?.minutes], [h.projectId, "break", 615, 75]);
    assert.equal(timerOf(a), `${m.projectId}|true`);
  });

  await test("S2A 4 A slice 1 paused timer is saved at its paused_at on the first quiet start", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    const st = await rpc(a, "craft_timer", { p_action: "start", p_project_id: m.projectId, p_part_id: m.m1, p_force: true });
    assert.equal(st.status ?? "ok", "ok", JSON.stringify(st));
    await next(a, m.projectId, m.m1);
    const pz = await rpc(a, "craft_timer", { p_action: "pause", p_project_id: m.projectId, p_expected_version: Number(psql(`SELECT version FROM craft_timers WHERE user_id='${a.id}';`)) });
    assert.equal(pz.status ?? "ok", "ok", JSON.stringify(pz));
    psql(`UPDATE craft_timers SET sitting_started_at = now() - interval '3 hours', paused_at = now() - interval '2 hours', banked_seconds = 3000 WHERE user_id='${a.id}';
UPDATE task_checklist_items SET completed_at = now() - interval '150 minutes' WHERE task_id IN (SELECT id FROM tasks WHERE project_id='${m.projectId}') AND completed_at > now() - interval '1 hour';`);
    const pausedAt = psql(`SELECT extract(epoch FROM paused_at) FROM craft_timers WHERE user_id='${a.id}';`);
    const s = await quiet(a, "start", m.projectId, { part: m.m1 });
    assert.deepEqual([s.saved?.ended_by, s.saved?.minutes, s.saved?.rows], ["pause", 50, 1], JSON.stringify(s.saved));
    assert.equal(Math.abs(Date.parse(s.saved.ended_at) / 1000 - Number(pausedAt)) < 1, true, "ends at paused_at");
    assert.equal(timerOf(a), `${m.projectId}|true`, "a new timer runs");
    assert.equal(psql(`SELECT start_row FROM craft_timers WHERE user_id='${a.id}';`), "44");
  });

  await test("S2A 5 A correction isn't linked: Fix count to 17 then one Next, paused at 20 min, links only the Next's round", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    await quiet(a, "start", m.projectId, { part: m.m1 });
    assert.equal((await correct(a, m.m1, 17)).status, "ok");
    age(m.projectId);
    await next(a, m.projectId, m.m1);
    timerAt(a, m.projectId, { sittingAgoMin: 20 });
    const p = await quiet(a, "pause", m.projectId, { part: m.m1 });
    assert.equal(savedOf(m.projectId), "20|pause|-|45|", JSON.stringify(p.saved));
  });

  await test("S2A 6 Time with no finished round links the current round partway; under 1 minute saves no sitting", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    await quiet(a, "start", m.projectId, { part: m.m1 });
    timerAt(a, m.projectId, { sittingAgoMin: 12 });
    const p = await quiet(a, "pause", m.projectId, { part: m.m1 });
    assert.deepEqual([p.saved?.minutes, p.saved?.rows, p.saved?.partway], [12, 0, true], JSON.stringify(p.saved));
    assert.equal(savedOf(m.projectId), "12|pause|-||43");
    const n = seedMittens(a.id);
    await quiet(a, "start", n.projectId, { part: n.m1 });
    const q = await quiet(a, "pause", n.projectId, { part: n.m1 });
    assert.deepEqual([q.status, q.saved, q.timer], ["ok", null, null]);
    assert.equal(sessionsOf(n.projectId), "0");
    assert.equal(timerOf(a), "none", "the timer still clears");
    // Pause with nothing running here: 'none', nothing changes.
    assert.equal((await quiet(a, "pause", n.projectId, { part: n.m1 })).status, "none");
  });

  await test("S2A 7 Break 0 (only when I pause) never cuts; the 3× usual-round floor applies", async () => {
    clearTimer(a);
    const z = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: z.projectId, p_minutes: 0 });
    await quiet(a, "start", z.projectId, { part: z.m1 });
    await next(a, z.projectId, z.m1);
    timerAt(a, z.projectId, { sittingAgoMin: 1300, lastTapAgoMin: 1200 });
    assert.deepEqual([(await quiet(a, "settle", z.projectId, { part: z.m1 })).saved], [null], "settle never cuts at 0");
    const p = await quiet(a, "pause", z.projectId, { part: z.m1 });
    assert.deepEqual([p.saved?.ended_by, p.saved?.cut_minutes, p.saved?.minutes], ["pause", null, 1300]);
    // Usual round 25 minutes (4 rounds in 100) → floor 75 over a 60-minute setting: a 70-minute gap is no break.
    const f = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: f.projectId, p_minutes: 60 });
    psql(`INSERT INTO work_sessions (id, user_id, project_id, session_date, started_at, ended_at, minutes, source) VALUES ('${randomUUID()}','${a.id}','${f.projectId}','2026-12-10','2026-12-10T21:00:00Z','2026-12-10T22:40:00Z',100,'manual');`);
    const sid = psql(`SELECT id FROM work_sessions WHERE project_id='${f.projectId}';`);
    psql(`INSERT INTO craft_sitting_details (session_id, user_id, part_id, from_row, from_quarter, to_row, to_quarter, adjust_minutes) VALUES ('${sid}','${a.id}','${f.m1}',27,0,31,0,0);
INSERT INTO work_session_items (session_id, checklist_item_id, user_id, in_progress) SELECT '${sid}', id, '${a.id}', false FROM unnest(ARRAY['${f.handRows.slice(0, 4).join("','")}']::uuid[]) id;`);
    assert.equal(Number(psql(`SELECT craft_break_minutes('${a.id}', '${f.projectId}', '${f.m1}', 44);`)), 75);
    await quiet(a, "start", f.projectId, { part: f.m1 });
    await next(a, f.projectId, f.m1);
    timerAt(a, f.projectId, { sittingAgoMin: 80, lastTapAgoMin: 70 });
    assert.equal((await quiet(a, "settle", f.projectId, { part: f.m1 })).saved, null, "70 minutes is under the 75-minute floor");
    const q = await quiet(a, "pause", f.projectId, { part: f.m1 });
    assert.deepEqual([q.saved?.ended_by, q.saved?.cut_minutes, q.saved?.minutes], ["pause", null, 80]);
  });

  await test("S2A 8 Add back on a quiet 'break' sitting adds the 600 minutes, and its Undo takes them off (084's functions, through the route)", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    await rpc(a, "craft_set_break", { p_project_id: m.projectId, p_minutes: 60 });
    await post(quietRoute, a, m.projectId, "quiet-timer", { action: "start", part_id: m.m1, client_key: tapKey() });
    await next(a, m.projectId, m.m1);
    timerAt(a, m.projectId, { sittingAgoMin: 690, lastTapAgoMin: 660 });
    const p = await post(quietRoute, a, m.projectId, "quiet-timer", { action: "pause", part_id: m.m1, client_key: tapKey() });
    assert.equal(p.status, 200, JSON.stringify(p.body).slice(0, 300));
    assert.deepEqual([p.body.result.saved.ended_by, p.body.result.saved.cut_minutes], ["break", 600]);
    const id = p.body.result.saved.session_id;
    const add = await post(addBackRoute, a, m.projectId, "add-back", { action: "add", session_id: id });
    assert.equal(add.status, 200, JSON.stringify(add.body).slice(0, 300));
    assert.equal(psql(`SELECT minutes FROM work_sessions WHERE id='${id}';`), "690");
    const undo = await post(addBackRoute, a, m.projectId, "add-back", { action: "undo", change_id: add.body.result.change_id });
    assert.equal(undo.status, 200, JSON.stringify(undo.body).slice(0, 300));
    assert.equal(psql(`SELECT minutes FROM work_sessions WHERE id='${id}';`), "90");
  });

  await test("S2A 9 The quiet-timer route: a stale pause is 409 with plain words and changes nothing; a bad action or key is 400; another person's project is 404", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    const s = await post(quietRoute, a, m.projectId, "quiet-timer", { action: "start", part_id: m.m1, client_key: tapKey() });
    assert.equal(s.status, 200, JSON.stringify(s.body).slice(0, 300));
    timerAt(a, m.projectId, { sittingAgoMin: 10 });
    const stale = await post(quietRoute, a, m.projectId, "quiet-timer", { action: "pause", part_id: m.m1, client_key: tapKey(), expected_version: s.body.result.timer.version + 5 });
    assert.deepEqual([stale.status, stale.body.reason, stale.body.error], [409, "stale", "Not saved: the timer changed on another screen. The screen now shows it."]);
    assert.equal(timerOf(a), `${m.projectId}|true`);
    assert.equal((await post(quietRoute, a, m.projectId, "quiet-timer", { action: "stop", client_key: tapKey() })).status, 400);
    assert.equal((await post(quietRoute, a, m.projectId, "quiet-timer", { action: "pause" })).status, 400);
    const b = await user("craft-slice2-other");
    assert.equal((await post(quietRoute, b, m.projectId, "quiet-timer", { action: "start", client_key: tapKey() })).status, 404);
    assert.equal((await rpcError(b, "craft_timer_quiet", { p_action: "start", p_project_id: m.projectId, p_client_key: tapKey() })).code, "P0002");
  });

  // ── The row gauge ─────────────────────────────────────────────────────────
  await test("S2A 10 Row gauge 4.7 per inch on the sleeve at 75 gives so_far 16.0; NULL clears it; 0 and 1001 are refused", async () => {
    const p = await seedSleeve(a);
    const set = await post(gaugeRoute, a, p.projectId, "row-gauge", { rows_per_inch: 4.7 });
    assert.equal(set.status, 200, JSON.stringify(set.body).slice(0, 300));
    assert.equal(psql(`SELECT row_gauge FROM craft_projects WHERE project_id='${p.projectId}';`), "4.7");
    const f = await rpc(a, "craft_section_facts", { p_segment_id: p.segs.Sleeve, p_done: 75 });
    assert.equal(Number(f.measure.so_far), 16.0, JSON.stringify(f.measure));
    assert.equal((await post(gaugeRoute, a, p.projectId, "row-gauge", { rows_per_inch: null })).status, 200);
    assert.equal(psql(`SELECT coalesce(row_gauge::text, 'null') FROM craft_projects WHERE project_id='${p.projectId}';`), "null");
    assert.equal((await rpc(a, "craft_section_facts", { p_segment_id: p.segs.Sleeve, p_done: 75 })).measure.so_far ?? null, null);
    for (const bad of [0, 1001, -1, "4"]) assert.equal((await post(gaugeRoute, a, p.projectId, "row-gauge", { rows_per_inch: bad })).status, 400, String(bad));
    for (const bad of [0, 1001]) assert.equal((await rpcError(a, "craft_set_row_gauge", { p_project_id: p.projectId, p_rows_per_inch: bad })).code, "22023", String(bad));
    assert.equal(psql(`SELECT coalesce(row_gauge::text, 'null') FROM craft_projects WHERE project_id='${p.projectId}';`), "null", "nothing changed");
    assert.deepEqual(await rpc(a, "craft_set_row_gauge", { p_project_id: p.projectId, p_rows_per_inch: 1000 }).then((r) => [r.status, Number(r.row_gauge)]), ["ok", 1000]);
  });

  // ── The old part-wide Fix count is retired ─────────────────────────────────
  const FIX_WORDS = "Fix count works on one section now. Use Fix count… in the ⋯ menu. Nothing was changed.";
  await test("S2A 11 mode fix is refused at the route and in craft_rows with the plain words, and nothing changes", async () => {
    clearTimer(a);
    const m = seedMittens(a.id);
    const before = snapshot(m.projectId);
    const r = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "fix", expected_row: 43, to_row: 46 });
    assert.deepEqual([r.status, r.body.reason, r.body.error], [409, "fix_retired", FIX_WORDS]);
    const d = await rpc(a, "craft_rows", { p_part_id: m.m1, p_expected_row: 43, p_to_row: 46, p_mode: "fix" });
    assert.deepEqual([d.status, d.reason, d.message], ["refused", "fix_retired", FIX_WORDS]);
    assert.equal(snapshot(m.projectId), before);
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${m.projectId}';`), "0", "no change logged");
  });

  await test("S2A 12 every other craft_rows mode is 084's, byte for byte (the body less the one refusal block)", () => {
    const src = readFileSync(new URL("../supabase/migrations/084_craft_structure.sql", import.meta.url), "utf8");
    const at = src.indexOf("CREATE FUNCTION craft_rows(p_user_id UUID, p_part_id UUID, p_expected_row INTEGER");
    assert.ok(at > 0);
    const body084 = src.slice(src.indexOf("AS $$\n", at) + "AS $$".length, src.indexOf("\n$$;", at) + 1);
    const now = psql(`SELECT prosrc FROM pg_proc WHERE oid = 'craft_rows(uuid,uuid,integer,integer,text,uuid,text,jsonb)'::regprocedure;`);
    const block = /\n {2}-- 085: the old part-wide Fix count[^\n]*\n {2}IF p_mode = 'fix' THEN\n[\s\S]*?\n {2}END IF;/;
    assert.match(now, block, "the refusal block is there");
    assert.equal(now.replace(block, "").trim(), body084.trim());
    assert.equal(psql(`SELECT proacl::text || proconfig::text FROM pg_proc WHERE oid = 'craft_rows(uuid,uuid,integer,integer,text,uuid,text,jsonb)'::regprocedure;`),
      "{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}{search_path=public,lock_timeout=5s}");
  });

  // ── Pace "at least" (P3) ───────────────────────────────────────────────────
  await test("S2A 13 Pace P3: 8 estimated, knit 8, Undo the 8th: still \"At least 1 round\" in Left and in the per-part line", async () => {
    const p = seedPiece(a.id, { name: "Fake Cowl", stitches: 64, sections: [
      { name: "Rib", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k2, p2`), ticked: 4 },
      { name: "Body", word: "round", rows: [], room: 40, check: "Check: body 6 in?" },
    ] });
    const changes = { kind: "measured", measure_text: "body 6 in", measure_amount: 6, measure_unit: "in", estimate_repeats: 8, start_stitches: 64, lines: [{ words: "knit" }], steps: [] };
    const pv = await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Body, p_action: "preview", p_changes: changes });
    await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Body, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
    await nexts(a, p.projectId, p.part, 8);
    const eighth = Number(psql(`SELECT max(craft_row) FROM task_checklist_items WHERE craft_part_id='${p.part}' AND is_done;`));
    const u = await rpc(a, "craft_rows", { p_part_id: p.part, p_expected_row: eighth + 1, p_to_row: eighth, p_mode: "undo_one" });
    assert.equal(u.status, "ok", JSON.stringify(u));
    assert.equal(psql(`SELECT count(*) || '/' || count(*) FILTER (WHERE is_done) FROM task_checklist_items i JOIN craft_segments s ON s.id='${p.segs.Body}' WHERE i.craft_part_id='${p.part}' AND i.craft_row BETWEEN s.from_row AND s.to_row;`), "8/7", "8 saved, 7 knitted");
    const pace = await getCraftPace(a.client, a.id, p.projectId);
    const est = pace.projects[0].estimate;
    assert.ok(est, JSON.stringify(pace.projects[0]).slice(0, 300));
    const left = est.sheet.facts.find((f) => f.key === "left");
    assert.equal(left?.strong, "At least 1 round", JSON.stringify(left));
    assert.deepEqual(est.parts.map((line) => line.text.replace(/ · .*$/, "")), ["At least 1 round left"], JSON.stringify(est.parts));
  });

  // ── Fix round 1: time before a pause, Mark reached, and switching projects ──
  /** Moves the whole project's past back, so the next sitting comes later. `days` moves the sittings' days too. */
  const later = (projectId, minutes, days = 0) => psql(`SET session_replication_role = replica;
UPDATE work_sessions SET started_at = started_at - interval '${minutes} minutes', ended_at = ended_at - interval '${minutes} minutes', created_at = created_at - interval '${minutes} minutes', session_date = session_date - ${days} WHERE project_id = '${projectId}';
UPDATE craft_counter_changes SET created_at = created_at - interval '${minutes} minutes' WHERE project_id = '${projectId}';
UPDATE craft_frogs SET created_at = created_at - interval '${minutes} minutes' WHERE part_id IN (SELECT id FROM craft_parts WHERE project_id = '${projectId}');
UPDATE task_checklist_items SET completed_at = completed_at - interval '${minutes} minutes' WHERE completed_at IS NOT NULL AND task_id IN (SELECT id FROM tasks WHERE project_id = '${projectId}');`);
  let hat = null;
  /** One quiet sitting of `min` minutes with `rounds` Nexts, ended by pause, a switch or the break cut. */
  const sit = async (m, min, { rounds = 0, end = "pause", days = 0 } = {}) => {
    clearTimer(a);
    await quiet(a, "start", m.projectId, { part: m.m1 });
    if (rounds) await nexts(a, m.projectId, m.m1, rounds);
    timerAt(a, m.projectId, { sittingAgoMin: end === "break" ? min + 200 : min });
    let r;
    if (end === "switch") { hat ??= seedHat(a); r = await quiet(a, "switch", hat.projectId); } else r = await quiet(a, end === "break" ? "settle" : "pause", m.projectId, { part: m.m1 });
    assert.deepEqual([r.saved?.minutes, r.saved?.ended_by, r.saved?.rows], [min, end, rounds], JSON.stringify(r));
    later(m.projectId, 10 + days * 1440, days);
    return r.saved;
  };
  /** Two mittens alike: the Hand listed (the control), and measured by Convert. 15 rounds knitted, round 16 is next. */
  const pair = async () => {
    const listed = seedMittens(a.id, { damaged: false }), measured = seedMittens(a.id, { damaged: false });
    await convert(a, measured.projectId, [measured.segs.hand]);
    later(measured.projectId, 60);
    return { listed, measured };
  };
  /** Seconds a round (36 sts; the app rounds the seconds a stitch) for knit rounds here (null = no measured speed), minutes behind it, the work left and the finish. */
  const paceOf = async (m) => {
    const { forecast: f } = await getProjectForecast(a.client, a.id, m.projectId);
    const t = f.work_types.find((x) => x.work_type === "stockinette");
    return { speed: t.source === "measured" ? Math.round(t.seconds_per_unit * 36) : null, sittings: t.n_sessions, left: f.work_left_minutes === null ? null : Math.round(f.work_left_minutes * 100) / 100, finish: f.projected_finish };
  };
  const hand = (m) => doneIn(m.m1, m.segs.hand);
  const reach = (m, extra = {}) => rpc(a, "craft_mark_reached", { p_part_id: m.m1, p_segment_id: m.segs.hand, ...extra });

  await test("S2R db 1 Codex's case: 12 minutes, a pause, then 1 minute to finish the round is 780 s a round on a measured section, the same speed, work left and finish as a listed round paused partway", async () => {
    const { listed, measured } = await pair();
    for (const m of [listed, measured]) await sit(m, 12);
    assert.deepEqual([savedOf(listed.projectId), savedOf(measured.projectId)], ["12|pause|-||43", "12|pause|-||"], "listed: linked partway; measured: minutes with no row");
    assert.equal((await paceOf(measured)).speed, null, "no round finished yet, so no speed");
    assert.equal(hand(measured), 15, "no made-up round");
    for (const m of [listed, measured]) await sit(m, 1, { rounds: 1 });
    const [l, m] = [await paceOf(listed), await paceOf(measured)];
    assert.equal(m.speed, 780, JSON.stringify(m));
    assert.deepEqual(m, l);
    assert.equal(hand(measured), 16);
  });

  await test("S2R db 2 the same over several pauses, across midnight, and with enough days for a finish date", async () => {
    const { listed, measured } = await pair();
    for (const m of [listed, measured]) {
      await sit(m, 20, { rounds: 2, days: 1 });
      await sit(m, 12); await sit(m, 7, { days: 1 });
      await sit(m, 1, { rounds: 1, days: 1 });
      await sit(m, 30, { rounds: 2 }); // one short of the estimate: past it, a measured section always has "at least 1 round" left
    }
    const [l, m] = [await paceOf(listed), await paceOf(measured)];
    assert.equal(m.speed, 840, "70 minutes over 5 rounds");
    assert.ok(m.finish, "a finish date");
    assert.deepEqual(m, l);
  });

  await test("S2R db 3 a sitting cut at the break time with no tap in it is all wait: out of the round's speed (slice 3) until Add back counts it, and out again with its Undo", async () => {
    const { listed, measured } = await pair(), seen = [];
    for (const m of [listed, measured]) {
      const cut = await sit(m, 45, { end: "break" });
      await sit(m, 5, { rounds: 1 });
      const plain = await paceOf(m), added = await rpc(a, "craft_add_back", { p_session_id: cut.session_id });
      assert.equal(added.status, "ok", JSON.stringify(added));
      const more = await paceOf(m);
      assert.equal((await rpc(a, "craft_add_back_undo", { p_change_id: added.change_id })).status, "ok");
      seen.push([plain, more, await paceOf(m)]);
    }
    assert.deepEqual(seen[1], seen[0], "as on the listed round");
    assert.deepEqual(seen[1].map((x) => x.speed), [5 * 60, 250 * 60, 5 * 60]);
  });

  await test("S2R db 4 never finished: Mark reached, its Undo and Match work with such a sitting, the count and 'at least' don't move, and the minutes stay in the totals with no speed", async () => {
    const { measured: m } = await pair();
    const before = await getCraftPace(a.client, a.id, m.projectId), was = [hand(m), before.projects[0].estimate.sheet.facts.find((f) => f.key === "left").strong];
    await sit(m, 12);
    const after = await getCraftPace(a.client, a.id, m.projectId);
    assert.deepEqual([hand(m), after.projects[0].estimate.sheet.facts.find((f) => f.key === "left").strong], was);
    const rows = snapshot(m.projectId), reached = await reach(m);
    assert.deepEqual([reached.status, reached.repeats], ["ok", 15], JSON.stringify(reached));
    assert.equal((await rpc(a, "craft_unreach", { p_change_id: reached.change_id })).status, "ok");
    assert.equal(snapshot(m.projectId), rows, "every row as it was");
    assert.equal((await reach(m)).status, "ok");
    later(m.projectId, 1);
    await sit(m, 10, { rounds: 1 }); // Top decreases round 1: another section's round takes none of the Hand's minutes
    assert.equal((await paceOf(m)).speed, null);
    assert.equal(psql(`SELECT sum(minutes) FROM work_sessions WHERE project_id='${m.projectId}';`), "22");
    assert.equal(psql(`SELECT count(*) FROM craft_partway_rounds('${a.id}', '${m.projectId}');`), "0");
  });

  await test("S2R db 5 Fix count, an Undo of the Next and Ripped back after such a sitting: a correction never takes its minutes, the next knitted round does; ripped back, they stay out of speed", async () => {
    const roundOf = (m) => psql(`SELECT coalesce(string_agg(i.craft_row::text, ','), '-') FROM craft_partway_rounds('${a.id}', '${m.projectId}') r JOIN task_checklist_items i ON i.id = r.item_id;`);
    const up = (await pair()).measured;
    await sit(up, 12);
    assert.equal((await correct(a, up.m1, 18)).status, "ok"); age(up.projectId);
    assert.equal(roundOf(up), "-", "Fix count to 18 is not knitting");
    await sit(up, 1, { rounds: 1 });
    assert.deepEqual([roundOf(up), (await paceOf(up)).speed, hand(up)], ["46", 780, 19]);
    // The Next taken back: its minutes wait again; the round knitted again has them once.
    assert.equal((await correct(a, up.m1, 18)).status, "ok");
    assert.equal(roundOf(up), "-");
    later(up.projectId, 5);
    await nexts(a, up.projectId, up.m1, 1);
    assert.equal(roundOf(up), "46");
    // Finished with the timer off, a round has no time of its own: nothing is guessed until a sitting has it.
    const off = (await pair()).measured;
    await sit(off, 12);
    await next(a, off.projectId, off.m1, { age: false });
    assert.equal(roundOf(off), "-");
    // Ripped back past the place it was spent on.
    const rip = (await pair()).measured;
    await sit(rip, 12);
    const f = await rpc(a, "craft_frog", { p_part_id: rip.m1, p_expected_row: 43, p_from_row: 40, p_to_row: 42, p_note: null, p_exclude_session_ids: [], p_idempotency_key: tapKey() });
    assert.equal(f.status, "ok", JSON.stringify(f));
    later(rip.projectId, 5);
    await sit(rip, 3, { rounds: 3 });
    assert.deepEqual([hand(rip), roundOf(rip), (await paceOf(rip)).speed], [15, "-", 60]);
  });

  await test("S2R db 6 after a −, an Undo of a Next and a Fix count down, a sitting with no Next ended by pause, a switch or the break never stops Mark reached; finishing the round instead gives the right speed", async () => {
    const leave = {
      minus: async (m) => { await correct(a, m.m1, 14); },
      undo: async (m) => { await nexts(a, m.projectId, m.m1, 1); await correct(a, m.m1, 15); },
      fix: async (m) => { await correct(a, m.m1, 11); },
    };
    for (const [how, take] of Object.entries(leave)) for (const end of ["pause", "switch", "break"]) {
      const min = end === "break" ? 45 : 12, label = `${how}, ${end}`;
      const run = async () => {
        const { measured: m } = await pair();
        await take(m); age(m.projectId);
        assert.equal(psql(`SELECT count(*) > 0 FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row BETWEEN 28 AND 48 AND NOT is_done;`), "t", `${label}: a saved round isn't ticked`);
        const saved = await sit(m, min, { end });
        assert.equal(saved.partway, false, label);
        return m;
      };
      const one = await run(), done = hand(one), r = await reach(one);
      assert.deepEqual([r.status, r.repeats], ["ok", done], `${label}: ${JSON.stringify(r).slice(0, 200)}`);
      const two = await run(), at = hand(two);
      await sit(two, 1, { rounds: 1 });
      assert.deepEqual([(await paceOf(two)).speed, hand(two)], [(end === "break" ? 1 : min + 1) * 60, at + 1], `${label}: a break with no tap is all wait (slice 3)`);
    }
    // A listed section keeps the partway link.
    const { listed } = await pair();
    await correct(a, listed.m1, 14); age(listed.projectId);
    assert.equal((await sit(listed, 12)).partway, true);
    assert.equal(savedOf(listed.projectId), "12|pause|-||42");
  });

  await test("S2R db 7 a link the knitter chose in Log sitting keeps slice 1's rule: Mark reached still names it", async () => {
    const { measured: m } = await pair();
    await correct(a, m.m1, 14); age(m.projectId);
    const now = new Date();
    const s = await rpc(a, "craft_save_sitting", { p_part_id: m.m1, p_use_timer: false, p_timer_version: null, p_minutes: 10, p_date: null, p_started_at: new Date(now - 1200000).toISOString(), p_ended_at: new Date(now - 600000).toISOString(),
      p_from_row: 41, p_to_row: 41, p_to_quarter: 0, p_expected_row: 42, p_note: null, p_idempotency_key: tapKey(), p_in_progress: true });
    assert.equal(s.status, "ok", JSON.stringify(s));
    assert.deepEqual([(await reach(m)).reason], ["in_sitting"]);
  });

  await test("S2R db 8 choosing another project saves the running sitting once and starts nothing: running, under a minute, past the break, a paused one, the timer's own project, the same key again, and none", async () => {
    clearTimer(a);
    const m = seedMittens(a.id), h = seedHat(a), k = tapKey();
    await quiet(a, "start", m.projectId, { part: m.m1 });
    await nexts(a, m.projectId, m.m1, 2);
    timerAt(a, m.projectId, { sittingAgoMin: 12 });
    // Opening the mittens' own screen from the hat is no switch away from them.
    assert.deepEqual([(await quiet(a, "switch", m.projectId)).saved, timerOf(a)], [null, `${m.projectId}|true`]);
    // A second screen (the hat) loading or coming back settles its own project only.
    assert.deepEqual([(await quiet(a, "settle", h.projectId)).saved, timerOf(a)], [null, `${m.projectId}|true`]);
    const s = await quiet(a, "switch", h.projectId, { key: k });
    assert.deepEqual([s.saved.project_id, s.saved.project_name, s.saved.minutes, s.saved.ended_by, s.saved.rows, s.timer], [m.projectId, "Fake Mittens", 12, "switch", 2, null]);
    assert.equal(timerOf(a), "none", "the hat's timer starts only by a tap");
    const again = await quiet(a, "switch", h.projectId, { key: k });
    assert.deepEqual([again.duplicate, again.saved], [true, s.saved], "a lost answer, sent again");
    assert.deepEqual([(await quiet(a, "switch", h.projectId)).saved, sessionsOf(m.projectId), sessionsOf(h.projectId)], [null, "1", "0"]);
    await quiet(a, "start", m.projectId, { part: m.m1 });
    assert.deepEqual([(await quiet(a, "switch", h.projectId)).saved, timerOf(a), sessionsOf(m.projectId)], [null, "none", "1"], "under a minute: nothing saved");
    await quiet(a, "start", m.projectId, { part: m.m1 });
    timerAt(a, m.projectId, { sittingAgoMin: 300, lastTapAgoMin: 301 });
    const cut = (await quiet(a, "switch", h.projectId)).saved;
    assert.deepEqual([cut.ended_by, cut.minutes, cut.cut_minutes], ["break", 45, 255]);
    psql(`INSERT INTO craft_timers (user_id, project_id, part_id, sitting_started_at, running_since, paused_at, banked_seconds, adjust_seconds, start_row, start_quarter, version) VALUES ('${a.id}','${m.projectId}','${m.m1}', now() - interval '3 hours', NULL, now() - interval '2 hours', 3000, 0, 45, 0, 1);`);
    assert.deepEqual([(await quiet(a, "switch", h.projectId)).saved, timerOf(a)], [null, `${m.projectId}|false`], "a paused one isn't running: Start saves it, as before");
    clearTimer(a);
    const b = await user("craft-slice2-c"), theirs = seedHat(b);
    assert.equal((await rpcError(a, "craft_timer_quiet", { p_action: "switch", p_project_id: theirs.projectId, p_client_key: tapKey() })).code, "P0002");
    assert.equal((await rpcError(b, "craft_partway_rounds", { p_user_id: a.id, p_project_id: m.projectId })).code !== null, true, "another person's sittings");
  });

  await test("S2R db 9 at the route: a switch is one call to the chosen project; Start there afterwards is what starts its timer", async () => {
    clearTimer(a);
    const m = seedMittens(a.id), h = seedHat(a), key = tapKey();
    await quiet(a, "start", m.projectId, { part: m.m1 });
    timerAt(a, m.projectId, { sittingAgoMin: 12 });
    const go = () => post(quietRoute, a, h.projectId, "quiet-timer", { action: "switch", client_key: key });
    const [one, two] = [await go(), await go()];
    assert.deepEqual([one.status, one.body.result.saved.minutes, one.body.view.project.id, one.body.view.timer], [200, 12, h.projectId, null]);
    assert.deepEqual([two.status, two.body.result.saved], [200, one.body.result.saved]);
    assert.equal(sessionsOf(m.projectId), "1");
    assert.equal((await post(quietRoute, a, h.projectId, "quiet-timer", { action: "start", client_key: tapKey() })).body.view.timer.running, true);
  });
} finally {
  clearTimer(a);
  await dropUsers();
}
finish("craft slice 2 db");
