#!/usr/bin/env node
// Craft slice 1 Part B (084) on a disposable LOCAL stack (CRAFT_TEST_*): the routes, write service, loader and today's
// screen over the real 084 functions. Every write goes through the app's own route modules (auth as a signed-in user,
// RLS on), and the screen is rendered from the view the route returns. Fake data shaped like the 12/18 mittens, Astra's
// sleeve and a hat (no live ids, no real text). 084's new modules load softly, so on b07837d (Part A only) each test
// fails on its own instead of the file crashing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  url, anon, key, psql, sleep, test, finish, user, dropUsers, rpc, age, tapKey, pos, nexts, seedMittens, seedPiece, shown, sittings, numbersOf, doneIn, sitting,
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
  const html = screen(v), words = text(html);
  assert.match(words, /Repeats completed 15/);
  assert.match(words, /Measure 3 in Above the thumb gap/);
  assert.match(html, />Mark reached<\/button>/);
  const card = text(html.match(/<section class="craft-pf"[\s\S]*?<\/section>/)?.[0] ?? "");
  assert.match(card, /Repeats completed 15/);
  for (const bad of [/of 21/, /Check:/, /\(est\.\)/]) assert.doesNotMatch(card, bad, `no 'of', Check: or (est.) on the counter: ${card}`);
  // Only the shown words go to the screen: line in the repeat and shaping only when the section has them.
  assert.doesNotMatch(html, /craft-pf-line|craft-pf-shaping/);
  // The sheet renders the server's preview as it is.
  const sheet = renderToStaticMarkup(createElement(Sheets.ConvertSheet, { send: async () => ({ ok: true }), onClose: () => {}, onConverted: () => {}, initialPlan: plan }));
  assert.match(sheet, /Convert Hand/);
  assert.match(text(sheet), /15 rounds knitted become 15 repeats completed/);
  assert.match(text(sheet), /No longer listed: Rnd 16, Rnd 17 \(est\.\)/);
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
  const words = text(screen(c.body.view));
  assert.match(words, /Next decrease on round 32 \(in 5\) · Decrease 4 of 10 · 54 stitches/);
  assert.match(words, /Repeats completed 27/);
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
  assert.match(sheet, /Every round you knitted stays, with its ticks and sittings\./);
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

await dropUsers();
finish("Craft slice 1 app (DB)");
