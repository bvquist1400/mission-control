#!/usr/bin/env node
// Craft slice 1 Part B (084), offline: the view's open-until-reached rule (a measured section is never finished), the
// screen's words for a measured section (repeats completed, the line in the repeat, the next shaping, past the estimate),
// Fix count by section, the ⋯ menu (Change total gone; Convert and Switch back there), Row done's one-time key and place,
// Ravelry under 100 while a section is open, and the Clay-only CSS. No network, no database: the database half is
// test-craft-slice1-app-db.mjs. 084's new module loads softly, so on b07837d each test fails on its own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildCraftView, buildCraftProjectList } from "../src/lib/craft.ts";
import { ravelryProgress } from "../src/lib/ravelry/progress.ts";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e.message); }
}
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
const M = await import("../src/lib/craft/measured.ts").catch((e) => { console.error(`(not loaded: measured.ts: ${e.message.split("\n")[0]})`); return {}; });
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const Sheets = await import("../src/components/craft/CraftSheets.tsx");
const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const render = (view) => renderToStaticMarkup(createElement(CraftScreen, { view }));
const card = (html) => text(html.match(/<section class="craft-pf"[^>]*>([\s\S]*?)<\/section>/)?.[0] ?? "");

/**
 * Mitten 1 after Convert: Cuff 1–10 and Thumb gusset 11–27 ticked; Hand 28–48 measured (estimate 21), `handTicked`
 * rounds saved and ticked (no unticked one: the place is the next free number); Top decreases 49–54.
 */
function converted({ handTicked = 15, reached = false, repeatRows = 1, estimate = 21 } = {}) {
  const items = [];
  const row = (r, task, text, done) => items.push({ id: `r${r}`, craft_part_id: "m1", craft_row: r, task_id: task, text, is_done: done, completed_at: done ? "2026-12-10T23:00:00Z" : null, units: 36 });
  for (let r = 1; r <= 10; r++) row(r, "cuff", `Rnd ${r} · k1, p1 rib`, true);
  for (let r = 11; r <= 27; r++) row(r, "gus", `Rnd ${r - 10} · gusset`, true);
  for (let n = 1; n <= handTicked; n++) row(27 + n, "hand", `Rnd ${n} · knit`, true);
  for (let r = 49; r <= 54; r++) row(r, "top", `Rnd ${r - 48} · k2tog around the markers`, false);
  const seg = (id, name, from_row, to_row, sort_order, extra = {}) => ({ id, part_id: "m1", task_id: id, name, from_row, to_row, sort_order, close_check: false, kind: "fixed", ...extra });
  return {
    project: { id: "project", name: "Fake Mittens" },
    craft_project: { craft: "knit", gear: null, active_part_id: "m1" },
    parts: [{ id: "m1", name: "Mitten 1", total_rows: 54, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 36, row_numbering: "straight" }],
    items, segments: [seg("cuff", "Cuff", 1, 10, 0), seg("gus", "Thumb gusset", 11, 27, 1),
      seg("hand", "Hand", 28, 48, 2, { kind: "measured", reached_at: reached ? "2026-12-19T17:00:00Z" : null, reached_count: reached ? handTicked : null, estimate_repeats: estimate, repeat_rows: repeatRows, measure_text: "hand 3 in above the thumb gap" }),
      seg("top", "Top decreases", 49, 54, 3)],
    plain_items: [{ id: "check", task_id: "hand", text: "Check: hand 3 in above the thumb gap?", is_done: reached, sort_order: 100 }],
    task_titles: [["cuff", "Mitten 1 · Cuff"], ["gus", "Mitten 1 · Thumb gusset"], ["hand", "Mitten 1 · Hand"], ["top", "Mitten 1 · Top decreases"]].map(([id, title]) => ({ id, title })),
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  };
}
/**
 * A hat with nothing left but its open measured body (everything saved is ticked). As Convert leaves it, the section
 * keeps room for its next round (its range and the total run one past its last saved round).
 */
