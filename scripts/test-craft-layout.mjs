#!/usr/bin/env node
// Duo layout (Baseline 343e8c6f), rewritten for craft slice 2's frame: the counter screen's CSS/structure contract.
// Offline, no browser, no network. The screen is one viewport high at every size and the page never scrolls. Two panes
// (600 px+, or two side-by-side screen segments) each scroll on their own; on the fold the gap is the hinge; under 600 px
// with no segments one pane shows at a time, in the same place, and the hidden one keeps its scroll and state.
// The real-browser check (screenshots, hinge emulation) is the build's harness + PM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildCraftView } from "../src/lib/craft.ts";
import { CRAFT_TWO_COLUMN_QUERY } from "../src/lib/craft/layout.ts";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}`, e); }
}
const file = (path) => { try { return readFileSync(new URL(`../src/components/craft/${path}`, import.meta.url), "utf8"); } catch { return ""; } };
const css = file("craft-counter.css") + file("craft-pace.css"), sheets = file("craft.css");

/** Top-level blocks of a CSS text: { prelude, body } (comments dropped). */
function blocks(text) {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("{", i);
    if (open < 0) { assert.equal(src.slice(i).trim(), "", `stray text: ${src.slice(i).trim().slice(0, 60)}`); break; }
    let depth = 1, j = open + 1;
    for (; j < src.length && depth; j++) { if (src[j] === "{") depth++; else if (src[j] === "}") depth--; }
    assert.equal(depth, 0, "unbalanced braces");
    out.push({ prelude: src.slice(i, open).trim(), body: src.slice(open + 1, j - 1) });
    i = j;
  }
  return out;
}
/** Rules inside a block body: [{ selectors: string[], decls: Map }] */
function rules(body) {
  return blocks(body).map(({ prelude, body: inner }) => ({
    selectors: prelude.split(/,(?![^(]*\))/).map((s) => s.trim().replace(/\s+/g, " ")),
    decls: new Map(inner.split(/;(?![^(]*\))/).map((d) => d.trim()).filter(Boolean).map((d) => { const k = d.indexOf(":"); return [d.slice(0, k).trim(), d.slice(k + 1).trim().replace(/\s+/g, " ")]; })),
  }));
}
/** Does a media query hold on a screen { width, height, h: horizontal segments }? Only the forms these files use. */
function mediaMatches(prelude, screen) {
  return prelude.replace(/^@media\s+/, "").split(/,(?![^(]*\))/).some((part) => part.split(/\band\b/).every((feature) => {
    const m = feature.trim().match(/^\(\s*([a-z-]+)\s*:\s*([\d.]+)(px)?\s*\)$/);
    if (/prefers-reduced-motion|pointer/.test(feature)) return false;
    assert.ok(m, `media feature not understood: ${feature}`);
    const [, name, value] = m, n = Number(value);
    if (name === "min-width") return screen.width >= n;
    if (name === "max-width") return screen.width <= n;
    if (name === "min-height") return (screen.height ?? 900) >= n;
    if (name === "max-height") return (screen.height ?? 900) <= n;
    if (name === "horizontal-viewport-segments") return (screen.h ?? 1) === n;
    throw new Error(`unknown media feature ${name}`);
  }));
}
/** Every declaration that applies to exactly this selector on a screen, in source order (later wins). */
function applied(screen, selector, text = css) {
  assert.ok(text, "the stylesheet is missing");
  const out = new Map();
  const take = (rule) => { if (rule.selectors.includes(selector)) for (const [k, v] of rule.decls) out.set(k, v); };
  for (const block of blocks(text)) {
    if (block.prelude.startsWith("@media")) { if (mediaMatches(block.prelude, screen)) rules(block.body).forEach(take); }
    else if (!block.prelude.startsWith("@")) rules(`${block.prelude} {${block.body}}`).forEach(take);
  }
  return out;
}
const CLOSED = { width: 390, height: 844 }, SMALL = { width: 320, height: 568 }, TABLET = { width: 768, height: 1024 }, OPEN = { width: 1114, height: 720, h: 2 }, NARROW_OPEN = { width: 560, height: 720, h: 2 }, HALF_OPEN = { width: 880, height: 700, v: 2 };
const ALL = [CLOSED, SMALL, { width: 599 }, { width: 600 }, TABLET, { width: 1024, height: 768 }, { width: 1440, height: 900 }, OPEN, NARROW_OPEN, HALF_OPEN];
const label = (s) => `${s.width}px${s.h ? `, ${s.h} segments` : ""}`;

// ── 1. One query decides one pane or two ─────────────────────────────────────
await test("one pane or two: the stylesheet hides a pane exactly where CRAFT_TWO_COLUMN_QUERY doesn't match (a folded narrow screen shows both)", () => {
  assert.equal(CRAFT_TWO_COLUMN_QUERY, "(min-width: 600px), (horizontal-viewport-segments: 2)");
  for (const screen of ALL) {
    const two = mediaMatches(CRAFT_TWO_COLUMN_QUERY, screen);
    const hidden = applied(screen, ".ck-pane[data-hidden]").get("visibility") === "hidden";
    assert.equal(hidden, !two, label(screen));
    assert.equal(applied(screen, ".ck-tabs .ck-ico").get("display") === "inline-flex", !two, `${label(screen)}: the pattern's ×`);
    assert.equal(applied(screen, ".ck-left .ck-phone").get("display") === "inline-flex", !two, `${label(screen)}: the Pattern button`);
  }
});
await test("no query negates a segments feature (a browser without it would drop the whole phone layout)", () => {
  assert.doesNotMatch(css + sheets, /not\s*\(\s*(?:horizontal|vertical)-viewport-segments/);
});

// ── 2. One viewport high, each pane scrolls on its own ───────────────────────
await test("at every size the page doesn't scroll, the screen is one viewport high and each pane scrolls on its own", () => {
  for (const screen of ALL) {
    for (const root of ["html:has(.craft-main)", "body:has(.craft-main)"]) {
      const d = applied(screen, root);
      assert.deepEqual([d.get("overflow"), d.get("height"), d.get("overscroll-behavior")], ["hidden", "100%", "none"], `${root} ${label(screen)}`);
    }
    const main = applied(screen, ".ck");
    assert.deepEqual([main.get("height"), main.get("overflow"), main.get("display"), main.get("flex-direction")], ["100dvh", "hidden", "flex", "column"]);
    assert.equal(applied(screen, ".ck-header").get("flex"), "0 0 auto", "the header never scrolls");
    const panes = applied(screen, ".ck-panes");
    assert.deepEqual([panes.get("flex"), panes.get("min-height"), panes.get("grid-template-rows")], ["1 1 auto", "0", "minmax(0, 1fr)"]);
    const pane = applied(screen, ".ck-pane");
    assert.deepEqual([pane.get("overflow"), pane.get("overscroll-behavior"), pane.get("-webkit-overflow-scrolling"), pane.get("min-height")], ["auto", "contain", "touch", "0"], label(screen));
  }
  assert.equal(applied(TABLET, ".ck-pace").get("overflow-y"), "auto", "Pace scrolls inside the screen too");
});
await test("the foot (the cue, − / Next / +, the footnote) sticks to the bottom of the left pane, so Next is always in reach; on a very short screen it scrolls with the rest", () => {
  for (const screen of ALL) { const foot = applied(screen, ".ck-foot"); assert.deepEqual([foot.get("position"), foot.get("bottom")], ["sticky", "0"], label(screen)); }
  assert.equal(applied({ width: 740, height: 360 }, ".ck-foot").get("position"), "static");
  assert.match(applied(CLOSED, ".ck-foot").get("padding-bottom"), /env\(safe-area-inset-bottom\)/);
});

// ── 3. Phone: one pane at a time, both kept ──────────────────────────────────
await test("phone: both panes are in the same place and the hidden one is only made invisible, so its scroll, open lines and the timer stay", () => {
  for (const screen of [CLOSED, SMALL]) {
    assert.equal(applied(screen, ".ck-panes").get("grid-template-columns"), "minmax(0, 1fr)");
    assert.equal(applied(screen, ".ck-pane").get("grid-area"), "1 / 1");
    assert.equal(applied(screen, ".ck-pane[data-hidden]").get("display"), undefined, "never display: none (that loses the scroll)");
  }
});

// ── 4. Two panes, and on the fold ────────────────────────────────────────────
await test("two equal panes without segments, centred at 1370 px (half open with stacked screens: the same)", () => {
  for (const screen of [TABLET, HALF_OPEN]) {
    assert.equal(applied(screen, ".ck-panes").get("grid-template-columns"), "minmax(0, 1fr) minmax(0, 1fr)");
    assert.equal(applied(screen, ".ck-panes").get("max-width"), "1370px");
  }
  assert.doesNotMatch(css, /vertical-viewport-segments/);
});
await test("on the fold: each pane fills its own screen and the gap spans the hinge; nothing centres or narrows the split", () => {
  for (const screen of [OPEN, NARROW_OPEN]) {
    const panes = applied(screen, ".ck-panes");
    assert.match(panes.get("grid-template-columns"), /^calc\(env\(viewport-segment-width 0 0, 50vw\) - .*\) calc\(env\(viewport-segment-width 1 0, 50vw\) - .*\)$/);
    assert.equal(panes.get("gap"), "calc(env(viewport-segment-left 1 0, 50vw) - env(viewport-segment-right 0 0, 50vw) + 16px)");
    assert.deepEqual([panes.get("max-width"), panes.get("margin")], ["none", "0"]);
    // The columns' own inset (the page padding + 8 px each side of the hinge) adds up to the segment.
    assert.match(panes.get("padding"), /max\(var\(--ck-pad\), env\(safe-area-inset-left\)\)$/);
    assert.equal(applied(screen, ".ck-pane").get("grid-area"), "auto", "side by side, even narrower than 600 px");
  }
});
await test("on the fold: dialogs and sheets open in the left screen, never across the hinge", () => {
  const dialog = applied(OPEN, ".ck-dialog");
  assert.match(dialog.get("max-width"), /^calc\(env\(viewport-segment-width 0 0, 50vw\) - /);
  assert.match(dialog.get("margin-left"), /env\(viewport-segment-width 0 0, 50vw\)/);
  const sheet = 'body:has(.craft-main) > [role="dialog"][aria-modal="true"]';
  assert.equal(applied(OPEN, sheet, sheets).get("justify-content"), "flex-start");
  assert.match(applied(OPEN, `${sheet} > [tabindex="-1"]`, sheets).get("max-width"), /^calc\(env\(viewport-segment-width 0 0, 50vw\) - /);
  assert.equal(applied(TABLET, sheet, sheets).size, 0, "the 50/50 fallback leaves sheets as they are");
  assert.equal(applied(TABLET, ".ck-dialog").get("margin-left"), undefined);
});
await test("S2C on the fold: Pace puts the gifts on the left screen and one project's details on the right, each scrolling on its own; its message stays on the left", () => {
  const pace = applied(OPEN, ".ck-pace-in"), panes = applied(OPEN, ".ck-panes");
  assert.deepEqual([pace.get("display"), pace.get("grid-template-columns"), pace.get("gap"), pace.get("max-width"), pace.get("margin")], ["grid", panes.get("grid-template-columns"), panes.get("gap"), "none", "0"]);
  assert.deepEqual([applied(OPEN, ".ck-pace").get("overflow"), applied(OPEN, ".pg-all").get("overflow-y"), applied(OPEN, ".pg-one").get("overflow-y")], ["hidden", "auto", "auto"]);
  assert.match(applied(OPEN, ".ck-pace-note").get("max-width"), /^calc\(env\(viewport-segment-width 0 0, 50vw\) - 32px\)$/);
  assert.match(applied(OPEN, ".ck-pace-note").get("left"), /viewport-segment-width 0 0, 50vw\) \/ 2/);
  for (const screen of [TABLET, CLOSED]) assert.deepEqual([applied(screen, ".ck-pace-in").get("display"), applied(screen, ".ck-pace-in").get("max-width")], [undefined, "1180px"], "one page elsewhere");
});
await test("the counter's CSS: Clay tokens only, 12 px floor, no outline removal", () => {
  assert.ok(css);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  for (const size of css.matchAll(/font(?:-size)?: [^;]*?(\d+)px/g)) assert.ok(Number(size[1]) >= 12, size[0]);
  // A card's Details draws its focus ring round the whole card instead; the heading only takes focus from that tap.
  assert.match(css, /\.pg-more:focus-visible::after \{ outline: 3px solid var\(--clay-focus\)/);
  assert.doesNotMatch(css.replace(/\.ck-pace \.pg-more:focus-visible \{ outline: 0; \}|\.pg-one-title h2:focus \{ outline: 0; \}/g, ""), /outline: none|outline: 0/);
});

// ── 5. Structure ─────────────────────────────────────────────────────────────
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (url.startsWith("file:") && url.endsWith(".tsx")) {
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
} });
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const rows = (id, total, done) => Array.from({ length: total }, (_, i) => ({ id: `${id}-${i + 1}`, craft_part_id: id, craft_row: i + 1, text: `Row ${i + 1}`, is_done: i < done, completed_at: i < done ? "2026-11-07T18:00:00Z" : null }));
const view = buildCraftView({ project: { id: "project", name: "Sweater" }, craft_project: { craft: "knit", gear: "US 7", active_part_id: null },
  parts: [{ id: "Yoke", name: "Yoke", total_rows: 60, row_word: "row", sort_order: 0, quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: null }],
  items: rows("Yoke", 60, 12), segments: [], sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-04T18:00:00Z" });
const html = renderToStaticMarkup(createElement(CraftScreen, { view }));
await test("structure: the screen carries craft-main; the header, then the two panes; the left one ends with the cue, the buttons and the footnote", () => {
  assert.match(html, /^<main class="ck craft-main" data-view="counter"><header class="ck-header">/);
  const at = (needle) => { const i = html.indexOf(needle); assert.ok(i >= 0, `missing ${needle}`); return i; };
  const order = [at('<header class="ck-header">'), at("</header>"), at('<div class="ck-panes">'), at('<section class="ck-pane ck-left"'), at('class="ck-top"'), at('class="ck-counter"'), at('class="ck-foot"'), at('class="ck-cue"'), at('class="ck-actions"'), at('class="ck-footnote"'), at('<aside class="ck-pane ck-right"')];
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});
await test("structure: on a phone the counter shows first; the pattern pane is there, hidden, with its × back to the counter", () => {
  assert.match(html, /<section class="ck-pane ck-left" aria-label="[^"]*">/);
  assert.match(html, /<aside class="ck-pane ck-right" aria-label="Pattern and notes" data-hidden="">/);
  assert.match(html, /<button type="button" class="ck-phone"/);
  assert.match(html, /class="ck-ico" aria-label="Back to counter"/);
});

// ── 6. Unfolding brings a scrolled page back to the top ──────────────────────
await test("watchTwoColumn: turning two-column scrolls a scrolled page to the top; one column is left alone; cleanup unhooks", async () => {
  const { watchTwoColumn, CRAFT_TWO_COLUMN_QUERY } = await import("../src/lib/craft/layout.ts");
  let listener = null, removed = false;
  const query = { matches: false, addEventListener: (type, fn) => { assert.equal(type, "change"); listener = fn; }, removeEventListener: (type, fn) => { removed = fn === listener; } };
  const calls = [];
  const win = { scrollY: 640, matchMedia: (q) => { assert.equal(q, CRAFT_TWO_COLUMN_QUERY); return query; }, scrollTo: (x, y) => { calls.push([x, y]); win.scrollY = y; } };
  const stop = watchTwoColumn(win);
  assert.deepEqual(calls, [], "one column: the page keeps its scroll");
  query.matches = true; listener();
  assert.deepEqual(calls, [[0, 0]], "unfolded: back to the top");
  listener();
  assert.deepEqual(calls, [[0, 0]], "already at the top: no extra scroll");
  stop();
  assert.equal(removed, true);
  assert.doesNotThrow(() => watchTwoColumn({ scrollY: 0, scrollTo() {} })(), "no matchMedia (old browser): a no-op");
});
await test("CraftScreen hooks watchTwoColumn once on mount", () => {
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /import \{ [^}]*\bwatchTwoColumn \} from "@\/lib\/craft\/layout";/);
  assert.match(screen, /useEffect\(\(\) => watchTwoColumn\(window\), \[\]\);/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
