#!/usr/bin/env node
// Craft S3 FR3, offline: checks (plain checklist steps) placed in pattern order and shown on the screen, the safe
// Change total (drops only "(est.)" or blank rows, renumbers the rest, refuses otherwise), adding rows with text and a
// work type, and the Parts list / sheet. Fake data shaped like the mittens (no live data). No network.
import { counter } from "./fixtures/craft/counter-html.mjs";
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
/**
 * A mitten like the live ones: Cuff (cast on, Rnd 1–21 rib, Rnd 22–28 (est.) rib, the US 7 check, Rnd 29–31 knit) and
 * Thumb gusset (Rnd 1–16, the 48-sts check, Rnd 17–20). `cuff` = the Cuff's rows as [row, text, type, done].
 */
function mitten({ cuffDone = 0, gussetDone = 0, cuff = null, castOnDone = false, active = null } = {}) {
  const cuffRows = cuff ?? [
    ...Array.from({ length: 21 }, (_, i) => [i + 1, `Rnd ${i + 1} · k1, p1 rib`, "rib"]),
    ...Array.from({ length: 7 }, (_, i) => [i + 22, `Rnd ${i + 22} (est.) · k1, p1 rib`, "rib"]),
    ...Array.from({ length: 3 }, (_, i) => [i + 29, `Rnd ${i + 29} · knit (US 7)`, "stockinette"]),
  ];
  const sortOf = (row) => (row <= 28 ? row : row + 1);
  const items = cuffRows.map(([row, text, type, done]) => ({ id: `cuff-${row}`, task_id: "cuff-task", sort_order: sortOf(row), craft_part_id: "cuff", craft_row: row, text,
    is_done: done ?? row <= cuffDone, completed_at: (done ?? row <= cuffDone) ? "2026-11-10T22:00:00Z" : null, unit_count: 36, work_type: type }));
  for (let row = 1; row <= 20; row++) items.push({ id: `gus-${row}`, task_id: "gusset-task", sort_order: row <= 16 ? row - 1 : row, craft_part_id: "gusset", craft_row: row,
    text: row === 1 ? "Rnd 1 (set-up) · k1, M1R, k1, pm" : `Rnd ${row} · gusset`, is_done: row <= gussetDone, completed_at: row <= gussetDone ? "2026-11-12T22:00:00Z" : null, unit_count: 36, work_type: "stockinette" });
  const total = Math.max(...cuffRows.map(([row]) => row));
  return {
    project: { id: "project", name: "Fake Mittens" }, craft_project: { craft: "knit", gear: null, active_part_id: active },
    parts: [
      { id: "cuff", name: "Cuff", total_rows: total, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 36 },
      { id: "gusset", name: "Thumb gusset", total_rows: 20, row_word: "round", sort_order: 1, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: null },
    ],
    items, segments: [{ id: "seg-cuff", part_id: "cuff", task_id: "cuff-task", name: "Mitten 1 · Cuff", from_row: 1, to_row: total, sort_order: 0, close_check: false },
      { id: "seg-gus", part_id: "gusset", task_id: "gusset-task", name: "Mitten 1 · Thumb gusset", from_row: 1, to_row: 20, sort_order: 0, close_check: false }],
    plain_items: [
      { id: "cast-on", task_id: "cuff-task", text: "Cast on 36 (long-tail, US 5), place BOR, join", is_done: castOnDone, sort_order: 0 },
      { id: "check-cuff", task_id: "cuff-task", text: CHECK_TEXT, is_done: false, sort_order: 29 },
      { id: "check-gus", task_id: "gusset-task", text: GUSSET_CHECK, is_done: false, sort_order: 16 },
    ],
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-11-12T23:00:00Z",
  };
}
/** Mitten 1 as Brent left it: the Cuff cut to 24 by S2's Change total (25–31 gone), all ticked; the Gusset unticked again. */
const mittenOneNow = () => mitten({ castOnDone: true, active: "gusset", cuff: Array.from({ length: 24 }, (_, i) => [i + 1, i < 21 ? `Rnd ${i + 1} · k1, p1 rib` : `Rnd ${i + 1} (est.) · k1, p1 rib`, "rib", true]) });
const ids = (list) => list.map((check) => check.id);

