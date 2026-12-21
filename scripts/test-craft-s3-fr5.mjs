#!/usr/bin/env node
// Craft S3 FR5, offline (the FR4 re-check findings): take-back only for rows a raise added (never Mitten 2's set-up
// rounds 29–31, at totals 27 and 24), a refused lowering names the real blocker and offers the total it can reach, a
// raise with no `how` before a step is refused in plain words, "Mark all done" past 50 steps, the before/after choice
// and the earlier-steps list placed so nothing sits under the sticky bars at 360 px, and the work type in the raise
// line. Fake data only (the FR4 mitten and scarf shapes). No network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as C from "../src/lib/craft.ts";
import * as A from "../src/lib/craft/actions.ts";

let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e); } }

const CHECK_TEXT = "Check: cuff 4 in from cast-on? Then switch to US 7";
const GUSSET_CHECK = "Check: 48 sts, 13 between BOR and marker";
/** The FR3 mitten (Cuff: cast on, Rnd 1–21 rib, 22–28 (est.) rib, the US 7 check, 29–31 knit; Thumb gusset 1–16, a check, 17–20). */
function mitten({ cuffDone = 0, gussetDone = 0, cuff = null, castOnDone = false, active = null, checkDone = false } = {}) {
  const cuffRows = cuff ?? [
    ...Array.from({ length: 21 }, (_, i) => [i + 1, `Rnd ${i + 1} · k1, p1 rib`, "rib"]),
    ...Array.from({ length: 7 }, (_, i) => [i + 22, `Rnd ${i + 22} (est.) · k1, p1 rib`, "rib"]),
    ...Array.from({ length: 3 }, (_, i) => [i + 29, `Rnd ${i + 29} · knit (US 7)`, "stockinette"]),
  ];
  const sortOf = (row) => (row <= 28 ? row : row + 1);
  // FR5: the rows' items were made before the set-up made the parts (set-up links items that already exist).
  const items = cuffRows.map(([row, text, type, done]) => ({ id: `cuff-${row}`, task_id: "cuff-task", sort_order: sortOf(row), craft_part_id: "cuff", craft_row: row, text,
    is_done: done ?? row <= cuffDone, completed_at: (done ?? row <= cuffDone) ? "2026-11-10T22:00:00Z" : null, unit_count: 36, work_type: type, created_at: "2026-11-01T12:00:00.123456+00:00" }));
  for (let row = 1; row <= 20; row++) items.push({ id: `gus-${row}`, task_id: "gusset-task", sort_order: row <= 16 ? row - 1 : row, craft_part_id: "gusset", craft_row: row,
    text: row === 1 ? "Rnd 1 (set-up) · k1, M1R, k1, pm" : `Rnd ${row} · gusset`, is_done: row <= gussetDone, completed_at: row <= gussetDone ? "2026-11-12T22:00:00Z" : null, unit_count: 36, work_type: "stockinette" });
  const total = Math.max(...cuffRows.map(([row]) => row));
  return {
    project: { id: "project", name: "Fake Mittens" }, craft_project: { craft: "knit", gear: null, active_part_id: active },
    parts: [
      { id: "cuff", name: "Cuff", total_rows: total, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 36, created_at: "2026-11-11T20:00:00.5+00:00" },
      { id: "gusset", name: "Thumb gusset", total_rows: 20, row_word: "round", sort_order: 1, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: null, created_at: "2026-11-11T20:00:00.5+00:00" },
    ],
    items, segments: [{ id: "seg-cuff", part_id: "cuff", task_id: "cuff-task", name: "Mitten 1 · Cuff", from_row: 1, to_row: total, sort_order: 0, close_check: false },
      { id: "seg-gus", part_id: "gusset", task_id: "gusset-task", name: "Mitten 1 · Thumb gusset", from_row: 1, to_row: 20, sort_order: 0, close_check: false }],
    plain_items: [
      { id: "cast-on", task_id: "cuff-task", text: "Cast on 36 (long-tail, US 5), place BOR, join", is_done: castOnDone, sort_order: 0 },
      { id: "check-cuff", task_id: "cuff-task", text: CHECK_TEXT, is_done: checkDone, sort_order: 29 },
      { id: "check-gus", task_id: "gusset-task", text: GUSSET_CHECK, is_done: false, sort_order: 16 },
    ],
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-11-12T23:00:00Z",
  };
}
/** Mitten 1 as Brent left it: the Cuff cut to 24 by S2 (25–31 gone), all ticked; the screen on the Gusset. */
const mittenOneNow = (opts = {}) => mitten({ castOnDone: true, active: "gusset", ...opts, cuff: Array.from({ length: 24 }, (_, i) => [i + 1, i < 21 ? `Rnd ${i + 1} · k1, p1 rib` : `Rnd ${i + 1} (est.) · k1, p1 rib`, "rib", true]) });
/** Mitten 1 after the WRONG raise (Fable R13): Rnd 25–27 "k1, p1 rib" / rib, unticked, after the US 7 check. */
const mittenOneWrongRaise = () => {
  const v = mitten({ castOnDone: true, active: "cuff", cuff: [
    ...Array.from({ length: 24 }, (_, i) => [i + 1, i < 21 ? `Rnd ${i + 1} · k1, p1 rib` : `Rnd ${i + 1} (est.) · k1, p1 rib`, "rib", true]),
    ...Array.from({ length: 3 }, (_, i) => [i + 25, `Rnd ${i + 25} · k1, p1 rib`, "rib", false]),
  ] });
  for (const item of v.items) if (item.craft_part_id === "cuff" && item.craft_row >= 25) { item.sort_order = item.craft_row + 5; item.created_at = "2026-11-12T23:30:00.000001+00:00"; } // after the check (29), made by the raise
  return v;
};
/** A scarf: rows 1..n bare "Row N" (sort 2r) on one task, steps after given rows (sort 2r+1). */
function scarf({ n = 455, done = 0, steps = [], textRows = {} } = {}) {
  const items = [];
  for (let r = 1; r <= n; r++) items.push({ id: `row-${String(r).padStart(4, "0")}`, task_id: "scarf-task", sort_order: 2 * r, craft_part_id: "scarf", craft_row: r, text: textRows[r] ?? `Row ${r}`,
    is_done: r <= done, completed_at: r <= done ? "2026-11-05T23:00:00Z" : null, unit_count: 40, work_type: "garter" });
  return {
    project: { id: "scarf-project", name: "Fake Scarf" }, craft_project: { craft: "knit", gear: null, active_part_id: "scarf" },
    parts: [{ id: "scarf", name: "Scarf", total_rows: n, row_word: "row", sort_order: 0, quarters: true, quarter: 0, quarter_row: null, ridges: true, stitch_count: 40 }],
    items, segments: [{ id: "seg-scarf", part_id: "scarf", task_id: "scarf-task", name: "Scarf rows", from_row: 1, to_row: n, sort_order: 0, close_check: false }],
    plain_items: steps.map(([after, text, id], i) => ({ id: id ?? `step-${i}`, task_id: "scarf-task", text, is_done: false, sort_order: 2 * after + 1 })),
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-11-12T23:00:00Z",
  };
}