function hat({ reached = false } = {}) {
  const v = converted({ handTicked: 21, reached });
  v.items = v.items.filter((item) => item.task_id !== "top");
  v.segments = v.segments.filter((segment) => segment.id !== "top").map((segment) => (segment.id === "hand" ? { ...segment, to_row: 49 } : segment));
  v.parts[0].total_rows = 49;
  return v;
}

await test("Open until reached (view): a measured section with every saved round ticked is current at its next free number, never finished; Parts and the project list say so", () => {
  const v = buildCraftView(hat());
  assert.deepEqual([v.active_part.finished, v.active_part.current_row, v.active_part.virtual], [false, 49, true]);
  assert.equal(v.active_part.row_label, "Hand · Repeats completed 21");
  assert.deepEqual(v.active_part.measure && [v.active_part.measure.repeats, v.active_part.measure.past_estimate], [21, true]);
  assert.deepEqual(v.place, { section_key: "s:hand", done: 21 });
  assert.equal(v.parts[0].finished, false);
  assert.deepEqual(v.active_part.open_sections.map((s) => [s.name, s.left, s.unsaved]), [["Hand", 1, 1]], "at least 1 round left");
  const list = buildCraftProjectList({ craft_projects: [{ project_id: "project", craft: "knit", active_part_id: "m1" }], projects: [{ id: "project", name: "Fake Mittens" }],
    parts: hat().parts.map((part) => ({ ...part, project_id: "project" })), items: hat().items, segments: hat().segments });
  assert.equal(list[0].progress, "Hand · repeats completed 21");
  // Reached: finished.
  const done = buildCraftView(hat({ reached: true }));
  assert.equal(done.parts[0].finished, true);
});

await test("Open until reached (the measuring step): while the section is open its step is the Mark reached cue, never a card to tick by hand (no 'After the last round', no Check: in Next rows); a note step on the same task still shows", () => {
  const input = hat();
  input.plain_items = [{ id: "check", task_id: "hand", text: "Check: hand 3 in above the thumb gap?", is_done: false, sort_order: 100 },
    { id: "note", task_id: "hand", text: "Thumb: put 13 sts on waste yarn", is_done: false, sort_order: 101 }];
  const v = buildCraftView(input);
  assert.deepEqual(v.checks.map((check) => check.id), ["note"], JSON.stringify(v.checks));
  assert.equal([...v.after_last_checks, ...v.due_checks, ...v.earlier_checks, ...v.upcoming_checks].some((check) => check.id === "check"), false);
  const html = text(render(v));
  assert.doesNotMatch(html, /Check: hand 3 in/);
  assert.match(html, /Measure 3 in Above the thumb gap/);
  // A listed (pre-084) section keeps its step as before.
  const listed = hat();
  listed.segments = listed.segments.map((segment) => (segment.id === "hand" ? { ...segment, kind: "fixed", estimate_repeats: null } : segment));
  listed.plain_items = input.plain_items;
  assert.deepEqual(buildCraftView(listed).checks.map((check) => check.id).sort(), ["check", "note"]);
  assert.equal(M.isMeasureStepText("Check: hand 3 in above the thumb gap?"), true);
  assert.equal(M.isMeasureStepText("Thumb: put 13 sts on waste yarn"), false);
  assert.equal(M.isMeasureStepText("Change to 4 mm needles"), false);
});

