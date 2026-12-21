#!/usr/bin/env node
// Duo layout (Baseline 343e8c6f): the craft screen's CSS/structure contract. Offline, no browser, no network.
// Two columns (600 px+, or two side-by-side screen segments) = a screen one viewport high, two columns that scroll on
// their own, the timer + Row done bar pinned in the left column; on the fold the split sits on the hinge; under 600 px
// with no segments nothing changes. The real-browser check (screenshots, hinge emulation) is the build's harness + PM.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildCraftView } from "../src/lib/craft.ts";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}`, e); }
}

const css = readFileSync(new URL("../src/components/craft/craft.css", import.meta.url), "utf8");
const MARK = "\n/* ── Duo layout";
// craft.css as it was at e1f4988 (Ravelry 1/4, live 12/4): the Duo block is appended after it, nothing above it moves.
const BASE_SHA256 = "377d90d400ecd2814f303f69cacbd286cf4359c8dda7e67b5d1de846f440b0e8";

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
/** A media prelude for a screen: { width, h: horizontal segments, v: vertical segments }. Only the forms craft.css uses. */
function mediaMatches(prelude, screen) {
  const query = prelude.replace(/^@media\s+/, "");
  return query.split(/,(?![^(]*\))/).some((part) => part.split(/\band\b/).every((feature) => {
    const m = feature.trim().match(/^\(\s*([a-z-]+)\s*:\s*(\d+)(px)?\s*\)$/);
    assert.ok(m, `media feature not understood: ${feature}`);
    const [, name, value] = m, n = Number(value);
    if (name === "min-width") return screen.width >= n;
    if (name === "horizontal-viewport-segments") return (screen.h ?? 1) === n;
    if (name === "vertical-viewport-segments") return (screen.v ?? 1) === n;
    throw new Error(`unknown media feature ${name}`);
  }));
}
const duoText = css.slice(css.indexOf(MARK));
const duo = () => { assert.ok(css.includes(MARK), "the Duo layout block is missing from craft.css"); return blocks(duoText); };
/** Every declaration that applies to a selector on a screen, in source order (later wins), from the Duo block. */
function applied(screen, selector) {
  const out = new Map();
  for (const block of duo()) if (block.prelude.startsWith("@media") && mediaMatches(block.prelude, screen))
    for (const rule of rules(block.body)) if (rule.selectors.includes(selector)) for (const [k, v] of rule.decls) out.set(k, v);
  return out;
}
const CLOSED = { width: 375 }, NARROW_TABLET = { width: 599 }, TABLET = { width: 768 }, OPEN = { width: 880, h: 2 }, HALF_OPEN = { width: 880, v: 2 };