// ── Rendering: TSX through TypeScript, CSS and the Modal stubbed (as test-craft-s3-fr3.mjs) ──
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (url.startsWith("file:") && url.endsWith("/components/ui/Modal.tsx")) {
    return { format: "module", shortCircuit: true, source: `import { jsx, jsxs } from "react/jsx-runtime";
export function Modal({ open, title, children }) { return open ? jsxs("div", { role: "dialog", "aria-modal": "true", "aria-label": title, children: [jsx("h2", { children: title }), children] }) : null; }` };
  }
  if (url.startsWith("file:") && url.endsWith(".tsx")) {
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
} });
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const { ChangeTotalSheet, EarlierSteps } = await import("../src/components/craft/CraftSheets.tsx");
const send = async () => ({ ok: true, status: 200, body: null, error: null });


const sheet = (view, part, initial) => renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose: () => {}, view, part, send, initial }));
/** Mitten 2 as on 11/12: the rib ticked to 24, Rnd 25–28 (est.) and the set-up Rnd 29–31 · knit (US 7) unticked; the screen on the Cuff. */
const mittenTwo = () => C.buildCraftView(mitten({ castOnDone: true, cuffDone: 24, active: "cuff" }));
/** Mitten 1 after the wrong raise, with Rnd 25 ticked (knitted before the mistake was seen). */
const wrongRaiseTicked25 = () => { const v = mittenOneWrongRaise(); for (const item of v.items) if (item.id === "cuff-25") { item.is_done = true; item.completed_at = "2026-11-13T00:10:00Z"; } return v; };