await test("Open until reached (Pace, shared time): with a measured section still open, the shared finish date reads 'At least' too; unchanged otherwise", async () => {
  const shared = await import("../src/lib/craft/shared.ts");
  const time = { counted: 2, today: "2026-12-01", projects: [{ project_id: "p", needed: 5, state: "fits", finish: "2026-12-22", due: "2026-12-30" }] };
  const facts = [{ key: "finish", label: "Finish", strong: "At least Fri, Dec 18", small: "Open until it measures." }];
  const open = shared.finishFactWithShared(facts, time, "p", true)[0];
  assert.equal(open.strong, "At least Fri, Dec 18 at this project's pace");
  assert.match(open.small, /At least Tue, Dec 22 with time shared\.$/);
  const listed = shared.finishFactWithShared([{ ...facts[0], strong: "About Fri, Dec 18", small: "" }], time, "p")[0];
  assert.match(listed.small, /^About Tue, Dec 22 with time shared\.$/);
  const src = readFileSync(new URL("../src/components/craft/CraftPace.tsx", import.meta.url), "utf8");
  assert.match(src, /finishFactWithShared\(sheet\.facts, shared, projectId, Boolean\(estimate\.until_measures\?\.length\)\)/);
});

await test("Open until reached (Ravelry): the open section's round still to come keeps the % under 100 and Finished off; reached, it is 100", () => {
  const open = ravelryProgress(buildCraftView(hat()));
  assert.equal(open.all_finished, false);
  assert.equal(open.percent, 97, "48 rounds of 49 (36 sts each)");
  assert.equal(ravelryProgress(buildCraftView(hat({ reached: true }))).percent, 100);
});

await test("A reached measured section's rows are never current, and the next section's own number follows", () => {
  const v = buildCraftView(converted({ reached: true }));
  assert.deepEqual([v.active_part.current_row, v.active_part.section.name, v.active_part.section.n, v.active_part.measure], [49, "Top decreases", 1, null]);
  assert.equal(v.active_part.row_label, "Top decreases · Round 1 of 6");
});

await test("Today's screen, measured: 'Repeats completed' and the count, no 'of'; the measuring cue with Mark reached; nothing upcoming from the next section", () => {
  const html = render(buildCraftView(converted()));
  const c = card(html);
  assert.match(c, /Repeats completed 15/);
  assert.doesNotMatch(c, / of \d/);
  assert.match(c, /Measure 3 in Above the thumb gap Mark reached/);
  assert.doesNotMatch(c, /Top decreases/, "the next section isn't shown as upcoming");
  assert.match(html, /<small>round 16 → 17<\/small>|round 16 → 17/);
});

await test("The line in the repeat and the next shaping show only when the section has them (exact words)", () => {
  const facts = { name: "Sleeve", row_word: "round", repeat_rows: 2, line: { of: 2, line: 2, words: "purl" }, side: "ws",
    shaping: { done: 3, total: 10, current: false, next_in: 5, remaining: 7, next_round: 32, next_words: "dec 1 each side", next_change: -2, next_number: 4, final_stitches: 40 }, stitches: 54 };
  assert.equal(M.lineInRepeatText(facts, "row"), "Row 2 of 2");
  assert.equal(M.lineInRepeatText({ ...facts, repeat_rows: 1 }, "row"), null);
  assert.equal(M.sideText("ws"), "Wrong side");
  assert.equal(M.shapingText(facts, "round"), "Next decrease on round 32 (in 5) · Decrease 4 of 10 · 54 stitches");
  assert.equal(M.shapingText({ ...facts, shaping: { ...facts.shaping, current: true } }, "round"), "Decrease round · Decrease 4 of 10 · 54 stitches");
  assert.equal(M.shapingText({ ...facts, shaping: null }, "round"), null);
  // On the screen: a 2-round repeat on its 2nd round, flat, shaping.
  const input = converted({ handTicked: 15, repeatRows: 2 });
  input.sections = { part_id: "m1", open: true, position: { part_id: "m1", current_row: 43, section_key: "s:hand", done: 15, kind: "measured", virtual: true }, sections: [{ segment_id: "hand", section_key: "s:hand", ...facts, name: "Hand", kind: "measured", open: true }] };
  const v = buildCraftView(input);
  const c = card(render(v));
  assert.match(c, /Round 2 of 2 · Wrong side/);
  assert.match(c, /purl/);
  assert.match(c, /Next decrease on round 32 \(in 5\) · Decrease 4 of 10 · 54 stitches/);
  const plain = card(render(buildCraftView(converted())));
  assert.doesNotMatch(plain, /of 2|decrease/i);
});

