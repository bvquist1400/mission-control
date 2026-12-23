#!/usr/bin/env node
// Craft slice 1 Part B (084) on a disposable LOCAL stack (CRAFT_TEST_*): the routes, write service, loader and today's
// screen over the real 084 functions. Every write goes through the app's own route modules (auth as a signed-in user,
// RLS on), and the screen is rendered from the view the route returns. Fake data shaped like the 12/18 mittens, Astra's
// sleeve and a hat (no live ids, no real text). 084's new modules load softly, so on b07837d (Part A only) each test
// fails on its own instead of the file crashing.
import { counter, menuLines } from "./fixtures/craft/counter-html.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { spawn } from "node:child_process";
import {
  url, anon, key, psql, sleep, test, finish, user, dropUsers, rpc, age, tapKey, pos, nexts, seedMittens, seedPiece, shown, sittings, numbersOf, doneIn, sitting,
  snapshot, container, CHECK,
} from "./fixtures/craft/slice1.mjs";

process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
process.env.MISSION_CONTROL_API_KEY = `craft-slice1-test-${randomUUID()}`;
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
const soft = async (path) => { try { return await import(path); } catch (e) { console.error(`(not loaded: ${path}: ${e.message.split("\n")[0]})`); return {}; } };
const rowRoute = await import("../src/app/api/craft/[projectId]/row/route.ts");
const totalRoute = await import("../src/app/api/craft/[projectId]/total/route.ts");
const detailRoute = await import("../src/app/api/craft/[projectId]/route.ts");
const reachedRoute = await soft("../src/app/api/craft/[projectId]/reached/route.ts");
const convertRoute = await soft("../src/app/api/craft/[projectId]/convert/route.ts");
const switchRoute = await soft("../src/app/api/craft/[projectId]/switch-back/route.ts");
const raiseUndoRoute = await soft("../src/app/api/craft/[projectId]/raise-undo/route.ts");
const breakRoute = await soft("../src/app/api/craft/[projectId]/break/route.ts");
const frogRoute = await import("../src/app/api/craft/[projectId]/frog/route.ts");
const sectionRoute = await import("../src/app/api/craft/[projectId]/section/route.ts");
const checkRoute = await import("../src/app/api/craft/[projectId]/check/route.ts");
const { changesBetween } = await import("../src/lib/craft/section-edit.ts");
const { getCraftPace } = await import("../src/lib/craft/pace-service.ts");
const { getProjectForecast } = await import("../src/lib/work-sessions/service.ts");
const { ravelryProgress } = await import("../src/lib/ravelry/progress.ts");
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const Sheets = await import("../src/components/craft/CraftSheets.tsx");