// ── 1. P1: take back only rows a raise added (Mitten 2) ──────────────────────────
await test("FR5 1 rows a raise added are marked `raised` (item made after the part, to the microsecond); set-up rows and a part with no created_at never are", () => {
  const rows = C.partRowsOf(C.buildCraftView(mittenOneWrongRaise()), "cuff");
  assert.deepEqual(rows.filter((s) => s.raised).map((s) => s.row), [25, 26, 27]);
  assert.deepEqual(C.partRowsOf(mittenTwo(), "cuff").filter((s) => s.raised), [], "Mitten 2: every round came with the set-up");
  assert.ok(C.timestampMicros("2026-11-11T20:00:00.500001+00:00") > C.timestampMicros("2026-11-11T20:00:00.5+00:00"));
  assert.equal(C.timestampMicros("2026-11-11T20:00:00.5+00:00"), C.timestampMicros("2026-11-11T20:00:00.500000Z"));
  const noTimes = mittenOneWrongRaise(); for (const p of noTimes.parts) delete p.created_at;
  assert.deepEqual(C.partRowsOf(C.buildCraftView(noTimes), "cuff").filter((s) => s.raised), [], "unknown = set-up (never taken back)");
});
// 083 (Craft interim fix): Change total only adds. The usual lowering, the take-back, "Use total N" and their refusal
// texts are gone from the sheet, the route and craft_set_total; each FR5 case below is now refused "lowering_retired"
// and the sheet never offers anything but a raise (min = the current total).
await test("FR5 1 Mitten 2 at total 27 (083: no lowering and no take-back; refused lowering_retired; the sheet lifts 27 to 31)", () => {
  const view = mittenTwo(), rows = C.partRowsOf(view, "cuff");
  assert.deepEqual(A.setTotalPlan(rows, 31, 27), { kind: "refused", total: 27, reason: "lowering_retired", rows: [] });
  const html = sheet(view, view.active_part, { total: 27 });
  assert.match(html, /<input id="craft-total" type="number"[^>]*min="31"[^>]*value="31"/);
  assert.doesNotMatch(html, /instead|Remove the last|Also remove|Drops Rnd|become Rnd/);
});
await test("FR5 1 Mitten 2 at total 24 (083: refused lowering_retired at any lower total; no \"Use total 27\"; the lowering helpers are gone)", () => {
  const view = mittenTwo(), rows = C.partRowsOf(view, "cuff");
  for (const next of [30, 29, 28, 26, 25, 24, 23, 20, 1]) assert.equal(A.setTotalPlan(rows, 31, next).reason, "lowering_retired", `total ${next}`);
  for (const gone of ["takeBackPlan", "lowestTotalPlan", "lowerRefusal"]) assert.equal(typeof A[gone], "undefined", gone);
  const html = sheet(view, view.active_part, { total: 24 });
  assert.doesNotMatch(html, /Use total|Can&#x27;t remove|Undo/);
  assert.match(html, /<button type="submit"[^>]*disabled=""[^>]*>Save total<\/button>/);
  const src = readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /Use total/);
});
await test("FR5 1 R13's wrong raise (083: the take-back is gone too; 27 → 24 is refused lowering_retired, a raise still works)", () => {
  const view = C.buildCraftView(mittenOneWrongRaise()), rows = C.partRowsOf(view, "cuff");
  assert.deepEqual(A.setTotalPlan(rows, 27, 24), { kind: "refused", total: 24, reason: "lowering_retired", rows: [] });
  assert.deepEqual(A.setTotalPlan(rows, 27, 29), { kind: "add", total: 29, add: [28, 29] });
  assert.doesNotMatch(sheet(view, view.active_part, { total: 24 }), /Remove the last|Also remove|Yes, remove them/);
});