// ── 1. Nothing moved for one column (the Duo closed) ─────────────────────────
await test("one column unchanged: craft.css up to the Duo block is byte-for-byte e1f4988's file", () => {
  const at = css.indexOf(MARK);
  assert.ok(at > 0, "Duo block missing");
  const base = css.slice(0, at);
  assert.equal(createHash("sha256").update(base).digest("hex"), BASE_SHA256);
});
await test("one column unchanged: every Duo rule is inside a media query, and none matches under 600 px without segments", () => {
  const list = duo();
  assert.ok(list.length >= 3, "expected the foot rule, the two-column block and the fold block");
  // The one rule outside a media query gives the foot wrapper no box, so in one column the bar is sticky in the column as before.
  const loose = list.filter((block) => !block.prelude.startsWith("@media"));
  assert.deepEqual(loose.map((block) => [block.prelude, block.body.trim()]), [[".craft-foot", "display: contents;"]]);
  for (const screen of [CLOSED, NARROW_TABLET, { width: 320 }]) for (const block of list.filter((b) => b.prelude.startsWith("@media"))) assert.equal(mediaMatches(block.prelude, screen), false, `${block.prelude} applies at ${screen.width}px`);
});
await test("one column unchanged: the sticky bar, the scroll margins and today's 600 px rules are still in the base CSS", () => {
  assert.match(css, /\.craft-s2 \{ position: sticky; bottom: 0; z-index: 5;[^}]*env\(safe-area-inset-bottom\)/);
  // One column only: 196 px clears the old 169 px sticky bar. Two columns pin the taller foot and override it (FR1 below).
  assert.match(css, /\.craft-front \.craft-earlier, \.craft-front \.craft-pf, \.craft-front \.craft-due-checks \{ scroll-margin-bottom: 196px; scroll-margin-top: 12px; \}/);
  assert.match(css, /\.craft-screen \{ min-height: 100dvh; width: 100%; max-width: 1080px; margin: 0 auto;/);
  assert.match(css, /@media \(min-width: 600px\) \{\n {2}\.craft-columns \{ grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\); \}/);
});

// ── 2. Two columns: a viewport-high screen, each column scrolls on its own ────
await test("the two-column query is the same in craft.css and CRAFT_TWO_COLUMN_QUERY", async () => {
  const { CRAFT_TWO_COLUMN_QUERY } = await import("../src/lib/craft/layout.ts");
  assert.equal(CRAFT_TWO_COLUMN_QUERY, "(min-width: 600px), (horizontal-viewport-segments: 2)");
  assert.equal(duo().find((block) => block.prelude.startsWith("@media")).prelude, `@media ${CRAFT_TWO_COLUMN_QUERY}`);
});
for (const [label, screen] of [["50/50 fallback (768 px, no segments)", TABLET], ["on the fold (two segments)", OPEN], ["half open (stacked segments)", HALF_OPEN]]) {
  await test(`${label}: the page doesn't scroll, the screen is one viewport high, both columns scroll on their own`, () => {
    for (const root of ["html:has(.craft-main)", "body:has(.craft-main)"]) {
      const d = applied(screen, root);
      assert.equal(d.get("overflow"), "hidden", root);
      assert.equal(d.get("height"), "100%", root);
      assert.equal(d.get("overscroll-behavior"), "none", root);
    }
    const main = applied(screen, ".craft-main");
    assert.equal(main.get("height"), "100dvh");
    assert.equal(main.get("overflow"), "hidden");
    assert.equal(main.get("display"), "flex");
    assert.equal(main.get("flex-direction"), "column");
    assert.equal(applied(screen, ".craft-main > .craft-header").get("flex"), "0 0 auto", "the header never scrolls");
    const columns = applied(screen, ".craft-main > .craft-columns");
    assert.equal(columns.get("min-height"), "0");
    assert.equal(columns.get("flex"), "1 1 auto");
    for (const column of [".craft-main .craft-front", ".craft-main .craft-inside"]) {
      const d = applied(screen, column);
      assert.equal(d.get("overflow-y"), "auto", column);
      assert.equal(d.get("overscroll-behavior"), "contain", column);
      assert.equal(d.get("-webkit-overflow-scrolling"), "touch", column);
      assert.equal(d.get("min-height"), "0", column);
    }
    assert.equal(applied(screen, ".craft-main .craft-inside").get("display"), "block", "the details column shows");
    // The foot (timer, Row done, the links under it) is last in the left column and sticks to its bottom; with little
    // content it still sits at the bottom (margin-top: auto in a column flexbox). The Today box goes above it.
    const front = applied(screen, ".craft-main .craft-front");
    assert.equal(front.get("display"), "flex");
    assert.equal(front.get("flex-direction"), "column");
    const foot = applied(screen, ".craft-main .craft-foot");
    for (const [k, v] of [["display", "block"], ["position", "sticky"], ["bottom", "0"], ["margin-top", "auto"], ["order", "2"], ["background", "var(--background)"], ["padding-bottom", "max(10px, env(safe-area-inset-bottom))"]]) assert.equal(foot.get(k), v, `foot ${k}`);
    assert.equal(applied(screen, ".craft-main .craft-front > .craft-today").get("order"), "1");
    assert.equal(applied(screen, ".craft-main .craft-foot > .craft-s2").get("position"), "relative", "the bar stays the Undo toast's anchor");
  });
}
// FR1 (Opus P2, Codex P3): opening "N earlier steps not ticked" scrolled the list under the pinned foot (196 px clearance
// vs a ~235 px foot) and hid "Mark all done". In two columns the clearance follows the foot's measured height.
const SCROLL_TARGETS = [".craft-main .craft-front .craft-earlier", ".craft-main .craft-front .craft-pf", ".craft-main .craft-front .craft-due-checks"];
/** The foot's smallest possible height from craft.css (touch screen, no tip, no failure, no wrapping, no safe area). */
function footMinimum() {
  const num = (re, label) => { const m = css.match(re); assert.ok(m, `craft.css: ${label}`); return Number(m[1]); };
  return num(/\.craft-s2 \{[^}]*border-top: (\d+)px/, "bar border") + num(/\.craft-s2 > \.craft-timer \{ margin-top: (\d+)px/, "timer margin")
    + num(/\.craft-timer \{[^}]*min-height: (\d+)px/, "timer height") + num(/\.craft-actions \{[^}]*margin-top: (\d+)px/, "actions margin")
    + num(/\.craft-done \{[^}]*min-height: (\d+)px/, "Row done height") + num(/\.craft-main \.craft-foot > \.craft-s2 \{[^}]*padding-bottom: (\d+)px/, "bar padding")
    + num(/\.craft-actions-more \{[^}]*margin-top: (\d+)px/, "links margin") + num(/@media \(pointer: coarse\) \{ \.craft-actions-more button \{ min-height: (\d+)px/, "links height")
    + num(/\.craft-main \.craft-foot \{[^}]*padding-bottom: max\((\d+)px/, "foot padding");
}
for (const [label, screen] of [["50/50 fallback", TABLET], ["on the fold", OPEN], ["half open", HALF_OPEN]]) {
  await test(`FR1 ${label}: what scrolls into view in the left column stops above the whole pinned foot (its measured height), not the old 196 px`, () => {
    for (const selector of SCROLL_TARGETS) {
      const margin = applied(screen, selector).get("scroll-margin-bottom");
      assert.equal(margin, "calc(var(--craft-foot-h, 280px) + 16px)", selector);
    }
    const fallback = Number(applied(screen, SCROLL_TARGETS[0]).get("scroll-margin-bottom").match(/--craft-foot-h, (\d+)px/)[1]);
    const minimum = footMinimum();
    assert.equal(minimum, 219, "the foot's CSS minimum (Codex's arithmetic)");
    assert.ok(fallback >= 235 && fallback > minimum + 16, `fallback ${fallback} px covers the measured 235 px foot`);
  });
}
await test("FR1 one column keeps 196 px: no two-column clearance rule applies under 600 px", () => {
  for (const selector of SCROLL_TARGETS) assert.equal(applied(CLOSED, selector).size, 0, selector);
});
await test("FR1 watchFootHeight: writes the foot's height to --craft-foot-h on the column, follows resizes, cleans up; no ResizeObserver = the CSS fallback", async () => {
  const { watchFootHeight, CRAFT_FOOT_HEIGHT_VAR } = await import("../src/lib/craft/layout.ts");
  assert.equal(CRAFT_FOOT_HEIGHT_VAR, "--craft-foot-h");
  assert.match(duoText, /var\(--craft-foot-h,/, "craft.css reads the same property");
  let height = 234.4, observed = null, callback = null, disconnected = false;
  const props = new Map();
  const foot = { getBoundingClientRect: () => ({ height }) };
  const column = { style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) } };
  class FakeObserver { constructor(cb) { callback = cb; } observe(el) { observed = el; } disconnect() { disconnected = true; } }
  const stop = watchFootHeight(foot, column, FakeObserver);
  assert.equal(observed, foot);
  assert.equal(props.get("--craft-foot-h"), "235px", "rounded up, written at once");
  height = 301; callback();
  assert.equal(props.get("--craft-foot-h"), "301px", "a failure line or the left-on prompt grows it");
  stop();
  assert.equal(disconnected, true);
  assert.equal(props.has("--craft-foot-h"), false);
  assert.doesNotThrow(() => watchFootHeight(foot, column, undefined)());
});
await test("FR1/FR2 CraftScreen measures the foot onto the left column, gated to two columns, once on mount", () => {
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /import \{ watchFootWhenTwoColumn, watchTwoColumn \} from "@\/lib\/craft\/layout";/);
  assert.match(screen, /useEffect\(\(\) => \(footRef\.current && frontRef\.current \? watchFootWhenTwoColumn\(footRef\.current, frontRef\.current\) : undefined\), \[\]\);/);
  assert.doesNotMatch(screen, /watchFootHeight\(/, "never the ungated watcher");
  assert.match(screen, /<section className="craft-front" aria-label="Current progress" ref=\{frontRef\}>/);
  assert.match(screen, /<div className="craft-foot" ref=\{footRef\}>/);
});
// FR2 (Codex P2, Opus P3): the clearance is the foot's BORDER box (padding included), so the observer must watch the
// border box: a padding-only change (safe-area inset on rotation) doesn't change the content box and wouldn't wake it.
/** A ResizeObserver that, like the real one, calls back only when the box it observes (content-box by default) changes. */
function boxAwareObserver() {
  const log = { box: null, constructed: 0, disconnected: 0 };
  let callback = null, last = null;
  class Observer {
    constructor(cb) { callback = cb; log.constructed++; }
    observe(_el, options) { log.box = options?.box ?? "content-box"; last = null; }
    disconnect() { log.disconnected++; callback = null; }
  }
  const layout = (sizes) => { const size = log.box === "border-box" ? sizes.border : sizes.content; if (callback && size !== last) { last = size; callback(); } };
  return { Observer, log, layout };
}
const fakeColumn = () => { const props = new Map(); return { props, style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) } }; };
const fakeWindow = () => { const listeners = new Map(); return { listeners, addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]), removeEventListener: (type, fn) => listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)), fire: (type) => (listeners.get(type) ?? []).forEach((fn) => fn()) }; };
await test("FR2 padding-only growth (safe area on rotation): the observer watches the border box, so the clearance follows", async () => {
  const { watchFootHeight } = await import("../src/lib/craft/layout.ts");
  const { Observer, log, layout } = boxAwareObserver();
  let sizes = { content: 225, border: 235 };
  const foot = { getBoundingClientRect: () => ({ height: sizes.border }) };
  const column = fakeColumn();
  const stop = watchFootHeight(foot, column, Observer);
  layout(sizes);
  assert.equal(log.box, "border-box");
  assert.equal(column.props.get("--craft-foot-h"), "235px");
  sizes = { content: 225, border: 270 }; layout(sizes);
  assert.equal(column.props.get("--craft-foot-h"), "270px", "safe-area padding 10 → 45 px: the property follows (it stayed 235 px at 680c342)");
  sizes = { content: 288, border: 298 }; layout(sizes);
  assert.equal(column.props.get("--craft-foot-h"), "298px", "content growth still follows");
  stop();
});
await test("FR2 fallback: resize and orientationchange re-measure (a browser without the border-box option or without ResizeObserver); cleanup unhooks them", async () => {
  const { watchFootHeight } = await import("../src/lib/craft/layout.ts");
  let height = 235;
  const foot = { getBoundingClientRect: () => ({ height }) };
  const column = fakeColumn(), win = fakeWindow();
  const stop = watchFootHeight(foot, column, undefined, win);
  assert.equal(column.props.get("--craft-foot-h"), "235px", "measured on start even with no ResizeObserver");
  height = 270; win.fire("orientationchange");
  assert.equal(column.props.get("--craft-foot-h"), "270px");
  height = 259; win.fire("resize");
  assert.equal(column.props.get("--craft-foot-h"), "259px");
  stop();
  assert.equal(column.props.has("--craft-foot-h"), false);
  assert.deepEqual([...win.listeners.values()].flat(), [], "no listener left");
});
await test("FR2 one column measures nothing (no observer, no property, no listener); unfolding starts it, folding stops it", async () => {
  const { watchFootWhenTwoColumn, CRAFT_TWO_COLUMN_QUERY } = await import("../src/lib/craft/layout.ts");
  const { Observer, log, layout } = boxAwareObserver();
  let change = null;
  const query = { matches: false, addEventListener: (type, fn) => { assert.equal(type, "change"); change = fn; }, removeEventListener: (type, fn) => { if (fn === change) change = null; } };
  const win = { ...fakeWindow(), matchMedia: (q) => { assert.equal(q, CRAFT_TWO_COLUMN_QUERY); return query; } };
  const foot = { getBoundingClientRect: () => ({ height: 235 }) };
  const column = fakeColumn();
  const stop = watchFootWhenTwoColumn(foot, column, win, Observer);
  assert.equal(log.constructed, 0, "one column: no ResizeObserver");
  assert.equal(column.props.size, 0, "one column: no --craft-foot-h written");
  assert.deepEqual([...win.listeners.values()].flat(), [], "one column: no resize listener");
  query.matches = true; change(); layout({ content: 225, border: 235 });
  assert.equal(log.constructed, 1);
  assert.equal(log.box, "border-box");
  assert.equal(column.props.get("--craft-foot-h"), "235px");
  change();
  assert.equal(log.constructed, 1, "already measuring: not twice");
  query.matches = false; change();
  assert.equal(log.disconnected, 1);
  assert.equal(column.props.has("--craft-foot-h"), false, "folded: the property is removed");
  assert.deepEqual([...win.listeners.values()].flat(), []);
  stop();
  assert.equal(change, null, "cleanup removes the media listener");
  assert.doesNotThrow(() => watchFootWhenTwoColumn(foot, column, { addEventListener() {}, removeEventListener() {} }, Observer)(), "no matchMedia: a no-op");
});
await test("50/50 fallback keeps today's centred 1080 px screen and equal columns (no segment rules)", () => {
  assert.equal(applied(TABLET, ".craft-main").get("max-width"), undefined);
  assert.equal(applied(TABLET, ".craft-main > .craft-columns").get("grid-template-columns"), "minmax(0, 1fr) minmax(0, 1fr)");
});