await test("Fix count is by section: its sentence names the section only, and the sheet keeps the counting-fix line", () => {
  assert.equal(M.fixCountSectionText("Hand", "measured", "round", 20, 35, 1), "Hand: 20 → 35 repeats. Other sections keep their numbering.");
  assert.equal(M.fixCountSectionText("Hand", "measured", "round", 15, 15, 1), "Hand stays at 15 repeats. Nothing to change.");
  const v = buildCraftView(converted());
  const html = text(renderToStaticMarkup(createElement(Sheets.FixCountSheet, { open: true, onClose: () => {}, view: v, part: v.active_part, send: async () => ({ ok: true }) })));
  assert.match(html, /A counting fix: nothing was ripped out, so speed is untouched\. Now on Hand · Repeats completed 15\./);
  assert.match(html, /Only Hand changes\. Other sections keep their numbering\./);
  assert.match(html, /Repeats completed in Hand/);
  assert.match(src("src/components/craft/CraftSheets.tsx"), /send\("row", \{ part_id: part\.id, mode: "correct", client_key: key, position: place, to_row: value \}\)/);
});

await test("Row done sends Next with a one-time key and the screen's place; Undo in a measured section is a correction by one", () => {
  const s = src("src/components/craft/CraftScreen.tsx");
  assert.match(s, /\{ part_id: partId, mode: "next", client_key: newIdempotencyKey\(\), position: place \}/);
  assert.match(s, /mode: "correct", to_row: prev\.done, client_key: newIdempotencyKey\(\)/);
  assert.match(s, /ignored === "too_soon"/);
});

