#!/usr/bin/env node
// Craft slice 1 (migration 084): the 12/18 regression after every counter action. On the 12/18 mittens Mitten 1's
// Top decreases carries 074's damaged labels "Rnd 50…55" on a 'straight' piece. After any counter action — Next
// (listed and measured), −, +, Fix count, 074's done / undo / undo_one / fix, Convert, Mark reached and its Undo,
// Switch back and its Undo, a raise and its Undo, Match, a timer cut, the label check and its Undo — Top decreases
// still reads Round 1–6 through the app's loader and the database, and its words, ticks and order are unchanged
// (the label fix aside, which changes only its words). Fails on 8e8e878 (no 084), passes with 084.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  url, anon, key, psql, test, finish, user, dropUsers, rpc, age, next, nexts, correct, convert, seedMittens, shown, numbersOf, textsOf, sitting,
} from "./fixtures/craft/slice1.mjs";

process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
process.env.MISSION_CONTROL_API_KEY = `craft-counter-test-${randomUUID()}`;
delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;
registerHooks({ load(u, context, nextLoad) {
  if (u.startsWith("file:") && u.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (u.startsWith("file:") && u.endsWith(".tsx")) {
    const fileName = fileURLToPath(u);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(u, context);
} });
const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const detailRoute = await import("../src/app/api/craft/[projectId]/route.ts");
const getView = async (who, projectId) => {
  const r = new NextRequest(`http://localhost/api/craft/${projectId}`, { method: "GET" });
  writeInternalAuthContext(r, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: "session" });
  const res = await detailRoute.GET(r, { params: Promise.resolve({ projectId }) });
  assert.equal(res.status, 200, "the app's loader reads the project");
  return res.json();
};

/** Top decreases reads 1–6 everywhere: the database's numbers, the loader's numbers for its rows, words and ticks unchanged. */
async function topReads16(a, m, words, label) {
  assert.equal(numbersOf(m.m1, m.segs.top), "1,2,3,4,5,6", `${label}: craft_counter_rows`);
  const v = await getView(a, m.projectId);
  const numbers = v.active_part?.id === m.m1 ? v.row_numbers : v.row_numbers_by_part[m.m1];
  const rows = psql(`SELECT string_agg(craft_row::text, ',' ORDER BY craft_row) FROM task_checklist_items WHERE id IN ('${m.topRows.join("','")}');`).split(",").map(Number);
  assert.deepEqual(rows.map((r) => numbers[r]?.n), [1, 2, 3, 4, 5, 6], `${label}: the loader's numbers`);
  assert.equal(shown(m.projectId, `i.task_id = '${m.tasks.top}'`), words, `${label}: Top decreases' words, ticks and order`);
}

let a;
try {
  a = await user("craft-counter");
  await test("12/18 regression: after every counter action Top decreases still reads 1–6 (loader and database) and its words never change", async () => {
    const m = seedMittens(a.id);
    sitting(a.id, m.projectId, m.m1, m.handRows.slice(0, 15), { fromRow: 27, toRow: 42 });
    let words = shown(m.projectId, `i.task_id = '${m.tasks.top}'`);
    const check = async (label) => topReads16(a, m, words, label);
    await check("seed");
    // 074's buttons through the 8-argument craft_rows.
    let r = await rpc(a, "craft_rows", { p_part_id: m.m1, p_expected_row: 43, p_to_row: null, p_mode: "done" }); assert.equal(r.status, "ok", JSON.stringify(r)); await check("074 done");
    r = await rpc(a, "craft_rows", { p_part_id: m.m1, p_expected_row: 44, p_to_row: 43, p_mode: "undo_one" }); assert.equal(r.status, "ok", JSON.stringify(r)); await check("074 undo_one");
    // Slice 2 (085): the old part-wide Fix count is refused in plain words and changes nothing; two Row dones stand in.
    r = await rpc(a, "craft_rows", { p_part_id: m.m1, p_expected_row: 43, p_to_row: 45, p_mode: "fix" }); assert.deepEqual([r.status, r.reason], ["refused", "fix_retired"], JSON.stringify(r)); await check("074 fix (refused)");
    for (const at of [43, 44]) { r = await rpc(a, "craft_rows", { p_part_id: m.m1, p_expected_row: at, p_to_row: null, p_mode: "done" }); assert.equal(r.status, "ok", JSON.stringify(r)); }
    await check("074 done x2");
    r = await rpc(a, "craft_rows", { p_part_id: m.m1, p_expected_row: 45, p_to_row: 43, p_mode: "undo" }); assert.equal(r.status, "ok", JSON.stringify(r)); await check("074 undo");
    age(m.projectId);
    // Slice 1 taps on a listed section.
    await next(a, m.projectId, m.m1); await check("Next (listed)");
    assert.equal((await correct(a, m.m1, 15)).status, "ok"); await check("−");
    assert.equal((await correct(a, m.m1, 16)).status, "ok"); await check("+");
    assert.equal((await correct(a, m.m1, 15)).status, "ok"); await check("Fix count");
    // The label check lists Top decreases (nothing changed it).
    const plan = await rpc(a, "craft_relabel_preview", { p_project_id: m.projectId });
    assert.ok(plan.sections.some((x) => x.segment_id === m.segs.top), "the label check still offers Top decreases");
    // Convert, then count in the measured hand.
    await convert(a, m.projectId, [m.segs.hand]); await check("Convert");
    await nexts(a, m.projectId, m.m1, 3); await check("Next (measured)");
    assert.equal((await correct(a, m.m1, 17)).status, "ok"); await check("− (measured)");
    assert.equal((await correct(a, m.m1, 25)).status, "ok"); await check("Fix count past the estimate (measured)");
    assert.equal((await correct(a, m.m1, 20)).status, "ok"); await check("Fix count back (measured)");
    // A timer cut on Next.
    psql(`DELETE FROM craft_timers WHERE user_id = '${a.id}';`);
    await rpc(a, "craft_timer", { p_action: "start", p_project_id: m.projectId, p_part_id: m.m1, p_force: true });
    psql(`SET session_replication_role = replica; UPDATE craft_timers SET sitting_started_at = now() - interval '5 hours', running_since = now() - interval '5 hours' WHERE project_id = '${m.projectId}';
UPDATE task_checklist_items SET completed_at = now() - interval '4 hours' WHERE craft_part_id = '${m.m1}' AND completed_at > now() - interval '1 hour';`);
    r = await next(a, m.projectId, m.m1); assert.ok(r.cut, "the timer cut"); await check("Next with a timer cut");
    // Mark reached and its Undo.
    const reach = await rpc(a, "craft_mark_reached", { p_part_id: m.m1, p_segment_id: m.segs.hand }); assert.equal(reach.status, "ok"); await check("Mark reached");
    const un = await rpc(a, "craft_unreach", { p_change_id: reach.change_id }); assert.equal(un.status, "ok", JSON.stringify(un)); await check("Undo Mark reached");
    // Match (Mitten 2's hand to Mitten 1's), Switch back and its Undo.
    await convert(a, m.projectId, [m.segs.hand2]);
    assert.equal((await rpc(a, "craft_match", { p_segment_id: m.segs.hand2, p_match_segment_id: m.segs.hand })).status, "ok"); await check("Match");
    const sb = await rpc(a, "craft_switch_back_preview", { p_project_id: m.projectId });
    const out = await rpc(a, "craft_switch_back", { p_project_id: m.projectId, p_fingerprint: sb.fingerprint }); assert.equal(out.status, "ok"); await check("Switch back");
    const back = await rpc(a, "craft_switch_back_undo", { p_change_id: out.switched.find((x) => x.part_id === m.m1).change_id }); assert.equal(back.status, "ok", JSON.stringify(back)); await check("Undo Switch back");
    // A raise and its Undo: Top decreases' six rows keep reading 1–6 (the new rows are 7 and 8).
    const total = Number(psql(`SELECT total_rows FROM craft_parts WHERE id='${m.m1}';`));
    const raise = await rpc(a, "craft_set_total", { p_part_id: m.m1, p_total: total + 2, p_expected_total: total, p_text: "k2tog around the markers" });
    assert.equal(raise.status, "ok", JSON.stringify(raise));
    assert.equal(numbersOf(m.m1, m.segs.top), "1,2,3,4,5,6,7,8", "raise: the new rows are 7 and 8");
    const pv = await rpc(a, "craft_raise_undo_preview", { p_change_id: raise.change_id });
    assert.equal((await rpc(a, "craft_raise_undo", { p_change_id: raise.change_id, p_fingerprint: pv.fingerprint })).status, "ok"); await check("Undo the raise");
    // The label check's fix (words only) and its Undo.
    const plan2 = await rpc(a, "craft_relabel_preview", { p_project_id: m.projectId });
    const top = plan2.sections.find((x) => x.segment_id === m.segs.top);
    const fix = await rpc(a, "craft_relabel", { p_project_id: m.projectId, p_choices: [{ part_id: m.m1, key: top.key, action: "fix", fingerprint: top.fingerprint }] });
    assert.equal(fix.status, "ok", JSON.stringify(fix).slice(0, 300));
    assert.equal(textsOf(m.topRows).split("|")[0], "Rnd 1 · k2tog around the markers");
    const fixedWords = shown(m.projectId, `i.task_id = '${m.tasks.top}'`);
    await topReads16(a, m, fixedWords, "the label fix (words only)");
    assert.equal((await rpc(a, "craft_relabel_undo", { p_change_id: fix.changes[0].change_id })).status, "ok"); await check("Undo the label fix");
    // Every tap is in the one log, none blocks 083's Undo.
    assert.equal(psql(`SELECT count(*) FROM craft_counter_changes WHERE project_id='${m.projectId}' AND kind IN ('next','minus','plus','fix') AND part_ids <> '{}';`), "0");
    words = null;
  });
} finally {
  await dropUsers();
}
finish("craft counter db");