// ── 3. On the fold ───────────────────────────────────────────────────────────
await test("on the fold: the left column is the left segment's width, the hinge is a gap, the right column fills the right segment", () => {
  const columns = applied(OPEN, ".craft-main > .craft-columns");
  assert.equal(columns.get("grid-template-columns"), "env(viewport-segment-width 0 0, 50%) minmax(0, 1fr)");
  assert.equal(columns.get("column-gap"), "max(0px, calc(env(viewport-segment-left 1 0, 50%) - env(viewport-segment-right 0 0, 50%)))");
});
await test("on the fold: no max-width, centring or side padding can push the split off the hinge; safe areas go inside the columns", () => {
  const main = applied(OPEN, ".craft-main");
  assert.equal(main.get("max-width"), "none");
  assert.equal(main.get("margin"), "0");
  assert.equal(main.get("padding-left"), "0");
  assert.equal(main.get("padding-right"), "0");
  assert.equal(applied(OPEN, ".craft-main .craft-front").get("padding-left"), "max(16px, env(safe-area-inset-left))");
  assert.equal(applied(OPEN, ".craft-main .craft-inside").get("padding-right"), "max(16px, env(safe-area-inset-right))");
  assert.equal(applied(OPEN, ".craft-main > .craft-header").get("padding-left"), "max(16px, env(safe-area-inset-left))");
  assert.equal(applied(OPEN, ".craft-main > .craft-header").get("padding-right"), "max(16px, env(safe-area-inset-right))");
});
await test("on the fold: sheets open in the left screen, never across the hinge", () => {
  const dialog = applied(OPEN, 'body:has(.craft-main) > [role="dialog"][aria-modal="true"]');
  assert.equal(dialog.get("justify-content"), "flex-start");
  const panel = applied(OPEN, 'body:has(.craft-main) > [role="dialog"][aria-modal="true"] > [tabindex="-1"]');
  assert.match(panel.get("max-width"), /^calc\(env\(viewport-segment-width 0 0, 50vw\) - /);
  assert.equal(applied(TABLET, 'body:has(.craft-main) > [role="dialog"][aria-modal="true"]').size, 0, "the 50/50 fallback leaves sheets as they are");
});
await test("half open (laptop posture, stacked segments): exactly the 50/50 fallback; no fold rule and no sheet rule applies", () => {
  for (const selector of [".craft-main", ".craft-main > .craft-columns", ".craft-main .craft-front", ".craft-main .craft-inside", ".craft-main .craft-foot", 'body:has(.craft-main) > [role="dialog"][aria-modal="true"]'])
    assert.deepEqual([...applied(HALF_OPEN, selector)], [...applied(TABLET, selector)], selector);
  assert.doesNotMatch(duoText, /vertical-viewport-segments: 2\)\s*\{/, "no stacked-segment block");
});
await test("Duo CSS: tokens only, 12 px floor, no outline removal", () => {
  assert.doesNotMatch(duoText, /#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
  for (const size of duoText.matchAll(/font-size: (\d+)px/g)) assert.ok(Number(size[1]) >= 12, size[0]);
  assert.doesNotMatch(duoText, /outline: none|outline: 0/);
});

// ── 4. Structure: the bar is in the left column; the header sits above both ──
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
await test("structure: the screen carries craft-main; header, then the columns; the timer + Row done bar sits inside the left column", () => {
  assert.match(html, /^<main class="craft-screen craft-main"><header class="craft-header">/);
  const at = (needle) => { const i = html.indexOf(needle); assert.ok(i >= 0, `missing ${needle}`); return i; };
  const header = at('<header class="craft-header">'), columns = at('<div class="craft-columns">'), front = at('<section class="craft-front"'), bar = at('<div class="craft-s2">'),
    done = at('class="craft-done"'), inside = at('<aside class="craft-inside"');
  assert.ok(header < columns && columns < front && front < bar && bar < done && done < inside, "order: header, columns, front, bar, Row done, details");
  assert.ok(html.indexOf("</header>") < columns, "the header closes before the columns: it sits above both");
  assert.ok(html.lastIndexOf("</section>", inside) > done, "the bar closes inside the left column");
  const foot = at('<div class="craft-foot"><div class="craft-s2">'), more = at('<div class="craft-actions-more">'), today = at('<section class="craft-today"');
  assert.ok(front < foot && foot < bar && done < more && more < today && today < inside, "foot = the bar, then the links; the Today box after the foot in the DOM (CSS puts it above in two columns)");
  const footHtml = html.slice(foot, today);
  assert.equal((footHtml.match(/<div/g) ?? []).length, (footHtml.match(/<\/div>/g) ?? []).length, "the foot closes before the Today box");
});

// ── 5. Unfolding brings a scrolled page back to the top ──────────────────────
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
  assert.match(screen, /import \{ (?:watchFootWhenTwoColumn, )?watchTwoColumn \} from "@\/lib\/craft\/layout";/);
  assert.match(screen, /useEffect\(\(\) => watchTwoColumn\(window\), \[\]\);/);
});

