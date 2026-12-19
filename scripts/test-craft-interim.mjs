#!/usr/bin/env node
// Craft interim fix (083), offline: the section's own number (item 3), the words shown without their "Rnd N", the Mark
// reached and label-check texts, and the rendered Clay elements (cue, sheets, ⋯ items, raise-only Change total).
// No network, no database: the database half is test-craft-interim-db.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildCraftView } from "../src/lib/craft.ts";
import * as A from "../src/lib/craft/actions.ts";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e); }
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
// 083's new module loads softly, so the same file shows each test failing on f68ab25 (before the fix), not one crash.
const K = await import("../src/lib/craft/counter.ts").catch((e) => { console.error(`(not loaded: counter.ts: ${e.message.split("\n")[0]})`); return {}; });
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const { ChangeTotalSheet, MarkReachedSheet, CounterUndoSheet, RelabelSheet } = await import("../src/components/craft/CraftSheets.tsx");
const send = async () => ({ ok: true, status: 200, body: null, error: null });

const CHECK = "Check: hand 3 in above the thumb gap?";
/** Mitten 1 shaped like 12/18: Cuff 1–10, Thumb gusset 11–27, Hand 28–48 (labels 1–21, 17–21 est.), Top decreases 49–54 ("Rnd 50–55"). */
function mitten({ handTicked = 15, numbering = "straight", damaged = true, check = CHECK } = {}) {
  const items = [];
  const row = (r, task, text, done) => items.push({ id: `r${r}`, craft_part_id: "m1", craft_row: r, task_id: task, text, is_done: done, completed_at: done ? "2026-12-10T23:00:00Z" : null });
  for (let r = 1; r <= 10; r++) row(r, "cuff", `Rnd ${r} · k1, p1 rib`, true);
  for (let r = 11; r <= 27; r++) row(r, "gus", `Rnd ${r - 10} · gusset`, true);
  for (let r = 28; r <= 48; r++) row(r, "hand", r - 27 <= 16 ? `Rnd ${r - 27} · knit` : `Rnd ${r - 27} (est.) · knit`, r - 27 <= handTicked);
  for (let r = 49; r <= 54; r++) row(r, "top", `Rnd ${damaged ? r + 1 : r - 48} · k2tog around the markers`, false);
  const seg = (id, name, from_row, to_row, sort_order) => ({ id, part_id: "m1", task_id: id, name, from_row, to_row, sort_order, close_check: false });
  return {
    project: { id: "project", name: "Fake Mittens" },
    craft_project: { craft: "knit", gear: null, active_part_id: "m1" },
    parts: [{ id: "m1", name: "Mitten 1", total_rows: 54, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 36, row_numbering: numbering }],
    items, segments: [seg("cuff", "Cuff", 1, 10, 0), seg("gus", "Thumb gusset", 11, 27, 1), seg("hand", "Hand", 28, 48, 2), seg("top", "Top decreases", 49, 54, 3)],
    plain_items: [{ id: "check", task_id: "hand", text: check, is_done: false, sort_order: 100 }],
    task_titles: [["cuff", "Mitten 1 · Cuff"], ["gus", "Mitten 1 · Thumb gusset"], ["hand", "Mitten 1 · Hand"], ["top", "Mitten 1 · Top decreases"]].map(([id, title]) => ({ id, title })),
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  };
}
/** Mitten 3: a 'label' piece set up from labels that ran on (gusset 1–17, hand 18–45). */
function labelled(handTicked = 2) {
  const items = [];
  for (let r = 1; r <= 17; r++) items.push({ id: `g${r}`, craft_part_id: "m3", craft_row: r, task_id: "gus3", text: `Rnd ${r} · gusset`, is_done: true, completed_at: "2026-12-10T23:00:00Z" });
  for (let r = 18; r <= 45; r++) items.push({ id: `h${r}`, craft_part_id: "m3", craft_row: r, task_id: "hand3", text: r <= 38 ? `Rnd ${r} · knit` : `Rnd ${r} (est.) · knit`, is_done: r - 17 <= handTicked, completed_at: null });
  return {
    project: { id: "project", name: "Fake Mittens" },
    craft_project: { craft: "knit", gear: null, active_part_id: "m3" },
    parts: [{ id: "m3", name: "Mitten 3", total_rows: 45, row_word: "round", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: 36, row_numbering: "label" }],
    items, segments: [{ id: "gus3", part_id: "m3", task_id: "gus3", name: "Thumb gusset", from_row: 1, to_row: 17, sort_order: 0, close_check: false }, { id: "hand3", part_id: "m3", task_id: "hand3", name: "Hand", from_row: 18, to_row: 45, sort_order: 1, close_check: false }],
    sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-19T18:00:00Z",
  };
}
const render = (view) => renderToStaticMarkup(createElement(CraftScreen, { view }));
const card = (html) => html.match(/<section class="craft-pf"[^>]*>([\s\S]*?)<\/section>/)?.[0] ?? "";
const big = (html) => [Number(card(html).match(/craft-pf-num">(\d+)</)?.[1]), Number(card(html).match(/craft-pf-of">of (\d+)/)?.[1])];
const reachPlan = { status: "ok", part_id: "m1", part_name: "Mitten 1", row_word: "round", numbering: "straight", current_row: 43, offered: true, partway: false, reason: null,
  section: { name: "Hand", first_row: 28, last_row: 48, count: 21, ticked: 15, segment_id: "hand", task_id: "hand" },
  current: { id: "r43", row: 43, n: 16, of: 21, text: "Rnd 16 · knit" }, check: { id: "check", text: CHECK, done: false }, stop: null,
  rows: [43, 44, 45, 46, 47, 48].map((row) => ({ id: `r${row}`, row, n: row - 27, text: "knit", est: row > 43 })), notes: 0, fingerprint: "fp" };