const ctx = (projectId) => ({ params: Promise.resolve({ projectId }) });
const req = (who, method, path, body) => {
  const r = new NextRequest(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(r, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: "session" });
  return r;
};
const post = async (route, who, projectId, path, body) => {
  assert.equal(typeof route.POST, "function", `POST /api/craft/[id]/${path} exists`);
  const res = await route.POST(req(who, "POST", `/api/craft/${projectId}/${path}`, body), ctx(projectId));
  return { status: res.status, body: await res.json() };
};
const getView = async (who, projectId) => (await detailRoute.GET(req(who, "GET", `/api/craft/${projectId}`), ctx(projectId))).json();
// One project on the screen (the switcher needs the app router, which a static render doesn't have).
const screen = (view) => renderToStaticMarkup(createElement(CraftScreen, { view: { ...view, projects: [] } }));
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** Convert through the route: the preview, then a commit of the chosen sections with their fingerprints. */
async function convertRouted(who, projectId, segIds) {
  const preview = await post(convertRoute, who, projectId, "convert", { action: "preview" });
  assert.equal(preview.status, 200, JSON.stringify(preview.body).slice(0, 400));
  const plan = preview.body.result;
  const choices = segIds.map((segId) => {
    const s = plan.sections.find((x) => x.segment_id === segId);
    assert.ok(s?.offered, `offered: ${JSON.stringify(s).slice(0, 300)}`);
    return { part_id: s.part_id, key: s.key, fingerprint: s.fingerprint };
  });
  const commit = await post(convertRoute, who, projectId, "convert", { action: "commit", choices });
  assert.equal(commit.status, 200, JSON.stringify(commit.body).slice(0, 400));
  return { plan, commit };
}
const tap = (who, projectId, partId, position, k = tapKey()) => post(rowRoute, who, projectId, "row", { part_id: partId, mode: "next", client_key: k, position });
const others = (m, taskKey = "hand") => `i.task_id <> '${m.tasks[taskKey]}'`;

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
/** A hat whose only work left is its measured body: Brim 4 rounds and Body 6 "knit" rounds all ticked, then the step. */
function seedHat(who) {
  return seedPiece(who.id, { name: "Fake Hat", stitches: 80, sections: [
    { name: "Brim", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k1, p1`), ticked: 4 },
    { name: "Body", word: "round", rows: Array.from({ length: 6 }, (_, i) => `Rnd ${i + 1} · knit`), ticked: 6, check: "Check: body 6 in from the brim?" },
  ] });
}

const a = await user("craft-slice1-app");
// The local stack's clock can run behind this machine's ("JWT issued at future"): wait until the token is accepted.
for (let i = 0; i < 60; i += 1) {
  const probe = await a.client.from("craft_projects").select("project_id").limit(1);
  if (!probe.error || !/issued at future/i.test(probe.error.message ?? "")) break;
  await sleep(500);
}

await test("S1B 1 the screen's place is the server's: view.place = craft_position, before and after Convert", async () => {
  const m = seedMittens(a.id);
  const before = await getView(a, m.projectId);
  const p0 = await pos(a, m.m1);
  assert.deepEqual(before.place, { section_key: p0.section_key, done: p0.done });
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const after = await getView(a, m.projectId);
  const p1 = await pos(a, m.m1);
  assert.deepEqual(after.place, { section_key: p1.section_key, done: p1.done });
  assert.deepEqual([p1.virtual, p1.done, after.active_part.current_row, after.active_part.virtual], [true, 15, 43, true]);
});

await test("S1B 2 Row done sends a one-time key and the place: counted once on a retry (duplicate), a second tap from the same screen is ignored, a stale screen is refused, a quick second Next is ignored", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const v = await getView(a, m.projectId);
  const k = tapKey();
  const first = await tap(a, m.projectId, m.m1, v.place, k);
  assert.equal(first.status, 200, JSON.stringify(first.body).slice(0, 300));
  assert.equal(first.body.result.status, "ok");
  assert.equal(first.body.view.active_part.measure.repeats, 16);
  const retry = await tap(a, m.projectId, m.m1, v.place, k);
  assert.deepEqual([retry.status, retry.body.duplicate], [200, true], "the same key is the same tap");
  const again = await tap(a, m.projectId, m.m1, v.place);
  assert.deepEqual([again.status, again.body.ignored], [200, "same_screen"], "a second tap from the same screen");
  assert.equal(doneIn(m.m1, m.segs.hand), 16, "counted once");
  age(m.projectId, 60);
  const stale = await tap(a, m.projectId, m.m1, v.place);
  assert.equal(stale.status, 409, "a screen showing an older place is refused");
  assert.equal(doneIn(m.m1, m.segs.hand), 16);
  const fresh = (await getView(a, m.projectId)).place;
  assert.equal((await tap(a, m.projectId, m.m1, fresh)).status, 200);
  const quick = await tap(a, m.projectId, m.m1, (await getView(a, m.projectId)).place);
  assert.deepEqual([quick.status, quick.body.ignored], [200, "too_soon"], "a second Next within 3 s");
  assert.equal(doneIn(m.m1, m.segs.hand), 17);
  // The key and the place are checked before anything is sent.
  assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "next", client_key: "", position: fresh })).status, 400);
  assert.equal((await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "next", client_key: tapKey(), position: { section_key: "nope", done: 1 } })).status, 400);
});

await test("S1B 3 Convert through the route: the preview names exactly the stretch, the commit changes nothing else, and the screen shows Repeats completed 15 with Mark reached and no 'of'", async () => {
  const m = seedMittens(a.id);
  const restBefore = shown(m.projectId, others(m)), sitBefore = sittings(m.projectId);
  const { plan, commit } = await convertRouted(a, m.projectId, [m.segs.hand]);
  const hand = plan.sections.find((x) => x.segment_id === m.segs.hand);
  assert.equal(hand.summary, "Mitten 1 · Hand: 15 rounds knitted become 15 repeats completed. Rounds 16–21 (1 plain, 5 marked est.) are no longer listed; their words are kept. 'Check: hand 3 in above the thumb gap?' becomes the measurement.");
  assert.equal(commit.body.result.converted.length, 1);
  assert.equal(shown(m.projectId, others(m)), restBefore, "nothing outside the Hand changed");
  assert.equal(sittings(m.projectId), sitBefore);
  const v = commit.body.view;
  assert.equal(v.conversions_open, 1);
  assert.equal(v.active_part.row_label, "Hand · Repeats completed 15");
  const c = counter(screen(v)), words = JSON.stringify(c);
  assert.deepEqual([c.eyebrow, c.number, c.of, c.cue.title, c.cue.text, c.cue.button], ["Repeats completed", "15", null, "Measure 3 in", "Above the thumb gap", "Mark reached"]); // no "of": no line in the repeat and no shaping either
  for (const bad of [/of 21/, /Check:/, /\(est\.\)/]) assert.doesNotMatch(words, bad, `no 'of', Check: or (est.) on the counter: ${words}`);
  // The sheet renders the server's preview as it is.
  const sheet = renderToStaticMarkup(createElement(Sheets.ConvertSheet, { send: async () => ({ ok: true }), onClose: () => {}, onConverted: () => {}, initialPlan: plan }));
  assert.match(sheet, /Convert Hand/);
  assert.match(text(sheet), /15 rounds knitted become 15 repeats completed/);
  assert.match(text(sheet), /No longer listed: Rnd 16, Rnd 17, /);
});

await test("S1B 4 Mark reached through the route keeps the count, ticks the step and moves on; its Undo (toast or menu) opens the section again with nothing else changed", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const rowsBefore = shown(m.projectId, "i.craft_row IS NOT NULL");
  const r = await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.deepEqual([r.body.result.status, r.body.result.message, r.body.result.reached_count], ["ok", "Hand reached at 15 repeats", 15]);
  assert.equal(psql(`SELECT is_done FROM task_checklist_items WHERE id='${m.items.check}';`), "t", "the step is ticked");
  assert.equal(shown(m.projectId, "i.craft_row IS NOT NULL"), rowsBefore, "no row changed");
  const v = r.body.view;
  assert.equal(v.active_part.section.name, "Top decreases");
  assert.equal(v.counter_undo.mark_reached.count, 15);
  assert.equal(v.conversions_open, 0);
  const u = await post(reachedRoute, a, m.projectId, "reached", { action: "undo", change_id: v.counter_undo.mark_reached.id });
  assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
  assert.equal(psql(`SELECT is_done FROM task_checklist_items WHERE id='${m.items.check}';`), "f");
  assert.equal(u.body.view.active_part.measure.repeats, 15);
  assert.equal(shown(m.projectId, "i.craft_row IS NOT NULL"), rowsBefore);
});

await test("S1B 5 the sleeve: the shaping lines on the screen, and Mark reached with a decrease left asks first (exact words), changes nothing until Finish anyway", async () => {
  const p = await seedSleeve(a);
  const c = await post(rowRoute, a, p.projectId, "row", { part_id: p.part, mode: "correct", client_key: tapKey(), position: (await getView(a, p.projectId)).place, to_row: 27 });
  assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
  const words = text(screen(c.body.view)), shownNow = counter(screen(c.body.view));
  assert.deepEqual([shownNow.eyebrow, shownNow.number, shownNow.of, shownNow.meta[0]], ["Repeats completed", "27", "Next decrease on round 32 (in 5) · Decrease 4 of 10", "54 stitches"]);
  assert.doesNotMatch(words, /After the last round|Check: sleeve/, "the measuring step is not a card");
  age(p.projectId);
  const c70 = await post(rowRoute, a, p.projectId, "row", { part_id: p.part, mode: "correct", client_key: tapKey(), position: c.body.view.place, to_row: 70 });
  assert.equal(c70.status, 200);
  age(p.projectId);
  const before = shown(p.projectId);
  const ask = await post(reachedRoute, a, p.projectId, "reached", { action: "mark", part_id: p.part, segment_id: p.segs.Sleeve });
  assert.equal(ask.status, 200);
  assert.equal(ask.body.result.status, "needs_confirm");
  assert.equal(ask.body.result.message, "One decrease remaining. Your sleeve has 42 stitches. The pattern finishes with 40.");
  assert.equal(shown(p.projectId), before, "Continue knitting changes nothing (no second call)");
  const sheet = text(renderToStaticMarkup(createElement(Sheets.ReachConfirmSheet, { message: ask.body.result.message, sectionName: "Sleeve", onContinue: () => {}, onFinish: async () => null })));
  assert.match(sheet, /One decrease remaining\. Your sleeve has 42 stitches\. The pattern finishes with 40\. Continue knitting Finish anyway/);
  const fin = await post(reachedRoute, a, p.projectId, "reached", { action: "mark", part_id: p.part, segment_id: p.segs.Sleeve, confirm: true });
  assert.deepEqual([fin.status, fin.body.result.status, fin.body.result.reached_count], [200, "ok", 70]);
});

await test("S1B 6 Fix count changes only its section (measured and fixed), says so, and a fixed section refuses a count past its end", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const rest = shown(m.projectId, others(m)), sit = sittings(m.projectId);
  const v = await getView(a, m.projectId);
  const sheet = text(renderToStaticMarkup(createElement(Sheets.FixCountSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }) })));
  assert.match(sheet, /Only Hand changes\. Other sections keep their numbering\./);
  assert.match(sheet, /Hand stays at 15 repeats\. Nothing to change\./);
  const up = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "correct", client_key: tapKey(), position: v.place, to_row: 20 });
  assert.equal(up.status, 200, JSON.stringify(up.body).slice(0, 300));
  assert.equal(doneIn(m.m1, m.segs.hand), 20);
  assert.equal(shown(m.projectId, others(m)), rest, "other sections untouched");
  assert.equal(sittings(m.projectId), sit, "a correction stays out of sittings");
  assert.equal(numbersOf(m.m1, m.segs.top), "1,2,3,4,5,6", "the next section keeps its own numbers");
  age(m.projectId);
  const down = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "correct", client_key: tapKey(), position: up.body.view.place, to_row: 12 });
  assert.equal(down.status, 200);
  assert.equal(doneIn(m.m1, m.segs.hand), 12);
  assert.equal(shown(m.projectId, others(m)), rest);
  // A fixed section (Mitten 2's Hand, 21 rounds) stops at its end.
  const picked = await post(await import("../src/app/api/craft/[projectId]/part/route.ts"), a, m.projectId, "part", { part_id: m.m2, expected_part_id: m.m1 });
  assert.equal(picked.status, 200, JSON.stringify(picked.body).slice(0, 300));
  const v2 = await getView(a, m.projectId);
  assert.equal(v2.active_part.id, m.m2);
  const past = await post(rowRoute, a, m.projectId, "row", { part_id: m.m2, mode: "correct", client_key: tapKey(), position: v2.place, to_row: 30 });
  assert.equal(past.status, 409);
  assert.equal(past.body.error, "Not saved: this section has 21 rounds. Fix count stays inside the section.");
  const ok = await post(rowRoute, a, m.projectId, "row", { part_id: m.m2, mode: "correct", client_key: tapKey(), position: v2.place, to_row: 3 });
  assert.equal(ok.status, 200);
  assert.equal(doneIn(m.m2, m.segs.hand2), 3);
  assert.equal(doneIn(m.m2, m.segs.top2), 0);
});

await test("S1B 7 the raise's Undo through the route: the preview names the new rows, Undo removes exactly them; refused once one is ticked, and an old preview is stale", async () => {
  const m = seedMittens(a.id);
  const before = shown(m.projectId);
  const r = await post(totalRoute, a, m.projectId, "total", { part_id: m.m2, total: 29, expected_total: 27, text: "k2tog around the markers", work_type: "decrease" });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const changeId = r.body.result.change_id;
  assert.ok(changeId);
  assert.equal(r.body.view.counter_undo.raise.id, changeId, "the ⋯ menu's Undo added rounds… names it");
  const pv = await post(raiseUndoRoute, a, m.projectId, "raise-undo", { action: "preview", change_id: changeId });
  assert.equal(pv.status, 200);
  assert.deepEqual([pv.body.result.offered, pv.body.result.rows.length, pv.body.result.previous_total], [true, 2, 27]);
  const sheet = text(renderToStaticMarkup(createElement(Sheets.RaiseUndoSheet, { changeId, partName: "Mitten 2", word: "round", send: async () => ({ ok: true }), onClose: () => {}, onDone: () => {}, initialPlan: pv.body.result })));
  assert.match(sheet, /Remove the 2 rounds just added to Mitten 2\?/);
  assert.match(sheet, /The total goes back to 27 rounds\. Nothing else changes\./);
  const done = await post(raiseUndoRoute, a, m.projectId, "raise-undo", { action: "commit", change_id: changeId, fingerprint: pv.body.result.fingerprint });
  assert.equal(done.status, 200, JSON.stringify(done.body).slice(0, 300));
  assert.equal(shown(m.projectId), before, "exactly the raise's rows are gone");
  assert.equal(psql(`SELECT total_rows FROM craft_parts WHERE id='${m.m2}';`), "27");
  // Touched: a new row ticked → refused, naming why; an old preview is stale.
  const r2 = await post(totalRoute, a, m.projectId, "total", { part_id: m.m2, total: 28, expected_total: 27, text: "k2tog around the markers", work_type: "decrease" });
  const pv2 = await post(raiseUndoRoute, a, m.projectId, "raise-undo", { action: "preview", change_id: r2.body.result.change_id });
  psql(`UPDATE task_checklist_items SET is_done = true, completed_at = now() WHERE craft_part_id='${m.m2}' AND craft_row = 28;`);
  const pv3 = await post(raiseUndoRoute, a, m.projectId, "raise-undo", { action: "preview", change_id: r2.body.result.change_id });
  assert.deepEqual([pv3.body.result.offered, pv3.body.result.reason], [false, "ticked"]);
  const refused = await post(raiseUndoRoute, a, m.projectId, "raise-undo", { action: "commit", change_id: r2.body.result.change_id, fingerprint: pv2.body.result.fingerprint });
  assert.equal(refused.status, 409);
  assert.equal(psql(`SELECT total_rows FROM craft_parts WHERE id='${m.m2}';`), "28", "nothing removed");
});

await test("S1B 8 Switch back through the route: the preview lists the rounds after the last knitted one; the commit keeps every row, tick and sitting; its Undo measures it again", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  await nexts(a, m.projectId, m.m1, 2);
  const knitted = shown(m.projectId, "i.craft_row IS NOT NULL"), sit = sittings(m.projectId);
  const ids = psql(`SELECT string_agg(quote_literal(id::text), ',') FROM task_checklist_items WHERE craft_part_id IS NOT NULL AND task_id IN (SELECT id FROM tasks WHERE project_id='${m.projectId}');`);
  const listed = `i.id IN (${ids})`, listedBefore = shown(m.projectId, listed);
  const pv = await post(switchRoute, a, m.projectId, "switch-back", { action: "preview" });
  assert.equal(pv.status, 200);
  assert.equal(pv.body.result.sections[0].summary, "Mitten 1 · Hand: 17 rounds knitted stay as they are. Rounds 18–21 are listed again, marked est. 'Check: hand 3 in above the thumb gap?' comes after them.");
  const sheet = text(renderToStaticMarkup(createElement(Sheets.SwitchBackSheet, { send: async () => ({ ok: true }), onClose: () => {}, onSwitched: () => {}, initialPlan: pv.body.result })));
  assert.match(sheet, /Every round you knitted stays, with its saved time\./);
  assert.match(sheet, /Rounds 18–21 are listed again/);
  const c = await post(switchRoute, a, m.projectId, "switch-back", { action: "commit", fingerprint: pv.body.result.fingerprint });
  assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
  assert.equal(c.body.result.switched.length, 1);
  assert.ok(c.body.result.switched[0].change_id, "the toast's Undo names the change");
  assert.equal(shown(m.projectId, listed), listedBefore, "every row there before keeps its words, tick and order");
  assert.equal(sittings(m.projectId), sit);
  assert.equal(c.body.view.conversions_open, 0);
  assert.equal(c.body.view.counter_undo.switch_back.count, 4);
  assert.match(c.body.view.active_part.row_label, /^Hand · Round 18 of 21$/);
  const u = await post(switchRoute, a, m.projectId, "switch-back", { action: "undo", change_id: c.body.view.counter_undo.switch_back.id });
  assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
  assert.equal(shown(m.projectId, "i.craft_row IS NOT NULL"), knitted, "Undo leaves the rows as before the switch");
  assert.equal(u.body.view.active_part.measure.repeats, 17);
});

await test("S1B 9 open until reached: a hat whose measured body is knitted past its estimate is unfinished in the view, Parts, project list and Today; Ravelry stays under 100 with Finished off; Pace keeps at least 1 round, 'until it measures'", async () => {
  const h = seedHat(a);
  await convertRouted(a, h.projectId, [h.segs.Body]);
  const v = await getView(a, h.projectId);
  assert.equal(v.active_part.finished, false);
  assert.match(v.active_part.row_label, /^Body · Repeats completed 6$/);
  assert.equal(v.active_part.measure.past_estimate, true);
  assert.equal(v.parts[0].finished, false, "Parts");
  assert.equal(v.projects.find((x) => x.id === h.projectId).progress, "Body · repeats completed 6", "the project list");
  assert.match(text(screen(v)), /past the estimate/);
  // The measuring step is the Mark reached cue only: no "After the last round" card with a Done that would tick it by hand.
  assert.doesNotMatch(text(screen(v)), /After the last round|Check: body 6 in/);
  assert.equal(v.after_last_checks.length, 0);
  const rv = ravelryProgress(v);
  assert.equal(rv.all_finished, false, "Finished is not offered");
  assert.ok(rv.percent !== null && rv.percent < 100, `Ravelry ${rv.percent}`);
  assert.equal(rv.percent, 90, "10 rounds knitted of 11 (1 still to come)");
  const pace = await getCraftPace(a.client, a.id, h.projectId);
  const est = pace.projects[0].estimate;
  assert.equal(est.rows_left, 1);
  assert.deepEqual(est.until_measures, ["Body: at least 1 more round, until it measures"]);
  assert.notEqual(est.chip.kind, "done");
  const forecast = await getProjectForecast(a.client, a.id, h.projectId);
  assert.ok(forecast.forecast.work_left_units === undefined || forecast.forecast.work_left_units > 0 || forecast.line.length > 0);
  // Today: the Body's task is never closed by Baseline while it is open (band close refused, never Done).
  assert.notEqual(psql(`SELECT status FROM tasks WHERE id='${h.tasks.Body}';`), "Done");
  const close = await post(rowRoute, a, h.projectId, "row", { part_id: h.part, mode: "close", expected_row: v.active_part.current_row, segment_id: h.segs.Body });
  assert.equal(close.status, 409);
  assert.equal(close.body.error, "Not closed: this section is measured and still open. Use Mark reached when it measures.");
  assert.notEqual(psql(`SELECT status FROM tasks WHERE id='${h.tasks.Body}';`), "Done");
  // Mark reached finishes it everywhere.
  const r = await post(reachedRoute, a, h.projectId, "reached", { action: "mark", part_id: h.part, segment_id: h.segs.Body });
  assert.equal(r.status, 200);
  assert.equal(r.body.view.parts[0].finished, true);
  assert.equal(ravelryProgress(r.body.view).percent, 100);
});

await test("S1B 10 Pace is unchanged by Convert: rows left, work left and the forecast line read the same before and after", async () => {
  const m = seedMittens(a.id);
  sitting(a.id, m.projectId, m.m1, m.handRows.slice(0, 10), { minutes: 60 });
  const read = async () => {
    const pace = (await getCraftPace(a.client, a.id, m.projectId)).projects[0].estimate;
    const fc = await getProjectForecast(a.client, a.id, m.projectId);
    return { rows_left: pace.rows_left, work_left: pace.work_left_exact, line: fc.line, minutes: fc.forecast.work_left_minutes };
  };
  const before = await read();
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const after = await read();
  assert.deepEqual(after, before);
  assert.ok(before.work_left !== null && before.work_left > 0, "priced");
});

await test("S1B 11 the ⋯ menu's Undo Mark reached… only offers a real Mark reached: plain taps are never read as one", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  await nexts(a, m.projectId, m.m1, 3);
  const v = await getView(a, m.projectId);
  assert.equal(v.counter_undo.reached, null, "taps are not a Mark reached");
  assert.equal(v.counter_undo.mark_reached ?? null, null);
  const r = await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal(r.body.view.counter_undo.mark_reached.count, 18);
  assert.equal(r.body.view.counter_undo.mark_reached.section_name, "Hand");
});

await test("S1B 12 pre-084 projects read exactly as before: an unconverted Mitten 1 still says 'Hand · Round 16 of 21', Row done on it ticks round 16 with the key", async () => {
  const m = seedMittens(a.id);
  const v = await getView(a, m.projectId);
  assert.equal(v.active_part.row_label, "Hand · Round 16 of 21");
  assert.equal(v.active_part.measure, null);
  assert.equal(v.conversions_open, 0);
  const r = await tap(a, m.projectId, m.m1, v.place);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.equal(psql(`SELECT is_done FROM task_checklist_items WHERE id='${m.items["m1:43"]}';`), "t");
  assert.equal(r.body.view.active_part.row_label, "Hand · Round 17 of 21");
});

await test("S1B 13 break time through the route: 0–1440 minutes, else refused", async () => {
  const m = seedMittens(a.id);
  const ok = await post(breakRoute, a, m.projectId, "break", { minutes: 45 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 300));
  assert.equal((await post(breakRoute, a, m.projectId, "break", { minutes: 2000 })).status, 400);
});

// ── Fix round 1 (on 1d90dd5's reviews): each test fails on 1d90dd5 and passes after the fix (guards marked as such) ─────
const estimateOf = async (projectId) => (await getCraftPace(a.client, a.id, projectId)).projects[0].estimate;
const fixTo = (projectId, partId, position, to) => post(rowRoute, a, projectId, "row", { part_id: partId, mode: "correct", client_key: tapKey(), position, to_row: to });
/** The toast's Undo after a Next (CraftScreen sends exactly this: a correction back to the count before the tap). */
const toastUndo = (projectId, partId, t) => post(rowRoute, a, projectId, "row", { part_id: partId, mode: "correct", to_row: t.body.result.previous_position.done, client_key: tapKey(),
  position: { section_key: t.body.result.position.section_key, done: t.body.result.position.done } });
async function tapsRouted(projectId, partId, n) {
  for (let i = 0; i < n; i += 1) {
    const r = await tap(a, projectId, partId, (await getView(a, projectId)).place);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.equal(r.body.result.status, "ok", JSON.stringify(r.body.result).slice(0, 300));
    age(projectId);
  }
}
/** Another screen's write held open in its own transaction for `ms`, as a slow phone would hold a tick (resolves at commit). */
function hold(sql, ms) {
  return new Promise((done, fail) => {
    const p = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q"], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => (code === 0 ? done() : fail(new Error(err))));
    p.stdin.end(`BEGIN;\n${sql}\nSELECT pg_sleep(${ms / 1000});\nCOMMIT;\n`);
  });
}
const partsText = (v, est) => text(renderToStaticMarkup(createElement(Sheets.PartsList, { view: v, estimate: est, busy: null, onPick: () => {}, onChangeTotal: () => {} })));

// Fable's F1–F6 (her repro, copied here so the suite holds them).
await test("S1R1 F1 (A5) Next, the toast's Undo, Mark reached: the reached Hand holds no round still to knit (Pace, Parts, the task)", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const t = await tap(a, m.projectId, m.m1, (await getView(a, m.projectId)).place); age(m.projectId);
  const u = await toastUndo(m.projectId, m.m1, t); age(m.projectId);
  assert.equal(u.body.view.active_part.measure.repeats, 15);
  const r = await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal(r.body.result.message, "Hand reached at 15 repeats");
  await tapsRouted(m.projectId, m.m1, 6);
  const v = await getView(a, m.projectId);
  const p1 = v.parts.find((x) => x.id === m.m1);
  const est = await estimateOf(m.projectId);
  assert.equal(p1.finished, true, "Mitten 1 is finished");
  assert.equal(est.rows_left, 27 + 26, "Pace counts no round of the finished Mitten 1");
  assert.ok(!/Mitten 1 Finished[^M]*\d+ rounds? left/.test(partsText(v, est)), "Parts does not say Finished and rounds left for one piece");
  assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND NOT is_done AND craft_row IS NOT NULL;`), "0", "no round left unticked on the Hand task");
});

await test("S1R1 F2 (A5) Fix count 15 → 20 → 15, then Mark reached: no ghost rounds (Pace: Top 6 + 27 + 26)", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const r = await fixTo(m.projectId, m.m1, (await getView(a, m.projectId)).place, 20); age(m.projectId);
  await fixTo(m.projectId, m.m1, r.body.view.place, 15); age(m.projectId);
  await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal((await estimateOf(m.projectId)).rows_left, 6 + 27 + 26);
});