// ── Checks in pattern order ───────────────────────────────────────────────────
await test("Checks are placed in pattern order: Cast on before Cuff round 1; the US 7 check before round 29; the gusset's check between rounds 16 and 17", () => {
  const checks = C.buildCraftView(mitten()).checks;
  assert.deepEqual(checks.map((c) => [c.id, c.part_id, c.row, c.other_part]), [["cast-on", "cuff", 1, false], ["check-cuff", "cuff", 29, false], ["check-gus", "gusset", 17, false]]);
  assert.equal(C.checkBeforeText(checks[1]), "Before Round 29:");
});
await test("A check after a part's last row shows before the next part's first row (Mitten 1 now): \"Before Round 1 (Thumb gusset): Check: cuff 4 in…\"", () => {
  const view = C.buildCraftView(mittenOneNow());
  assert.equal(view.active_part.id, "gusset");
  assert.deepEqual(ids(view.due_checks), ["check-cuff"]);
  assert.equal(C.checkBeforeText(view.due_checks[0]), "Before Round 1 (Thumb gusset):");
  assert.equal(view.due_checks[0].text, CHECK_TEXT);
});
await test("A check from the screen part's own task before row 1 shows (Mitten 2's Cast on); ticked checks never show", () => {
  assert.deepEqual(ids(C.buildCraftView(mitten()).due_checks), ["cast-on"]);
  assert.equal(C.checkBeforeText(C.buildCraftView(mitten()).due_checks[0]), "Before Round 1:");
  assert.deepEqual(ids(C.buildCraftView(mitten({ castOnDone: true })).due_checks), []);
});
await test("Due checks: before the current row and after the last ticked row (gusset 16 ticked → the 48-sts check before round 17); rows ticked by Fix count past a check leave it showing", () => {
  const at17 = C.buildCraftView(mitten({ castOnDone: true, cuffDone: 31, gussetDone: 16, active: "gusset" }));
  assert.deepEqual(ids(at17.due_checks), ["check-gus"]);
  assert.equal(C.checkBeforeText(at17.due_checks[0]), "Before Round 17:");
  const at15 = C.buildCraftView(mitten({ castOnDone: true, cuffDone: 31, gussetDone: 14, active: "gusset" }));
  assert.deepEqual(ids(at15.due_checks), []);
  // Fix count 15 → 18 ticks 15, 16, 17: the check stays unticked and on the screen (FR4: as an earlier step, not a card).
  const fixed = C.buildCraftView(mitten({ castOnDone: true, cuffDone: 31, gussetDone: 17, active: "gusset" }));
  assert.equal(fixed.active_part.current_row, 18);
  assert.deepEqual(ids(fixed.due_checks), []);
  assert.deepEqual(ids(fixed.earlier_checks), ["check-gus"]);
});
await test("Upcoming rows list checks in order with their text, a row ahead (round 28 now: the check comes before round 29); the inside list too", () => {
  const view = C.buildCraftView(mitten({ castOnDone: true, cuffDone: 27 }));
  assert.equal(view.active_part.current_row, 28);
  assert.deepEqual(ids(view.upcoming_checks), ["check-cuff"]);
  const entries = C.upcomingWithChecks(view.next_rows.filter((r) => r.row > 28).slice(0, 3), view.upcoming_checks, "cuff");
  assert.deepEqual(entries.map((e) => (e.kind === "row" ? e.row : e.check.text)), [CHECK_TEXT, 29, 30, 31]);
  // Near the end of the Cuff, the check before the Gusset's first round shows up ahead too (Mitten 1's shape).
  const m1 = mittenOneNow(); m1.items.filter((i) => i.craft_part_id === "cuff" && i.craft_row > 22).forEach((i) => { i.is_done = false; });
  m1.craft_project.active_part_id = "cuff";
  const near = C.buildCraftView(m1);
  assert.deepEqual(ids(near.upcoming_checks), ["check-cuff"]);
  assert.equal(C.checkBeforeText(near.upcoming_checks[0]), "Before Round 1 (Thumb gusset):");
});
await test("A band close's \"Count …\" item (S2) is not a check: it never shows twice", () => {
  const v = mitten({ castOnDone: true });
  v.segments[0].close_check = true;
  v.plain_items.push({ id: "count", task_id: "cuff-task", text: "Count: 36 stitches", is_done: false, sort_order: 30 });
  assert.ok(!ids(C.buildCraftView(v).checks).includes("count"));
  v.segments[0].close_check = false;
  assert.ok(ids(C.buildCraftView(v).checks).includes("count"), "on a task without a band close it is a plain check");
});

