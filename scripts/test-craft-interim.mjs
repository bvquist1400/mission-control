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
const { ChangeTotalSheet, MarkReachedSheet, CounterUndoSheet, RelabelSheet, LogSittingSheet, UndoRowsSheet, FixCountSheet } = await import("../src/components/craft/CraftSheets.tsx");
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
  return [...list.matchAll(/<li((?: [a-z-]+="[^"]*")*)>([\s\S]*?)<\/li>/g)].filter((x) => !/craft-next-check/.test(x[1] ?? "")).map((x) => {
    // Slice 1 fix round 1 (item 9): a new section's name is on a line of its own above its first row, not in the label.
    const span = x[2].match(/^(?:<b class="craft-then-sec">([^<]*)<\/b>)?<span>(?:([^<]*?) · )?(?:round|row) (\d+)<\/span><p>([^<]*)<\/p>$/i);
    if (span) return { n: Number(span[3]), section: span[1] ?? span[2] ?? null, words: span[4] };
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
  // Across a section the list names the new section, as the upcoming list does; the <ol> draws no marker of its own.
  // Slice 1 fix round 1 (item 9): the name is on its own line above the section's first row, once.
  const html = render(buildCraftView(mitten({ handTicked: 19 })));
  assert.deepEqual(nextList(html).map((x) => [x.section, x.n]), [[null, 20], [null, 21], ["Top decreases", 1], [null, 2], [null, 3]]);
  assert.match(readFileSync(fileURLToPath(new URL("../src/components/craft/craft-clay.css", import.meta.url)), "utf8"), /\.craft-inside \.craft-next \{[^}]*list-style: none/, "the <ol> has no second, different number");
});
/** Hand kept as the pattern's numbers: labels Rnd 18–38 on the Hand's 21 rows, the stored choice 'pattern' from 18 (fix round 2, item 1). */
function kept() {
  const d = mitten();
  for (const item of d.items) if (item.craft_row >= 28 && item.craft_row <= 48) item.text = item.text.replace(/Rnd \d+/, `Rnd ${item.craft_row - 10}`);
  d.section_starts = [{ part_id: "m1", segment_id: "hand", task_id: null, start_number: 18, numbering: "pattern" }];
  return d;
}
const plain = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
await test("Item 1: a kept section shows the pattern's number everywhere on the screen (Now, upcoming, Next rows, Round done, the band), read from the stored choice only", () => {
  const v = buildCraftView(kept());
  assert.deepEqual([v.active_part.section.name, v.active_part.section.n, v.active_part.section.of, v.active_part.row_label], ["Hand", 33, 38, "Hand · Round 33 of 38"]);
  const html = render(v);
  assert.deepEqual(big(html), [33, 38]);
  assert.deepEqual([...card(html).matchAll(/<li><span>(?:[^<·]+ · )?round (\d+)<\/span>/g)].map((m) => Number(m[1])).slice(0, 3), [34, 35, 36]);
  assert.match(html, /<small>round 33 → 34<\/small>/);
  assert.deepEqual(nextList(html).map((x) => x.n), [33, 34, 35, 36, 37]);
  assert.doesNotMatch(card(html), /Rnd \d+/, "no second number beside the section's");
  assert.deepEqual([v.row_numbers[28].n, v.row_numbers[43].n, v.row_numbers[48].n, v.row_numbers[49].n], [18, 33, 38, 1], "other sections still count from 1");
  // The stored choice decides, never the words: the same words with the choice 'counted' (or no stored row) count from 1.
  const same = kept(); same.section_starts[0].numbering = "counted";
  assert.deepEqual(big(render(buildCraftView(same))), [16, 21]);
  const none = kept(); delete none.section_starts;
  assert.deepEqual(big(render(buildCraftView(none))), [16, 21]);
  // The default for a section with no stored choice is counted: Brent's mittens still read "Top decreases · Round 1 of 6".
  const top = buildCraftView(mitten({ handTicked: 21 }));
  assert.deepEqual([top.active_part.section.name, top.active_part.section.n, top.active_part.section.of], ["Top decreases", 1, 6]);
  // A scarf chunk kept at Row 119: the piece's rows 1–10 are the chunk, labels Row 119–128.
  const scarf = { ...mitten(), parts: [{ ...mitten().parts[0], id: "sc", name: "Scarf", total_rows: 10, row_word: "row", row_numbering: "straight" }], segments: [{ id: "chunk", part_id: "sc", task_id: "chunk", name: "Chunk", from_row: 1, to_row: 10, sort_order: 0, close_check: false }],
    craft_project: { craft: "knit", gear: null, active_part_id: "sc" }, plain_items: [], task_titles: [{ id: "chunk", title: "Scarf · Chunk" }],
    items: Array.from({ length: 10 }, (_, i) => ({ id: `sc${i + 1}`, craft_part_id: "sc", craft_row: i + 1, task_id: "chunk", text: `Row ${i + 119} · knit`, is_done: false, completed_at: null })),
    section_starts: [{ part_id: "sc", segment_id: "chunk", task_id: null, start_number: 119, numbering: "pattern" }] };
  const sv = buildCraftView(scarf);
  assert.deepEqual(big(render(sv)), [119, 128]);
  assert.match(plain(card(render(sv))), /row 119 of 128|Now · row 119/i);
});
await test("Item 2: Undo rows, Fix count, Log sitting and the toasts' words name the same section and row as Now (Hand · Round 33), never the piece's row 43", () => {
  for (const [name, data, here, before] of [["kept", kept(), "Hand · Round 33", "Hand · Round 32"], ["counted", mitten(), "Hand · Round 16", "Hand · Round 15"]]) {
    const v = buildCraftView(data);
    const props = { open: true, onClose() {}, view: v, part: v.active_part, send };
    const log = plain(renderToStaticMarkup(createElement(LogSittingSheet, props)));
    assert.match(log, new RegExp(`Partway through ${here.replace(" · R", " r")}`), `${name}: Log sitting`);
    assert.match(log, new RegExp(`Last full round finished 0 rounds this sitting`));
    assert.match(log, new RegExp(`${before} .*${here}`), `${name}: Log sitting picker names the sections`);
    const undo = plain(renderToStaticMarkup(createElement(UndoRowsSheet, props)));
    assert.match(undo, new RegExp(`Go back to ${before}`), `${name}: Undo rows`);
    assert.match(undo, new RegExp(`unticks ${before.replace(" · R", " r")}`), `${name}: Undo rows unticks`);
    assert.match(undo, new RegExp(`${before} next\\.`), `${name}: Undo rows summary`);
    const fix = plain(renderToStaticMarkup(createElement(FixCountSheet, props)));
    assert.match(fix, new RegExp(`Now on ${here}\\.`), `${name}: Fix count`);
    for (const html of [log, undo, fix]) assert.doesNotMatch(html, /\b(round|row) (4[0-9]|5[0-4])\b/i, `${name}: no part-wide row number (43 …) in a sheet that names sections`);
  }
});
await test("Item 2: the Now card's band names the section only (no \"42 of 54 rounds ticked\"); the whole-piece history is labelled", () => {
  const html = render(buildCraftView(mitten()));
  assert.match(card(html), /<p class="craft-pf-band"><strong>Hand<\/strong><\/p>/);
  assert.doesNotMatch(card(html), /of 54 rounds ticked|rounds? ticked/);
  const finished = render(buildCraftView(mitten({ handTicked: 21 })));
  assert.doesNotMatch(card(finished), /rounds ticked/);
  const withHistory = render(buildCraftView({ ...mitten(), sessions: [{ id: "x", session_date: "2026-12-18", created_at: "2026-12-18T21:00:00Z", minutes: 60, note: null, exclude_from_stats: false }], session_items: [] }));
  assert.match(withHistory, /Recent sittings<\/h2><p class="craft-meta craft-wholepiece">Whole-piece history/);
});
await test("Item 4: \"−\" is disabled at the minimum and enabled above it; the CSS dims it", () => {
  const v = buildCraftView(mitten());
  const html = renderToStaticMarkup(createElement(ChangeTotalSheet, { open: true, onClose() {}, view: v, part: v.active_part, send }));
  assert.match(html, /<button type="button" aria-label="Total rounds: 1 less" disabled="">−<\/button>/);
  assert.doesNotMatch(html.match(/aria-label="Total rounds: 1 more"[^>]*>/)[0], /disabled/);
  const css = readFileSync(new URL("../src/components/craft/craft-clay.css", import.meta.url), "utf8");
  assert.match(css, /\.craft-stepper button:disabled \{[^}]*opacity: \.\d+/);
  assert.match(readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8"), /disabled=\{value !== null && value <= min\}/);
});
await test("Mark reached texts (Clay, item 5): toast \"Hand reached at 15 rounds\"; the question \"15 rounds recorded. Remove rounds 16–21?\" has no success words; refusals and Undo refusals", () => {
  assert.equal(K.reachedText(reachPlan), "Hand reached at 15 rounds");
  const lines = K.reachPreviewLines(reachPlan, "Top decreases");
  assert.deepEqual(lines, [
    "15 rounds recorded. Remove rounds 16–21?",
    "Hand: they were never knitted (1 plain, 5 marked est.). Their numbers stay free, so nothing after them moves.",
    "Ticks ‘hand 3 in above the thumb gap’.",
    "Top decreases and every other section are unchanged.",
  ]);
  assert.doesNotMatch(lines.join(" "), /reached at|Hand reached/i, "success words are the toast's only");
  const partway = { ...reachPlan, partway: true, rows: reachPlan.rows.slice(1) };
  const pw = K.reachPreviewLines(partway, "Top decreases");
  assert.equal(pw[0], "15 rounds recorded. Keep Round 16 in progress and remove rounds 17–21?");
  assert.equal(pw[1], "Round 16 is partly knitted, kept: it stays your place.");
  assert.equal(K.reachPreviewLines({ ...reachPlan, section: { ...reachPlan.section, ticked: 1 }, rows: [reachPlan.rows[5]] })[0], "1 round recorded. Remove round 21?");
  assert.equal(K.undoRefusalText({ reason: "knitted_since", count: 2, section_name: "Top decreases" }, "round", "reached"), "You've knitted 2 rounds of Top decreases since. Undo those first.");
  assert.equal(K.undoRefusalText({ reason: "already_undone" }, "round", "reached"), "Mark reached was already undone.");
  // After a raise the refusal says the total changed, never that rounds were ticked or saved (round 2).
  assert.equal(K.undoRefusalText({ reason: "total_changed", total: 56, was: 54 }, "round", "reached"), "The total changed since (now 56 rounds, was 54), so Mark reached can't be undone. Nothing was changed.");
  assert.doesNotMatch(K.undoRefusalText({ reason: "changed_since" }, "round", "reached"), /ticked|saved/);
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
/** A two-section plan as craft_relabel_preview returns it: Top decreases (damaged "Rnd 50–55", fix only), Hand (labels run on from 28, fix or keep), Gusset (a range row: neither). */
const sec = (o) => ({ key: `s:${o.id}`, part_id: "m1", part_name: "Mitten 1", segment_id: o.id, task_id: o.id, first_row: 1, numbering: "counted", start_number: 1, state: "offer", has_range: false, first_label: null, last_label: null, fingerprint: `fp-${o.id}`,
  fix: { available: true, reason: null, changes: [] }, keep: { available: false, reason: "not_in_order", start: null, last: null }, ...o });
const topFix = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `r${48 + n}`, row: 48 + n, n, before: `Rnd ${49 + n} · k2tog`, after: `Rnd ${n} · k2tog`, from_label: `Rnd ${49 + n}`, to_label: `Rnd ${n}` }));
const handFix = [1, 2, 3].map((n) => ({ id: `h${n}`, row: 27 + n, n, before: `Rnd ${n + 17} · knit`, after: `Rnd ${n} · knit`, from_label: `Rnd ${n + 17}`, to_label: `Rnd ${n}` }));
const relabelPlan = { status: "ok", project_id: "project", label_mismatches: [], fingerprint: "f", sections: [
  sec({ id: "top", section_name: "Top decreases", count: 6, first_label: 50, last_label: 55, fix: { available: true, reason: null, changes: topFix } }),
  sec({ id: "hand", section_name: "Hand", count: 21, start_number: 18, first_label: 18, last_label: 38, fix: { available: true, reason: null, changes: handFix }, keep: { available: true, reason: null, start: 18, last: 38 } }),
  sec({ id: "gus", section_name: "Thumb gusset", count: 17, has_range: true, fix: { available: false, reason: "range", changes: [] }, keep: { available: false, reason: "range", start: null, last: null } }),
  sec({ id: "cuff", section_name: "Cuff", count: 10, state: "kept", numbering: "pattern", start_number: 1, fix: { available: false, reason: "pattern_stored", changes: [] }, keep: { available: false, reason: "pattern_stored", start: null, last: null } }),
] };
await test("Sheets: Mark reached head line; Undo sheet is a per-section list with Clay buttons; label sheet per section, nothing preselected", () => {
  const html = renderToStaticMarkup(createElement(MarkReachedSheet, { plan: reachPlan, nextSection: "Top decreases", send, onClose() {}, onReached() {} }));
  assert.match(html, /aria-label="Mark reached"/);
  assert.match(html, /<p class="craft-reach-head">15 rounds recorded\. Remove rounds 16–21\?<\/p>/);
  assert.match(html, />Cancel<\/button>[\s\S]*class="craft-clay-primary"[^>]*>Mark reached<\/button>/);
  const change = { id: "c", kind: "reached", part_id: "m1", section_name: "Hand", section_key: null, count: 6, created_at: "2026-12-19T17:00:00Z", removed_rows: [{}, {}, {}, {}, {}, {}], check_item: { text: CHECK }, relabels: [] };
  const undo = renderToStaticMarkup(createElement(CounterUndoSheet, { kind: "reached", changes: [change], word: "round", send, onClose() {}, onDone() {} }));
  assert.match(undo, /aria-label="Undo Mark reached"/);
  assert.match(undo, /class="craft-clay-primary"/);
  const two = renderToStaticMarkup(createElement(CounterUndoSheet, { kind: "relabel", changes: [{ ...change, id: "a", kind: "relabel", section_name: "Top decreases", count: 6 }, { ...change, id: "b", kind: "relabel", section_name: "Hand", count: 3 }], word: "round", send, onClose() {}, onDone() {} }));
  assert.equal([...two.matchAll(/class="craft-clay-primary"/g)].length, 2, "one Undo per section");
  assert.match(two, /<strong>Top decreases<\/strong>/);
  assert.match(two, /<strong>Hand<\/strong>/);
  const fix = renderToStaticMarkup(createElement(RelabelSheet, { projectId: "project", word: "round", partCount: 1, send, onClose() {}, onFixed() {}, initialPlan: relabelPlan }));
  assert.match(fix, /aria-label="Check round labels"/);
  assert.doesNotMatch(fix, /checked=""/, "nothing is preselected");
  assert.match(fix, /<legend>Top decreases<\/legend>/);
  assert.match(fix, /Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, Rnd 52 → Rnd 3, Rnd 53 → Rnd 4, Rnd 54 → Rnd 5, Rnd 55 → Rnd 6\./);
  assert.match(fix, /Fix labels/);
  assert.match(fix, /Keep the pattern&#x27;s numbers/);
  assert.match(fix, /<legend>Hand<\/legend>/);
  assert.match(fix, /Keeps 18–38 as this section&#x27;s round numbers \(Round 18 to Round 38\)\. No words change\./);
  // Range section: one line why, neither choice.
  const gus = fix.match(/<fieldset[^>]*><legend>Thumb gusset<\/legend>[\s\S]*?<\/fieldset>/)[0];
  assert.doesNotMatch(gus, /type="checkbox"/, "a range section offers neither choice");
  assert.match(gus, /Not offered: it has a range row/);
  assert.match(fix, /Cuff: keeping the pattern&#x27;s numbers \(1–10\)/, "a kept section is listed read-only");
  assert.match(fix, /<button type="submit" class="craft-clay-primary" disabled=""[^>]*>Pick a choice<\/button>/, "no choice, no button");
  // With one pick per section the button says so; picking Keep on Hand and Fix on Top decreases are different sections.
  const picked = renderToStaticMarkup(createElement(RelabelSheet, { projectId: "project", word: "round", partCount: 1, send, onClose() {}, onFixed() {}, initialPlan: relabelPlan, initialChoices: { "m1|s:top": "fix", "m1|s:hand": "keep" } }));
  assert.match(picked, /Apply 2 choices/);
  assert.equal([...picked.matchAll(/checked=""/g)].length, 2);
  assert.doesNotMatch(html + undo + two + fix + picked, /Claude|Anthropic/);
});
await test("⋯ menu: \"Check round labels…\" always for a craft project; each Undo only with a stored change of its kind", () => {
  const plain = render(buildCraftView(mitten()));
  assert.match(plain, />Check round labels…</);
  assert.doesNotMatch(plain, /Undo Mark reached…|Undo label fix…|Undo kept numbers…/);
  const change = (kind) => ({ id: kind, kind, part_id: "m1", section_name: "Hand", section_key: "s:hand", created_at: "2026-12-19T17:00:00Z", removed_rows: [], check_item: null, relabels: [], numbers: null });
  const all = render(buildCraftView({ ...mitten(), counter_changes: [change("reached"), change("relabel"), change("numbers")] }));
  assert.match(all, />Undo Mark reached…</);
  assert.match(all, />Undo label fix…</);
  assert.match(all, />Undo kept numbers…</);
  const some = render(buildCraftView({ ...mitten(), counter_changes: [change("relabel")] }));
  assert.doesNotMatch(some, /Undo kept numbers…|Undo Mark reached…/);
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
await test("Label check texts (per section): fix lines one by one, keep line, reasons, kept read-only, nothing to fix", () => {
  const [top, hand, gus] = relabelPlan.sections;
  assert.equal(K.relabelFixLine(top, 1), "Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, Rnd 52 → Rnd 3, Rnd 53 → Rnd 4, Rnd 54 → Rnd 5, Rnd 55 → Rnd 6.");
  assert.equal(K.relabelFixLine(top, 2), "Mitten 1 · Top decreases: Rnd 50 → Rnd 1, Rnd 51 → Rnd 2, Rnd 52 → Rnd 3, Rnd 53 → Rnd 4, Rnd 54 → Rnd 5, Rnd 55 → Rnd 6.");
  assert.equal(K.relabelKeepLine(hand, "round"), "Keeps 18–38 as this section's round numbers (Round 18 to Round 38). No words change.");
  assert.match(K.relabelWhyNot("range", "round"), /^Not offered: it has a range row/);
  assert.match(K.relabelWhyNot("not_in_order", "round"), /labels don't run on one after another/);
  assert.equal(K.relabelWhyNot("pattern_stored", "round"), null);
  assert.deepEqual(K.relabelPreviewLines({ ...relabelPlan, sections: [] }, "round", 1), ["Every round label already matches its number. Nothing to fix."]);
  assert.equal(gus.keep.available, false);
});
await test("Fix round 3 (item 4): a numbering-only change on another screen (same row, total and timer) makes an open sheet show the stale notice and \"Use the new count\"", () => {
  const countedData = kept(); countedData.section_starts[0].numbering = "counted";
  const counted = A.sheetFactsOf(buildCraftView(countedData)), pattern = A.sheetFactsOf(buildCraftView(kept()));
  assert.deepEqual([counted.current_row, counted.total, counted.timer_version], [pattern.current_row, pattern.total, pattern.timer_version], "only the numbering differs");
  assert.equal(A.sheetChangeText(counted, counted), null, "nothing changed: no notice");
  assert.match(A.sheetChangeText(counted, pattern) ?? "", /changed on another screen \(now Hand round 33\)\. Check and save again\./, "Keep on another screen");
  assert.match(A.sheetChangeText(pattern, counted) ?? "", /changed on another screen \(now Hand round 16\)\. Check and save again\./, "Undo kept numbers on another screen");
  // Another section of the same piece kept (Top decreases 50–55): the place still reads Hand round 16, but the rows a sheet
  // lists by name (its row picker) now read differently, so the sheet is stale too.
  const topKept = mitten(); topKept.section_starts = [{ part_id: "m1", segment_id: "top", task_id: null, start_number: 50, numbering: "pattern" }];
  const plainFacts = A.sheetFactsOf(buildCraftView(mitten())), topFacts = A.sheetFactsOf(buildCraftView(topKept));
  assert.equal(plainFacts.place, topFacts.place);
  assert.match(A.sheetChangeText(plainFacts, topFacts) ?? "", /changed on another screen/);
  // The sheets' wiring: the same notice is what useSheetSnapshot shows, and its button becomes "Use the new count".
  const sheets = readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8");
  assert.match(sheets, /const changed = sheetChangeText\(before, sheetFactsOf\(view\), use\);/);
  assert.match(sheets, /const CHANGED_LABEL = "Use the new count";/);
});
await test("Fix round 3 (item 3): a commit refused as stale (a section already applied from another screen) keeps the sheet open with the stale notice and the fresh preview, nothing picked; a duplicate is saved quietly", () => {
  assert.equal(typeof K.relabelCommitOutcome, "function", "the sheet's reply rule is a pure helper");
  const fresh = { ...relabelPlan, sections: relabelPlan.sections.map((s) => (s.segment_id === "hand" ? { ...s, state: "kept", numbering: "pattern", fix: { available: false, reason: "pattern_stored", changes: [] }, keep: { available: false, reason: "pattern_stored", start: null, last: null } } : s)) };
  const error = "Not saved: a label or a section changed on another screen. Nothing was changed; check the new preview.";
  const stale = K.relabelCommitOutcome({ ok: false, status: 409, body: { error, reason: "stale", result: { status: "stale", plan: fresh } }, error });
  assert.deepEqual([stale.kind, stale.notice, stale.plan], ["stale", error, fresh]);
  assert.deepEqual(K.relabelCommitOutcome({ ok: true, status: 200, body: { result: { status: "duplicate", change_ids: ["a"] }, duplicate: true }, error: null }).kind, "saved");
  assert.deepEqual(K.relabelCommitOutcome({ ok: true, status: 200, body: { result: { status: "ok", changes: [] } }, error: null }).kind, "saved");
  const other = K.relabelCommitOutcome({ ok: false, status: 409, body: { error: "busy", reason: "busy" }, error: "busy" });
  assert.deepEqual([other.kind, other.error], ["error", "busy"]);
  // The sheet with that outcome: the notice (the existing stale-notice line), the fresh plan (Hand now kept, read-only),
  // nothing picked, and a pick can be applied (the notice does not lock the button the way an error does).
  const html = renderToStaticMarkup(createElement(RelabelSheet, { projectId: "project", word: "round", partCount: 1, send, onClose() {}, onFixed() {}, initialPlan: fresh, initialNotice: error }));
  assert.match(html, /<p class="craft-sheet-warn craft-sheet-changed" role="status">Not saved: a label or a section changed on another screen\. Nothing was changed; check the new preview\.<\/p>/);
  assert.match(html, /Hand: keeping the pattern&#x27;s numbers/);
  assert.doesNotMatch(html, /<legend>Hand<\/legend>/);
  assert.doesNotMatch(html, /checked=""/, "nothing is picked after a refusal");
  const picked = renderToStaticMarkup(createElement(RelabelSheet, { projectId: "project", word: "round", partCount: 1, send, onClose() {}, onFixed() {}, initialPlan: fresh, initialNotice: error, initialChoices: { "m1|s:top": "fix" } }));
  assert.match(picked, /<button type="submit" class="craft-clay-primary"(?! disabled)[^>]*>Apply this choice<\/button>/);
  const sheets = readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8");
  assert.match(sheets, /relabelCommitOutcome\(reply\)/, "the sheet uses the helper");
});
await test("CSS: the Clay tokens are light-dark() in globals.css with the brief's values; craft-clay.css only reads them; craft.css is untouched", () => {
  const globals = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  for (const [name, light, dark] of [["--clay-accent", "#98462d", "#ffb591"], ["--clay-paper", "#f7f2eb", "#271d19"], ["--clay-active", "#f9e8dd", "#50362b"]])
    assert.match(globals, new RegExp(`${name}: light-dark\\(${light}, ${dark}\\);`));
  const css = readFileSync(new URL("../src/components/craft/craft-clay.css", import.meta.url), "utf8");
  assert.match(css, /\.craft-cue \{[^}]*background: var\(--clay-active\); color: var\(--clay-accent\)/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i, "tokens only");
  // Fix round 3 (item 5): Clay's tokens only (and the app's fonts), never the app palette (--stroke, --panel, --background …).
  const tokens = [...css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]);
  assert.deepEqual([...new Set(tokens.filter((t) => !/^--(clay|font)-/.test(t)))], [], "only --clay-* colour tokens");
  assert.match(css, /\.craft-rowpick \.craft-stepper select \{[^}]*var\(--clay-/, "the row picker uses Clay tokens");
  assert.doesNotMatch(css, /font-size:\s*(9|9\.5|10|10\.5|11|11\.5)px/, "nothing under 12px");
  assert.match(readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8"), /import "\.\/craft-clay\.css";/);
  assert.equal(readFileSync(new URL("../src/components/craft/craft.css", import.meta.url), "utf8").includes("clay"), false, "craft.css is unchanged");
});

console.log(`\nCraft interim: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