await test("S1R1 F3 (A6) after Mark reached, Undo rounds… offers no round of the reached Hand and the route refuses one, changing nothing", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  const v = await getView(a, m.projectId);
  assert.equal(v.active_part.row_label, "Top decreases · Round 1 of 6");
  const sheet = text(renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }) })));
  const before = snapshot(m.projectId);
  const lastHand = Number(psql(`SELECT max(i.craft_row) FROM task_checklist_items i WHERE i.task_id='${m.tasks.hand}' AND i.is_done;`));
  const u = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "undo", expected_row: v.active_part.current_row, to_row: lastHand });
  assert.equal(doneIn(m.m1, m.segs.hand), 15, "the reached Hand keeps its 15 rounds");
  assert.ok(!/Go back to Hand/.test(sheet), "the sheet offers no round of the reached Hand");
  assert.match(sheet, /Hand was marked reached, so its rounds aren(?:'|&#x27;)t offered here\. To change them, use Undo Mark reached… in the ⋯ menu first\./);
  assert.equal(snapshot(m.projectId), before, "nothing changed");
  assert.equal(u.status, 409);
  assert.equal(u.body.reason, "reached");
  assert.match(u.body.error, /^Not changed: Hand was marked reached\. Use Undo Mark reached… in the ⋯ menu first to change its rounds\. Nothing was changed\.$/);
});