await test("The ⋯ menu: Change total is gone (Parts keeps the raise); Convert this project… is there, Switch back while a section is converted, and Undo added rounds… after a raise", () => {
  const s = src("src/components/craft/CraftScreen.tsx");
  const start = s.indexOf("actions={part ? [");
  const menu = s.slice(start, s.indexOf("\"Add a note…\"", start));
  assert.ok(menu.length > 200, "the ⋯ menu's items");
  assert.doesNotMatch(menu, /Change total/);
  assert.match(menu, /"Convert this project…"/);
  assert.match(menu, /view\.conversions_open > 0 \? \[\{ label: `Switch back to listed \$\{word\}s…`/);
  assert.match(menu, /Undo added \$\{word\}s…/);
  assert.match(src("src/components/craft/CraftSheets.tsx"), /Change total…/, "the Parts list keeps its Change total…");
});

await test("Refusals read in plain words (knitted since uses the server's own sentence)", () => {
  assert.equal(M.counterRefusalText({ reason: "knitted_since", message: "You've knitted 3 rounds of Top decreases since. Undo those first." }, "round", "reached"), "You've knitted 3 rounds of Top decreases since. Undo those first.");
  for (const reason of ["later_change", "ticked", "sat", "edited", "changed_since", "already_undone"]) assert.ok(M.counterRefusalText({ reason }, "round", "raise").length > 10, reason);
});

// ── Fix round 1, text that printed over other text (items 9–13): each fails on 1d90dd5 ──────────────────────────────────
/** Mitten 1 listed (not converted), on the Hand's last round: the next rows belong to Top decreases. */
function lastOfHand() {
  const v = converted({ handTicked: 20 });
  v.segments = v.segments.map((segment) => (segment.id === "hand" ? { ...segment, kind: "fixed", reached_at: null, reached_count: null, estimate_repeats: null, measure_text: null } : segment));
  v.items.push({ id: "r48", craft_part_id: "m1", craft_row: 48, task_id: "hand", text: "Rnd 21 · knit", is_done: false, completed_at: null, units: 36 });
  v.plain_items = [];
  return v;
}
const clay = () => src("src/components/craft/craft-clay.css");
/** The last rule in craft-clay.css (the one that wins) for a selector, as text. */
const lastRule = (css, selector) => {
  const at = css.lastIndexOf(selector);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

await test("S1R1 B9 a row of the next section names it on its own line above the row; the row's column says only \"Round 1\"", () => {
  const html = render(buildCraftView(lastOfHand()));
  const pf = html.match(/<section class="craft-pf"[^>]*>([\s\S]*?)<\/section>/)?.[0] ?? "";
  assert.match(pf, /<li data-section-start=""><b class="craft-then-sec">Top decreases<\/b><span>round 1<\/span><p>/);
  assert.match(pf, /<\/li><li><span>round 2<\/span><p>/, "the name shows once, above the section's first row");
  assert.doesNotMatch(pf, /<span>[^<]*Top decreases[^<]*<\/span>/, "the section name is not in the short label column");
  const css = clay();
  assert.match(lastRule(css, ".craft-pf-then li {"), /grid-template-columns:\s*minmax\(64px,\s*max-content\)\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.craft-pf-then li > \.craft-then-sec,[^{]*\{[^}]*grid-column:\s*1 \/ -1;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere/);
});

await test("S1R1 B10 in two columns the Parts button sits in the part card's own line (not over the name or the stitch count)", () => {
  const css = clay();
  const block = css.slice(css.indexOf("@media (min-width: 600px), (horizontal-viewport-segments: 2)"));
  assert.match(block, /\.craft-main \.craft-front \.craft-parts-open \{[^}]*position:\s*static;[^}]*margin-left:\s*auto/);
  const html = render(buildCraftView({ ...converted(), parts: [...converted().parts, { ...converted().parts[0], id: "m2", name: "Mitten 2", sort_order: 1 }] }));
  assert.match(html, /<div class="craft-part">[\s\S]*?<h3>Mitten 1<\/h3><p>36 stitches<\/p>[\s\S]*?class="craft-parts-open"/, "the button follows the name and stitch count in the same card");
});

await test("S1R1 B11 the Measure cue wraps: Mark reached drops under the words when the column is narrow", () => {
  const css = clay();
  assert.match(lastRule(css, ".craft-cue {"), /flex-wrap:\s*wrap/);
  assert.match(lastRule(css, ".craft-cue p {"), /flex:\s*1 1 140px/);
});

await test("S1R1 B12 a long section name in Undo rows… and Ripped back wraps inside the sheet", () => {
  assert.match(lastRule(clay(), ".craft-choices label > span {"), /white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere/);
  assert.match(lastRule(clay(), ".craft-choices label {"), /flex-shrink:\s*0/, "a wrapped choice is never squeezed over the next one");
  assert.match(lastRule(clay(), ".craft-rowpick > label {"), /flex-wrap:\s*wrap/, "Ripped back's long hint drops under its label");
});

await test("S1R1 B13 Convert's two-line section name is the first line inside its box, so the box's border never crosses it", () => {
  assert.match(lastRule(clay(), ".craft-relabel-sec legend {"), /float:\s*left;\s*width:\s*100%/);
});

await test("CSS: the new pieces are in craft-clay.css with Clay's tokens only; craft.css untouched", () => {
  const css = src("src/components/craft/craft-clay.css");
  for (const cls of ["craft-pf-measured", "craft-pf-line", "craft-pf-shaping", "craft-reach-ask", "craft-convert-move"]) assert.match(css, new RegExp(`\\.${cls}`));
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  assert.deepEqual([...new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]).filter((t) => !/^--(clay|font)-/.test(t)))], []);
  assert.equal(src("src/components/craft/craft.css").includes("craft-pf-measured"), false);
});

console.log(`\nCraft slice 1 app: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