await test("Item 3: 'straight' Hand round 43 is Hand round 16 of 21; Top decreases 49–54 are 1–6 whatever their labels say", () => {
  const v = buildCraftView(mitten());
  assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of], ["Hand", 16, 21]);
  assert.equal(v.active_part.row_label, "Hand · Round 16 of 21");
  assert.deepEqual([49, 50, 51, 52, 53, 54].map((r) => v.row_numbers[r].n), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(big(render(v)), [16, 21]);
});
await test("Item 3: counted in the section skips gaps (rows 44–48 removed: Top decreases still 1–6, Hand ends at 16 of 16)", () => {
  const data = mitten();
  data.items = data.items.filter((item) => !(item.craft_row >= 44 && item.craft_row <= 48));
  const v = buildCraftView(data);
  assert.deepEqual([v.active_part.section.n, v.active_part.section.of], [16, 16]);
  assert.deepEqual([49, 54].map((r) => v.row_numbers[r].n), [1, 6]);
});
await test("Item 3: a 'label' piece shows craft_row, of the section's last craft_row (Hand 20 of 45), never parsed from words", () => {
  const data = labelled();
  data.items.find((item) => item.craft_row === 20).text = "Rnd 99 · knit, try it on";
  const v = buildCraftView(data);
  assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of, v.active_part.row_label], ["Hand", 20, 45, "Hand · Round 20 of 45"]);
  assert.deepEqual(big(render(v)), [20, 45]);
});
await test("Item 3: a row in no segment uses its own task's rows in that piece as its section (named by the task)", () => {
  const data = mitten();
  data.segments = data.segments.filter((segment) => !["hand", "top"].includes(segment.id));
  const v = buildCraftView(data);
  assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of], ["Mitten 1 · Hand", 16, 21]);
  const numbers = K.sectionNumbers(data.parts[0], data.items, data.segments, new Map(data.task_titles.map((t) => [t.id, t.title])));
  assert.deepEqual([numbers.get(49).n, numbers.get(49).of, numbers.get(49).name], [1, 6, "Mitten 1 · Top decreases"]);
});
await test("Item 3: the Now card shows the words without their leading \"Rnd N\" on 'straight' pieces, and keeps them on 'label' pieces", () => {
  assert.equal(K.counterWords("Rnd 50 · k2tog around the markers", "straight"), "k2tog around the markers");
  assert.equal(K.counterWords("Rnd 17 (est.) · knit", null), "knit (est.)", "the est. tag is kept, after the words");
  assert.equal(K.counterWords("Row 3: sc across", "straight"), "sc across");
  assert.equal(K.counterWords("k2tog around", "straight"), "k2tog around");
  assert.equal(K.counterWords("Rnd 4–6 · knit", "straight"), "Rnd 4–6 · knit", "a range is left as written");
  assert.equal(K.counterWords("Rnd 20 · knit", "label"), "Rnd 20 · knit");
  const top = buildCraftView(mitten({ handTicked: 21 }));
  const html = render({ ...top, due_checks: [] });
  assert.doesNotMatch(card(html), /Rnd 5\d/, "the damaged label never shows beside the section number");
  // A bare damaged label ("Rnd 50", no words) reads as its section number, never the old label.
  const bare = mitten({ handTicked: 21 });
  for (const item of bare.items) if (item.craft_row >= 49) item.text = `Rnd ${item.craft_row + 1}`;
  const bareHtml = render({ ...buildCraftView(bare), due_checks: [] });
  assert.equal(card(bareHtml).match(/<p class="craft-pf-now">([^<]*)<\/p>/)[1], "Round 1");
  assert.deepEqual([...card(bareHtml).matchAll(/<li><span>round (\d+)<\/span><p>([^<]*)<\/p>/g)].slice(0, 2).map((m) => [m[1], m[2]]), [["2", "Round 2"], ["3", "Round 3"]]);
});
await test("One numbering (Astra): the Round done button, upcoming rows and the Now card agree for both kinds of piece", () => {
  for (const [data, n, of, next] of [[mitten(), 16, 21, [17, 18]], [labelled(), 20, 45, [21, 22]]]) {
    const html = render(buildCraftView(data));
    assert.deepEqual(big(html), [n, of]);
    const then = [...card(html).matchAll(/<li><span>(?:[^<·]+ · )?round (\d+)<\/span>/g)].map((m) => Number(m[1]));
    assert.deepEqual(then.slice(0, 2), next);
    assert.match(html, new RegExp(`<small>round ${n} → ${next[0]}</small>`));
  }
});
/** The "Next rows" list on the inside screen: each row's displayed number, its section prefix and its words. */
const nextList = (html) => {
  const list = html.match(/<ol class="craft-next">([\s\S]*?)<\/ol>/)?.[1] ?? "";
  return [...list.matchAll(/<li(?: class="([^"]*)")?>([\s\S]*?)<\/li>/g)].filter((x) => !/craft-next-check/.test(x[1] ?? "")).map((x) => {
    const span = x[2].match(/^<span>(?:([^<]*?) · )?(?:round|row) (\d+)<\/span><p>([^<]*)<\/p>$/i);
    if (span) return { n: Number(span[2]), section: span[1] ?? null, words: span[3] };
    // The old list: the row's raw words, whose leading "Rnd N" is the only number it shows.
    const raw = x[2].match(/^(?:Row|Rnd|Round)\s+(\d+)/i);
    return { n: raw ? Number(raw[1]) : null, section: null, words: x[2], raw: true };
  });
};
await test("One numbering, whole counter screen (fix round 1): Next rows shows the section's own number and words, never the raw label, beside the Now card", () => {
  const gone = (data) => { // Mark reached on the hand: rounds 16–21 removed, the Check ticked.
    data.items = data.items.filter((item) => !(item.craft_row >= 43 && item.craft_row <= 48));
    data.plain_items[0].is_done = true;
    return data;
  };
  const cases = [
    ["damaged straight piece after Mark reached (labels Rnd 50–55, section 1–6)", gone(mitten()), { n: 1, of: 6, next: [1, 2, 3, 4, 5], label: false }],
    ["damaged straight piece, a round done before it", mitten({ handTicked: 16 }), { n: 17, of: 21, next: [17, 18, 19, 20, 21], label: false }],
    ["straight piece whose labels run on (Rnd 33 for section round 16)", (() => { const d = mitten(); for (const item of d.items) if (item.craft_row >= 28 && item.craft_row <= 48) item.text = item.text.replace(/Rnd \d+/, `Rnd ${item.craft_row - 10}`); return d; })(), { n: 16, of: 21, next: [16, 17, 18, 19, 20], label: false }],
    ["'label' piece", labelled(), { n: 20, of: 45, next: [20, 21, 22, 23, 24], label: true }],
    ["'label' piece after a round done", labelled(3), { n: 21, of: 45, next: [21, 22, 23, 24, 25], label: true }],
    ["after Undo (the stretch is back)", mitten(), { n: 16, of: 21, next: [16, 17, 18, 19, 20], label: false }],
  ];
  for (const [name, data, e] of cases) {
    const html = render(buildCraftView(data));
    assert.deepEqual(big(html), [e.n, e.of], `${name}: Now card`);
    const list = nextList(html);
    assert.deepEqual(list.map((x) => x.n), e.next, `${name}: Next rows numbers`);
    assert.equal(list.some((x) => x.raw), false, `${name}: Next rows is not the raw words`);
    for (const x of list) {
      const lead = x.words.match(/^(?:Row|Rnd|Round)\s+(\d+)/i)?.[1];
      if (e.label) assert.equal(Number(lead), x.n, `${name}: a 'label' row's words carry the pattern number it shows`);
      else assert.equal(lead, undefined, `${name}: no second number in "${x.words}"`);
    }
    assert.equal(new Set(list.filter((x) => x.section !== null).map((x) => x.section)).size <= 1, true, `${name}: other sections are named`);
  }
  // Across a section the row names its section, as the upcoming list does; the <ol> draws no marker of its own.
  const html = render(buildCraftView(mitten({ handTicked: 19 })));
  assert.deepEqual(nextList(html).map((x) => [x.section, x.n]), [[null, 20], [null, 21], ["Top decreases", 1], ["Top decreases", 2], ["Top decreases", 3]]);
  assert.match(readFileSync(fileURLToPath(new URL("../src/components/craft/craft-clay.css", import.meta.url)), "utf8"), /\.craft-inside \.craft-next \{[^}]*list-style: none/, "the <ol> has no second, different number");
});
await test("Mark reached texts (Clay): toast \"Hand reached at 15 rounds\", preview lines, partway line, refusals and Undo refusals", () => {
  assert.equal(K.reachedText(reachPlan), "Hand reached at 15 rounds");
  assert.deepEqual(K.reachPreviewLines(reachPlan, "Top decreases"), [
    "Hand reached at 15 rounds.",
    "Removes rounds 16–21 of Hand (1 plain, 5 marked est.). They were never knitted. Their numbers stay free, so nothing after them moves.",
    "Ticks ‘hand 3 in above the thumb gap’.",
    "Top decreases and every other section are unchanged.",
  ]);
  const partway = { ...reachPlan, partway: true, rows: reachPlan.rows.slice(1) };
  assert.equal(K.reachPreviewLines(partway, "Top decreases")[1], "Round 16 is partly knitted, kept: it stays your place.");
  assert.equal(K.undoRefusalText({ reason: "knitted_since", count: 2, section_name: "Top decreases" }, "round", "reached"), "You've knitted 2 rounds of Top decreases since. Undo those first.");
  assert.equal(K.undoRefusalText({ reason: "already_undone" }, "round", "reached"), "Mark reached was already undone.");
  assert.equal(K.reachRefusalText({ ...reachPlan, offered: false, reason: "stopped", stop: { id: "r46", row: 46, n: 19, text: "knit", reason: "in_sitting" } }), "Mark reached can't remove round 19 of Hand: it is in a saved sitting. Nothing was changed.");
});
await test("Cue (Clay): ruler icon, bold \"Measure\" with the measurement words (no \"Check:\" or \"?\"), outline \"Mark reached\" button; none without a plan", () => {
  const v = buildCraftView({ ...mitten(), reach: reachPlan });
  const html = render(v);
  assert.match(html, /<div class="craft-cue"[^>]*><svg[^>]*><path d="M2 15 15 2l7 7L9 22zM6 11l3 3m0-6 2 2m1-5 3 3"[^>]*><\/path><\/svg><p><b>Measure<\/b><span>Hand 3 in above the thumb gap<\/span><\/p><button type="button" class="craft-cue-btn"[^>]*>[\s\S]*?Mark reached<\/button><\/div>/);
  assert.doesNotMatch(html.match(/<div class="craft-cue"[\s\S]*?<\/div>/)[0], /Check:|\?/);
  assert.doesNotMatch(render(buildCraftView(mitten())), /craft-cue/);
  assert.equal(K.measureWords("Work until cuff measures 4 in"), "Work until cuff measures 4 in");
  assert.equal(K.measureWords("Check: hand 3 in above the thumb gap?"), "hand 3 in above the thumb gap");
});
await test("Mark reached sheet: title \"Mark reached\", the preview lines, Cancel and Mark reached; Undo sheet and label sheet use Clay buttons", () => {
  const html = renderToStaticMarkup(createElement(MarkReachedSheet, { plan: reachPlan, nextSection: "Top decreases", send, onClose() {}, onReached() {} }));
  assert.match(html, /aria-label="Mark reached"/);
  assert.match(html, /<ul class="craft-reach-lines">[\s\S]*Removes rounds 16–21 of Hand[\s\S]*<\/ul>/);
  assert.match(html, />Cancel<\/button>[\s\S]*class="craft-clay-primary"[^>]*>Mark reached<\/button>/);
  const change = { id: "c", kind: "reached", part_id: "m1", section_name: "Hand", created_at: "2026-12-19T17:00:00Z", removed_rows: [{}, {}, {}, {}, {}, {}], check_item: { text: CHECK }, relabels: [] };
  const undo = renderToStaticMarkup(createElement(CounterUndoSheet, { change, word: "round", send, onClose() {}, onDone() {} }));
  assert.match(undo, /aria-label="Undo Mark reached"/);
  assert.match(undo, /class="craft-clay-primary"/);
  const relabelPlan = { status: "ok", project_id: "project", fingerprint: "f", label_mismatches: [], changes: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `r${48 + n}`, part_id: "m1", part_name: "Mitten 1", section_name: "Top decreases", row: 48 + n, n, before: `Rnd ${49 + n} · k2tog`, after: `Rnd ${n} · k2tog`, from_label: `Rnd ${49 + n}`, to_label: `Rnd ${n}` })) };
  const fix = renderToStaticMarkup(createElement(RelabelSheet, { projectId: "project", word: "round", partCount: 1, send, onClose() {}, onFixed() {}, initialPlan: relabelPlan }));
  assert.match(fix, /aria-label="Check round labels"/);
  assert.match(fix, /Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, Rnd 52 → Rnd 3, Rnd 53 → Rnd 4, Rnd 54 → Rnd 5, Rnd 55 → Rnd 6\./);
  assert.match(fix, />Cancel<\/button>[\s\S]*class="craft-clay-primary"[^>]*>Fix labels<\/button>/);
  assert.doesNotMatch(html + undo + fix, /Claude|Anthropic/);
});
await test("⋯ menu: \"Check round labels…\" always for a craft project; \"Undo Mark reached…\" and \"Undo label fix…\" only with a stored change", () => {
  const plain = render(buildCraftView(mitten()));
  assert.match(plain, />Check round labels…</);
  assert.doesNotMatch(plain, /Undo Mark reached…|Undo label fix…/);
  const change = (kind) => ({ id: kind, kind, part_id: "m1", section_name: "Hand", created_at: "2026-12-19T17:00:00Z", removed_rows: [], check_item: null, relabels: [] });
  const both = render(buildCraftView({ ...mitten(), counter_changes: [change("reached"), change("relabel")] }));
  assert.match(both, />Undo Mark reached…</);
  assert.match(both, />Undo label fix…</);
});
await test("Change total is raise-only: the sheet's minimum is the total, it points to Mark reached, and the plan refuses any lowering", () => {
  const v = buildCraftView(mitten());
  const html = renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose() {}, view: v, part: v.active_part, send }));
  assert.match(html, /min="54"/);
  assert.match(html, /class="craft-clay-note"[^>]*>Finished a stretch early\? Use <strong>Mark reached<\/strong> on its measuring step\./);
  assert.doesNotMatch(html, /Last \(est\.\)|take back|renumber/i);
  const lower = A.setTotalPlan([], 54, 48);
  assert.deepEqual([lower.kind, lower.reason], ["refused", "lowering_retired"]);
  assert.deepEqual(A.setTotalPlan([], 54, 56), { kind: "add", total: 56, add: [55, 56] });
  assert.equal(A.setTotalRefusalText("round", lower), A.LOWERING_RETIRED_TEXT);
  assert.equal(typeof A.takeBackPlan, "undefined", "the take-back helper is gone");
  assert.equal(typeof A.lowestTotalPlan, "undefined", "the lowering helper is gone");
  assert.equal(typeof A.renumberRowText, "undefined", "the renumbering helper is gone");
});
await test("Label check texts: every change listed per section, then \"Nothing else changes.\"; nothing to fix says so", () => {
  const plan = { changes: [{ part_name: "Mitten 1", section_name: "Top decreases", from_label: "Rnd 50", to_label: "Rnd 1" }, { part_name: "Mitten 1", section_name: "Top decreases", from_label: "Rnd 51", to_label: "Rnd 2" }], label_mismatches: [] };
  assert.deepEqual(K.relabelPreviewLines(plan, "round", 1), ["Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2.", "Only the number in each label changes. Nothing else changes."]);
  assert.deepEqual(K.relabelPreviewLines({ changes: [], label_mismatches: [] }, "round", 1), ["Every round label already matches its number. Nothing to fix."]);
});
await test("CSS: the Clay tokens are light-dark() in globals.css with the brief's values; craft-clay.css only reads them; craft.css is untouched", () => {
  const globals = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  for (const [name, light, dark] of [["--clay-accent", "#98462d", "#ffb591"], ["--clay-paper", "#f7f2eb", "#271d19"], ["--clay-active", "#f9e8dd", "#50362b"]])
    assert.match(globals, new RegExp(`${name}: light-dark\\(${light}, ${dark}\\);`));
  const css = readFileSync(new URL("../src/components/craft/craft-clay.css", import.meta.url), "utf8");
  assert.match(css, /\.craft-cue \{[^}]*background: var\(--clay-active\); color: var\(--clay-accent\)/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i, "tokens only");
  assert.doesNotMatch(css, /font-size:\s*(9|9\.5|10|10\.5|11|11\.5)px/, "nothing under 12px");
  assert.match(readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8"), /import "\.\/craft-clay\.css";/);
  assert.equal(readFileSync(new URL("../src/components/craft/craft.css", import.meta.url), "utf8").includes("clay"), false, "craft.css is unchanged");
});

console.log(`\nCraft interim: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