await test("S1R1 F4 (A6) after Mark reached, Ripped back from Top decreases into the Hand is refused; the Hand keeps 15", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  await tapsRouted(m.projectId, m.m1, 2);
  const v = await getView(a, m.projectId);
  const cur = v.active_part.current_row;
  const lastHand = Number(psql(`SELECT max(i.craft_row) FROM task_checklist_items i WHERE i.task_id='${m.tasks.hand}' AND i.is_done;`));
  const before = snapshot(m.projectId), sit = sittings(m.projectId);
  const frog = await post(frogRoute, a, m.projectId, "frog", { part_id: m.m1, expected_row: cur, from_row: lastHand - 1, to_row: cur - 1, idempotency_key: randomUUID() });
  assert.equal(doneIn(m.m1, m.segs.hand), 15, "the reached Hand keeps its 15 rounds");
  assert.equal(frog.status, 409);
  assert.match(frog.body.error, /^Not saved: Hand was marked reached\. Use Undo Mark reached… in the ⋯ menu first to rip back into it\. Nothing was changed\.$/);
  assert.equal(snapshot(m.projectId), before);
  assert.equal(sittings(m.projectId), sit);
  // Inside Top decreases alone it still rips.
  const ok = await post(frogRoute, a, m.projectId, "frog", { part_id: m.m1, expected_row: cur, from_row: cur - 2, to_row: cur - 1, idempotency_key: randomUUID() });
  assert.equal(ok.status, 201, JSON.stringify(ok.body).slice(0, 300));
  assert.equal(ok.body.result.status, "ok");
  assert.equal(doneIn(m.m1, m.segs.hand), 15);
});

await test("S1R1 F5 (A3) Pace is unchanged by Convert of Mitten 2's Hand with nothing knitted in it (rows, minutes, the forecast line)", async () => {
  const m = seedMittens(a.id);
  sitting(a.id, m.projectId, m.m1, Array.from({ length: 10 }, (_, i) => m.items[`m1:${i + 1}`]), { minutes: 100, fromRow: 0, toRow: 10 });
  sitting(a.id, m.projectId, m.m1, m.handRows.slice(0, 10), { minutes: 30, fromRow: 27, toRow: 37 });
  const before = { est: await estimateOf(m.projectId), fc: await getProjectForecast(a.client, a.id, m.projectId) };
  await convertRouted(a, m.projectId, [m.segs.hand2]);
  const after = { est: await estimateOf(m.projectId), fc: await getProjectForecast(a.client, a.id, m.projectId) };
  assert.equal(after.est.rows_left, before.est.rows_left);
  assert.equal(after.est.work_left_exact, before.est.work_left_exact, "minutes left unchanged");
  assert.equal(after.fc.line, before.fc.line, "the forecast line unchanged");
  // Convert reads the first stitch count and the stitch type before the rows go.
  assert.equal(psql(`SELECT start_stitches || '|' || (SELECT stitch_type FROM craft_repeat_lines WHERE segment_id='${m.segs.hand2}' AND line=1) FROM craft_segments WHERE id='${m.segs.hand2}';`), "36|stockinette");
});

await test("S1R1 F6 (A7) Next, Undo, Next inside 3 seconds counts the third tap (a listed section)", async () => {
  const m = seedMittens(a.id);
  const v = await getView(a, m.projectId);
  const t = await tap(a, m.projectId, m.m1, v.place);
  const u = await toastUndo(m.projectId, m.m1, t);
  const again = await tap(a, m.projectId, m.m1, u.body.view.place);
  assert.equal(again.body.ignored, undefined, "the third tap is a real round");
  assert.equal(again.body.view.active_part.row_label, t.body.view.active_part.row_label);
});

await test("S1R1 A7 guard: a real double tap (a second screen with the fresh place, a new key) inside 3 seconds is still counted once", async () => {
  const m = seedMittens(a.id);
  const t = await tap(a, m.projectId, m.m1, (await getView(a, m.projectId)).place);
  const twice = await tap(a, m.projectId, m.m1, t.body.view.place);
  assert.equal(twice.body.ignored, "too_soon");
  assert.equal(twice.body.view.active_part.row_label, t.body.view.active_part.row_label);
  // Converted (measured) too: Next saves a round, Undo takes it back, Next counts again; a double tap still once.
  const c = seedMittens(a.id);
  await convertRouted(a, c.projectId, [c.segs.hand]);
  const t1 = await tap(a, c.projectId, c.m1, (await getView(a, c.projectId)).place);
  const u1 = await toastUndo(c.projectId, c.m1, t1);
  const t2 = await tap(a, c.projectId, c.m1, u1.body.view.place);
  assert.equal(t2.body.ignored, undefined);
  assert.equal(t2.body.view.active_part.measure.repeats, 16);
  const t3 = await tap(a, c.projectId, c.m1, t2.body.view.place);
  assert.equal(t3.body.ignored, "too_soon");
  assert.equal(t3.body.view.active_part.measure.repeats, 16);
});