// ── Change total: lowering (retired by 083) ──────────────────────────────────
// 083 (Craft interim fix): Change total only adds. The FR3 lowering (drop (est.) rows, renumber the rows after them) is
// gone from the app and the database; each of these old cases is now refused "lowering_retired" and nothing moves.
await test("Lowering Mitten 2's Cuff to 27 (083: refused lowering_retired; no row is dropped or renumbered, the renumber helpers are gone)", () => {
  const view = C.buildCraftView(mitten({ castOnDone: true, cuffDone: 24 }));
  const rows = C.partRowsOf(view, "cuff");
  assert.deepEqual(A.setTotalPlan(rows, 31, 27), { kind: "refused", total: 27, reason: "lowering_retired", rows: [] });
  for (const gone of ["renumberText", "estRange", "totalForLastEst", "renumberRowText"]) assert.equal(typeof A[gone], "undefined", gone);
});
await test("Lowering that would drop a pattern row, a ticked (est.) row or one in a sitting (083: all refused the same way, before any row is looked at)", () => {
  const rows = C.partRowsOf(C.buildCraftView(mitten({ castOnDone: true, cuffDone: 24 })), "cuff");
  for (const [list, to] of [[rows, 20], [rows, 25], [rows.map((s) => (s.row === 27 ? { ...s, in_progress: true } : s)), 27], [rows.filter((s) => s.row <= 21 || s.row >= 29), 30]])
    assert.deepEqual(A.setTotalPlan(list, 31, to), { kind: "refused", total: to, reason: "lowering_retired", rows: [] });
  assert.equal(A.setTotalRefusalText("round", A.setTotalPlan(rows, 31, 20)), "Change total only adds now. To finish a stretch early, use Mark reached on the measuring step.");
});
await test("The scarf's blank \"Row N\" ending (083: lowering refused too; Mark reached is the way to finish early)", () => {
  const rows = Array.from({ length: 519 }, (_, i) => ({ row: i + 1, done: i < 150, linked: false, today: false, text: `Row ${i + 1}` }));
  assert.deepEqual(A.setTotalPlan(rows, 519, 455), { kind: "refused", total: 455, reason: "lowering_retired", rows: [] });
});

// ── Change total: raising ────────────────────────────────────────────────────
await test("Raising: new rows get the label, the text typed and the last row's separator (\"Rnd 25 · knit (US 7)\"); a typed label is not doubled; no text = the bare label (as S2)", () => {
  assert.equal(A.newRowItemText("Rnd 24 (est.) · k1, p1 rib", "round", 25, "knit (US 7)"), "Rnd 25 · knit (US 7)");
  assert.equal(A.newRowItemText("Rnd 24 · k1, p1 rib", "round", 25, "Rnd 25 · knit (US 7)"), "Rnd 25 · knit (US 7)");
  assert.equal(A.newRowItemText("Row 3: sc across", "row", 4, "sc across"), "Row 4: sc across");
  assert.equal(A.newRowItemText("Rnd 24", "round", 25, ""), "Rnd 25");
  assert.equal(A.rowDescription("Rnd 24 (est.) · k1, p1 rib"), "k1, p1 rib");
  assert.equal(A.rowDescription("Row 519"), "");
});

// ── Rendered ─────────────────────────────────────────────────────────────────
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
const { ChangeTotalSheet, CheckFirstSheet, PartsSheet } = await import("../src/components/craft/CraftSheets.tsx");
const send = async () => ({ ok: true, status: 200, body: null, error: null });