// ── 2. P3: the real blocker after a wrong raise with Rnd 25 ticked (retired by 083) ─
await test("FR5 2 after the wrong raise with Rnd 25 ticked, lowering to 24 (083: refused lowering_retired, in the one plain sentence that points to Mark reached)", () => {
  const view = C.buildCraftView(wrongRaiseTicked25()), rows = C.partRowsOf(view, "cuff");
  const plan = A.setTotalPlan(rows, 27, 24);
  assert.deepEqual(plan, { kind: "refused", total: 24, reason: "lowering_retired", rows: [] });
  assert.equal(A.setTotalRefusalText("round", plan), "Change total only adds now. To finish a stretch early, use Mark reached on the measuring step.");
  assert.doesNotMatch(sheet(view, view.active_part, { total: 24 }), /22–24|Undo|instead|take back/);
});

// ── 3. P2: a raise with no `how` before a step ───────────────────────────────────
await test("FR5 3 a raise with no `how` while a step follows the last row: the route's words (\"Say whether the new rounds go before or after the step\"); the screen always asks and sends `how` then", () => {
  assert.equal(A.raiseWhereText("round", ["Check: cuff 4 in from cast-on? Then switch to US 7"], 24),
    "Not saved: the step “Check: cuff 4 in from cast-on? Then switch to US 7” comes after round 24. Say whether the new rounds go before or after the step.");
  assert.equal(A.raiseWhereText("row", ["Bind off", "Weave in ends"], 455), "Not saved: the steps “Bind off” and “Weave in ends” come after row 455. Say whether the new rows go before or after the steps.");
  const src = readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8");
  assert.match(src, /const placeOk = !steps\.length \|\| place !== null;/);
  assert.match(src, /\.\.\.\(steps\.length && place \? \{ how: place \} : \{\}\)/);
  const ws = readFileSync(new URL("../src/lib/craft/write-service.ts", import.meta.url), "utf8");
  assert.match(ws, /reason === "where" \? raiseWhereText\(/);
  const sql = readFileSync(new URL("../supabase/migrations/074_craft_progress.sql", import.meta.url), "utf8");
  assert.match(sql, /IF p_how IS NULL THEN[\s\S]{0,1200}'reason', 'where', 'steps', v_steps, 'after_row', v_last\.craft_row/);
});

// ── 4. P3: Mark all done past 50 ────────────────────────────────────────────────
await test("FR5 4 \"Mark all done\" with 51 earlier steps sends them (limit 500 per call, more in order); the route's limit is the same constant", () => {
  const ids51 = Array.from({ length: 51 }, (_, i) => `id-${i}`);
  assert.equal(A.CRAFT_CHECK_IDS_MAX, 500);
  assert.deepEqual(A.checkBatches(ids51).map((b) => b.length), [51]);
  assert.deepEqual(A.checkBatches(Array.from({ length: 1001 }, (_, i) => `x${i}`)).map((b) => b.length), [500, 500, 1]);
  assert.deepEqual(A.checkBatches(ids51, 50).map((b) => b.length), [50, 1]);
  const s = C.buildCraftView(scarf({ n: 455, done: 300, steps: Array.from({ length: 51 }, (_, i) => [i + 1, `Step ${i + 1}`]) }));
  assert.equal(s.earlier_checks.length, 51);
  const list = renderToStaticMarkup(createElement(EarlierSteps, { checks: s.earlier_checks, busy: null, onDone: () => {}, defaultOpen: true }));
  assert.match(list, /51 earlier steps not ticked/);
  assert.match(list, />Mark all done<\/button>/);
  const ws = readFileSync(new URL("../src/lib/craft/write-service.ts", import.meta.url), "utf8");
  assert.match(ws, /raws\.length > CRAFT_CHECK_IDS_MAX\) bad\(/);
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /for \(const batch of checkBatches\(ids\)\) if \(!\(await act\(label, "check", \{ item_ids: batch \}\)\)\.ok\) return;/);
  assert.match(screen, /checks: \(label, ids\) => \{ void markChecks\(label, ids\); \}/);
  assert.match(readFileSync(new URL("../src/components/craft/CraftDetails.tsx", import.meta.url), "utf8"), /<EarlierSteps checks=\{\[\.\.\.elsewhere, \.\.\.view\.earlier_checks\]\} busy=\{busy\} onDone=\{on\.checks\} \/>/);
  const sql = readFileSync(new URL("../supabase/migrations/074_craft_progress.sql", import.meta.url), "utf8");
  assert.match(sql, /cardinality\(v_ids\) NOT BETWEEN 1 AND 500 THEN/);
});