await test("S1R1 A1 Undo Switch back locks the listed rounds before checking: one ticked on another screen while it waits refuses the whole Undo", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const pv = await post(switchRoute, a, m.projectId, "switch-back", { action: "preview" });
  const c = await post(switchRoute, a, m.projectId, "switch-back", { action: "commit", fingerprint: pv.body.result.fingerprint });
  assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
  const changeId = c.body.view.counter_undo.switch_back.id;
  const first = psql(`SELECT details->'inserted'->>0 FROM craft_counter_changes WHERE id='${changeId}';`);
  const held = hold(`UPDATE task_checklist_items SET is_done = true WHERE id = '${first}';`, 1500);
  await sleep(400);
  const u = await post(switchRoute, a, m.projectId, "switch-back", { action: "undo", change_id: changeId });
  await held;
  assert.equal(psql(`SELECT count(*) || '|' || bool_and(is_done) FROM task_checklist_items WHERE id='${first}';`), "1|true", "the round ticked on the other screen is still there, ticked");
  assert.equal(u.status, 409, JSON.stringify(u.body).slice(0, 300));
  assert.equal(u.body.reason, "rows_touched");
  assert.equal(psql(`SELECT count(*) FROM jsonb_array_elements_text((SELECT details->'inserted' FROM craft_counter_changes WHERE id='${changeId}')) x JOIN task_checklist_items i ON i.id = x::uuid;`), "6", "no listed round went");
  assert.equal(psql(`SELECT undone_at IS NULL FROM craft_counter_changes WHERE id='${changeId}';`), "t");
});

await test("S1R1 A2 Switch back refuses an old preview after the section's count was fixed on another screen (ticks are in the fingerprint)", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const pv = await post(switchRoute, a, m.projectId, "switch-back", { action: "preview" });
  const r = await fixTo(m.projectId, m.m1, (await getView(a, m.projectId)).place, 13);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const before = snapshot(m.projectId);
  const c = await post(switchRoute, a, m.projectId, "switch-back", { action: "commit", fingerprint: pv.body.result.fingerprint });
  assert.equal(c.status, 409, JSON.stringify(c.body).slice(0, 300));
  assert.match(c.body.error, /^Not switched back: a section changed since the preview\. Nothing was changed; check the new preview\.$/);
  assert.equal(snapshot(m.projectId), before);
  // The new preview names the rounds really knitted.
  const again = await post(switchRoute, a, m.projectId, "switch-back", { action: "preview" });
  assert.match(again.body.result.sections[0].summary, /^Mitten 1 · Hand: 13 rounds knitted stay as they are\./);
});

await test("S1R1 A2 Switch back waits for a tick held on another screen, reads it, and refuses the old preview", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const pv = await post(switchRoute, a, m.projectId, "switch-back", { action: "preview" });
  const held = hold(`UPDATE task_checklist_items SET is_done = false WHERE id = '${m.items["m1:42"]}';`, 1500);
  await sleep(400);
  const c = await post(switchRoute, a, m.projectId, "switch-back", { action: "commit", fingerprint: pv.body.result.fingerprint });
  await held;
  assert.equal(c.status, 409, JSON.stringify(c.body).slice(0, 300));
  assert.equal(psql(`SELECT count(*) FROM craft_conversions WHERE project_id='${m.projectId}' AND switched_back_at IS NULL;`), "1", "still converted");
});

/** One piece whose only listed rounds are a Hand with nothing knitted, ending at its measuring step. */
function unstartedHand() {
  return seedPiece(a.id, { name: "Fake Hand", stitches: 36, sections: [
    { name: "Hand", word: "round", rows: Array.from({ length: 8 }, (_, i) => `Rnd ${i + 1} · knit`), ticked: 0, check: CHECK }] });
}
for (const withNote of [true, false]) {
  await test(`S1R1 A3 a converted Hand with nothing knitted keeps its piece, counter and Pace (${withNote ? "kept by a note" : "no note: 075's self-heal path"})`, async () => {
    const p = unstartedHand();
    if (withNote) psql(`INSERT INTO craft_notes (user_id, project_id, part_id, row, text) VALUES ('${a.id}','${p.projectId}','${p.part}',NULL,'Fake note');`);
    const before = await estimateOf(p.projectId);
    const fcBefore = await getProjectForecast(a.client, a.id, p.projectId);
    await convertRouted(a, p.projectId, [p.segs.Hand]);
    assert.equal(psql(`SELECT count(*) FROM craft_parts WHERE id='${p.part}';`), "1", "the piece stays");
    const v = await getView(a, p.projectId);
    assert.equal(v.active_part?.id, p.part, "the piece is on the screen");
    assert.equal(v.active_part.row_label, "Hand · Repeats completed 0");
    assert.equal(v.hidden_parts, 0);
    assert.match(text(screen(v)), /Repeats completed 0/);
    const after = await estimateOf(p.projectId);
    assert.equal(after.rows_left, before.rows_left, "rows left unchanged");
    assert.equal(after.work_left_exact, before.work_left_exact, "minutes left unchanged");
    assert.equal((await getProjectForecast(a.client, a.id, p.projectId)).line, fcBefore.line, "the forecast line unchanged");
    const t = await tap(a, p.projectId, p.part, v.place);
    assert.equal(t.status, 200, JSON.stringify(t.body).slice(0, 300));
    assert.equal(t.body.view.active_part.measure.repeats, 1, "Next counts the first round");
  });
}