await test("Screen: a check before the current round is the cue (\"Before this round\", its text, a Done button); the upcoming list shows checks; the part's name opens Parts", () => {
  const html = renderToStaticMarkup(createElement(CraftScreen, { view: C.buildCraftView(mittenOneNow()) }));
  // Slice 4 fix round 2: a due step of another piece says its piece.
  assert.deepEqual(counter(html).cue, { kind: "check", title: "Before this round", text: "Cuff 4 in from cast-on? Then switch to US 7 (Cuff)", button: "Done" });
  assert.match(html, /<div class="ck-section"><button type="button" aria-label="[^"]*: pieces">/);
  // Slice 2 Part C: the Parts list left the pattern pane; "Work on this piece" and "Change total…" are in the Parts sheet (the piece's name, ⋯ Parts…).
  const mitten1 = C.buildCraftView(mittenOneNow());
  assert.match(renderToStaticMarkup(createElement(PartsSheet, { open: true, onClose() {}, view: mitten1, send, onChangeTotal() {} })), /aria-label="Work on this piece: Cuff"|aria-label="Change total: Cuff"/);
  const at16 = renderToStaticMarkup(createElement(CraftScreen, { view: C.buildCraftView(mitten({ castOnDone: true, cuffDone: 31, gussetDone: 15, active: "gusset" })) }));
  assert.match(at16, /<li class="craft-next-check">Before Round 17: 48 sts, 13 between BOR and marker<\/li>/);
  assert.doesNotMatch(html + at16, /Claude|Anthropic|OpenAI|ChatGPT/);
});
await test("Row done with a check showing asks first: \"Not done yet\" lists the check; Yes ticks it then the row; Not yet counts nothing (source + sheet)", () => {
  const src = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.match(src, /if \(view\.due_checks\.length\) \{ setSheet\("check-first"\); return; \}/);
  // Slice 2, Not yet: the sheet's buttons are checkFirstActions (test-craft-slice2-app S2N 1 presses them); the screen only wires them.
  assert.match(src, /checkFirstActions\(\{ checkIds: view\.due_checks\.map\(\(entry\) => entry\.id\), close: \(\) => setSheet\(null\), next: nextRowNow,\n      tickChecks: async \(ids\) => \{ const reply = await send\("check", \{ item_ids: ids \}\);/);
  const view = C.buildCraftView(mittenOneNow());
  const html = renderToStaticMarkup(createElement(CheckFirstSheet, { view, onClose: () => {}, onYes: async () => null }));
  assert.match(html, /<h2[^>]*>Not done yet<\/h2>[\s\S]*<small>Before Round 1 \(Thumb gusset\):<\/small><p>Cuff 4 in/);
  // Slice 2: Not yet counts nothing; counting the round without the step is its own, quieter button.
  assert.match(html, /Done it\?[\s\S]*Yes marks the step done, then round 1\.[\s\S]*Not yet counts nothing\.[\s\S]*>Not yet<\/button>[\s\S]*>Yes, done<\/button>[\s\S]*>Count round 1 anyway<\/button>/);
});
await test("Parts sheet: each part has Work on this piece (unfinished, not on the screen) and Change total… (finished parts too)", () => {
  const view = C.buildCraftView(mittenOneNow());
  const html = renderToStaticMarkup(createElement(PartsSheet, { open: true, onClose: () => {}, view, send, onChangeTotal: () => {} }));
  assert.match(html, /<li><strong>Cuff<\/strong><span>Finished<\/span><div class="craft-part-buttons"><button[^>]*aria-label="Change total: Cuff"[^>]*>Change total…<\/button><\/div><\/li>/);
  // 083: the place is the section's own (this part's rows sit in no band, so its task names the section).
  assert.match(html, /<li aria-current="true"><strong>Thumb gusset<\/strong><span>Mitten 1 · Thumb gusset · Round 1 of 20 · on the screen<\/span>/);
  const v = mittenOneNow(); v.craft_project.active_part_id = null; v.items.find((i) => i.id === "cuff-24").is_done = false;
  const two = renderToStaticMarkup(createElement(PartsSheet, { open: true, onClose: () => {}, view: C.buildCraftView(v), send, onChangeTotal: () => {} }));
  assert.match(two, /aria-label="Work on this piece: Thumb gusset"[^>]*>Work on this piece</);
});
// 083: the sheet is raise-only. No "Total rounds / Last (est.) round needed" toggle, no renumber line; the stepper's
// minimum is the current total and a note points to Mark reached.
await test("Change total sheet on Mitten 2 at round 25 (083: raise-only; opens on the current total, min = total, points to Mark reached, Save disabled)", () => {
  const view = C.buildCraftView(mitten({ castOnDone: true, cuffDone: 24 }));
  const opened = renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose: () => {}, view, part: view.active_part, send }));
  assert.doesNotMatch(opened, /Last \(est\.\) round needed|aria-pressed|Drops Rnd|become Rnd/);
  assert.match(opened, /id="craft-total" type="number" inputMode="numeric" min="31"/);
  assert.match(opened, /Use <strong>Mark reached<\/strong> on its measuring step/);
  assert.match(opened, /Same as now\./);
  assert.match(opened, /<button type="submit"[^>]*disabled=""[^>]*>Save total<\/button>/);
  const low = renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose: () => {}, view, part: view.active_part, send, initial: { total: 27 } }));
  assert.match(low, /value="31"/, "a lower starting total is lifted to the current total");
});
await test("Change total sheet on a finished part (Mitten 1's Cuff from the Parts list): the total stepper, and when raising the text field and work type picker", () => {
  const view = C.buildCraftView(mittenOneNow());
  const cuff = view.parts.find((p) => p.id === "cuff");
  const html = renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose: () => {}, view, part: cuff, send }));
  assert.match(html, /Cuff: 24 rounds now, all done\. Change total adds rounds at the end\./); // 083
  assert.match(html, /<label for="craft-total">Total rounds<\/label>/);
  assert.match(html, /Same as now\./);
  const src = readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8");
  // FR4: the text starts empty (placeholder only); the body carries the typed text, the work type and where the rows go.
  assert.match(src, /<Input id="craft-total-text" value=\{text\.value\} maxLength=\{200\} placeholder="e\.g\. knit \(US 7\)"/);
  assert.match(src, /<Select id="craft-total-type" value=\{type\}/);
  // 083: only a raise is ever sent, so the body always carries them.
  assert.match(src, /text: typed \|\| null, work_type: type \|\| null, \.\.\.\(steps\.length && place \? \{ how: place \} : \{\}\) \}\);/);
  assert.deepEqual(view.work_types, ["rib", "stockinette"]);
  const raise = renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose: () => {}, view, part: cuff, send, initial: { total: 27, text: "knit (US 7)", type: "stockinette", place: "after_steps" } }));
  assert.match(raise, /<label for="craft-total-text">Pattern text for the new rounds<\/label><input[^>]*id="craft-total-text"[^>]*value="knit \(US 7\)"/);
  assert.match(raise, /<select[^>]*id="craft-total-type"[\s\S]*<option value="stockinette" selected="">stockinette<\/option>/);
  // FR4: the US 7 check sits right after Rnd 24, so the line says the new rounds go after it (the repair's pick).
  assert.match(raise, /<p class="craft-sheet-preview">Adds Rnd 25–27 · knit \(US 7\) at the end \(stockinette\), 36 stitches each\. The step “Cuff 4 in from cast-on\? Then switch to US 7” stays before Rnd 25\. The screen moves to this piece\.<\/p>/);
});
await test("CSS (FR3): tokens only, nothing under 12px, the cue and its Done are full-size targets", () => {
  const css = readFileSync(new URL("../src/components/craft/craft.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  assert.doesNotMatch(css, /font-size:\s*(\d|1[01])(\.\d+)?px/);
  const front = readFileSync(new URL("../src/components/craft/craft-counter.css", import.meta.url), "utf8");
  assert.match(front, /:where\(button, a\) \{ [^}]*min-height: 44px;/, "the cue's Done is a counter button: 44px or more");
  assert.match(front, /\.ck-cue \{ [^}]*min-height: 82px;/);
});

console.log(`\nCraft S3 FR3: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