// ── 5. P3: nothing under the sticky bars at 360 ─────────────────────────────────
await test("FR5 5 the before/after choice comes right under the total (above the text field, so it is in view above the sticky foot); the earlier-steps line comes after the Now card; scroll clearance in craft.css", () => {
  const view = C.buildCraftView(mittenOneNow());
  const html = sheet(view, view.parts.find((p) => p.id === "cuff"), { total: 27, text: "knit (US 7)", type: "stockinette" });
  const at = (re) => html.search(re);
  assert.ok(at(/id="craft-total"/) >= 0 && at(/id="craft-total"/) < at(/New rounds before it/), "after the stepper");
  assert.ok(at(/New rounds after it/) < at(/id="craft-total-text"/), "before the text field");
  const s = C.buildCraftView(scarf({ n: 455, done: 300, steps: [[120, "Re-time at 15 in"], [250, "Join skein 2"]] }));
  const screen = renderToStaticMarkup(createElement(CraftScreen, { view: s }));
  assert.ok(screen.indexOf('class="ck-instruction"') > 0 && screen.indexOf('class="ck-instruction"') < screen.indexOf('class="craft-earlier"'), "Now first, then the earlier steps");
  assert.ok(screen.indexOf('class="craft-earlier"') < screen.indexOf('<div class="ck-secs">'), "and they lead the pattern pane's sections (slice 2: under its tabs and the piece's name)");
  const css = readFileSync(new URL("../src/components/craft/craft.css", import.meta.url), "utf8");
  assert.match(css, /\.craft-total-form \.craft-field, \.craft-total-form \.craft-toggle \{ scroll-margin-bottom: 220px; \}/);
  const sheets = readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8");
  assert.match(sheets, /box\.current\?\.scrollIntoView\(\{ block: "nearest", behavior: "smooth" \}\)/);
});

// ── 6. Note: the work type in the raise line ───────────────────────────────────
await test("FR5 6 Mitten 1's cuff raise starts on rib (the default stays) and the line before Save says it: \"… at the end (rib) …\", so a wrong type is seen before Save", () => {
  const view = C.buildCraftView(mittenOneNow());
  const cuff = view.parts.find((p) => p.id === "cuff");
  const html = sheet(view, cuff, { total: 27, text: "knit (US 7)", place: "after_steps" });
  assert.match(html, /<option value="rib" selected="">rib<\/option>/);
  assert.match(html, /<p class="craft-sheet-preview">Adds Rnd 25–27 · knit \(US 7\) at the end \(rib\), 36 stitches each\. The step “Check: cuff 4 in from cast-on\? Then switch to US 7” stays before Rnd 25\. The screen moves to this part\.<\/p>/);
});

console.log(`\nCraft S3 FR5: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