await test("S1R1 A4 a sock in rounds with a heel flap in rows: the heel says Row (counter, Next row, Fix count, the list, the sections)", async () => {
  const p = seedPiece(a.id, { name: "Fake Sock", stitches: 64, sections: [
    { name: "Leg", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k2, p2`), ticked: 4 },
    { name: "Heel flap", word: "row", rows: Array.from({ length: 4 }, (_, i) => `Row ${i + 1} · sl1, knit to end`), ticked: 1 },
    { name: "Foot", word: "round", rows: Array.from({ length: 3 }, (_, i) => `Rnd ${i + 1} · knit`), ticked: 0 }] });
  psql(`UPDATE craft_segments SET row_word = 'row', flat = true WHERE id = '${p.segs["Heel flap"]}';`);
  const v = await getView(a, p.projectId);
  assert.equal(v.active_part.row_word, "row");
  assert.equal(v.active_part.part_row_word, "round");
  assert.equal(v.active_part.row_label, "Heel flap · Row 2 of 4");
  const html = screen(v);
  assert.deepEqual([counter(html).eyebrow.split(" · ")[0], counter(html).number, counter(html).of, counter(html).primary], ["Row", "2", "of 4 rows", "Next row"]);
  // Slice 2 Part C: Bands retired, so each section says its own word in the Pattern tab's sections.
  const secs = [...html.matchAll(/<details class="ck-sec"[^>]*>([\s\S]*?)<\/details>/g)].map((m) => text(m[1]).trim());
  assert.match(secs.find((s) => s.startsWith("Leg")) ?? "", /4 rounds worked/);
  assert.match(secs.find((s) => s.startsWith("Heel flap")) ?? "", /Row 2 of 4/);
  assert.equal(v.projects.find((x) => x.id === p.projectId)?.progress, "row 2 of 4");
  const fix = text(renderToStaticMarkup(createElement(Sheets.FixCountSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }) })));
  assert.match(fix, /rows/);
  assert.doesNotMatch(fix, /rounds/);
  const past = await fixTo(p.projectId, p.part, v.place, 9);
  assert.equal(past.status, 409);
  assert.equal(past.body.error, "Not saved: this section has 4 rows. Fix count stays inside the section.");
  // Back on the leg's last round, the heel's first row is "Row 1" in the upcoming list, under its section's name.
  await fixTo(p.projectId, p.part, v.place, 0);
  psql(`UPDATE task_checklist_items SET is_done = false WHERE id = '${p.items["Leg:4"]}';`);
  const leg = await getView(a, p.projectId);
  assert.equal(leg.active_part.row_word, "round");
  assert.match(screen(leg), /<b class="craft-then-sec">Heel flap<\/b><span>row 1<\/span>/);
});

await test("S1R1 A5 Undo Mark reached puts the taken rounds back exactly; one in a sitting refuses Mark reached, changing nothing", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const t = await tap(a, m.projectId, m.m1, (await getView(a, m.projectId)).place); age(m.projectId);
  await toastUndo(m.projectId, m.m1, t); age(m.projectId);
  const before = snapshot(m.projectId, "i.craft_row IS NOT NULL");
  const r = await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal(r.status, 200);
  assert.notEqual(snapshot(m.projectId, "i.craft_row IS NOT NULL"), before, "the unticked round went");
  const u = await post(reachedRoute, a, m.projectId, "reached", { action: "undo", change_id: r.body.view.counter_undo.mark_reached.id });
  assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
  assert.equal(snapshot(m.projectId, "i.craft_row IS NOT NULL"), before, "back exactly (ids, words, numbers, order)");
  assert.equal(u.body.view.active_part.measure.repeats, 15);
  // The same unticked round partway in a saved session: Mark reached is refused, nothing changes.
  const ghost = psql(`SELECT id FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND NOT is_done AND craft_row IS NOT NULL;`);
  psql(`INSERT INTO work_sessions (id, user_id, project_id, session_date, started_at, ended_at, minutes, source) VALUES ('${randomUUID()}','${a.id}','${m.projectId}','2026-12-10','2026-12-10T21:00:00Z','2026-12-10T22:00:00Z',20,'manual');`);
  psql(`INSERT INTO work_session_items (session_id, checklist_item_id, user_id, in_progress) SELECT id, '${ghost}', '${a.id}', true FROM work_sessions WHERE project_id='${m.projectId}' LIMIT 1;`);
  const all = snapshot(m.projectId), sit = sittings(m.projectId);
  const refused = await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal(refused.status, 409, JSON.stringify(refused.body).slice(0, 300));
  assert.equal(refused.body.error, "Not marked: round 16 isn't finished but is in a saved session. When you've knitted it, tap Next, then Mark reached. Nothing was changed.");
  assert.equal(snapshot(m.projectId), all);
  assert.equal(sittings(m.projectId), sit);
  assert.equal(psql(`SELECT reached_at IS NULL FROM craft_segments WHERE id='${m.segs.hand}';`), "t");
});

await test("S1R1 A6 the old part-wide Fix count (mode fix) back into a reached Hand is refused too", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  const v = await getView(a, m.projectId);
  const before = snapshot(m.projectId);
  const r = await post(rowRoute, a, m.projectId, "row", { part_id: m.m1, mode: "fix", expected_row: v.active_part.current_row, to_row: 30 });
  assert.equal(r.status, 409, JSON.stringify(r.body).slice(0, 300));
  assert.equal(snapshot(m.projectId), before);
  assert.equal(doneIn(m.m1, m.segs.hand), 15);
});

await test("S1R1 A8 a note Convert moved shows under its section, goes back to its round on Switch back, and off it again on Undo", async () => {
  const m = seedMittens(a.id);
  const note = randomUUID();
  psql(`INSERT INTO craft_notes (id, user_id, project_id, part_id, row, text) VALUES ('${note}','${a.id}','${m.projectId}','${m.m1}',45,'Fake: try the thumb on round 18');`);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  assert.equal(psql(`SELECT coalesce(row::text, 'null') FROM craft_notes WHERE id='${note}';`), "null");
  const v = await getView(a, m.projectId);
  assert.deepEqual(v.notes.filter((n) => n.id === note).map((n) => [n.section, n.section_n]), [["Hand", 18]]);
  assert.match(text(screen(v)), /Hand · Round 18 · \d{4}-\d{2}-\d{2} Fake: try the thumb on round 18/);
  const pv = await post(switchRoute, a, m.projectId, "switch-back", { action: "preview" });
  const c = await post(switchRoute, a, m.projectId, "switch-back", { action: "commit", fingerprint: pv.body.result.fingerprint });
  assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
  const back = psql(`SELECT n.row = i.craft_row FROM craft_notes n JOIN craft_counter_rows('${a.id}', '${m.m1}') i ON i.section_key = 's:${m.segs.hand}' AND i.n = 18 WHERE n.id = '${note}';`);
  assert.equal(back, "t", "the note is on the listed Round 18 again");
  assert.match(text(screen(c.body.view)), /Round \d+ · \d{4}-\d{2}-\d{2} Fake: try the thumb on round 18/);
  const u = await post(switchRoute, a, m.projectId, "switch-back", { action: "undo", change_id: c.body.view.counter_undo.switch_back.id });
  assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
  assert.equal(psql(`SELECT coalesce(row::text, 'null') FROM craft_notes WHERE id='${note}';`), "null");
  assert.match(text(screen(u.body.view)), /Hand · Round 18 · /);
});


// ── Polish round 2 (S1R2): items 1, 2, 3, 4, 5, 7, 8, 9 on the real database ───────────────────────────────────────────
const rowsOf = (label, n) => Array.from({ length: n }, (_, i) => `${label} ${i + 1} · knit`);

await test("S1R2 1 (Codex P3) a direct Undo / old Fix count to an earlier listed section is refused while a zero-count section above it is reached; rounds above it still undo", async () => {
  const p = seedPiece(a.id, { name: "Fake Three", stitches: 36, sections: [
    { name: "Cuff", word: "round", rows: rowsOf("Rnd", 4), ticked: 4 },
    { name: "Hand", word: "round", rows: rowsOf("Rnd", 8), ticked: 0, check: CHECK },
    { name: "Top", word: "round", rows: rowsOf("Rnd", 3), ticked: 1 }] });
  await convertRouted(a, p.projectId, [p.segs.Hand]);
  const r = await post(reachedRoute, a, p.projectId, "reached", { action: "mark", part_id: p.part, segment_id: p.segs.Hand });
  assert.deepEqual([r.status, r.body.result.reached_count], [200, 0], JSON.stringify(r.body).slice(0, 300));
  const v = await getView(a, p.projectId);
  assert.equal(v.active_part.row_label, "Top · Round 2 of 3");
  const cuff2 = Number(psql(`SELECT craft_row FROM task_checklist_items WHERE id='${p.items["Cuff:2"]}';`));
  const before = snapshot(p.projectId);
  const undo = await post(rowRoute, a, p.projectId, "row", { part_id: p.part, mode: "undo", expected_row: v.active_part.current_row, to_row: cuff2 });
  assert.equal(undo.status, 409, JSON.stringify(undo.body).slice(0, 300));
  assert.match(undo.body.error, /Hand was marked reached.*Undo Mark reached/);
  const fix = await post(rowRoute, a, p.projectId, "row", { part_id: p.part, mode: "fix", expected_row: v.active_part.current_row, to_row: cuff2 });
  assert.equal(fix.status, 409, JSON.stringify(fix.body).slice(0, 300));
  const one = await post(rowRoute, a, p.projectId, "row", { part_id: p.part, mode: "undo_one", expected_row: v.active_part.current_row, to_row: cuff2 });
  assert.equal(one.status, 409, JSON.stringify(one.body).slice(0, 300));
  assert.equal(snapshot(p.projectId), before, "nothing was unticked");
  // The listed rounds above the reached section still undo.
  const top1 = Number(psql(`SELECT craft_row FROM task_checklist_items WHERE id='${p.items["Top:1"]}';`));
  const ok = await post(rowRoute, a, p.projectId, "row", { part_id: p.part, mode: "undo", expected_row: v.active_part.current_row, to_row: top1 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 300));
  assert.equal(psql(`SELECT is_done FROM task_checklist_items WHERE id='${p.items["Top:1"]}';`), "f");
  assert.equal(psql(`SELECT count(*) FROM task_checklist_items WHERE id IN ('${p.items["Cuff:1"]}','${p.items["Cuff:2"]}','${p.items["Cuff:3"]}','${p.items["Cuff:4"]}') AND is_done;`), "4");
});

await test("S1R2 2 (Fable P3-B, Astra must-fix) a one-section piece marked reached at 0 stays on screen as Finished with ⋯ Undo Mark reached…, on the next load too", async () => {
  const p = seedPiece(a.id, { name: "Fake Cowl", stitches: 64, sections: [{ name: "Body", word: "round", rows: rowsOf("Rnd", 8), ticked: 0, check: CHECK }] });
  await convertRouted(a, p.projectId, [p.segs.Body]);
  const r = await post(reachedRoute, a, p.projectId, "reached", { action: "mark", part_id: p.part, segment_id: p.segs.Body });
  assert.deepEqual([r.status, r.body.result.reached_count], [200, 0], JSON.stringify(r.body).slice(0, 300));
  for (const [label, v] of [["the reply", r.body.view], ["a fresh load (reload)", await getView(a, p.projectId)]]) {
    const html = screen(v), words = text(html);
    assert.equal(v.parts.length, 1, `${label}: the sole piece stays`);
    assert.equal(v.hidden_parts, 0, `${label}: not hidden`);
    assert.equal(v.active_part?.finished, true, `${label}: finished`);
    assert.doesNotMatch(words, /No parts yet|so it is hidden/, label);
    assert.match(words, /Finished/, label);
    assert.ok(menuLines(html).includes("Undo Mark reached…"), `${label}: ⋯ has Undo Mark reached…`);
  }
  const u = await post(reachedRoute, a, p.projectId, "reached", { action: "undo", change_id: (await getView(a, p.projectId)).counter_undo.mark_reached.id });
  assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
  assert.equal(u.body.view.active_part.measure.repeats, 0, "the section is open again at 0");
  assert.match(text(screen(u.body.view)), /Repeats completed 0/);
});

const sockPiece = () => {
  const p = seedPiece(a.id, { name: "Fake Sock", stitches: 64, sections: [
    { name: "Leg", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k2, p2`), ticked: 4 },
    { name: "Heel flap", word: "row", rows: Array.from({ length: 4 }, (_, i) => `Row ${i + 1} · sl1, knit to end`), ticked: 1 },
    { name: "Foot", word: "round", rows: Array.from({ length: 3 }, (_, i) => `Rnd ${i + 1} · knit`), ticked: 0 }] });
  psql(`UPDATE craft_segments SET row_word = 'row', flat = true WHERE id = '${p.segs["Heel flap"]}';`);
  return p;
};
await test("S1R2 3 (Fable P3-C) on the sock's heel, Undo rows… and Ripped back name each row with its own section's word (Leg · Round 4, Heel flap · Row 1)", async () => {
  const p = sockPiece();
  const v = await getView(a, p.projectId);
  assert.equal(v.active_part.row_word, "row");
  const undo = text(renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }) })));
  assert.match(undo, /Leg · Round 4/);
  assert.match(undo, /Heel flap · Row 1/);
  assert.doesNotMatch(undo, /Leg · Row \d/, "no leg round is called a row");
  assert.match(undo, /takes off Leg rounds 3–4 and Heel flap row 1/);
  const rip = text(renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }), initialMode: "rip", initialTo: 4 })));
  assert.match(rip, /Leg · Round 4/, "Ripped back's selector");
  assert.doesNotMatch(rip, /Leg · Row \d/);
  assert.match(rip, /Takes off Leg round 4 and Heel flap row 1\b/, "the summary names each row by its own word");
  assert.match(rip, /Leg · Round 4 next\./);
});