await test("fix round 2 (Astra 3): the Duo's left header is compacted in craft-clay.css under the same two-column query, so the instruction and Mark reached sit above the pinned controls; craft.css is not touched", () => {
  const css = readFileSync(new URL("../src/components/craft/craft-clay.css", import.meta.url), "utf8");
  const start = css.indexOf("/* ── Duo at 705 px");
  assert.ok(start > 0, "the Duo compaction block exists");
  const block = css.slice(start);
  assert.match(block, /@media \(min-width: 600px\), \(horizontal-viewport-segments: 2\) \{/, "the same query as CRAFT_TWO_COLUMN_QUERY");
  const open = block.indexOf("@media");
  const inner = block.slice(block.indexOf("{", open) + 1);
  // Everything compacted is scoped to the left column / its pinned foot; nothing outside the query.
  for (const rule of inner.split("\n").filter((line) => /^\s+\.craft-main/.test(line))) assert.match(rule, /^\s+\.craft-main \.craft-(front|foot)/, rule);
  assert.match(inner, /\.craft-project \{ display: flex;/);
  assert.match(inner, /\.craft-part \{ display: flex;/);
  assert.match(inner, /\.craft-pf \{ margin-top: 8px;/);
  assert.equal(css.slice(0, start).includes("(min-width: 600px)"), false, "no other two-column rule in the earlier Clay blocks");
  // Independent scrolling is the Duo block's, untouched here.
  // (Slice 1 fix round 1: overflow-wrap, which only lets long words break, is not scrolling.)
  assert.doesNotMatch(inner, /overflow(?!-wrap)|height:\s*100|position: sticky/, "scrolling and pinning stay as craft.css sets them");
  assert.match(inner, /\.craft-pf-now \{[^}]*font-size: 24px/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