await test("S1R2 4 (Fable P3-A) Mark reached refused for a round in a saved session says the way out (Next, for one left partway), and changes nothing", async () => {
  const m = seedMittens(a.id);
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const t = await tap(a, m.projectId, m.m1, (await getView(a, m.projectId)).place); age(m.projectId);
  await toastUndo(m.projectId, m.m1, t); age(m.projectId);
  const ghost = psql(`SELECT id FROM task_checklist_items WHERE task_id='${m.tasks.hand}' AND NOT is_done AND craft_row IS NOT NULL;`);
  psql(`INSERT INTO work_sessions (id, user_id, project_id, session_date, started_at, ended_at, minutes, source) VALUES ('${randomUUID()}','${a.id}','${m.projectId}','2026-12-10','2026-12-10T21:00:00Z','2026-12-10T22:00:00Z',20,'manual');`);
  psql(`INSERT INTO work_session_items (session_id, checklist_item_id, user_id, in_progress) SELECT id, '${ghost}', '${a.id}', true FROM work_sessions WHERE project_id='${m.projectId}' LIMIT 1;`);
  const all = snapshot(m.projectId);
  const refused = await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "Not marked: round 16 isn't finished but is in a saved session. When you've knitted it, tap Next, then Mark reached. Nothing was changed.");
  assert.equal(snapshot(m.projectId), all);
});

await test("S1R2 5 (Fable P3-D) while Mark reached has taken a round out, a note on it shows under its section (Hand · Round 16), and Undo Mark reached puts it back on its round", async () => {
  const m = seedMittens(a.id);
  const note = randomUUID();
  await convertRouted(a, m.projectId, [m.segs.hand]);
  const t = await tap(a, m.projectId, m.m1, (await getView(a, m.projectId)).place); age(m.projectId);
  await toastUndo(m.projectId, m.m1, t); age(m.projectId);
  // The Next made a real round 43 (Hand round 16); a note on it, then the toast's Undo took the tick back and Mark reached takes the round out.
  psql(`INSERT INTO craft_notes (id, user_id, project_id, part_id, row, text) VALUES ('${note}','${a.id}','${m.projectId}','${m.m1}',43,'Fake: ghost round note');`);
  const plain = text(screen(await getView(a, m.projectId)));
  assert.match(plain, /Round 43 · \d{4}-\d{2}-\d{2} Fake: ghost round note/, "before: the whole-piece number");
  const r = await post(reachedRoute, a, m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const note1 = r.body.view.notes.find((n) => n.id === note);
  assert.deepEqual([note1.section, note1.section_n], ["Hand", 16]);
  assert.match(text(screen(r.body.view)), /Hand · Round 16 · \d{4}-\d{2}-\d{2} Fake: ghost round note/);
  assert.doesNotMatch(text(screen(r.body.view)), /Round 43 ·/);
  const reload = await getView(a, m.projectId);
  assert.match(text(screen(reload)), /Hand · Round 16 · \d{4}-\d{2}-\d{2} Fake: ghost round note/, "after a reload too");
  const u = await post(reachedRoute, a, m.projectId, "reached", { action: "undo", change_id: r.body.view.counter_undo.mark_reached.id });
  assert.equal(u.status, 200, JSON.stringify(u.body).slice(0, 300));
  assert.equal(psql(`SELECT row FROM craft_notes WHERE id='${note}';`), "43", "the note is still on its round");
  assert.match(text(screen(u.body.view)), /Round 43 · \d{4}-\d{2}-\d{2} Fake: ghost round note/, "back on its round");
  assert.equal(u.body.view.notes.find((n) => n.id === note).section, undefined);
});

/** Astra's sleeve with the draft's own words (rule 1b's table): knit around; decrease rounds k1, k2tog, knit to last 3, ssk, k1. */
async function seedDraftSleeve(who) {
  const p = seedPiece(who.id, { name: "Fake Sleeve", stitches: 60, sections: [
    { name: "Cuff", word: "round", rows: Array.from({ length: 4 }, (_, i) => `Rnd ${i + 1} · k2, p2`), ticked: 4 },
    { name: "Sleeve", word: "round", rows: [], room: 120, check: "Check: sleeve 18 in from the cuff?" }] });
  const changes = { kind: "measured", measure_text: "sleeve 18 in from the cuff", measure_amount: 18, measure_unit: "in", estimate_repeats: 72, start_stitches: 60,
    lines: [{ words: "Knit around" }], steps: [{ every_rows: 8, times: 6, words: "k1, k2tog, knit to last 3, ssk, k1", stitch_change: -2 }, { every_rows: 6, times: 4, words: "k1, k2tog, knit to last 3, ssk, k1", stitch_change: -2 }] };
  const pv = await rpc(who, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "preview", p_changes: changes });
  const c = await rpc(who, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
  assert.equal(c.status, "ok", JSON.stringify(c));
  return p;
}
await test("S1R2 8 (Astra must-fix) the sleeve's table on the screen: 0, 27, 31 (decrease due: the instruction and 54 → 52), 32, 72 and 75; the stitch count shows once", async () => {
  const p = await seedDraftSleeve(a);
  const at = async (done) => {
    const view = (await getView(a, p.projectId));
    const r = await fixTo(p.projectId, p.part, view.place, done);
    assert.equal(r.status, 200, `${done}: ${JSON.stringify(r.body).slice(0, 200)}`);
    age(p.projectId);
    return counter(screen(r.body.view));
  };
  const row = async (done) => { const c = await at(done); assert.equal((JSON.stringify(c).match(/\bstitches\b/g) ?? []).length, 1, `${done} done: the count shows once`); return [c.number, c.instruction, c.of, c.meta[0]]; };
  assert.deepEqual(await row(0), ["0", "Knit around", "Next decrease on round 8 (in 8) · Decrease 1 of 10", "60 stitches"]);
  assert.deepEqual(await row(27), ["27", "Knit around", "Next decrease on round 32 (in 5) · Decrease 4 of 10", "54 stitches"]);
  assert.deepEqual(await row(31), ["31", "K1, k2tog, knit to last 3, ssk, k1", "Decrease round · Decrease 4 of 10", "54 → 52 stitches"], "the scheduled instruction is the round's");
  assert.deepEqual(await row(32), ["32", "Knit around", "Next decrease on round 40 (in 8) · Decrease 5 of 10", "52 stitches"], "ordinary knitting again");
  const c72 = await at(72), c75 = await at(75);
  assert.match(c72.of, /Shaping done · 10 of 10/);
  assert.deepEqual([c72.meta[0], c72.instruction, c72.cue.title], ["40 stitches", "Knit around", "Measure 18 in"]);
  assert.deepEqual([c75.eyebrow, c75.number, c75.cue.title, c75.cue.button], ["Repeats completed", "75", "Measure 18 in", "Mark reached"]);
});

await test("S1R2 7 (Astra) Ripped back with a long section name and a partly ripped sitting says the name once (summary), not again in 'keeps …'", async () => {
  const LONGNAME = "Decreases, repeats 28 to 37, worked over the next forty rows, border kept";
  const p = seedPiece(a.id, { name: "Fake Square", sections: [
    { name: "Border", word: "row", rows: rowsOf("Row", 2), ticked: 2 },
    { name: LONGNAME, word: "row", rows: rowsOf("Row", 10), ticked: 7 }] });
  const rowOf = (key) => Number(psql(`SELECT craft_row FROM task_checklist_items WHERE id='${p.items[key]}';`));
  sitting(a.id, p.projectId, p.part, [p.items[`${LONGNAME}:5`], p.items[`${LONGNAME}:6`], p.items[`${LONGNAME}:7`]], { minutes: 25, fromRow: rowOf(`${LONGNAME}:5`) - 1, toRow: rowOf(`${LONGNAME}:7`) });
  const v = await getView(a, p.projectId);
  const html = renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }), initialMode: "rip", initialTo: rowOf(`${LONGNAME}:7`) }));
  const words = text(html);
  assert.match(words, /keeps rows? 5–6/, `the partly ripped sitting is listed: ${words.slice(0, 900)}`);
  assert.equal(words.split(LONGNAME).length - 1, 1, "the long name appears once in the text (the summary)");
  assert.doesNotMatch(words, new RegExp(`keeps ${LONGNAME}`));
  assert.equal(html.split(`<optgroup label="${LONGNAME}">`).length - 1, 1, "and as the selector's group label");
});

await test("S1R2 9 (Astra, rule 8b) an open measured section's remaining count reads 'at least' in Parts and Pace (Left), and the finish reads 'At least'", async () => {
  const h = seedHat(a);
  await convertRouted(a, h.projectId, [h.segs.Body]);
  const v = await getView(a, h.projectId);
  const est = (await getCraftPace(a.client, a.id, h.projectId)).projects[0].estimate;
  assert.match(partsText(v, est), /At least 1 round left/);
  assert.doesNotMatch(partsText(v, est), /(^|[^t] )1 round left/);
  const left = est.sheet.facts.find((f) => f.key === "left");
  assert.equal(left.strong, "At least 1 round");
  // A project with nothing open reads as before.
  const m = seedMittens(a.id);
  const est2 = (await getCraftPace(a.client, a.id, m.projectId)).projects[0].estimate;
  assert.doesNotMatch(est2.sheet.facts.find((f) => f.key === "left").strong, /At least/i);
});

// ── Slice 4 fix round 2 ──────────────────────────────────────────────────────
const section = (projectId, body) => post(sectionRoute, a, projectId, "section", body);
await test("S4R2 2 ordinary saves: what the commit says it wrote is what the next read finds, so Undo is offered", async () => {
  const p = await seedSleeve(a);
  const seg = p.segs.Sleeve;
  for (const changes of [{ measure_amount: 18 }, { measure_unit: "cm", measure_amount: 45 }, { lines: [{ words: " k2 " }, { words: "purl" }] }, { measure_text: "from the cuff edge " }, { estimate_repeats: null },
    { start_stitches: 58 }, { steps: [{ every_rows: 8, times: 5, words: "dec", stitch_change: -2 }] }, { flat: true, start_side: "rs" }, { steps: [] }]) {
    const read = (await section(p.projectId, { action: "read", segment_id: seg })).body.result;
    const preview = (await section(p.projectId, { action: "preview", segment_id: seg, changes })).body.result;
    const commit = await section(p.projectId, { action: "commit", segment_id: seg, changes, fingerprint: preview.fingerprint ?? read.fingerprint, done: read.facts.done });
    assert.equal(commit.status, 200, `${JSON.stringify(changes)} ${JSON.stringify(commit.body).slice(0, 300)}`);
    const after = (await section(p.projectId, { action: "read", segment_id: seg })).body.result;
    assert.deepEqual(changesBetween(commit.body.result.after, after.structure), {}, JSON.stringify(changes));
    assert.equal(commit.body.result.facts.done, after.facts.done);
  }
});
await test("S4R2 4 a round counted after the preview refuses Save, and nothing is changed", async () => {
  const p = await seedSleeve(a);
  const seg = p.segs.Sleeve;
  const read = (await section(p.projectId, { action: "read", segment_id: seg })).body.result;
  const preview = (await section(p.projectId, { action: "preview", segment_id: seg, changes: { measure_amount: 19 } })).body.result;
  const v = await getView(a, p.projectId);
  assert.equal((await tap(a, p.projectId, p.part, v.place)).status, 200);
  const stale = await section(p.projectId, { action: "commit", segment_id: seg, changes: { measure_amount: 19 }, fingerprint: preview.fingerprint, done: read.facts.done });
  assert.deepEqual([stale.status, stale.body.reason], [409, "stale"], JSON.stringify(stale.body).slice(0, 300));
  const now = (await section(p.projectId, { action: "read", segment_id: seg })).body.result;
  assert.deepEqual([now.structure.measure_amount, now.facts.done], [17, read.facts.done + 1]);
  const again = await section(p.projectId, { action: "commit", segment_id: seg, changes: { measure_amount: 19 }, fingerprint: now.fingerprint, done: now.facts.done });
  assert.equal(again.status, 200, JSON.stringify(again.body).slice(0, 300));
});
/** A plain step on a section's task, at a place in the checklist. */
function addStep(owner, taskId, text, sortOrder, done = false) {
  const id = randomUUID();
  psql(`INSERT INTO task_checklist_items (id, user_id, task_id, text, is_done, sort_order) VALUES ('${id}','${owner}','${taskId}','${text.replaceAll("'", "''")}',${done},${sortOrder});`);
  return id;
}
const ticked = (id) => psql(`SELECT is_done FROM task_checklist_items WHERE id='${id}';`) === "t";
await test("S4R2 5 the step before a measured section with no round saved is ticked; a count check's “Count …” is refused and nothing else is saved", async () => {
  const p = seedPiece(a.id, { name: "Fake Band", stitches: 40, sections: [{ name: "Band", word: "round", rows: [], room: 10, check: "Check: band 2 in long?" }] });
  const changes = { kind: "measured", measure_text: "band 2 in long", measure_amount: 2, measure_unit: "in" };
  const pv = await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Band, p_action: "preview", p_changes: changes });
  await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Band, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
  psql(`UPDATE craft_segments SET close_check = true WHERE id='${p.segs.Band}';`);
  const count = addStep(a.id, p.tasks.Band, "Count the stitches", 1), cast = addStep(a.id, p.tasks.Band, "Cast on 40", 2);
  const refused = await post(checkRoute, a, p.projectId, "check", { item_ids: [count, cast] });
  assert.equal(refused.status, 409, JSON.stringify(refused.body).slice(0, 300));
  assert.deepEqual([ticked(count), ticked(cast)], [false, false]);
  const ok = await post(checkRoute, a, p.projectId, "check", { item_ids: [cast] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 300));
  assert.deepEqual([ticked(count), ticked(cast)], [false, true]);
});
/** Cuff (listed, its own check), then Sleeve, then Finish, all on ONE task: Codex's P2-5 layout. */
function seedOneTask(owner, { sleeveRows }) {
  const p = seedPiece(owner, { name: "Fake Sleeve", stitches: 40, sections: [
    { name: "Cuff", word: "round", rows: ["Rnd 1 · k2, p2", "Rnd 2 · k2, p2"], ticked: 2 },
    { name: "Sleeve", word: "round", rows: Array.from({ length: sleeveRows }, (_, i) => `Rnd ${i + 1} · knit`), room: 4 },
    { name: "Finish", word: "round", rows: ["Rnd 1 · bind off"] }] });
  const task = p.tasks.Cuff;
  // The checklist in order: cuff's rounds, its check, "Switch", the sleeve's rounds, its check, the finish.
  psql(`UPDATE task_checklist_items SET task_id='${task}', sort_order = sort_order + 10 WHERE task_id='${p.tasks.Sleeve}';
UPDATE task_checklist_items SET task_id='${task}', sort_order = 30 WHERE task_id='${p.tasks.Finish}';
UPDATE craft_segments SET task_id='${task}' WHERE part_id='${p.part}';`);
  const cuffCheck = addStep(owner, task, "Check: cuff 2 in long?", 3, true), sw = addStep(owner, task, "Switch to US 7", 4), sleeveCheck = addStep(owner, task, "Check: sleeve 18 in long?", 20);
  return { ...p, task, cuffCheck, sw, sleeveCheck };
}
/** Mark reached on the sleeve, with the cuff's check left unticked so either one could be taken: which got ticked. */
async function reachSleeve(p) {
  psql(`UPDATE task_checklist_items SET is_done = false WHERE id='${p.cuffCheck}';`);
  const reply = await post(reachedRoute, a, p.projectId, "reached", { action: "mark", part_id: p.part, segment_id: p.segs.Sleeve });
  assert.equal(reply.status, 200, JSON.stringify(reply.body).slice(0, 300));
  return { cuff: ticked(p.cuffCheck), sleeve: ticked(p.sleeveCheck) };
}
await test("S4R2 1 a real Convert on one task: “Switch to US 7” comes before the sleeve, and Mark reached ticks the sleeve's check", async () => {
  const p = seedOneTask(a.id, { sleeveRows: 3 });
  await convertRouted(a, p.projectId, [p.segs.Sleeve]);
  const v = await getView(a, p.projectId);
  assert.deepEqual(v.checks.filter((check) => check.id === p.sw).map((check) => check.n), [1]);
  assert.deepEqual(v.due_checks.map((check) => check.id), [p.sw]);
  assert.deepEqual(await reachSleeve(p), { cuff: false, sleeve: true });
});
await test("S4R2 1 (report) the same layout measured by the editor, with no Convert record: what the database's rule ticks", async () => {
  const p = seedOneTask(a.id, { sleeveRows: 0 });
  const changes = { kind: "measured", measure_text: "sleeve 18 in long", measure_amount: 18, measure_unit: "in" };
  const pv = await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "preview", p_changes: changes });
  await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
  const v = await getView(a, p.projectId);
  assert.deepEqual(v.due_checks.map((check) => check.id), [p.sw]);
  assert.equal(v.checks.some((check) => check.id === p.sleeveCheck), false, "the app treats the sleeve's own check as its cue");
  console.log(`     report: Mark reached with nothing counted ticked ${JSON.stringify(await reachSleeve(p))}`);
  const q = seedOneTask(a.id, { sleeveRows: 0 });
  const again = await rpc(a, "craft_section_structure", { p_segment_id: q.segs.Sleeve, p_action: "preview", p_changes: changes });
  await rpc(a, "craft_section_structure", { p_segment_id: q.segs.Sleeve, p_action: "commit", p_changes: changes, p_fingerprint: again.fingerprint });
  assert.equal((await tap(a, q.projectId, q.part, (await getView(a, q.projectId)).place)).status, 200);
  console.log(`     report: Mark reached after one counted round ticked ${JSON.stringify(await reachSleeve(q))}`);
});

await dropUsers();
finish("Craft slice 1 app (DB)");
