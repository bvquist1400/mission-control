// Craft estimates B (Baseline f98e79da; plan baseline-plans/craft-estimates/PLAN.md, Brent's picks 11/23): offline.
//   E4 (All projects): shared time across open craft projects with a due date, soonest due first, in minutes
//      (src/lib/craft/shared.ts over each project's own estimate; the route's `shared`; the tab).
//   E3 (Add rows to a sitting already logged): the sheet's plan and words (src/lib/craft/actions.ts), the write path
//      (writeSittingRows: ONE call to migration 076's craft_add_sitting_rows, its refusals mapped to the sheet's words)
//      with a fake client that records every call, the part picker (FR1: finished parts too) and the screen's wiring.
//
//   npm run test:craft-estimate   (runs scripts/test-craft-estimate.mjs, then this file)
//
// Each test loads what it needs itself, so on the base commit (8abf4c9) the new tests fail one by one instead of
// stopping the file. Tests marked "control" pin behaviour that was already right before this build.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const load = async (spec) => { try { return await import(spec); } catch (error) { return { __missing: String(error?.message ?? error).split("\n")[0] }; } };
const need = (mod, name) => {
  if (mod.__missing) throw new Error(`module not loaded: ${mod.__missing}`);
  if (typeof mod[name] !== "function") throw new Error(`${name} is not exported`);
  return mod[name];
};

const estimateModule = await import("../src/lib/craft/estimate.ts");
const shared = await load("../src/lib/craft/shared.ts");
const actions = await import("../src/lib/craft/actions.ts");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n    ${String(error?.message ?? error).split("\n").slice(0, 8).join("\n    ")}`);
  }
}

// ── Builders (the same shapes as scripts/test-craft-estimate.mjs) ────────────

let seq = 0;
function session(extra) {
  seq += 1;
  return {
    id: `s${String(seq).padStart(3, "0")}`, task_id: null, session_date: "2026-11-22", minutes: 10, exclude_from_stats: false,
    item_ids: [], in_progress_item_ids: [], extra_units: null, extra_work_type: null, ...extra,
  };
}
function craft({
  today = "2026-11-22", target = "2026-12-18", unit = "stitches", parts = [{ id: "p1", name: "Scarf", rows: 385, stitches: () => 30, planSec: 9.95 }],
  done = {}, sessions = [], finishingMinutes = 83, activePart = null, prefix = "",
} = {}) {
  const tasks = [], items = [], rows = [], estimateParts = [];
  parts.forEach((part, index) => {
    let units = 0;
    for (let row = 1; row <= part.rows; row += 1) {
      const stitches = part.stitches(row);
      const key = `${prefix}${part.id}:${row}`;
      const completed = done[`${part.id}:${row}`] ?? null;
      items.push({ id: key, task_id: `${prefix}t-${part.id}`, is_done: Boolean(completed), unit_count: stitches, work_type: part.type ?? "knit", craft_part_id: part.id, craft_row: row });
      rows.push({ item_id: key, part_id: part.id, row, is_done: Boolean(completed), completed_at: completed === true ? null : completed });
      units += stitches ?? 0;
    }
    tasks.push({
      id: `${prefix}t-${part.id}`, status: "In Progress", estimated_minutes: part.planSec ? Math.round((units * part.planSec) / 60) : 0,
      unit_count: null, work_type: part.type ?? "knit", is_sample: false, section_id: null,
    });
    estimateParts.push({ id: part.id, name: part.name, sort_order: index, row_word: part.word ?? "row", total_rows: part.rows });
  });
  if (finishingMinutes > 0) tasks.push({ id: `${prefix}t-finish`, status: "Planned", estimated_minutes: finishingMinutes, unit_count: null, work_type: null, is_sample: false, section_id: null });
  return {
    pace: { project: { unit_label: unit, target_date: target, pace_settings: null }, sections: [], tasks, items, sessions, today, otherProjectRates: [] },
    parts: estimateParts, rows, active_part_id: activePart ?? estimateParts[0]?.id ?? null,
  };
}
function nextDay(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
function ticks(partId, from, to, day) {
  const out = {};
  for (let row = from; row <= to; row += 1) out[`${partId}:${row}`] = `${nextDay(day)}T01:00:00.000Z`;
  return out;
}
const rowIds = (partId, from, to, prefix = "") => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${partId}:${from + i}`);
const est = (input) => estimateModule.buildCraftEstimate(input);
const hoodStitches = (row) => 3 + Math.floor((row - 1) / 4);
/** Sophie Hood (Jenna) on Sun 11/22, as in the plan: rows 1–50 in two counted sittings and a learning sitting. */
function hoodToday({ today = "2026-11-22", target = "2026-12-22" } = {}) {
  return craft({
    today, target, finishingMinutes: 0, prefix: "h-",
    parts: [
      { id: "s1", name: "Scarf 1", rows: 318, stitches: (r) => Math.min(hoodStitches(r), 60), planSec: 6.78 },
      { id: "hd", name: "Hood", rows: 135, stitches: () => 60, planSec: 6.78 },
      { id: "s2", name: "Scarf 2", rows: 317, stitches: (r) => Math.min(hoodStitches(r), 60), planSec: 6.78 },
    ],
    done: ticks("s1", 1, 50, "2026-11-22"),
    sessions: [
      session({ id: "h1", session_date: "2026-11-22", minutes: 26, exclude_from_stats: true }),
      session({ id: "h2", session_date: "2026-11-22", minutes: 60, item_ids: rowIds("s1", 1, 27, "h-") }),
      session({ id: "h3", session_date: "2026-11-22", minutes: 52, item_ids: rowIds("s1", 28, 50, "h-") }),
    ],
  });
}
/** Mom's One Row Scarf on Sun 11/22: two sittings with time but no rows. */
const scarfInput = (extra = {}) => craft({ sessions: [session({ id: "a", session_date: "2026-11-21", minutes: 90 }), session({ id: "b", session_date: "2026-11-22", minutes: 15 })], ...extra });
const entry = (id, name, estimate, stage = "In Progress") => ({ project_id: id, name, stage, estimate });
const share = (entries, today = "2026-11-22") => need(shared, "buildSharedTime")(entries, today);

// ── E4: shared time ─────────────────────────────────────────────────────────

await test("E4 one project only = This project: minutes needed, rows a day, your minutes a day and days are its own", () => {
  for (const [name, input] of [["scarf", scarfInput()], ["hood", hoodToday()]]) {
    const e = est(input);
    const s = share([entry("p", name, e)]);
    assert.equal(s.projects.length, 1, name);
    const [line] = s.projects;
    assert.equal(line.needed, e.forecast.needed_minutes_per_day, `${name}: minutes needed`);
    assert.equal(s.needed_minutes_per_day, e.forecast.needed_minutes_per_day, `${name}: total`);
    assert.equal(s.you_minutes_per_day, e.forecast.cadence_minutes_per_day, `${name}: your minutes a day`);
    assert.equal(s.you_days, e.forecast.cadence_days, `${name}: days`);
    assert.equal(line.rows_text, `${e.rows_needed_per_day} rows a day from now`, `${name}: rows a day = This project's From here (labelled 'from now')`);
    assert.equal(s.tiles[0].value, String(Math.round(e.forecast.needed_minutes_per_day)));
    assert.equal(s.tiles[0].sub, "for 1 project");
    assert.equal(s.tiles[1].value, String(Math.round(e.forecast.cadence_minutes_per_day)));
  }
  // The scarf alone fits (105 min over 2 days = 52.5 a day < 74? no: it is short, and says so in its own minutes).
  const scarf = share([entry("p", "Scarf", est(scarfInput()))]);
  assert.equal(scarf.projects[0].state, "short");
  assert.equal(scarf.projects[0].given, 52.5);
  assert.match(scarf.warn.strong, /^At 53 min a day there isn't time for it\.$/);
});

await test("E4 the plan's picture: scarf (Dec 18) first, the Hood (Dec 22) gets what is left: 122 you, 74 to the scarf, 48 min to the Hood", () => {
  const scarf = est(scarfInput());
  const hood = est(hoodToday());
  const rowsWithin = need(estimateModule, "rowsWithin");
  // Given in the other order: the order is by due date, not by input.
  const s = share([entry("hood", "Sophie Hood (Jenna)", hood), entry("scarf", "Mom's One Row Scarf", scarf)]);
  assert.deepEqual(s.projects.map((p) => p.name), ["Mom's One Row Scarf", "Sophie Hood (Jenna)"]);
  assert.equal(s.tiles[0].value, String(Math.round(scarf.forecast.needed_minutes_per_day + hood.forecast.needed_minutes_per_day)));
  assert.deepEqual([s.tiles[0].unit, s.tiles[0].sub], ["min a day", "for 2 projects"], "the simple sum (the plan's 251 used a guessed Hood; this fixture's Hood needs more)");
  assert.deepEqual([s.tiles[1].value, s.tiles[1].unit, s.tiles[1].sub], ["122", "min a day", "over 2 days"], "(105 + 138) ÷ 2 days");
  const [first, second] = s.projects;
  assert.equal(first.state, "tight", "pace fixes 4: at its own pace it runs out on its due date (Dec 18): Tight, not Fits");
  assert.ok(Math.abs(first.given - scarf.forecast.needed_minutes_per_day) < 0.05, "its own need (FR3: the exact one, as shown to a tenth)");
  assert.equal(first.rows_text, "15 rows a day from now");
  assert.equal(first.minutes_text, "74 min");
  assert.equal(first.due_text, "due Fri, Dec 18");
  assert.equal(first.finish, "2026-12-18");
  assert.equal(first.line, "Tight with time shared.", "no date: the details have it");
  assert.equal(second.state, "short");
  assert.ok(Math.abs(second.given - (121.5 - 74)) < 0.05, "what is left after the scarf's 74");
  assert.equal(second.rows, rowsWithin(hood.walk_minutes, second.given), "rows that fit in it, by the same walk");
  assert.equal(second.rows_text, `${hood.rows_needed_per_day} rows a day from now`);
  assert.match(second.line, new RegExp(`^Short: 4[78] min a day left for it, about ${second.rows} rows\\.$`));
  assert.ok(second.finish > "2026-12-22", "it runs out after its due date");
  assert.ok(second.rows > 0 && second.rows < hood.rows_needed_per_day);
  assert.ok(Math.abs(second.bar - 47.5 / hood.forecast.needed_minutes_per_day) < 1e-3);
  assert.equal(s.warn.strong, "At 122 min a day there is time for Mom's One Row Scarf, but not both.");
  const alt = Math.round(scarf.forecast.needed_minutes_per_day + hood.forecast.plan_cadence_minutes_per_day);
  assert.equal(s.warn.rest, ` If Sophie Hood (Jenna) reaches its plan speed, both need ${alt}.`);
  assert.deepEqual(s.facts.map((f) => [f.label, f.strong]), [["Order", "Soonest due first"], ["Finish", "With time shared, at 122 min a day"]]);
  assert.equal(s.facts[0].small, "Its rows come first. The rest goes to the next one.");
});

await test("E4 minutes, never rows, across projects: a big-row and a small-row project add up by minutes", () => {
  const big = est(craft({ target: "2026-12-01", finishingMinutes: 0, parts: [{ id: "p1", name: "Blanket", rows: 40, stitches: () => 400, planSec: 6 }] }));
  const small = est(craft({ target: "2026-12-05", finishingMinutes: 0, prefix: "x-", parts: [{ id: "p1", name: "Cord", rows: 400, stitches: () => 4, planSec: 6 }] }));
  const s = share([entry("a", "Blanket", big), entry("b", "Cord", small)]);
  const sum = big.forecast.needed_minutes_per_day + small.forecast.needed_minutes_per_day;
  assert.equal(s.needed_minutes_per_day, Math.round(sum * 10) / 10);
  assert.notEqual(big.rows_needed_per_day + small.rows_needed_per_day, Math.round(sum), "a row sum would be another number");
  assert.equal(s.tiles[0].unit, "min a day");
  assert.ok(s.projects.every((p) => /^\d+ rows a day from now$/.test(p.rows_text)), "each project keeps its own rows");
});

await test("E4 left out: no due date (named), Done / Cancelled (quietly), On Hold (named), every row ticked (quietly), unreadable (counted)", () => {
  const due = est(scarfInput());
  const noDue = est(scarfInput({ target: null }));
  const allDone = est(craft({ finishingMinutes: 0, parts: [{ id: "p1", name: "Hat", rows: 3, stitches: () => 30, planSec: 9 }], done: ticks("p1", 1, 3, "2026-11-20") }));
  assert.equal(allDone.chip.kind, "done");
  const s = share([
    entry("a", "Scarf", due), entry("b", "Socks", noDue), entry("c", "Old blanket", due, "Done"), entry("d", "Gone", due, "Cancelled"),
    entry("e", "Mittens", due, "On Hold"), entry("f", "Hat", allDone), { project_id: "g", name: null, stage: null, estimate: null },
  ]);
  assert.deepEqual(s.projects.map((p) => p.name), ["Scarf"]);
  assert.equal(s.left_out, "Not shared: Socks (no due date); Mittens (on hold). 1 project couldn't be read.");
  const none = share([entry("b", "Socks", noDue)]);
  assert.equal(none.empty, "No open craft project has a due date, so there is no time to share.");
  assert.deepEqual(none.projects, []);
  // Sittings on a left-out project are not in "You".
  const withNoDue = share([entry("a", "Scarf", due), entry("b", "Socks", est(craft({ target: null, prefix: "n-", sessions: [session({ minutes: 300 })] })))]);
  assert.equal(withNoDue.you_minutes_per_day, due.forecast.cadence_minutes_per_day);
});

await test("E4 ties: same due date, the one needing fewer minutes a day first (then by name); the Order fact says so", () => {
  const heavy = est(craft({ target: "2026-12-10", finishingMinutes: 0, parts: [{ id: "p1", name: "A", rows: 100, stitches: () => 80, planSec: 8 }] }));
  const light = est(craft({ target: "2026-12-10", finishingMinutes: 0, prefix: "l-", parts: [{ id: "p1", name: "B", rows: 100, stitches: () => 20, planSec: 8 }] }));
  const s = share([entry("1", "Heavy", heavy), entry("2", "Light", light)]);
  assert.deepEqual(s.projects.map((p) => p.name), ["Light", "Heavy"]);
  assert.match(s.facts[0].small, / Same due date: the smaller one first\.$/);
  const same = share([entry("1", "Zed", light), entry("2", "Abe", light)]);
  assert.deepEqual(same.projects.map((p) => p.name), ["Abe", "Zed"], "equal need: by name");
});

await test("E4 not enough time for everyone: the later ones give way, in order; one that gets nothing says so", () => {
  const mk = (target, prefix) => est(craft({ target, prefix, finishingMinutes: 0, parts: [{ id: "p1", name: "P", rows: 200, stitches: () => 30, planSec: 10 }] }));
  // Your time: 40 min a day over the last 3 days on the first project.
  const first = est(craft({ target: "2026-12-01", prefix: "f-", finishingMinutes: 0, parts: [{ id: "p1", name: "P", rows: 200, stitches: () => 30, planSec: 10 }],
    sessions: [session({ session_date: "2026-11-20", minutes: 40 }), session({ session_date: "2026-11-21", minutes: 40 }), session({ session_date: "2026-11-22", minutes: 40 })] }));
  const s = share([entry("c", "Third", mk("2026-12-20", "c-")), entry("a", "First", first), entry("b", "Second", mk("2026-12-10", "b-"))]);
  assert.deepEqual(s.projects.map((p) => [p.name, p.state]), [["First", "short"], ["Second", "short"], ["Third", "short"]]);
  assert.equal(s.projects[0].given, 40, "the soonest due takes all 40");
  assert.equal(s.projects[1].given, 0);
  assert.match(s.projects[1].line, /^Short: no time left for it at 40 min a day\.$/);
  assert.equal(s.projects[1].rows, 0);
  assert.equal(s.warn.strong, "At 40 min a day there isn't time for any of them.");
  // More time (pace fixes 4): the first takes its own minutes, what is left goes to the second, the third gets nothing yet; but
  // by due date they all fit: the second catches up once the first is due, the third once the second is done.
  const second = mk("2026-12-10", "b-"), third = mk("2026-12-20", "c-");
  const minutes = Math.round(first.forecast.needed_minutes_per_day + second.forecast.needed_minutes_per_day / 2);
  const roomy = est(craft({ target: "2026-12-01", prefix: "f-", finishingMinutes: 0, parts: [{ id: "p1", name: "P", rows: 200, stitches: () => 30, planSec: 10 }],
    sessions: [session({ session_date: "2026-11-22", minutes })] }));
  const t = share([entry("a", "First", roomy), entry("b", "Second", second), entry("c", "Third", third)]);
  const [a, b, c] = t.projects;
  assert.equal(t.you_minutes_per_day, minutes);
  assert.deepEqual([a.state, b.state, c.state], ["tight", "tight", "fits"]);
  assert.ok(Math.abs(b.given - (minutes - a.needed)) < 1e-9, "today the second gets what is left after the first");
  assert.equal(c.given, 0);
  assert.equal(t.warn, null, "by due date everything fits: no warning");
  assert.match(t.note.rest, /^Second gets \d+ min a day until Dec 1, then \d+ min\/day/);
  // A little less time: the second can't catch up by its due date, and the warning is back.
  const squeezed = est(craft({ target: "2026-12-01", prefix: "f-", finishingMinutes: 0, parts: [{ id: "p1", name: "P", rows: 200, stitches: () => 30, planSec: 10 }],
    sessions: [session({ session_date: "2026-11-22", minutes: Math.round(first.forecast.needed_minutes_per_day) + 2 })] }));
  const q = share([entry("a", "First", squeezed), entry("b", "Second", second), entry("c", "Third", third)]);
  assert.equal(q.projects[1].state, "short");
  assert.equal(q.warn.strong, `At ${q.you_minutes_per_day} min a day there is time for First, but not all 3.`);
  assert.equal(q.note, null);
  // Enough for all: everyone fits and there is no warning.
  const plenty = est(craft({ target: "2026-12-01", prefix: "f-", finishingMinutes: 0, parts: [{ id: "p1", name: "P", rows: 200, stitches: () => 30, planSec: 10 }],
    sessions: [session({ session_date: "2026-11-22", minutes: 400 })] }));
  const u = share([entry("a", "First", plenty), entry("b", "Second", second), entry("c", "Third", third)]);
  assert.deepEqual(u.projects.map((p) => p.state), ["fits", "fits", "fits"]);
  assert.equal(u.warn, null);
});

await test("E4 a project already past due: listed first, given no time, out of the minutes; the others get the whole day", () => {
  const late = est(craft({ target: "2026-11-20", prefix: "z-", finishingMinutes: 0, parts: [{ id: "p1", name: "P", rows: 20, stitches: () => 30, planSec: 10 }], done: ticks("p1", 1, 8, "2026-11-19"),
    sessions: [session({ session_date: "2026-11-19", minutes: 60, item_ids: rowIds("p1", 1, 8, "z-") })] }));
  const scarf = est(scarfInput());
  const s = share([entry("s", "Scarf", scarf), entry("l", "Late hat", late)]);
  assert.deepEqual(s.projects.map((p) => [p.name, p.state]), [["Late hat", "past_due"], ["Scarf", "short"]]);
  const [l, sc] = s.projects;
  assert.equal(l.given, null);
  assert.equal(l.needed, null);
  assert.equal(l.rows_text, "12 rows left");
  assert.equal(l.line, "2 days past. No time is set aside for it until it has a new due date.");
  assert.equal(s.needed_minutes_per_day, scarf.forecast.needed_minutes_per_day, "the past-due project isn't in the minutes");
  assert.equal(s.tiles[0].sub, "for 1 of 2 projects");
  assert.ok(Math.abs(sc.given - s.you_minutes_per_day) < 0.05, "the scarf gets every minute (the late hat's 60 count as your time too)");
  assert.match(s.facts[0].small, /Past due projects get no time until they have a new due date\./);
});

await test("E4 rows only (no stitch counts): listed with rows a day, never in the minutes; no sittings at all: a plain warning", () => {
  const rowsOnly = est(craft({ prefix: "r-", target: "2026-12-12", finishingMinutes: 0, parts: [{ id: "p1", name: "P", rows: 60, stitches: () => null, planSec: 0 }] }));
  assert.equal(rowsOnly.mode, "rows");
  const fresh = est(craft({ target: "2026-12-18" }));
  const s = share([entry("r", "Rows only", rowsOnly), entry("f", "Fresh", fresh)]);
  const r = s.projects.find((p) => p.name === "Rows only");
  assert.equal(r.state, "rows_only");
  assert.equal(r.rows_text, `${rowsOnly.rows_needed_per_day} rows a day from now`);
  assert.equal(r.minutes_text, null);
  assert.equal(s.needed_minutes_per_day, fresh.forecast.needed_minutes_per_day);
  assert.equal(s.you_minutes_per_day, 0);
  assert.deepEqual(s.warn, { strong: "No sittings on these projects in the last 14 days.", rest: " So far there is no time to share." });
  assert.equal(s.projects.find((p) => p.name === "Fresh").state, "no_time");
  assert.equal(s.tiles[1].sub, "no sittings in 14 days");
});

await test("E4 control: This project numbers don't move (every field the base commit's estimate.ts returns is the same)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "craft-b-base-"));
  const base = path.join(dir, "estimate-base.ts");
  writeFileSync(base, execFileSync("git", ["show", "8abf4c9:src/lib/craft/estimate.ts"], { encoding: "utf8" }));
  return import(base).then((old) => {
    for (const input of [scarfInput(), hoodToday(), hoodToday({ today: "2026-11-24" }), craft({ target: null }), craft({ target: "2026-11-20" })]) {
      const now = est(input), before = old.buildCraftEstimate(input);
      // Pace fixes 2 and 3 changed words only: the Today box's own chip, "needed today (set this morning)", "from now". Numbers are the same.
      const unlabel = (key, value) => {
        const copy = structuredClone(value);
        if (key === "front") { delete copy.chip; copy.line = copy.line.replace(" today (set this morning), done", ", done"); }
        if (key === "sheet") {
          copy.tiles[0].sub = copy.tiles[0].sub.replace(", set this morning", "");
          for (const fact of copy.facts) if (fact.key === "from_here") { fact.strong = fact.strong.replace(" from now", ""); fact.small = fact.small.replace(/ Today's \d+ was set this morning and holds all day\./, ""); }
        }
        return copy;
      };
      for (const key of Object.keys(before)) assert.deepEqual(unlabel(key, now[key]), before[key], key);
    }
  }).finally(() => rmSync(dir, { recursive: true, force: true }));
});

// ── E4: the route and the tab ───────────────────────────────────────────────

const { registerHooks } = await import("node:module");
const { fileURLToPath } = await import("node:url");
const ts = (await import("typescript")).default;
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (url.startsWith("file:") && url.endsWith(".tsx")) {
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
} });
const ui = await import("../src/components/craft/CraftPace.tsx"), pacePageUi = await import("../src/components/craft/CraftPacePage.tsx");
const render = (component, props) => renderToStaticMarkup(createElement(component, props));
const { NextRequest } = await import("next/server");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const { GET: paceGet } = await import("../src/app/api/craft/pace/route.ts");

/** Pace's page with these projects, as the screen draws it (slice 3: the All projects tab is the page). */
const pagePlaces = [], pageModel = await import("../src/lib/craft/pace-page.ts");
const pageOf = (entries, today) => render(pacePageUi.CraftPacePage, { openId: "none", pace: { reply: { projects: entries.map((e) => ({ project_id: e.project_id, name: e.name, estimate: { sitting_days: [], speeds: [], today_need_minutes: null, parts: [], ...e.estimate }, error: null })), shared: share(entries, today) }, old: false, failed: false }, places: pagePlaces, shown: { id: "none", view: null, failed: false }, runningId: null,
  change: { busy: null, failed: null, retry() {}, onAnyway() {}, onLink() {} }, unsaved: "", locked: false, busy: null, breakTime: null, on: { show() {}, resume() {}, again() {}, log: null, addBack() {}, undoAddBack() {}, adjust() {}, remove() {} } });
const cards = (html) => [...html.matchAll(/<li class="pg-card"[\s\S]*?<\/li>/g)].map((m) => m[0].replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim());

await test("E4 page: every gift side by side, soonest due first, with who gives way; needed vs you, Order and Finish beside them", () => {
  const entries = [entry("scarf", "Mom's One Row Scarf", est(scarfInput())), entry("hood", "Sophie Hood (Jenna)", est(hoodToday()))], s = share(entries);
  const html = pageOf(entries), [mom, hood] = cards(html);
  assert.match(html, new RegExp(`<span class="craft-eyebrow">Needed</span><p class="cp-num"><strong>${s.tiles[0].value}</strong> min a day</p><p class="cp-sub">for 2 projects</p>`));
  assert.match(html, /<span class="craft-eyebrow">You<\/span><p class="cp-num"><strong>122<\/strong> min a day<\/p><p class="cp-sub">over 2 days<\/p>/);
  assert.match(html, /<p class="cp-warn"><strong>At 122 min a day there is time for Mom(&#x27;|')s One Row Scarf, but not both\.<\/strong> If Sophie Hood \(Jenna\) reaches its plan speed, both need \d+\.<\/p>/);
  assert.match(mom, /^Mom's One Row Scarf .*Daily pace needed 1 h 14 min 15 rows a day from now .*Gift date Dec 18 .*Tight with time shared\. Resume/);
  assert.match(hood, /^Sophie Hood \(Jenna\) .*Short: 4[78] min a day left for it, about \d+ rows\. Resume/);
  assert.match(html, /<dt>Order<\/dt><dd><strong>Soonest due first<\/strong><small>Its rows come first\. The rest goes to the next one\.<\/small><\/dd>/);
  assert.match(html, /<dt>Finish<\/dt><dd><strong>With time shared, at 122 min a day<\/strong>/);
  const blank = (pace) => render(pacePageUi.CraftPacePage, { ...{ openId: "x", places: [], shown: { id: "x", view: null, failed: false }, runningId: null, change: { busy: null, failed: null }, unsaved: "", locked: false, busy: null, breakTime: null, on: { log: null } }, pace });
  assert.match(blank({ reply: null, old: true, failed: false }), /Working out the pace…/);
  assert.match(blank({ reply: null, old: true, failed: true }), /Pace couldn&#x27;t be read\. <button type="button">Try again/);
  const empty = pageOf([entry("b", "Socks", est(scarfInput({ target: null })))]);
  assert.match(empty, /No gifts in progress\. An open craft project shows here once it has a due date\.<\/p><p class="pg-left-out">Not shared: Socks \(no due date\)\.<\/p>/);
  assert.doesNotMatch(empty, /Sharing your time/);
});

await test("E4 wiring: the page reads every project only while it is open, with the screen's reload key; never on a timer", () => {
  const src = readFileSync(new URL("../src/components/craft/CraftPace.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/components/craft/CraftPacePage.tsx", import.meta.url), "utf8");
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.match(src, /export function useAllPace\(enabled: boolean, reload: string\)/);
  assert.match(src, /if \(!enabled\) return;/);
  assert.match(src, /fetch\("\/api\/craft\/pace", \{ cache: "no-store" \}\)/);
  assert.doesNotMatch(src + page, /setInterval|setTimeout/);
  assert.match(screen, /useAllPace\(inPace, `\$\{paceKey\}\|\$\{looks\}\|\$\{offline \? "offline" : ""\}`\)/, "after every write, on coming back to the page, and with the connection");
  const css = readFileSync(new URL("../src/components/craft/craft.css", import.meta.url), "utf8").split("Craft estimates E3 + E4")[1];
  assert.ok(css, "E3 + E4 styles");
  for (const size of css.matchAll(/font(?:-size)?:[^;]*?(\d+)px/g)) assert.ok(Number(size[1]) >= 12, `type floor: ${size[0]}`);
  assert.doesNotMatch(css, /!important|#[0-9a-f]{3,6}\b/i, "tokens only");
  const shared = readFileSync(new URL("../src/lib/craft/shared.ts", import.meta.url), "utf8"), model = readFileSync(new URL("../src/lib/craft/pace-page.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src + page + screen + shared + model, /Claude|Anthropic|inch/i);
  assert.doesNotMatch(shared + model, /computeForecast\(|buildUnitEntries\(/, "one copy of the math: shared time and the page read the estimates, they never re-price");
});

// A small in-memory database (every query must filter by user); rpc calls are recorded.
function fakeDb(tables, rpcs = {}) {
  const queries = [], calls = [], writes = [];
  return {
    queries, calls, writes,
    rpc(name, args) { calls.push([name, args]); const fn = rpcs[name]; return Promise.resolve(fn ? fn(args, tables) : { data: null, error: null }); },
    from(table) {
      const filters = [];
      let range = null;
      const q = {
        select() { return q; },
        insert(row) { writes.push([table, "insert", row]); return q; },
        update(row) { writes.push([table, "update", row]); return q; },
        delete() { writes.push([table, "delete"]); return q; },
        eq(col, val) { filters.push((row) => row[col] === val); queries.push([table, "eq", col]); return q; },
        neq(col, val) { filters.push((row) => row[col] !== val); return q; },
        in(col, vals) { filters.push((row) => vals.includes(row[col])); return q; },
        is(col, val) { filters.push((row) => row[col] === val); return q; },
        gte(col, val) { filters.push((row) => row[col] >= val); return q; },
        lte(col, val) { filters.push((row) => row[col] <= val); return q; },
        order() { return q; },
        limit() { return q; },
        range(from, to) { range = [from, to]; return q; },
        rows() { const all = (tables[table] ?? []).filter((row) => filters.every((f) => f(row))); return range ? all.slice(range[0], range[1] + 1) : all; },
        maybeSingle() { return Promise.resolve({ data: q.rows()[0] ?? null, error: null }); },
        single() { const r = q.rows(); return Promise.resolve(r.length === 1 ? { data: r[0], error: null } : { data: null, error: { code: "PGRST116" } }); },
        then(resolve, reject) { return Promise.resolve({ data: q.rows(), error: null }).then(resolve, reject); },
      };
      return q;
    },
  };
}
const UID = "00000000-0000-4000-8000-000000000001";
const SCARF = "00000000-0000-4000-8000-0000000000aa";
const HOOD = "00000000-0000-4000-8000-0000000000bb";
const own = (row) => ({ ...row, user_id: UID });
function tablesFor(projects) {
  const t = { craft_projects: [], projects: [], project_sections: [], tasks: [], task_checklist_items: [], work_sessions: [], work_session_items: [], craft_parts: [] };
  for (const { id, name, input, stage = "In Progress" } of projects) {
    t.craft_projects.push(own({ project_id: id, active_part_id: input.active_part_id }));
    t.projects.push(own({ id, name, stage, unit_label: "stitches", target_date: input.pace.project.target_date, pace_settings: null }));
    t.tasks.push(...input.pace.tasks.map((task) => own({ ...task, project_id: id, title: task.id, is_recurring_template: false, source_checklist_item_id: null })));
    t.task_checklist_items.push(...input.pace.items.map((item, n) => own({ ...item, text: `Row ${n + 1}`, sort_order: n,
      completed_at: input.rows.find((row) => row.item_id === item.id)?.completed_at ?? null })));
    t.work_sessions.push(...input.pace.sessions.map((s) => own({ ...s, project_id: id, started_at: null, ended_at: null, created_at: `${s.session_date}T20:00:00Z`, note: null, exclude_reason: null, source: "manual" })));
    for (const s of input.pace.sessions) {
      t.work_session_items.push(...s.item_ids.map((itemId) => own({ session_id: s.id, checklist_item_id: itemId, in_progress: false })));
      t.work_session_items.push(...(s.in_progress_item_ids ?? []).map((itemId) => own({ session_id: s.id, checklist_item_id: itemId, in_progress: true })));
    }
    t.craft_parts.push(...input.parts.map((part) => own({ ...part, project_id: id })));
  }
  return t;
}
const paceReq = (db, query = "") => {
  const r = new NextRequest(`http://localhost/api/craft/pace${query}`);
  writeInternalAuthContext(r, { supabase: db, userId: UID, user: { id: UID }, authSource: "session" });
  return r;
};
async function atScarfEvening(fn) {
  const realDate = Date;
  globalThis.Date = class extends realDate { constructor(...args) { super(...(args.length ? args : ["2026-11-23T01:24:00Z"])); } static now() { return new realDate("2026-11-23T01:24:00Z").getTime(); } };
  try { return await fn(); } finally { globalThis.Date = realDate; }
}

// ── Pace fixes 1/4 (Baseline 41b1d2a4): the header chip by tab, sharing time by due dates, a shared finish date ──

/** A hand-made estimate with just what the shared time reads (so the numbers on Brent's 12/1 screen can be pinned exactly). */
function fake({ need, due, work, days, today = "2026-12-01", sittings = [], rows = 17, word = "row", ready = true, plan = null, chip = { kind: "ok", label: "On track" } }) {
  return {
    today, target_date: due, chip, mode: "equal", row_word: word, rows_left: 300, rows_needed_per_day: rows, work_left_minutes: work, available_days: days,
    walk_minutes: Array(80).fill(3.9), measured: true, sitting_days: sittings,
    forecast: { needed_minutes_per_day: need, finish_ready: ready, plan_cadence_minutes_per_day: plan },
  };
}
/** `you` minutes a day: ten days of sittings ending today, all on the first project. */
const tenDays = (minutes, today = "2026-12-01") => Array.from({ length: 10 }, (_, i) => ({ date: new Date(Date.parse(`${today}T00:00:00Z`) - (9 - i) * 86400000).toISOString().slice(0, 10), minutes }));
// Today Tue 12/1: Mom's One Row Scarf 58.4 a day due 12/18 (18 days), Sophie's Hood 65.9 a day due 12/22 (22 days), you 114.6 over 10 days.
const mom = (extra = {}) => fake({ need: 58.4, due: "2026-12-18", work: 1051, days: 18, rows: 15, ...extra });
const sophie = (extra = {}) => fake({ need: 65.9, due: "2026-12-22", work: 1450, days: 22, rows: 17, sittings: tenDays(114.6), ...extra });
const screen1201 = () => share([entry("mom", "Mom's One Row Scarf", mom()), entry("sophie", "Sophie Hood", sophie())], "2026-12-01");

await test("pace fixes 4: Mom 58.4 due 12/18, Sophie 65.9 due 12/22, you 114.6: both fit (no 'not both'), Sophie gets 56 until Dec 18 then 115, shared finish Dec 22", () => {
  const s = screen1201();
  assert.equal(s.you_minutes_per_day, 114.6);
  assert.equal(s.tiles[0].value, "124", "needed 124 (58.4 + 65.9) is more than the 115 a day, and it still fits by due date");
  assert.equal(s.warn, null, "the false 'but not both' banner is gone");
  assert.deepEqual(s.projects.map((p) => [p.name, p.state, p.finish]), [["Mom's One Row Scarf", "tight", "2026-12-18"], ["Sophie Hood", "tight", "2026-12-22"]]);
  const [m, h] = s.projects;
  assert.equal(m.given, 58.4);
  assert.ok(Math.abs(h.given - 56.2) < 1e-9, `Sophie gets ${h.given} today (114.6 − 58.4)`);
  assert.equal(Math.round(h.given), 56);
  assert.deepEqual(h.schedule, [{ from: "2026-12-01", to: "2026-12-18", minutes: 56 }, { from: "2026-12-19", to: "2026-12-21", minutes: 115 }], "the finishing day (a part day) isn't a run");
  assert.equal(h.line, "Tight with time shared."); assert.equal(h.finish, "2026-12-22");
  assert.equal(h.rows_text, "17 rows a day from now");
  assert.deepEqual(s.note, { strong: "Both fit: ", rest: "Sophie Hood gets 56 min a day until Dec 18, then 115 min/day." });
  assert.deepEqual(s.chip, { kind: "tight", label: "Tight" });
});

await test("slice 4: a Tight gift with its own open measured section says it isn't known yet; the numbers are the closed ones", () => {
  const open = (e) => ({ ...e, until_measures: ["Hand: at least 1 more round, until it measures"] });
  const gifts = (first, second) => share([entry("mom", "Mom's One Row Scarf", first), entry("sophie", "Sophie Hood", second)], "2026-12-01").projects;
  const [m] = gifts(open(mom()), sophie()), [closed] = gifts(mom(), sophie());
  assert.equal(m.line, "Tight with time shared; not known yet: open until it measures.");
  assert.deepEqual([m.state, m.finish, m.given, m.needed, m.rows_text], [closed.state, closed.finish, closed.given, closed.needed, closed.rows_text]);
});
await test("slice 4: a Tight gift behind one with an open section names it", () => {
  const open = (e) => ({ ...e, until_measures: ["Hand: at least 1 more round, until it measures"] });
  const [, h] = share([entry("mom", "Mom's One Row Scarf", open(mom())), entry("sophie", "Sophie Hood", sophie())], "2026-12-01").projects;
  assert.equal(h.line, "Tight with time shared; not known yet: Mom's One Row Scarf comes first and is open until it measures.");
});
await test("pace fixes 4: the check is by due date, not by a flat daily split (needed 124 vs 115 fits; the old split said short)", () => {
  // Cumulative, soonest due first: by Dec 18 Mom's 1,051 min ≤ 114.6 × 18; by Dec 22 both's 2,501 ≤ 114.6 × 22 = 2,521.
  const s = screen1201();
  assert.ok(1051 <= 114.6 * 18 && 1051 + 1450 <= 114.6 * 22);
  assert.ok(s.projects.every((p) => p.state !== "short"));
  // The same two projects with 5 min a day less: by Dec 22 they need 2,501 > 109.6 × 22 = 2,411: Sophie runs out after her due date.
  const less = share([entry("mom", "Mom's One Row Scarf", mom()), entry("sophie", "Sophie Hood", sophie({ sittings: tenDays(109.6) }))], "2026-12-01");
  assert.equal(less.projects[0].state, "tight", "Mom still finishes on Dec 18");
  assert.equal(less.projects[1].state, "short");
  assert.ok(less.projects[1].finish > "2026-12-22" && less.projects[1].finish <= "2026-12-26", less.projects[1].finish);
  assert.match(less.projects[1].line, /^Short: 51 min a day left for it, about \d+ rows\.$/); assert.ok(less.projects[1].finish > "2026-12-22");
  assert.equal(less.warn.strong, "At 110 min a day there is time for Mom's One Row Scarf, but not both.");
  assert.equal(less.note, null, "no good news while one is short");
  assert.deepEqual(less.chip, { kind: "short", label: "Short" });
});

await test("pace fixes 4: when nobody can fit, the banner still warns", () => {
  const hopeless = share([entry("mom", "Mom's One Row Scarf", mom({ need: 120, work: 2160 })), entry("sophie", "Sophie Hood", sophie({ need: 90, work: 1980, sittings: tenDays(100) }))], "2026-12-01");
  assert.deepEqual(hopeless.projects.map((p) => p.state), ["short", "short"]);
  assert.equal(hopeless.warn.strong, "At 100 min a day there isn't time for either.");
  assert.deepEqual(hopeless.chip, { kind: "short", label: "Short" });
});

await test("pace fixes 4: rounding: you 115.4 and Mom 57.6 leave Sophie 57.8, shown as 58 (each number is rounded on its own)", () => {
  const s = share([entry("mom", "Mom's One Row Scarf", mom({ need: 57.6, work: 1037 })), entry("sophie", "Sophie Hood", sophie({ sittings: tenDays(115.4) }))], "2026-12-01");
  assert.equal(s.you_minutes_per_day, 115.4);
  assert.ok(Math.abs(s.projects[1].given - 57.8) < 1e-9);
  const html = render(ui.SharedTimeBox, { shared: s });
  assert.match(html, /<strong>115<\/strong> min a day/);
  assert.match(html, /<strong>124<\/strong> min a day/, "needed 57.6 + 65.9 = 123.5, shown 124");
});

await test("pace fixes 4: spare minutes go to the soonest due project; a project whose work is used up gives its minutes to the next", () => {
  const sim = need(shared, "simulateShared");
  const today = "2026-12-01";
  // Plenty of time: both finish early; the soonest due takes the spare first.
  const r = sim([
    { id: "a", due: "2026-12-18", need: 58.4, work: 1051, days: 18 },
    { id: "b", due: "2026-12-22", need: 65.9, work: 1450, days: 22 },
  ], today, 400);
  assert.equal(r.get("a").finish, "2026-12-04", "1,051 min at 58.4 + 275.7 spare = 334 a day: 4 days");
  assert.ok(r.get("b").finish > r.get("a").finish && r.get("b").finish < "2026-12-12");
  assert.equal(r.get("a").today, 400 - 65.9, "today the soonest due takes everything that is not the other's own minutes");
  // No minutes: nothing finishes. Work already used up: finishes today.
  assert.equal(sim([{ id: "a", due: "2026-12-18", need: 58.4, work: 1051, days: 18 }], today, 0).get("a").finish, null);
  assert.equal(sim([{ id: "a", due: "2026-12-18", need: 0, work: 0, days: 18 }], today, 50).get("a").finish, today);
  // Past its due date a project takes everything it has left, before anyone else's own minutes: a late project is served first.
  const late = sim([
    { id: "late", due: "2026-12-01", need: 100, work: 300, days: 1 },
    { id: "b", due: "2026-12-10", need: 50, work: 450, days: 10 },
  ], today, 120);
  // FR1 (B1): it needs 300 by the end of today (its due day, 100 a day was only its first-day pace), so it asks for what is left, not its fixed
  // 100: a project behind its own pace asks for the catch-up rate before later projects take theirs.
  assert.equal(late.get("late").today, 120, "behind its own pace on its due day: all it can have, before the next one's own minutes");
  assert.equal(late.get("b").today, 0);
});

await test("pace fixes 4: one project alone: Fits when its work runs out 3 or more days early, Tight within 2 days of the due date (the due date included), Short after it", () => {
  const one = (minutes) => share([entry("p", "Hat", fake({ need: 60, due: "2026-12-11", work: 660, days: 11, sittings: tenDays(minutes) }))], "2026-12-01");
  assert.equal(one(60).projects[0].state, "tight", "exactly its need: runs out on the due date");
  assert.equal(one(60).projects[0].finish, "2026-12-11", "60 a day from Dec 1: 11 days, today and the due date both count");
  assert.equal(one(75).projects[0].state, "tight", "9 days: Dec 9, 2 days early");
  assert.equal(one(75).projects[0].finish, "2026-12-09");
  assert.equal(one(100).projects[0].state, "fits", "7 days: Dec 7, 4 days early");
  assert.equal(one(100).projects[0].line, "Fits, at your speed.", "alone it isn't 'with time shared'");
  assert.equal(one(40).projects[0].state, "short");
  assert.deepEqual([one(100).chip?.label, one(75).chip?.label, one(40).chip?.label], ["Fits", "Tight", "Short"]);
});

// ── Pace fixes, fix round 1 (Baseline 989dd225): a third project, the horizon, and one way of counting days ──

const addDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

await test("pace fixes FR1 (B1): the 12/1 screen plus a third project due Dec 31 (186 min, 6 a day): every due date passes the cumulative check, so nobody is Short and there is no banner", () => {
  const you = 114.6;
  // The task's rule: for each due date, the work of every project due by then <= your minutes a day x days to that date.
  assert.ok(1051 <= you * 18 && 1051 + 1450 <= you * 22 && 1051 + 1450 + 186 <= you * 31, "the cumulative check passes");
  for (const [work, hatNeed] of [[186, 6], [620, 20]]) {
    const s = share([
      entry("mom", "Mom's One Row Scarf", mom()), entry("sophie", "Sophie Hood", sophie()),
      entry("hat", "Hat", fake({ need: hatNeed, due: "2026-12-31", work, days: 31 })),
    ], "2026-12-01");
    assert.deepEqual(s.projects.map((p) => [p.name, p.state === "short" ? "short" : "fits", p.finish <= p.due]), [["Mom's One Row Scarf", "fits", true], ["Sophie Hood", "fits", true], ["Hat", "fits", true]], `Hat ${work} min`);
    assert.equal(s.warn, null, `no 'not all 3' banner (Hat ${work} min)`);
    assert.notEqual(s.chip?.label, "Short");
    assert.equal(s.projects[1].finish, "2026-12-22", "Sophie still finishes on her due date");
  }
});

await test("pace fixes FR1 (B1): 900 / 1,000 / 900 min due day 10 / 20 / 30 at 100 a day (1,900 <= 2,000 and 2,800 <= 3,000): all finish by their due dates", () => {
  const sim = need(shared, "simulateShared");
  const today = "2026-12-01";
  const ps = [{ id: "p1", due: addDay(today, 9), need: 90, work: 900, days: 10 }, { id: "p2", due: addDay(today, 19), need: 50, work: 1000, days: 20 }, { id: "p3", due: addDay(today, 29), need: 30, work: 900, days: 30 }];
  const r = sim(ps, today, 100);
  assert.deepEqual(ps.map((p) => [p.id, r.get(p.id).finish <= p.due]), [["p1", true], ["p2", true], ["p3", true]]);
  // With less time it is really short: 1,900 min by day 20 needs 95 a day, so at 90 the second one runs out late.
  const tight = sim(ps, today, 90);
  assert.ok(tight.get("p2").finish > ps[1].due, "1,900 min by day 20 needs 95 a day: at 90 the second one is late");
});

await test("pace fixes FR1 (B1): the due-date rule holds for any number of projects: whenever the cumulative check passes, no project is Short (seeded random sets of 2 to 6)", () => {
  const sim = need(shared, "simulateShared");
  const today = "2026-12-01";
  let seed = 20261201;
  const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  let checked = 0;
  for (let round = 0; round < 3000; round += 1) {
    const n = 2 + Math.floor(rand() * 5);
    const you = 20 + Math.floor(rand() * 180);
    const ps = Array.from({ length: n }, (_, i) => {
      const days = 1 + Math.floor(rand() * 60);
      return { id: `p${i}`, days, due: addDay(today, days - 1), work: Math.floor(rand() * you * days * 0.9) + 1 };
    }).sort((a, b) => a.due.localeCompare(b.due)).map((p) => ({ ...p, need: p.work / p.days }));
    // The cumulative check, soonest due first.
    let sum = 0, passes = true;
    for (const p of ps) { sum += p.work; if (sum > you * p.days + 1e-9) passes = false; }
    if (!passes) continue;
    checked += 1;
    const r = sim(ps, today, you);
    for (const p of ps) assert.ok(r.get(p.id).finish !== null && r.get(p.id).finish <= p.due, `round ${round}: ${p.id} (${p.work} min by day ${p.days}) with you ${you}: ${JSON.stringify(ps.map((q) => [q.work, q.days]))}`);
  }
  assert.ok(checked > 200, `only ${checked} sets passed the check`);
});

await test("pace fixes FR1 (horizon): a project not finished within the walk is Short only when the walk passed its due date (due 2040-12-01, 10,000 min at 2 a day: it fits)", () => {
  const today = "2026-12-01";
  const days = Math.round((Date.parse("2040-12-01") - Date.parse(today)) / 86400000) + 1;
  const s = share([entry("far", "Blanket", fake({ need: 10000 / days, due: "2040-12-01", work: 10000, days, sittings: tenDays(2) }))], today);
  const [line] = s.projects;
  assert.notEqual(line.state, "short", line.line);
  assert.equal(s.warn, null, "no 'there isn't time' banner");
  assert.notEqual(s.chip?.label, "Short");
  assert.ok(line.finish > "2040-01-01" && line.finish <= "2040-12-01", `it runs out on day 5,000: ${line.finish}`);
  // Really short far away still says so: 10,000 min at 2 a day against a due date 4,000 days out runs out after it.
  const nearer = share([entry("far", "Blanket", fake({ need: 10000 / 4001, due: addDay(today, 4000), work: 10000, days: 4001, sittings: tenDays(2) }))], today);
  assert.equal(nearer.projects[0].state, "short");
  // Where the walk stops before the due date, nobody is called Short for it.
  const sim = need(shared, "simulateShared");
  const beyond = sim([{ id: "x", due: "2300-01-01", need: 1, work: 1e9, days: 100000 }], today, 2).get("x");
  assert.equal(beyond.finish, null);
  assert.ok(beyond.checked_to < "2300-01-01", "it says how far it walked");
  const unknown = share([entry("x", "Very far", fake({ need: 1, due: "2300-01-01", work: 1e9, days: 100000, sittings: tenDays(2) }))], today);
  assert.notEqual(unknown.projects[0].state, "short");
  assert.equal(unknown.warn, null);
});

await test("pace fixes FR1 (day counting): one project alone shows the same finish date on This project and on All projects (today counts as a working day on both)", () => {
  const today = "2026-12-01";
  const one = ({ rows, target, done, minutes }) => {
    const items = [], rowList = [];
    for (let r = 1; r <= rows; r += 1) {
      items.push({ id: `r${r}`, task_id: "t", is_done: r <= done, unit_count: 30, work_type: "knit", craft_part_id: "p", craft_row: r });
      rowList.push({ item_id: `r${r}`, part_id: "p", row: r, is_done: r <= done, completed_at: null });
    }
    const per = Math.floor(done / 3);
    const sessions = [0, 1, 2].map((i) => ({ id: `s${i}`, task_id: "t", session_date: addDay(today, -i), minutes, exclude_from_stats: false, item_ids: items.slice(i * per, (i + 1) * per).map((item) => item.id), in_progress_item_ids: [], extra_units: null, extra_work_type: null }));
    return { pace: { project: { unit_label: "stitches", target_date: target, pace_settings: null }, sections: [], tasks: [{ id: "t", status: "In Progress", estimated_minutes: Math.round((rows * 30 * 9.95) / 60), unit_count: null, work_type: "knit", is_sample: false, section_id: null }], items, sessions, today, otherProjectRates: [] },
      parts: [{ id: "p", name: "P", sort_order: 0, row_word: "row", total_rows: rows }], rows: rowList, active_part_id: "p" };
  };
  for (const input of [{ rows: 300, target: "2026-12-30", done: 30, minutes: 60 }, { rows: 300, target: "2027-01-30", done: 30, minutes: 60 }, { rows: 200, target: "2026-12-20", done: 60, minutes: 45 }, { rows: 400, target: "2027-03-01", done: 90, minutes: 80 }]) {
    const e = est(one(input));
    const s = share([entry("p", "P", e)], today);
    assert.ok(e.finish.ready && e.finish.date, "a finish date to compare");
    assert.equal(s.projects[0].finish, e.finish.date, `${JSON.stringify(input)}: This project ${e.finish.date}, All projects ${s.projects[0].finish}`);
    // The work runs out on the last day it is worked: today plus the days of work minus one (540 min at 60 a day is Dec 9, never Dec 10).
    const days = Math.ceil(e.work_left_minutes / e.forecast.cadence_minutes_per_day - 1e-9);
    assert.equal(e.finish.date, addDay(today, Math.max(0, days - 1)));
  }
});

// ── Pace fixes, fix round 2 (Baseline 989dd225): planned starts, one done rule, one first day ──

/**
 * A real project through buildCraftEstimate: 12 rows of 60 stitches, `done` of them ticked in three 60-minute sittings (Dec 1, Nov 30, Nov 29,
 * so it works at `minutes` a day), `extra` minutes of finishing on top of the 60-minute rows. `start` puts its section's planned start later.
 */
function lone({ today = "2026-12-01", target, rows = 12, done = 3, extra = 0, minutes = [60, 60, 60], start = null, id = "p" }) {
  const items = Array.from({ length: rows }, (_, i) => ({ id: `${id}r${i}`, task_id: `${id}t`, is_done: i < done, unit_count: 60, work_type: "knit", craft_part_id: `${id}p`, craft_row: i + 1 }));
  const per = Math.max(1, Math.floor(done / 3));
  const sessions = done === 0 ? [] : [0, 1, 2].map((i) => ({ id: `${id}s${i}`, task_id: `${id}t`, session_date: addDay(today, -i), minutes: minutes[i], exclude_from_stats: false,
    item_ids: items.slice(i * per, (i + 1) * per).map((item) => item.id), in_progress_item_ids: [], extra_units: null, extra_work_type: null }));
  const tasks = [{ id: `${id}t`, status: "In Progress", estimated_minutes: rows * 60, unit_count: null, work_type: "knit", is_sample: false, section_id: start ? `${id}lane` : null }];
  if (extra > 0) tasks.push({ id: `${id}fin`, status: "Planned", estimated_minutes: extra, unit_count: null, work_type: null, is_sample: false, section_id: null });
  return {
    pace: { project: { unit_label: "stitches", target_date: target, pace_settings: null }, sections: start ? [{ id: `${id}lane`, planned_start: start, planned_end: target }] : [], tasks, items, sessions, today, otherProjectRates: [] },
    parts: [{ id: `${id}p`, name: id, sort_order: 0, row_word: "row", total_rows: rows }],
    rows: items.map((item) => ({ item_id: item.id, part_id: `${id}p`, row: item.craft_row, is_done: item.is_done, completed_at: null })), active_part_id: `${id}p`,
  };
}

await test("pace fixes FR2 (F1): planned starts: A 200 min due 12/3, B 200 due 12/4 not before 12/3, C 100 due 12/5, you 100 a day: every project fits (A Dec 1-2, B Dec 3-4, C Dec 5), no banner", () => {
  const today = "2026-12-01";
  const job = (id, work, due, start = 1) => ({ id, work, due: addDay(today, due - 1), days: due - start + 1, need: Math.round((work / (due - start + 1)) * 10) / 10 });
  const sim = need(shared, "simulateShared");
  const ps = [job("A", 200, 3), job("B", 200, 4, 3), job("C", 100, 5)];
  const r = sim(ps, today, 100);
  assert.deepEqual(ps.map((p) => [p.id, r.get(p.id).finish]), [["A", "2026-12-02"], ["B", "2026-12-04"], ["C", "2026-12-05"]], "the earliest-due-first schedule that respects the planned starts");
  // The same through buildSharedTime with hand-made estimates: no Short, no 'not all 3'.
  const asEntry = (p, i) => entry(p.id, p.id, fake({ need: p.need, due: p.due, work: p.work, days: p.days, today, sittings: i === 0 ? tenDays(100, today).slice(-3) : [] }));
  const s = share(ps.map(asEntry), today);
  assert.ok(s.projects.every((p) => p.state !== "short"), JSON.stringify(s.projects.map((p) => [p.name, p.state, p.finish])));
  assert.equal(s.warn, null);
  assert.notEqual(s.chip?.label, "Short");
  // Same due date: B (100 min, not before Dec 3) and A (200 due Dec 3) and C (100 due Dec 4).
  const tie = [job("A", 200, 3), job("B", 100, 3, 3), job("C", 100, 4)];
  const t = share(tie.map(asEntry), today);
  assert.ok(t.projects.every((p) => p.state !== "short" && p.finish <= p.due), JSON.stringify(t.projects.map((p) => [p.name, p.state, p.finish])));
  assert.equal(t.warn, null);
  // A project that really is short still warns, with its own lateness: A 200 by Dec 2, B 200 by Dec 3, C 100 by Dec 5 needs 500 by Dec 5 but 400 by Dec 3.
  const hard = share([job("A", 200, 2), job("B", 200, 3), job("C", 100, 5)].map(asEntry), today);
  assert.equal(hard.projects[1].state, "short");
  assert.equal(hard.projects[1].finish, "2026-12-04");
  assert.equal(shared.finishFactWithShared([{ key: "finish", label: "Finish", strong: "No date yet", small: "" }], hard, hard.projects[1].project_id)[1].small, "1 day late.");
  assert.match(hard.warn.strong, /time for A and C, but not all 3/);
});

await test("pace fixes FR2 (F1): the same planned-start set through real buildCraftEstimate outputs (sections with planned starts)", () => {
  const today = "2026-12-01";
  // A: 2 rows left (200 min), due Dec 3, 3 done rows in 100-minute sittings (you = 100 a day). B: 2 rows left (200 min), section starts Dec 3, due Dec 4. C: 1 row (100 min), due Dec 5.
  const real = (id, left, due, start, done) => {
    const total = left + done;
    const items = Array.from({ length: total }, (_, i) => ({ id: `${id}${i}`, task_id: `${id}t`, is_done: i < done, unit_count: 100, work_type: "knit", craft_part_id: `${id}p`, craft_row: i + 1 }));
    const sessions = done ? [0, 1, 2].map((i) => ({ id: `${id}s${i}`, task_id: `${id}t`, session_date: addDay(today, -i), minutes: 100, exclude_from_stats: false, item_ids: [items[i].id], in_progress_item_ids: [], extra_units: null, extra_work_type: null })) : [];
    const input = {
      pace: { project: { unit_label: "stitches", target_date: due, pace_settings: null }, sections: [{ id: `${id}x`, planned_start: start, planned_end: due }],
        tasks: [{ id: `${id}t`, status: "In Progress", estimated_minutes: 100 * total, unit_count: null, work_type: "knit", is_sample: false, section_id: `${id}x` }], items, sessions, today, otherProjectRates: [] },
      parts: [{ id: `${id}p`, name: id, sort_order: 0, row_word: "row", total_rows: total }],
      rows: items.map((item) => ({ item_id: item.id, part_id: `${id}p`, row: item.craft_row, is_done: item.is_done, completed_at: null })), active_part_id: `${id}p`,
    };
    return entry(id, id, est(input));
  };
  const entries = [real("A", 2, "2026-12-03", today, 3), real("B", 2, "2026-12-04", "2026-12-03", 0), real("C", 1, "2026-12-05", today, 0)];
  assert.deepEqual(entries.map((e) => [e.estimate.work_left_minutes, e.estimate.available_days]), [[200, 3], [200, 2], [100, 5]]);
  const s = share(entries, today);
  assert.equal(s.you_minutes_per_day, 100);
  assert.deepEqual(s.projects.map((p) => [p.name, p.finish]), [["A", "2026-12-02"], ["B", "2026-12-04"], ["C", "2026-12-05"]]);
  assert.ok(s.projects.every((p) => p.state !== "short"));
  assert.equal(s.warn, null);
});

await test("pace fixes FR2 (F1): whenever a schedule soonest due first that respects planned starts finishes everyone by their due date, nobody is Short (seeded random sets, an independent oracle)", () => {
  const sim = need(shared, "simulateShared");
  const today = "2026-12-01";
  let seed = 41011201;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  // The oracle: day by day, every day's minutes go to the soonest due project that has started and has work left.
  const feasible = (ps, you) => {
    const left = ps.map((p) => p.work);
    const last = Math.max(...ps.map((p) => Math.round((Date.parse(p.due) - Date.parse(today)) / 86400000) + 1));
    for (let d = 1; d <= last; d += 1) {
      let room = you;
      const live = ps.map((p, i) => ({ p, i })).filter(({ p, i }) => left[i] > 1e-7 && d >= Math.round((Date.parse(p.due) - Date.parse(today)) / 86400000) + 2 - p.days).sort((a, b) => a.p.due.localeCompare(b.p.due));
      for (const { i } of live) { const give = Math.min(room, left[i]); left[i] -= give; room -= give; }
      for (let i = 0; i < ps.length; i += 1) if (Math.round((Date.parse(ps[i].due) - Date.parse(today)) / 86400000) + 1 === d && left[i] > 1e-7) return false;
    }
    return true;
  };
  let checked = 0, withStarts = 0;
  for (let round = 0; round < 6000; round += 1) {
    const n = 3 + Math.floor(rand() * 4), you = 40 + Math.floor(rand() * 160);
    const ps = Array.from({ length: n }, (_, i) => {
      const dueDay = 1 + Math.floor(rand() * 25), startDay = rand() < 0.5 ? 1 : 1 + Math.floor(rand() * dueDay), days = dueDay - startDay + 1;
      const work = 1 + Math.floor(rand() * you * Math.min(days, 6));
      return { id: `p${i}`, work, due: addDay(today, dueDay - 1), days, need: Math.round((work / days) * 10) / 10 };
    }).sort((a, b) => a.due.localeCompare(b.due) || a.need - b.need);
    if (!feasible(ps, you)) continue;
    checked += 1;
    if (ps.some((p) => p.days < Math.round((Date.parse(p.due) - Date.parse(today)) / 86400000) + 1)) withStarts += 1;
    const r = sim(ps, today, you);
    for (const p of ps) assert.ok(r.get(p.id).finish !== null && r.get(p.id).finish <= p.due, `round ${round} (you ${you}): ${JSON.stringify(ps.map((q) => [q.work, q.due, q.days]))}: ${p.id} ends ${r.get(p.id).finish}`);
  }
  assert.ok(checked > 400 && withStarts > 150, `${checked} feasible sets, ${withStarts} with a later planned start`);
});

await test("pace fixes FR2 (F2): one project alone shows the same finish date on This project and All projects just below, at and above every whole-day boundary", () => {
  const today = "2026-12-01";
  // 540 min of rows at 60 a day, plus 0 / 0.4 / 0.6 / 1 / 59 / 60 / 61 minutes of finishing; due dates around the finish.
  for (const extra of [0, 0.4, 0.6, 1, 59, 60, 61]) {
    for (const target of ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-18"]) {
      const e = est(lone({ target, extra }));
      const line = share([entry("p", "P", e)], today).projects[0];
      assert.ok(e.finish.ready && e.finish.date, "a finish date to compare");
      assert.equal(line.finish, e.finish.date, `extra ${extra}, due ${target}: This project ${e.finish.date}, All projects ${line.finish}`);
      assert.equal(e.chip.kind === "behind", line.state === "short", `extra ${extra}, due ${target}: chip ${e.chip.label} vs ${line.state}`);
      assert.equal(e.chip.kind === "ok", line.state !== "short");
    }
  }
  // The 12/1 case: 541 min at 60 a day, due 12/10: ten days of work, Dec 10, on both tabs (This project said Dec 10, All projects Dec 9).
  const e541 = est(lone({ target: "2026-12-10", extra: 1 }));
  assert.equal(e541.work_left_minutes, 541);
  assert.equal(e541.finish.date, "2026-12-10");
  assert.equal(share([entry("p", "P", e541)], today).projects[0].finish, "2026-12-10");
  // Only whole-minute dust is ignored: 540 exactly is Dec 9.
  assert.equal(est(lone({ target: "2026-12-10", extra: 0 })).finish.date, "2026-12-09");
});

await test("pace fixes FR2 (F2/F3): one project alone: 1,200 random cases (work, speed, due date, planned start): both tabs name the same finish date and the same state", () => {
  const today = "2026-12-01";
  let seed = 7771201;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  let compared = 0, planned = 0;
  for (let round = 0; round < 1200; round += 1) {
    const minutes = [30 + Math.floor(rand() * 90), 30 + Math.floor(rand() * 90), 30 + Math.floor(rand() * 90)];
    const extra = rand() < 0.5 ? 0 : Math.round(rand() * 400 * 10) / 10;
    const start = rand() < 0.4 ? addDay(today, 1 + Math.floor(rand() * 9)) : null;
    const target = addDay(today, (start ? 10 : 0) + Math.floor(rand() * 60));
    const input = lone({ target, extra, minutes, start });
    const e = est(input);
    if (!e.finish.ready || !e.finish.date || e.finish.far_late) continue;
    const line = share([entry("p", "P", e)], today).projects[0];
    compared += 1;
    if (start) planned += 1;
    assert.equal(line.finish, e.finish.date, `round ${round}: ${JSON.stringify({ minutes, extra, start, target })}: This project ${e.finish.date}, All projects ${line.finish}`);
    assert.equal(e.chip.kind === "behind", line.state === "short", `round ${round}: chip ${e.chip.label} vs ${line.state} ${JSON.stringify({ minutes, extra, start, target })}`);
  }
  assert.ok(compared > 700 && planned > 200, `${compared} compared, ${planned} with a later planned start`);
});

await test("pace fixes FR2 (F3): a section that starts later: This project, All projects and the section's end all count from the start (540 min at 60 a day from Dec 3 ends Dec 11)", async () => {
  const input = lone({ target: "2026-12-11", start: "2026-12-03" });
  const e = est(input);
  assert.equal(e.available_days, 9);
  assert.equal(e.finish.date, "2026-12-11");
  assert.equal(share([entry("p", "P", e)], "2026-12-01").projects[0].finish, "2026-12-11");
  assert.equal((await import("../src/lib/pace.ts")).computeForecast(input.pace).sections[0].projected_end, "2026-12-11", "the section's own end");
  assert.equal(e.chip.kind, "ok", "exactly enough days from the start to the due date");
});

// ── Pace fixes, fix round 3 (Baseline 989dd225): exact numbers for dates and health, a project's finish is its last lane's end ──

const paceModule = await import("../src/lib/pace.ts");
/**
 * A real project through computeForecast, buildCraftEstimate and buildSharedTime. Three finished rows (`done` stitches each, one per sitting) set the
 * speed: sitting minutes ÷ stitches, so with 60-minute sittings and 60 stitches a stitch is one minute. `sittings`: [days ago, minutes]. `work`: one
 * row each, `{ stitches, section }`; `finishing`: unit-less tasks `{ minutes, section }`; `sections`: `{ id, planned_start }`.
 */
function fr3({ today = "2026-12-01", target, sittings = [[0, 60], [1, 60], [2, 60]], done = 60, sections = [], work = [], finishing = [] }) {
  const items = [], tasks = [], taskOf = new Map();
  const doneIds = [0, 1, 2].map((i) => `d${i}`);
  doneIds.forEach((id, i) => items.push({ id, task_id: "td", is_done: true, unit_count: done, work_type: "knit", craft_part_id: "p", craft_row: i + 1 }));
  tasks.push({ id: "td", status: "In Progress", estimated_minutes: 0, unit_count: null, work_type: "knit", is_sample: false, section_id: null });
  let row = 3;
  work.forEach((w) => {
    const key = w.section ?? "none";
    if (!taskOf.has(key)) {
      taskOf.set(key, `tw-${key}`);
      tasks.push({ id: `tw-${key}`, status: "In Progress", estimated_minutes: 0, unit_count: null, work_type: "knit", is_sample: false, section_id: w.section ?? null });
    }
    row += 1;
    items.push({ id: `w${row}`, task_id: taskOf.get(key), is_done: false, unit_count: w.stitches, work_type: "knit", craft_part_id: "p", craft_row: row });
  });
  finishing.forEach((f, i) => tasks.push({ id: `fin${i}`, status: "Planned", estimated_minutes: f.minutes, unit_count: null, work_type: null, is_sample: false, section_id: f.section ?? null }));
  const sessions = sittings.map(([ago, minutes], i) => ({ id: `s${i}`, task_id: "td", session_date: addDay(today, -ago), minutes, exclude_from_stats: false,
    item_ids: [doneIds[i]], in_progress_item_ids: [], extra_units: null, extra_work_type: null }));
  return {
    pace: { project: { unit_label: "stitches", target_date: target, pace_settings: null }, sections: sections.map((s) => ({ planned_end: target, ...s })), tasks, items, sessions, today, otherProjectRates: [] },
    parts: [{ id: "p", name: "Body", sort_order: 0, row_word: "row", total_rows: row }],
    rows: items.map((i) => ({ item_id: i.id, part_id: "p", row: i.craft_row, is_done: i.is_done, completed_at: null })), active_part_id: "p",
  };
}
/** What each surface says about the one project: the forecast, This project (the estimate) and All projects. */
function surfaces(input, today = "2026-12-01") {
  const f = paceModule.computeForecast(input.pace), e = est(input), s = share([entry("p", "P", e)], today);
  return { f, e, s, line: s.projects[0] };
}
const dayOf = (n) => addDay("2026-12-01", n - 1);

await test("pace fixes FR3 (Codex 1): 1,821.01 min at 182/3 a day, due Dec 30: the work needs 31 days, so Dec 31, Behind on This project and Short on All projects (no rounding before dividing)", () => {
  const { f, e, s, line } = surfaces(fr3({ target: dayOf(30), sittings: [[0, 60], [1, 61], [2, 61]], work: [{ stitches: 1801 }] }));
  assert.ok(Math.abs(f.cadence_minutes_per_day - 60.7) < 1e-9 && f.work_left_minutes === 1821, "shown as 1,821 min at 60.7 a day");
  assert.equal(f.projected_finish, "2026-12-31");
  assert.equal(f.health, "behind");
  assert.equal(e.chip.kind, "behind");
  assert.equal(e.finish.date, "2026-12-31");
  assert.equal(line.finish, "2026-12-31");
  assert.equal(line.state, "short");
  assert.deepEqual(s.chip, { kind: "short", label: "Short" });
});

await test("pace fixes FR3 (Codex 1): 40 min at 5/14 a day against a Mar 13 target is 112 days, Mar 22: Behind and Short, not On track / Fits; a speed of 0.01 a day still gives a date", () => {
  const low = surfaces(fr3({ target: dayOf(103), sittings: [[0, 1], [6, 2], [13, 2]], work: [{ stitches: 1440 }] }));
  assert.equal(low.f.projected_finish, "2027-03-22");
  assert.equal(low.f.health, "behind");
  assert.equal(low.e.chip.kind, "behind");
  assert.equal(low.line.finish, "2027-03-22");
  assert.equal(low.line.state, "short");
  // 0.14 min over 14 days = 0.01 a day; 1,286 stitches at 0.0467 s each is about a minute: 100 days of work.
  const slow = surfaces(fr3({ target: dayOf(101), sittings: [[0, 0.04], [6, 0.05], [13, 0.05]], work: [{ stitches: 1286 }] }));
  assert.ok(slow.f.projected_finish, "a date, not null");
  assert.equal(slow.e.finish.date, slow.f.projected_finish);
  assert.equal(slow.line.finish, slow.f.projected_finish);
  assert.ok(slow.f.projected_finish >= dayOf(99) && slow.f.projected_finish <= dayOf(101), slow.f.projected_finish);
});

await test("pace fixes FR3 (Opus S1): 5 rows in no section plus a section planned Dec 10 to 15, 60 a day, due Dec 15: not Behind, the finish is the end of the last lane (Dec 11) on every surface", () => {
  const input = fr3({ target: dayOf(15), sections: [{ id: "S", planned_start: dayOf(10) }], work: [{ stitches: 60 }, { stitches: 60 }, { stitches: 60 }, { stitches: 60 }, { stitches: 60 }, { stitches: 60, section: "S" }, { stitches: 60, section: "S" }] });
  const { f, e, s, line } = surfaces(input);
  assert.equal(f.work_left_minutes, 420);
  assert.equal(f.available_days, 15, "work can start today: the days run from today to the due date");
  assert.equal(f.sections[0].projected_end, dayOf(11));
  assert.equal(f.projected_finish, dayOf(11), "the end of the last lane");
  assert.equal(f.health, "on_track");
  assert.equal(e.chip.kind, "ok");
  assert.equal(e.finish.date, dayOf(11));
  assert.equal(line.finish, dayOf(11));
  assert.notEqual(line.state, "short");
  assert.equal(s.warn, null);
  // A section with no planned start next to a later planned one: the unplanned one is work for today.
  const unplanned = surfaces(fr3({ target: dayOf(15), sections: [{ id: "U", planned_start: null }, { id: "S", planned_start: dayOf(10) }],
    work: [...Array.from({ length: 5 }, () => ({ stitches: 60, section: "U" })), { stitches: 60, section: "S" }, { stitches: 60, section: "S" }] }));
  const endOf = (f, id) => f.sections.find((x) => x.section_id === id).projected_end;
  assert.equal(endOf(unplanned.f, "U"), dayOf(5), "the unplanned section works from today");
  assert.equal(endOf(unplanned.f, "S"), dayOf(11), "the planned one waits for its start");
  assert.equal(unplanned.f.projected_finish, dayOf(11));
  assert.equal(unplanned.line.finish, dayOf(11));
  assert.equal(unplanned.e.finish.date, dayOf(11));
});

await test("pace fixes FR3 (Codex follow-up): lanes with a real gap, 120 min from Dec 3 then 180 min from Dec 10 at 60 a day: the project ends with its last lane (Dec 12), on both tabs, with the state to match", () => {
  for (const [due, behind] of [[dayOf(12), false], [dayOf(11), true], [dayOf(13), false]]) {
    const { f, e, line } = surfaces(fr3({ target: due, sections: [{ id: "A", planned_start: dayOf(3) }, { id: "B", planned_start: dayOf(10) }],
      work: [{ stitches: 60, section: "A" }, { stitches: 60, section: "A" }, { stitches: 60, section: "B" }, { stitches: 60, section: "B" }, { stitches: 60, section: "B" }] }));
    assert.deepEqual(f.sections.map((x) => x.projected_end), [dayOf(4), dayOf(12)]);
    assert.equal(f.projected_finish, dayOf(12));
    assert.equal(e.finish.date, dayOf(12));
    assert.equal(line.finish, dayOf(12), "the shared walk waits for the second lane's release");
    assert.equal(f.health === "behind", behind);
    assert.equal(e.chip.kind === "behind", behind);
    assert.equal(line.state === "short", behind);
    assert.equal(f.available_days, daysBetweenDays(dayOf(3), due) + 1);
  }
});
function daysBetweenDays(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

await test("pace fixes FR3 (Codex 2): a section of 1 stitch (0.4 min) starting Dec 3 takes a working day; the next lane starts the day after (Dec 3, Dec 4), no overlap", () => {
  const { f, e, line } = surfaces(fr3({ target: dayOf(6), done: 150, sections: [{ id: "a", planned_start: dayOf(3) }, { id: "b", planned_start: dayOf(3) }],
    work: [{ stitches: 1, section: "a" }, { stitches: 150, section: "b" }] }));
  assert.ok(Math.abs(f.sections[0].work_left_minutes - 0) < 1, "0.4 min shows as 0");
  assert.deepEqual(f.sections.map((x) => x.projected_end), [dayOf(3), dayOf(4)]);
  assert.equal(f.projected_finish, dayOf(4));
  assert.equal(e.finish.date, dayOf(4));
  assert.equal(line.finish, dayOf(4));
});

await test("pace fixes FR3: a project's lanes in the shared walk: a gap between lanes leaves the minutes to the other projects, and one lane works at most once a day", () => {
  const sim = need(shared, "simulateShared");
  const today = "2026-12-01";
  // Lane A (100 min, Dec 1) then lane B (60 min, from Dec 10), 60 a day, due Dec 12; another project with 600 min due Dec 20.
  const one = { id: "one", due: dayOf(12), work: 160, need: 160 / 12, days: 12, lanes: [{ release: today, minutes: 100 }, { release: dayOf(10), minutes: 60 }] };
  const other = { id: "other", due: dayOf(20), work: 600, need: 30, days: 20 };
  const r = sim([one, other], today, 60);
  assert.ok(r.get("one").finish <= dayOf(12), "it still finishes by its due date");
  assert.ok(r.get("other").schedule.some((run) => run.minutes === 60 && run.from <= dayOf(5) && run.to >= dayOf(9)), "while the project has no lane released, the other one has the whole day");
  const alone = sim([{ ...one }], today, 60);
  assert.equal(alone.get("one").finish, dayOf(10));
  // FR4 (Brent 12/1, "Same day"): two released lanes of 30 min fit in one day of 60 (this was pinned as Dec 2, whole-day lanes). The first lane's
  // spare minutes go to the next lane that day; a lane that is not released yet leaves the rest of the day to the other projects.
  const two = sim([{ id: "t", due: dayOf(5), work: 60, need: 12, days: 5, lanes: [{ release: today, minutes: 30 }, { release: today, minutes: 30 }] }], today, 60);
  assert.equal(two.get("t").finish, dayOf(1), "30 + 30 is one day of 60");
  const day = (lanes, you = 60) => sim([{ id: "t", due: dayOf(9), work: lanes.reduce((a, [, m]) => a + m, 0), need: 100, days: 9, lanes: lanes.map(([d, minutes]) => ({ release: dayOf(d), minutes })) }], today, you).get("t").finish;
  assert.equal(day([[1, 90], [1, 90]]), dayOf(3), "two 90-minute sections at 60 a day: Dec 3, not Dec 4");
  assert.equal(day([[3, 0.4], [3, 60]]), dayOf(4), "0.4 + 60 is more than a day");
  assert.equal(day([[3, 0.4], [3, 59]]), dayOf(3), "0.4 + 59 is one day");
  assert.equal(day([[3, 120], [10, 180]]), dayOf(12), "a gap before the second lane: its release, Dec 10, 11 and 12");
  assert.equal(day([[1, 30], [4, 30]]), dayOf(4), "the second lane is not released on Dec 1: the rest of the day is not used");
  // The spare minutes of a day with a lane not yet released go to another project.
  const shareDay = sim([{ id: "one", due: dayOf(9), work: 60, need: 100, days: 9, lanes: [{ release: today, minutes: 30 }, { release: dayOf(4), minutes: 30 }] }, { id: "other", due: dayOf(20), work: 600, need: 30, days: 20 }], today, 60);
  assert.equal(shareDay.get("other").today, 30, "30 of the day's 60 go to the other project");
  assert.equal(shareDay.get("one").finish, dayOf(4));
});

await test("pace fixes FR3: the 12/1 screen from the exact numbers (Mom 1,051 min over 18 days, Sophie 1,450 over 22, you 114.6): the same screen, and the note keeps every run (never reads a middle run as 'from then on')", () => {
  const exact = (e, work, lanes) => ({ ...e, work_left_exact: work, work_lanes: lanes });
  const s = share([entry("mom", "Mom's One Row Scarf", exact(mom(), 1051, [{ release: "2026-12-01", minutes: 1051 }])), entry("sophie", "Sophie Hood", exact(sophie(), 1450, [{ release: "2026-12-01", minutes: 1450 }]))], "2026-12-01");
  assert.equal(s.warn, null);
  assert.deepEqual(s.projects.map((p) => [p.name, p.state, p.finish]), [["Mom's One Row Scarf", "tight", "2026-12-18"], ["Sophie Hood", "tight", "2026-12-22"]]);
  assert.deepEqual(s.note, { strong: "Both fit: ", rest: "Sophie Hood gets 56 min a day until Dec 18, then 115 min/day." });
  assert.deepEqual(s.chip, { kind: "tight", label: "Tight" });
  // A project whose lanes have a gap, next to one that fills it: more than three runs, every one named up to the third, then "and so on".
  const gap = share([
    entry("one", "Gap hat", exact(fake({ need: 13.3, due: "2026-12-12", work: 160, days: 12, sittings: tenDays(60) }), 160, [{ release: "2026-12-01", minutes: 100 }, { release: "2026-12-10", minutes: 60 }])),
    entry("two", "Long blanket", exact(fake({ need: 30, due: "2026-12-20", work: 600, days: 20 }), 600, [{ release: "2026-12-01", minutes: 600 }])),
  ], "2026-12-01");
  assert.equal(gap.warn, null);
  assert.match(gap.note.rest, /^Gap hat gets 30 min a day until Dec 3, then 10 min\/day until Dec 4, then 0 min\/day until Dec 9, and so on; Long blanket gets 30 min a day until Dec 3, then 50 min\/day until Dec 4, then 60 min\/day until Dec 9, and so on\.$/);
});

await test("pace fixes FR3: one project alone, 1,500 random projects (cadence, work, sections, planned starts, gaps, finishing): the forecast, This project, All projects and the last lane's end agree, and the state follows", () => {
  let seed = 3312012;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const pick = (n) => Math.floor(rand() * n);
  let compared = 0, gaps = 0, unsectioned = 0, behindCount = 0, divisions = 0;
  for (let round = 0; round < 1500; round += 1) {
    const sittings = [[0, 20 + pick(100) + (rand() < 0.5 ? 0 : Math.round(rand() * 10) / 10)], [1 + pick(3), 20 + pick(100)], [4 + pick(10), 5 + pick(100)]];
    const total = sittings.reduce((sum, [, m]) => sum + m, 0);
    const span = Math.max(...sittings.map(([ago]) => ago)) + 1;
    const cadence = total / span, minPerStitch = total / 180;
    const sectionCount = pick(4);
    const sections = Array.from({ length: sectionCount }, (_, i) => ({ id: `s${i}`, planned_start: rand() < 0.25 ? null : addDay("2026-12-01", pick(16) - 2) }));
    const work = [], finishing = [];
    for (let i = 0; i < sectionCount + 1; i += 1) {
      const section = i < sectionCount ? sections[i].id : null;
      if (i === sectionCount && rand() < 0.4) continue;
      for (let r = 0, n = pick(4); r < n; r += 1) work.push({ stitches: 1 + pick(260), section });
      if (rand() < 0.3) finishing.push({ minutes: 1 + pick(120), section });
    }
    if (work.length + finishing.length === 0) continue;
    const target = addDay("2026-12-01", pick(60));
    const input = fr3({ target, sittings, sections, work, finishing });
    // The independent walk: the lanes (a section with unit rows; everything else is one lane for today), by release day, a day at a time:
    // each day has `cadence` minutes; a lane uses them until it is done and the rest of the day goes to the next lane if it is released.
    const withRows = new Set(work.filter((w) => w.section).map((w) => w.section));
    const lanes = sections.filter((x) => withRows.has(x.id)).map((x) => ({
      id: x.id, planned: x.planned_start, release: x.planned_start && x.planned_start > "2026-12-01" ? x.planned_start : "2026-12-01",
      minutes: work.filter((w) => w.section === x.id).reduce((sum, w) => sum + w.stitches * minPerStitch, 0) + finishing.filter((fin) => fin.section === x.id).reduce((sum, fin) => sum + fin.minutes, 0),
    }));
    const rest = work.filter((w) => !w.section || !withRows.has(w.section)).reduce((sum, w) => sum + w.stitches * minPerStitch, 0)
      + finishing.filter((fin) => !fin.section || !withRows.has(fin.section)).reduce((sum, fin) => sum + fin.minutes, 0);
    if (rest > 1e-6) { lanes.push({ id: null, planned: null, release: "2026-12-01", minutes: rest }); unsectioned += 1; }
    // By release day; among lanes released the same day the sections come first (planned start, none last, then id), the rest last.
    const key = (lane) => `${lane.release}|${lane.id === null ? 1 : 0}|${lane.planned ?? "9999"}|${lane.id}`;
    lanes.sort((a, b) => (key(a) < key(b) ? -1 : 1));
    if (lanes.length > 0 && lanes[0].release > target) continue;
    let date = "2026-12-01", used = 0, finish = null, jumped = false, allWork = 0;
    const ends = new Map();
    for (const lane of lanes) {
      let left = lane.minutes;
      if (left <= 1e-6) continue;
      allWork += left;
      if (date < lane.release) { jumped = true; gaps += 1; date = lane.release; used = 0; }
      while (left > 1e-6) {
        if (cadence - used <= 1e-6) { date = addDay(date, 1); used = 0; }
        const take = Math.min(left, cadence - used);
        left -= take;
        used += take;
      }
      ends.set(lane.id, date);
      finish = date;
    }
    // No gap between lanes: the one division, first day + ceil(all the work ÷ cadence) - 1.
    if (!jumped && lanes.length > 0) {
      assert.equal(finish, addDay("2026-12-01", Math.ceil(allWork / cadence - 1e-6) - 1), `round ${round}: no gaps, one division`);
      divisions += 1;
    }
    const { f, e, line } = surfaces(input);
    assert.equal(f.projected_finish, finish, `round ${round}: forecast ${f.projected_finish}, last lane ${finish}: ${JSON.stringify({ sittings, sections, work, finishing, target })}`);
    for (const lane of f.sections) if (ends.has(lane.section_id)) assert.equal(lane.projected_end, ends.get(lane.section_id), `round ${round}: lane ${lane.section_id}`);
    if (e.finish.date) assert.equal(e.finish.date, finish, `round ${round}: This project`);
    assert.equal(line.finish, finish, `round ${round}: All projects ${line.finish} vs ${finish}: ${JSON.stringify({ sittings, sections, work, finishing, target })}`);
    const behind = finish > target;
    assert.equal(f.health === "behind", behind, `round ${round}: health`);
    assert.equal(e.chip.kind === "behind", behind, `round ${round}: chip ${e.chip.label}`);
    assert.equal(line.state === "short", behind, `round ${round}: state ${line.state}, finish ${finish}, due ${target}`);
    compared += 1;
    if (behind) behindCount += 1;
  }
  assert.ok(compared > 1000 && gaps > 100 && unsectioned > 500 && behindCount > 150 && divisions > 300, `${divisions} no-gap divisions, ${compared} compared, ${gaps} with a gap, ${unsectioned} with unsectioned work, ${behindCount} behind`);
});

await test("pace fixes 1: the gifts carry the worst project's chip, a project's details its own; Past due is its own state", () => {
  const e = fake({ need: 58.4, due: "2026-12-18", work: 1051, days: 18 });
  assert.deepEqual(screen1201().chip, { kind: "tight", label: "Tight" });
  // A green project chip never stands for all of them while a project is Short.
  assert.equal(share([entry("mom", "Mom's One Row Scarf", mom({ chip: { kind: "ok", label: "On track" } })), entry("sophie", "Sophie Hood", sophie({ sittings: tenDays(109.6) }))], "2026-12-01").chip.label, "Short");
  // Worst first: Past due > Short > Tight > Fits.
  const late = share([entry("old", "Late hat", fake({ need: 10, due: "2026-11-25", work: 80, days: 8 })), entry("mom", "Mom's One Row Scarf", mom()), entry("sophie", "Sophie Hood", sophie({ sittings: tenDays(109.6) }))], "2026-12-01");
  assert.deepEqual(late.chip, { kind: "past_due", label: "Past due" });
  assert.equal(late.projects[0].state, "past_due");
  assert.deepEqual(share([entry("a", "A", fake({ need: 30, due: "2026-12-20", work: 600, days: 20, sittings: tenDays(100) }))], "2026-12-01").chip, { kind: "fits", label: "Fits" });
  assert.equal(share([entry("r", "Rows only", { ...fake({ need: 1, due: "2026-12-20", work: null, days: 20 }), mode: "rows" })], "2026-12-01").chip, null, "nothing to say: no chip");
  assert.ok(e.chip);
  const page = readFileSync(new URL("../src/components/craft/CraftPacePage.tsx", import.meta.url), "utf8");
  assert.match(page, /Gifts in progress<\/h2>\{shared\.chip && <PaceChip chip=\{shared\.chip\} \/>\}/);
  assert.match(page, /\{estimate && <PaceChip chip=\{estimate\.chip\} \/>\}/);
});

await test("pace fixes 1/4: the gifts show the note, the labelled rows count, the Tight state and what each gets a day for now", () => {
  const entries = [entry("mom", "Mom's One Row Scarf", est(scarfInput())), entry("hood", "Sophie Hood", est(hoodToday()))];
  assert.match(cards(pageOf(entries))[0], /rows a day from now/);
  const s = screen1201();
  assert.deepEqual([s.note.strong, s.note.rest], ["Both fit: ", "Sophie Hood gets 56 min a day until Dec 18, then 115 min/day."]);
  const { buildPacePage } = pageModel;
  const model = buildPacePage(s.projects.map((line) => ({ project_id: line.project_id, name: line.name, error: null, estimate: { sitting_days: [], speeds: [], today_need_minutes: null, ...est(hoodToday()) } })), s, new Map());
  const sophieCard = model.gifts.find((gift) => gift.name === "Sophie Hood");
  assert.equal(sophieCard.shared, "Tight with time shared. Gets 56 of 66 min a day for now.");
  assert.doesNotMatch(render(ui.SharedTimeBox, { shared: s }), /not both/);
  assert.match(render(ui.SharedTimeBox, { shared: s }), /<dt>Finish<\/dt><dd><strong>With time shared, at 115 min a day<\/strong>/);
});

await test("pace fixes 5: the This project Finish fact reads 'at this project's pace' and 'with time shared' when the project shares time; unchanged when it doesn't", () => {
  const s = screen1201();
  const facts = [{ key: "left", label: "Left", strong: "300 rows", small: "x" }, { key: "finish", label: "Finish", strong: "About Fri, Dec 18", small: "4 days early." }];
  const out = need(shared, "finishFactWithShared")(facts, s, "sophie");
  assert.deepEqual(out[1], { key: "finish", label: "Finish", strong: "About Fri, Dec 18 at this project's pace", small: "4 days early." });
  assert.deepEqual(out[2], { key: "shared", label: "With time shared", strong: "About Tue, Dec 22", small: "On the due date." }, "a line of its own, right under Finish");
  assert.deepEqual([out[0], out.length], [facts[0], 3]);
  const fn = need(shared, "finishFactWithShared");
  assert.deepEqual(fn(facts, s, "nobody"), facts, "not in the shared time");
  assert.deepEqual(fn(facts, null, "sophie"), facts, "not read yet");
  assert.deepEqual(fn(facts, "failed", "sophie"), facts);
  const alone = share([entry("sophie", "Sophie Hood", sophie())], "2026-12-01");
  const noDate = [{ key: "finish", label: "Finish", strong: "No date yet", small: "Needs 3 counted sittings." }];
  assert.equal(fn(noDate, s, "sophie")[0].strong, "No date yet", "no own date: its words stay");
  assert.deepEqual([fn(noDate, s, "sophie")[0].small, fn(noDate, s, "sophie")[1].strong], ["Needs 3 counted sittings.", "About Tue, Dec 22"]);
  const ownDate = fn(noDate, alone, "sophie"); assert.equal(ownDate[1].label, "With all your time", "alone, with no date of its own yet: the only date there is stays"); assert.match(ownDate[1].strong, /^About \w{3}, Dec \d+$/);
  const same = [facts[0], { ...facts[1], strong: ownDate[1].strong }]; assert.deepEqual(fn(same, alone, "sophie"), same, "alone, its own date is that date: said once");
  assert.equal(fn(facts, alone, "sophie").length, 3, "another date (time on a past due gift counts too): both are there");
  // Rendered through the This project body when the shared time is passed in.
  const e = est(scarfInput());
  const html = render(ui.ProjectPace, { estimate: e, shared: share([entry("p1", "Mom's One Row Scarf", e), entry("p2", "Sophie Hood", est(hoodToday()))]), projectId: "p1" });
  assert.match(html, /<dt>Finish<\/dt><dd><strong>No date yet<\/strong><small>Needs 3 counted sittings[^<]*<\/small><\/dd><\/div><div><dt>With time shared<\/dt><dd><strong>About \w{3}, \w{3} \d+<\/strong>/);
});

await test("pace fixes 2: the Today box chip is its own: 'N to go' or 'Done today' on the front; no chip when there is no target; the project chip stays beside its name", () => {
  const scarf = est(scarfInput());
  const todayBox = (estimate) => render(ui.ProjectPace, { estimate, shared: null, projectId: "p1" }).match(/<div class="cp-strip"[\s\S]*?<\/div>/)[0];
  const html = todayBox(scarf);
  assert.match(html, /<span class="cp-chip">15 to go<\/span>/);
  assert.doesNotMatch(html, /Too early to tell/);
  const done = { ...scarf, front: { ...scarf.front, chip: { kind: "ok", label: "Done today" } } };
  assert.match(todayBox(done), /<span class="cp-chip ok">Done today<\/span>/);
  const none = { ...scarf, front: { ...scarf.front, chip: null } };
  const bare = todayBox(none);
  assert.doesNotMatch(bare, /cp-chip/);
  assert.match(bare, /<strong>0 of 15 rows<\/strong><\/span><\/span>[\s\S]*15 rows a day to finish by Fri, Dec 18/);
  // The tight chip has its own colour class.
  assert.match(render(ui.PaceChip, { chip: { kind: "tight", label: "Tight" } }), /class="cp-chip tight"/);
  assert.match(render(ui.PaceChip, { chip: { kind: "short", label: "Short" } }), /class="cp-chip behind"/);
  assert.match(render(ui.PaceChip, { chip: { kind: "fits", label: "Fits" } }), /class="cp-chip ok"/);
});

await test("E4 route: GET /api/craft/pace (no project_id) carries `shared` over every project's own estimate and stage; ?project_id= doesn't", async () => {
  const projects = [{ id: SCARF, name: "Mom's One Row Scarf", input: scarfInput() }, { id: HOOD, name: "Sophie Hood (Jenna)", input: hoodToday() }];
  const db = fakeDb(tablesFor(projects));
  const body = await atScarfEvening(async () => (await paceGet(paceReq(db))).json());
  assert.ok(body.shared, "shared time in the reply");
  assert.deepEqual(body.shared.projects.map((p) => p.name), ["Mom's One Row Scarf", "Sophie Hood (Jenna)"]);
  for (const p of body.shared.projects) {
    const own = body.projects.find((x) => x.project_id === p.project_id).estimate;
    assert.equal(p.needed, own.forecast.needed_minutes_per_day, "the same minutes as the project's own estimate");
  }
  assert.equal(body.shared.tiles[0].value, Math.round(body.shared.projects.reduce((sum, p) => sum + p.needed, 0)).toLocaleString("en-US"));
  const tablesRead = new Set(db.queries.map(([table]) => table));
  for (const table of tablesRead) assert.ok(db.queries.some(([t, op, col]) => t === table && op === "eq" && col === "user_id"), `${table} filtered by user`);
  const one = await atScarfEvening(async () => (await paceGet(paceReq(fakeDb(tablesFor(projects)), `?project_id=${SCARF}`))).json());
  assert.equal(one.shared, undefined, "the screen's own read is unchanged");
  assert.equal(one.projects.length, 1);
  // An On Hold project is read but not shared.
  const held = await atScarfEvening(async () => (await paceGet(paceReq(fakeDb(tablesFor([projects[0], { ...projects[1], stage: "On Hold" }]))))).json());
  assert.deepEqual(held.shared.projects.map((p) => p.name), ["Mom's One Row Scarf"]);
  assert.equal(held.shared.left_out, "Not shared: Sophie Hood (Jenna) (on hold).");
});

// ── E3: add rows to a sitting already logged ────────────────────────────────

const states = (total, done = [], linked = [], inProgress = []) => Array.from({ length: total }, (_, i) => ({
  row: i + 1, done: done.includes(i + 1), linked: linked.includes(i + 1), today: false, in_progress: inProgress.includes(i + 1),
}));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

await test("E3 sheet plan: the first guess, what Save ticks and adds, and the refusals in plain words", () => {
  const defaults = need(actions, "addRowsDefaults"), plan = need(actions, "addRowsPlan"), refusal = need(actions, "addRowsRefusal"), summary = need(actions, "addRowsSummary");
  // Nothing ticked (the scarf before 11/23): row 1.
  assert.deepEqual(defaults(states(385), 385), { from: 1, to: 1 });
  // Rows 1–30 ticked with no sitting ("Save without rows"): rows 1–30.
  assert.deepEqual(defaults(states(385, range(1, 30)), 385), { from: 1, to: 30 });
  // Rows 1–30 in a sitting, 31–40 ticked in none: rows 31–40.
  assert.deepEqual(defaults(states(385, range(1, 40), range(1, 30)), 385), { from: 31, to: 40 });
  const p = plan(states(385, range(1, 30)), 385, 1, 45);
  assert.deepEqual(p.tick, range(31, 45));
  assert.deepEqual(p.add, range(1, 45));
  assert.equal(refusal("row", p, 1, 45), null);
  assert.equal(summary("row", p, { id: "a", date: "2026-11-21", minutes: 90 }), "Ticks rows 31–45. Adds rows 1–45 to Sat 11/21, 90 min. Its 90 min stay as they are.");
  const taken = plan(states(385, range(1, 40), range(1, 30)), 385, 25, 40);
  assert.deepEqual(taken.in_sitting, range(25, 30));
  assert.equal(refusal("row", taken, 25, 40), "Rows 25–30 are already in another sitting. A row is finished in one sitting only.");
  const early = plan(states(385, range(1, 10)), 385, 20, 25);
  assert.deepEqual(early.earlier, range(11, 19));
  assert.equal(refusal("row", early, 20, 25), "Rows 11–19 before row 20 aren't ticked. Start at row 11.");
  assert.deepEqual(plan(states(385, range(1, 10)), 385, 5, 8).earlier, [], "all ticked: rows before them don't matter");
  assert.equal(refusal("round", plan(states(10), 10, 11, 12), 11, 12), "There are no rounds 11–12 on this piece.");
  // A row partway (in progress) is added as finished.
  assert.deepEqual(plan(states(385, range(1, 30), [], [31]), 385, 31, 31).add, [31]);
  assert.equal(need(actions, "sittingRowsAddedText")("row", { added: range(1, 30), ticked: [], session_date: "2026-11-21", minutes: 90 }), "Added rows 1–30 to Sat 11/21, 90 min.");
});

await test("FR1 (Codex LOW): the first guess stops at a row another sitting has, never across it; gaps in the row numbers don't stop it", () => {
  const defaults = need(actions, "addRowsDefaults"), plan = need(actions, "addRowsPlan"), refusal = need(actions, "addRowsRefusal");
  // Rows 1–3 ticked, only row 2 in a sitting: rows 1–1 (was 1–3, which the preview then refused).
  const one = states(10, range(1, 3), [2]);
  assert.deepEqual(defaults(one, 10), { from: 1, to: 1 });
  assert.equal(refusal("row", plan(one, 10, 1, 1), 1, 1), null);
  // Interleaved: rows 1–8 ticked, rows 1, 2 and 5 in sittings: rows 3–4.
  assert.deepEqual(defaults(states(10, range(1, 8), [1, 2, 5]), 10), { from: 3, to: 4 });
  // A real gap in the numbering (no row 6) doesn't stop it; an unticked row does.
  const gap = states(12, range(1, 9)).filter((s) => s.row !== 6);
  assert.deepEqual(defaults(gap, 12), { from: 1, to: 9 });
  assert.deepEqual(defaults(states(10, [1, 2, 4]), 10), { from: 1, to: 2 });
  // Every row in a sitting: the current row (the preview then says why).
  assert.deepEqual(defaults(states(3, range(1, 3), range(1, 3)), 3), { from: 3, to: 3 });
});

await test("FR1 (Fable L4): a row the chosen sitting already has reads 'in it already', never 'another sitting'", () => {
  const plan = need(actions, "addRowsPlan"), refusal = need(actions, "addRowsRefusal"), summary = need(actions, "addRowsSummary");
  const p = plan(states(10, range(1, 5), [1, 2]), 10, 1, 5, [1, 2]);
  assert.deepEqual([p.add, p.already, p.in_sitting], [[3, 4, 5], [1, 2], []]);
  assert.equal(refusal("row", p, 1, 5), null);
  assert.equal(summary("row", p, { id: "a", date: "2026-11-21", minutes: 90 }), "Adds rows 3–5 to Sat 11/21, 90 min. Rows 1–2 are in it already. Its 90 min stay as they are.");
  const all = plan(states(10, range(1, 5), [1, 2]), 10, 1, 2, [1, 2]);
  assert.equal(summary("row", all, { id: "a", date: "2026-11-21", minutes: 90 }), "Nothing to add: rows 1–2 are already in that sitting.");
  // Another sitting's rows are still refused.
  assert.equal(refusal("row", plan(states(10, range(1, 5), [1, 2]), 10, 1, 5, [1]), 1, 5), "Row 2 is already in another sitting. A row is finished in one sitting only.");
});

await test("FR1 (Codex P2): a no-row sitting on a finished Cuff, screen on the Hand: the sheet opens on the Cuff and saves the Cuff's rows", async () => {
  // The estimate guesses the sitting's part from its task.
  const input = craft({ target: "2026-12-20", finishingMinutes: 0, activePart: "hand",
    parts: [{ id: "cuff", name: "Cuff", rows: 20, stitches: () => 40, planSec: 8, word: "round" }, { id: "hand", name: "Hand", rows: 30, stitches: () => 44, planSec: 8, word: "round" }],
    done: { ...ticks("cuff", 1, 20, "2026-11-20"), ...ticks("hand", 1, 5, "2026-11-21") },
    sessions: [session({ id: "cuff-s", task_id: "t-cuff", session_date: "2026-11-21", minutes: 40 }), session({ id: "free-s", session_date: "2026-11-22", minutes: 15 })] });
  const e = est(input);
  assert.deepEqual(e.sitting_parts, { "cuff-s": "cuff" }, "a sitting on no task gets no guess");
  const defaultPart = need(actions, "addRowsDefaultPart"), targetOf = need(actions, "addRowsTarget"), bodyOf = need(actions, "addRowsBody");
  assert.equal(defaultPart(e.sitting_parts, "cuff-s", [{ id: "cuff" }, { id: "hand" }], "hand"), "cuff");
  assert.equal(defaultPart(e.sitting_parts, "free-s", [{ id: "cuff" }, { id: "hand" }], "hand"), "hand", "no task: the screen's part");
  const rowsOf = (id, total, done) => Array.from({ length: total }, (_, i) => ({ row: i + 1, done: i + 1 <= done, linked: false, today: false }));
  const view = {
    parts: [{ id: "cuff", name: "Cuff", row_word: "round", total_rows: 20, finished: true, current_row: 21 }, { id: "hand", name: "Hand", row_word: "round", total_rows: 30, finished: false, current_row: 6 }],
    active_part: { id: "hand", name: "Hand", row_word: "round", total_rows: 30, current_row: 6 }, timer: null,
    row_states: rowsOf("hand", 30, 5), part_rows: { cuff: rowsOf("cuff", 20, 20) }, recent_sittings: [],
  };
  const target = targetOf(view, "cuff");
  assert.deepEqual([target.finished, target.expected_row, target.word, target.total], [true, 21, "round", 20]);
  const d = actions.addRowsDefaults(target.rows, target.total);
  assert.deepEqual(d, { from: 1, to: 20 });
  assert.deepEqual(bodyOf(target, "cuff-s", d.from, d.to), { session_id: "cuff-s", part_id: "cuff", expected_row: 21, from_row: 1, to_row: 20 });
  const p = actions.addRowsPlan(target.rows, target.total, 1, 20);
  assert.equal(actions.addRowsSummary("round", p, { id: "cuff-s", date: "2026-11-21", minutes: 40 }, "Cuff"), "Adds Cuff rounds 1–20 to Sat 11/21, 40 min. Its 40 min stay as they are.");
  assert.equal(actions.sittingRowsAddedText("round", { added: range(1, 20), ticked: [], session_date: "2026-11-21", minutes: 40 }, "Cuff"), "Added Cuff rounds 1–20 to Sat 11/21, 40 min.");
  // The sheet itself (rendered): a part picker with the finished Cuff picked, and the Cuff's rounds in the preview.
  const sheets = await import("../src/components/craft/CraftSheets.tsx");
  const html = render(need(sheets, "AddRowsForm"), { view, part: view.active_part, send: async () => ({ ok: true }), sittings: e.sittings_without_rows, sittingParts: e.sitting_parts, onSaved: () => {} });
  assert.match(html, /<legend>Piece<\/legend>.*<input type="radio" name="craft-addrows-part" checked="" value="cuff"\/>Cuff<span>finished<\/span>.*value="hand"\/>Hand<span>on the screen<\/span>/);
  assert.match(html, /<label for="craft-addrows-to">To round<\/label>.*max="20" value="20"/);
  assert.match(html, /Adds Cuff rounds 1–20 to Sat 11\/21, 40 min\. Its 40 min stay as they are\./);
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /sittingParts=\{shownEstimate\?\.sitting_parts\}/);
  assert.match(screen, /sittingRowsAddedText\(target\.word, .*target\.parts > 1 \? target\.name : null\)/, "the confirmation names the part");
});

// The write path against a fake client: ONE call to migration 076's craft_add_sitting_rows (one transaction); its
// refusals (SQLSTATE MC076, the rows in DETAIL) keep the sheet's words and HTTP codes. The real function runs in
// scripts/test-craft-e3-db.mjs.
const S_ID = "00000000-0000-4000-8000-00000000a001";
const PART = "00000000-0000-4000-8000-00000000c001";
const OTHER_PROJECT = "00000000-0000-4000-8000-0000000000cc";
function e3Tables() {
  return {
    craft_projects: [own({ project_id: SCARF, active_part_id: PART, craft: "knit", gear: null })],
    projects: [own({ id: SCARF, name: "Mom's One Row Scarf" }), own({ id: OTHER_PROJECT, name: "Other" })],
    craft_parts: [own({ id: PART, project_id: SCARF, name: "Scarf", sort_order: 0, row_word: "row", total_rows: 40, stitch_count: 30, quarters: false, ridges: false, quarter: 0, quarter_row: null, created_at: "2026-11-20T00:00:00Z", row_numbering: "label" }),
      own({ id: "00000000-0000-4000-8000-00000000c002", project_id: OTHER_PROJECT, name: "Other", sort_order: 0, row_word: "round", total_rows: 10 })],
    tasks: [], task_checklist_items: [], work_sessions: [], work_session_items: [],
    craft_segments: [], craft_notes: [], craft_frogs: [], craft_sitting_details: [], craft_timers: [],
  };
}
const OK = { status: "ok", session_id: S_ID, part_id: PART, session_date: "2026-11-21", minutes: 90, current_row: 31, ticked: [11, 12], added: [1, 2, 11, 12], already: [] };
const refuse = (message, details) => () => ({ data: null, error: { code: "MC076", message, details } });
const writeService = await load("../src/lib/craft/write-service.ts");
const call = async (db, body, projectId = SCARF) => {
  try { return { ok: true, reply: await need(writeService, "writeSittingRows")(db, UID, projectId, body) }; } catch (error) {
    if (/not loaded|not exported/.test(error.message)) throw error;
    return { ok: false, status: error.status, reason: error.reason, message: error.message, code: error.code, extra: error.extra };
  }
};
const body = (extra) => ({ session_id: S_ID, part_id: PART, expected_row: 1, from_row: 1, to_row: 30, ...extra });
const writes = (db) => db.calls.filter(([n]) => n !== "craft_remove_blockers");

await test("E3 write: ONE call to craft_add_sitting_rows (migration 076, one transaction) with the sheet's values; no other write", async () => {
  const db = fakeDb(e3Tables(), { craft_add_sitting_rows: () => ({ data: OK, error: null }) });
  const out = await call(db, body({ expected_row: 11, from_row: 1, to_row: 12 }));
  assert.ok(out.ok, out.message);
  assert.deepEqual(writes(db), [["craft_add_sitting_rows", { p_user_id: UID, p_project_id: SCARF, p_session_id: S_ID, p_part_id: PART, p_expected_row: 11, p_from_row: 1, p_to_row: 12 }]]);
  assert.deepEqual(db.writes, [], "no PostgREST writes");
  assert.deepEqual(out.reply.result, OK);
  assert.ok(out.reply.view, "the fresh view comes back");
  const src = readFileSync(new URL("../src/lib/craft/write-service.ts", import.meta.url), "utf8").split("export async function writeSittingRows")[1];
  assert.doesNotMatch(src, /craft_rows|work_session_update|addFinishedRowsToSession/, "no two-step path left");
});

await test("E3 write: the function's refusals keep the sheet's words and codes (rows in another sitting, earlier rows, stale, none, no sitting)", async () => {
  const cases = [
    [refuse("in_sitting", "3,4,5"), 409, "in_sitting", "Not saved: Rows 3–5 are already in another sitting. A row is finished in one sitting only."],
    [refuse("earlier", "11,12,13"), 409, "earlier", "Not saved: Rows 11–13 before row 1 aren't ticked. Start at row 11."],
    [refuse("no_rows", ""), 400, "no_rows", "Not saved: There are no rows 1–30 on this piece."],
    [refuse("stale", "11"), 409, "stale", "Not saved: the count changed on another screen. The screen now shows the latest."],
    [() => ({ data: null, error: { code: "P0002", message: "CRAFT_SITTING_NOT_FOUND" } }), 404, "not_found", "Sitting not found in this project"],
    [() => ({ data: null, error: { code: "55P03", message: "lock timeout" } }), 409, "busy", "Not saved: the rows were busy. Try again."],
  ];
  for (const [fn, status, reason, message] of cases) {
    const out = await call(fakeDb(e3Tables(), { craft_add_sitting_rows: fn }), body());
    assert.deepEqual([out.status, out.reason, out.message], [status, reason, message], reason);
  }
  const stale = await call(fakeDb(e3Tables(), { craft_add_sitting_rows: refuse("stale", "11") }), body());
  assert.equal(stale.extra.result.current_row, 11);
  assert.ok(stale.extra.view, "a stale count comes back with the fresh view");
});

await test("E3 write: another project's part, bad input and the minutes are refused before the function is called", async () => {
  const db = fakeDb(e3Tables(), { craft_add_sitting_rows: () => ({ data: OK, error: null }) });
  const otherPart = await call(db, body({ part_id: "00000000-0000-4000-8000-00000000c002" }));
  assert.equal(otherPart.code, "PGRST116", "the part isn't in this project: 404");
  const unknown = await call(db, { ...body(), minutes: 5 });
  assert.deepEqual([unknown.status, unknown.message], [400, "Unknown fields: minutes"]);
  const backwards = await call(db, body({ from_row: 5, to_row: 4 }));
  assert.equal(backwards.status, 400);
  assert.deepEqual(writes(db), []);
});

await test("E3 migration 076: function only (one new function, SECURITY INVOKER, the craft grants), locks in the craft order, nothing existing replaced; the rollback drops only it", () => {
  const sql = readFileSync(new URL("../supabase/migrations/076_craft_add_sitting_rows.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../supabase/rollbacks/076_craft_add_sitting_rows.down.sql", import.meta.url), "utf8");
  const code = sql.replace(/--[^\n]*/g, "");
  assert.deepEqual([...code.matchAll(/CREATE (OR REPLACE )?FUNCTION (\w+)/g)].map((m) => [m[1] ?? "", m[2]]), [["", "craft_add_sitting_rows"]]);
  assert.doesNotMatch(code, /CREATE (TABLE|INDEX|POLICY|TRIGGER|UNIQUE)|ALTER |DROP |INSERT INTO|SECURITY DEFINER|GRANT [A-Z, ]+ ON (TABLE )?\w+ TO/i);
  assert.match(code, /REVOKE ALL ON FUNCTION craft_add_sitting_rows\(UUID, UUID, UUID, UUID, INTEGER, INTEGER, INTEGER\) FROM PUBLIC, anon;/);
  assert.match(code, /GRANT EXECUTE ON FUNCTION craft_add_sitting_rows\(UUID, UUID, UUID, UUID, INTEGER, INTEGER, INTEGER\) TO authenticated, service_role;/);
  assert.match(code, /SET search_path = public\s+SET lock_timeout = '5s'/);
  const at = (needle) => { const i = code.indexOf(needle); assert.ok(i >= 0, needle); return i; };
  assert.ok(at("PERFORM work_sessions_assert_caller(p_user_id)") < at("FROM work_sessions\n    WHERE id = p_session_id"));
  assert.ok(at("FOR UPDATE;\n  IF NOT FOUND THEN\n    RAISE EXCEPTION 'CRAFT_SITTING_NOT_FOUND'") < at("PERFORM work_sessions_lock_tasks("), "the sitting first, then the tasks in id order");
  assert.ok(at("PERFORM work_sessions_lock_tasks(") < at("v_part := craft_part_lock("), "then the part (craft project, part)");
  assert.ok(at("v_part := craft_part_lock(") < at("ORDER BY id FOR UPDATE"), "then the rows");
  assert.ok(at("ORDER BY id FOR UPDATE") < at("RAISE EXCEPTION 'in_sitting'"), "links are read under the locks");
  assert.ok(at("RAISE EXCEPTION 'earlier'") < at("UPDATE task_checklist_items SET is_done = true"), "every refusal before the first write");
  assert.match(code, /PERFORM work_session_update\(p_user_id, p_session_id, '\{\}'::jsonb, v_have \|\| v_add\)/, "the session write path, no field of the sitting");
  assert.deepEqual([...down.replace(/--[^\n]*/g, "").matchAll(/DROP (\w+) ([^;]+);/g)].map((m) => `${m[1]} ${m[2]}`), ["FUNCTION craft_add_sitting_rows(UUID, UUID, UUID, UUID, INTEGER, INTEGER, INTEGER)"]);
  const types = readFileSync(new URL("../src/types/supabase.generated.ts", import.meta.url), "utf8");
  assert.match(types, /craft_add_sitting_rows: \{\n\s+Args: \{\n\s+p_expected_row: number\n\s+p_from_row: number\n\s+p_part_id: string\n\s+p_project_id: string\n\s+p_session_id: string\n\s+p_to_row: number\n\s+p_user_id: string\n\s+\}\n\s+Returns: Json/);
});

await test("E3 control: after adding rows the forecast moves the right way (sittings with rows, your speed, the day they count on)", () => {
  // Before: the scarf's two sittings with time but no rows. After: rows 1–30 finished in Saturday's 90-minute sitting.
  const before = est(scarfInput());
  const after = est(craft({ done: ticks("p1", 1, 30, "2026-11-23"),
    sessions: [session({ id: "a", session_date: "2026-11-21", minutes: 90, item_ids: rowIds("p1", 1, 30) }), session({ id: "b", session_date: "2026-11-22", minutes: 15 })] }));
  assert.equal(before.forecast.sittings_with_rows, 0);
  assert.equal(after.forecast.sittings_with_rows, 1);
  assert.deepEqual(after.sittings_without_rows.map((s) => s.id), ["b"]);
  assert.equal(after.forecast.cadence_minutes_per_day, before.forecast.cadence_minutes_per_day, "the minutes are the same");
  assert.equal(after.measured, true, "your speed now: 90 min for 900 stitches");
  assert.equal(before.measured, false);
  assert.ok(after.sheet.chart === null && after.rows_done_today === 0, "the rows count on Saturday, not today");
  assert.equal(after.rows_left, 355);
});

await test("E3 wiring: '2 sittings have time but no rows…' and its Add rows… open the sheet; it saves through the screen's send", () => {
  const scarf = est(scarfInput());
  const body = render(ui.ProjectPace, { estimate: scarf, shared: null, projectId: "p1", onAddRows: () => {} });
  assert.match(body, /<div class="cp-fix"><p>2 sittings have time but no rows: [^<]*<\/p><button[^>]*>Add rows…<\/button><\/div>/);
  const screen = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  const sheets = readFileSync(new URL("../src/components/craft/CraftSheets.tsx", import.meta.url), "utf8");
  assert.match(screen, /const addRows = shownPart && noRowSittings\.length > 0 \? \(\) => setSheet\("add-rows"\) : undefined;/);
  assert.match(screen, /<CraftPacePage [\s\S]{0,1500}\baddRows\b/);
  assert.match(screen, /sheet === "add-rows" && <AddRowsSheet open/);
  assert.match(sheets, /send\("sitting-rows", addRowsBody\(target, sitting\.id, from as number, to as number\)\)/, "FR1: the picked part and its own current row");
  assert.ok(readFileSync(new URL("../src/app/api/craft/[projectId]/sitting-rows/route.ts", import.meta.url), "utf8").includes('craftWriteRoute(request, "sitting_rows"'));
  assert.doesNotMatch(screen + sheets, /Claude|Anthropic|inch/i);
});

// ── Slice 3: the Pace page ─────────────────────────────────────────────────
const TL = await import("../src/lib/craft/today-line.ts"), DAY = "2026-11-22";
const page3 = (entries, places = new Map()) => pageModel.buildPacePage(entries.map((e) => ({ error: null, ...e })), share(entries.filter((e) => e.estimate)), places);
const statsOf = (gift) => Object.fromEntries(gift.stats.map((stat) => [stat.key, [stat.value, stat.small]]));
/** pace-service's words on an open measured section, on top of the estimate. */
const openHand = (estimate) => ({ ...estimate, until_measures: ["Hand: at least 1 more round, until it measures"] });

await test("C3 page 1 three gifts side by side, soonest first: every number is the estimate's or the shared time's, and a card's line is the counter's own; the target is the cards' needs added up", () => {
  const a = est(scarfInput()), b = est(hoodToday()), c = est(craft({ target: "2026-12-05", parts: [{ id: "p1", name: "Hat", rows: 60, stitches: () => 60, planSec: 5, word: "round" }], finishingMinutes: 0, done: ticks("p1", 1, 5, DAY), sessions: [session({ id: "c1", minutes: 25, item_ids: rowIds("p1", 1, 5) })] }));
  const m = page3([entry("a", "Scarf", a), entry("b", "Hood", b), entry("c", "Hat", c)], new Map([["c", { section: "Body", piece: null }], ["b", { section: "Left", piece: "Scarf 1" }]]));
  assert.deepEqual(m.gifts.map((g) => [g.name, g.section]), [["Hat", "Body"], ["Scarf", null], ["Hood", "Scarf 1 · Left"]]);
  for (const [gift, e] of [[m.gifts[0], c], [m.gifts[1], a], [m.gifts[2], b]]) {
    assert.equal(gift.line, TL.todayLine(e, DAY)?.text ?? null, `${gift.name}: the counter's line`);
    assert.equal(gift.today, `${e.sitting_days.find((d) => d.date === DAY).minutes} min knit · ${Math.max(1, Math.round(e.today_need_minutes))} min goal`);
    assert.equal(statsOf(gift).left[0], actions.minutesText(Math.max(1, e.work_left_minutes)));
    assert.match(statsOf(gift).need[1], new RegExp(`^${e.rows_needed_per_day} (row|round)s a day from now$`));
    assert.ok(gift.bar > 0 && gift.bar <= 1);
  }
  const needs = [a, b, c].reduce((n, e) => n + Math.max(1, Math.round(e.today_need_minutes)), 0);
  assert.equal(m.target.minutes, needs); assert.equal(m.target.text, actions.minutesText(needs));
  assert.equal(m.minutes_today, m.today.shares.reduce((n, x) => n + x.minutes, 0));
  assert.deepEqual(m.today.shares.map((x) => [x.name, x.tone]), [["Hat", 0], ["Scarf", 1], ["Hood", 2]], "its card's colour");
  // The unit the app already uses, how many sittings it rests on, and whose it is once there are two.
  assert.ok(m.speeds.length >= 2); for (const speed of m.speeds) { assert.match(speed.value, /^\d+\.\d s a stitch$/); assert.match(speed.basis, /^from \d+ sittings?( on the swatch)?$/); assert.ok(speed.project); }
  assert.deepEqual([...new Set(page3([entry("c", "Hat", c)]).speeds.map((x) => x.project))], [null], "one project: no name needed");
});

await test("C3 page 2 one past due, one with no speed yet, one with rows and no minutes: each says what it knows and nothing it doesn't", () => {
  const past = est(scarfInput({ target: "2026-11-20" })), g = page3([entry("p", "Late", past)]).gifts[0], stats = statsOf(g);
  assert.deepEqual([stats.need, stats.gift], [["No days left", null], ["Nov 20", "2 days past"]]); assert.equal(g.line, TL.todayLine(past, DAY).text);
  const none = page3([entry("n", "New", est(craft({ parts: [{ id: "p1", name: "New", rows: 40, stitches: () => null, planSec: 0 }], finishingMinutes: 0, sessions: [] })))]), n = none.gifts[0];
  assert.deepEqual([statsOf(n).left, statsOf(n).forecast, n.today, n.bar, none.speeds, none.target, none.today.left], [["40 rows", null], ["No date yet", null], "0 min today", null, [], null, null]);
  assert.match(statsOf(n).need[0], /^\d+ rows$/); assert.doesNotMatch(JSON.stringify(n), /on track|\bdone\b/i);
  assert.match(pageOf([entry("n", "New", est(craft({ parts: [{ id: "p1", name: "New", rows: 40, stitches: () => null, planSec: 0 }], sessions: [] })))]), /No speed yet\. It comes from sittings with finished rounds that have a stitch count\./);
});

await test("C3 page 3 a measured section still open: left, needed, forecast and today are floors, never 'done' for the piece", () => {
  const e = openHand(est(hoodToday())), m = page3([entry("h", "Mittens", e)]), g = m.gifts[0], stats = statsOf(g);
  for (const key of ["left", "need"]) assert.match(stats[key][0], /^At least /, key);
  assert.match(stats.forecast[0], /^(At least |No date yet|Over a month late)/); assert.match(g.today, /^\d+ min knit · at least \d+ min goal$/); assert.match(m.target.text, /^at least /);
  assert.ok(g.line === TL.DONE_TODAY || g.line.startsWith("At least ")); assert.deepEqual(g.until, ["Hand: at least 1 more round, until it measures"]);
  assert.doesNotMatch(JSON.stringify(stats), /done|on track/i);
});

await test("C3 r1 page (rule 8b): with a measured section open nothing on the page is known to fit: no bare date, no 'On track', no 'Fits', in the card, its details, the note, the warning and the chips; closed, the words are as they were", () => {
  const hat = (target, from) => craft({ target, parts: [{ id: "p1", name: "Hat", rows: 60, stitches: () => 60, planSec: 5, word: "round" }], finishingMinutes: 0, done: { ...ticks("p1", 1, 5, "2026-11-19"), ...ticks("p1", 6, 10, "2026-11-20"), ...ticks("p1", 11, 15, DAY) },
    sessions: [["2026-11-19", 1], ["2026-11-20", 6], [DAY, 11]].map(([date, first], i) => session({ id: `${from}${i}`, session_date: date, minutes: 50, item_ids: rowIds("p1", first, first + 4) })) });
  const plain = (target) => est(hat(target, "h")), open = (target) => openHand(est({ ...hat(target, "h"), open_part_ids: ["p1"] })), lines = (entries) => page3(entries).gifts.map((g) => g.shared);
  const text = (entries) => pageOf(entries).replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "), bare = /On track|\bFits?\b|Both fit|[Ff]inish about|until (?!at least|it measures)[A-Z]/;
  const far = "2026-12-28", near = "2026-11-30";
  assert.equal(plain(far).chip.label, "On track"); assert.equal(open(far).chip.label, "Open until it measures"); assert.equal(open(near).chip.label, plain(near).chip.label, "Behind is still a warning");
  assert.match(lines([entry("a", "Hat", plain(far))])[0], /^Fits, at your speed\.$/); assert.match(lines([entry("a", "Hat", open(far))])[0], /^Not known yet if it fits: open until it measures\.$/);
  const forecast = (e) => { const [value, small] = statsOf(page3([entry("a", "Hat", e)]).gifts[0]).forecast; return `${value} | ${small}`; };
  assert.match(forecast(plain(near)), /^Dec \d+ \| \d+ days late$/); assert.match(forecast(open(near)), /^At least Dec \d+ \| at least \d+ days late$/); assert.match(lines([entry("a", "Hat", open(near))])[0], /^Short: /);
  for (const [one, two] of [[far, "2026-12-30"], ["2026-12-20", "2027-01-20"], [near, "2027-03-01"], [near, near]]) {
    const all = [entry("a", "Hat", open(one)), entry("b", "Mitts", open(two))]; assert.doesNotMatch(text(all), bare, `${one} ${two}`);
  }
  // A gift after an open one: its shared date waits on it. One before it doesn't.
  const [first, after] = lines([entry("a", "Hat", open("2026-12-20")), entry("b", "Mitts", plain("2027-01-20"))]); assert.match(first, /open until it measures\.$/); assert.equal(after, "Not known yet if it fits: Hat comes first and is open until it measures.");
  // Its own Finish, as the Pace service words it (`openFinish`).
  const own = (strong, small) => { const fact = estimateModule.openFinish({ key: "finish", label: "Finish", strong, small }); return `${fact.strong} | ${fact.small}`; };
  assert.deepEqual([own("About Sun, Jan 3", "9 days late."), own("About Sun, Jan 3", "1 day early."), own("About Sun, Jan 3", "On the due date."), own("About Sun, Jan 3", "At 26 min a day."), own("No date yet", "9 days late.")],
    ["At least Sun, Jan 3 | At least 9 days late. Open until it measures.", "At least Sun, Jan 3 | At most 1 day early. Open until it measures.", "At least Sun, Jan 3 | On the due date at the earliest. Open until it measures.", "At least Sun, Jan 3 | At 26 min a day. Open until it measures.", "No date yet | 9 days late."]);
  const both = [entry("a", "Hat", plain("2026-12-20")), entry("b", "Mitts", open("2027-01-20"))]; assert.equal(lines(both)[0], "Fits with time shared."); assert.match(lines(both)[1], /^Not known yet if it fits: open /);
  const facts = (list, id) => shared.finishFactWithShared(list.find((e) => e.project_id === id).estimate.sheet.facts, share(list), id).find((f) => f.key === "shared");
  assert.match(facts([entry("a", "Hat", open("2026-12-20")), entry("b", "Mitts", plain("2027-01-20"))], "b").strong, /^At least /, "its details' date is a floor too"); assert.match(facts(both, "a").strong, /^About /);
  const lateBoth = facts([entry("a", "Hat", open("2026-11-24")), entry("b", "Mitts", open("2026-11-24"))], "a"); assert.equal(facts([entry("a", "Hat", open(near)), entry("b", "Mitts", open(near))], "a").small, "On the due date at the earliest."); assert.match(lateBoth.strong, /^At least /); assert.match(lateBoth.small, /^At least \d+ days late\.$/, "and so is how late");
  assert.match(text([entry("a", "Hat", plain("2026-12-20")), entry("b", "Mitts", plain("2027-01-20"))]), bare, "with nothing open it does say so");
});

await test("C3 r1 page: today's bars and 'left today' count the knitting, the day's total keeps the wait and says why they differ; the same knitting paused or left to the timer is the same card, tiles, warning and shared time", () => {
  const make = (minutes, speed) => est(craft({ target: "2026-12-05", parts: [{ id: "p1", name: "Hat", rows: 60, stitches: () => 60, planSec: 5, word: "round" }], finishingMinutes: 0, done: { ...ticks("p1", 1, 2, "2026-11-20"), ...ticks("p1", 3, 4, "2026-11-21"), ...ticks("p1", 5, 6, DAY) },
    sessions: [["2026-11-20", 1], ["2026-11-21", 3], [DAY, 5]].map(([date, first], i) => session({ id: `c${i}`, session_date: date, minutes, ...(speed ? { speed_minutes: speed } : {}), item_ids: rowIds("p1", first, first + 1) })) }));
  const paused = make(20), broke = make(65, 20), one = (e) => page3([entry("a", "Hat", e)]), p = one(paused), b = one(broke), need = Math.round(paused.today_need_minutes);
  assert.deepEqual([p.gifts[0].today, b.gifts[0].today], [`20 min knit · ${need} min goal`, `20 min knit · ${need} min goal · 65 min total`]);
  assert.deepEqual({ ...b.gifts[0], today: "" }, { ...p.gifts[0], today: "" }); assert.deepEqual(b.today, p.today); assert.deepEqual(b.today.shares.map((x) => x.minutes), [20]);
  assert.deepEqual([p.minutes_today, p.knit_today, b.minutes_today, b.knit_today], [20, 20, 65, 20]);
  assert.deepEqual([broke.chip, broke.finish, broke.sheet.warn, broke.forecast, broke.front, broke.sheet.facts], [paused.chip, paused.finish, paused.sheet.warn, paused.forecast, paused.front, paused.sheet.facts]);
  assert.deepEqual(share([entry("a", "Hat", broke)]), share([entry("a", "Hat", paused)]), "needed, you, fits or short, the date");
  const words = (e) => pageOf([entry("a", "Hat", e)]).replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  assert.match(words(broke), /Knitting pace 20 min knit today, 1 h 05 min total including the wait · 40 min daily target across gift goals .*Today's knitting 20 min knit 1 h 05 min total including the wait Time by project Hat 20 min 20 min left across gift goals Daily target: 40 min/); assert.doesNotMatch(words(paused), / total|the wait/);
  // Added back (all of it counts): one number again.
  const back = one(make(65)); assert.deepEqual([back.gifts[0].today.startsWith("65 min knit · "), back.knit_today, back.today.shares[0].minutes], [true, 65, 65]);
  // A timer left on with no tap: nothing knitted, and no page that says nothing was saved.
  const idle = est(scarfInput({ sessions: [session({ id: "i", session_date: DAY, minutes: 45, speed_minutes: 0 })] })), i = one(idle);
  assert.deepEqual([i.today.shares, i.minutes_today, i.gifts[0].bar], [[], 45, 0]); assert.doesNotMatch(words(idle), /Nothing saved yet|No sittings/);
  assert.match(idle.sheet.fix, /11\/22, 45 min \(45 is the timer's wait\)\. Their knitting time counts/);
});

await test("C3 page 4 a project that couldn't be read is named, never left out in silence; no date and On Hold are named below; Done isn't shown", () => {
  const e = est(scarfInput()), m = page3([entry("a", "Scarf", e), { ...entry("x", "Broken", null), error: "read" }]);
  assert.equal(m.unread, "Couldn't be read just now, so not counted here: Broken."); assert.equal(page3([entry("a", "Scarf", e)]).unread, null);
  const html = pageOf([entry("a", "Scarf", e), entry("b", "Socks", est(scarfInput({ target: null }))), entry("c", "Resting", e, "On Hold"), entry("d", "Finished", e, "Done")]);
  assert.equal(cards(html).length, 1); assert.match(html, /<p class="pg-left-out">Not shared: [^<]*Socks \(no due date\)[^<]*Resting[^<]*<\/p>/); assert.doesNotMatch(html.match(/<p class="pg-left-out">[^<]*/)[0], /Finished/);
});

await test("C3 page 5 more time on one gift doesn't make up for another in 'left today'; every need met says the minutes are done", () => {
  const e = est(scarfInput()), spent = (x, minutes, need) => ({ ...x, today_need_minutes: need, sitting_days: [{ ...x.sitting_days[0], date: DAY, minutes }] });
  const left = (a, b) => page3([entry("a", "A", spent(e, ...a)), entry("b", "B", spent(e, ...b))]).today.left;
  assert.equal(left([90, 30], [10, 40]), "30 min left across gift goals"); assert.equal(left([30, 30], [55, 40]), "Today's minutes are done across gift goals");
  const m = page3([entry("a", "A", spent(e, 90, 30)), entry("b", "B", spent(e, 10, 40))]); assert.deepEqual([m.minutes_today, m.target.minutes, m.gifts[0].bar], [100, 70, 1]);
  // The bar only splits the time between the projects: it is full whatever the goals still need.
  assert.deepEqual([...pageOf([entry("a", "A", spent(e, 90, 30)), entry("b", "B", spent(e, 10, 40))]).matchAll(/style="flex:(\d+) 0 0"/g)].map((x) => x[1]), ["90", "10"]);
});

await test("C3 r2 a card with today's rounds done but its minutes under their need says the round goal is met, and when no time is logged; the counter still says Done for today; minutes met, or no need in minutes: Done for today", () => {
  const e = { ...est(scarfInput()), rows_to_go_today: 0 }, card = (days, need, word = "round") => page3([entry("a", "A", { ...e, row_word: word, today_need_minutes: need, sitting_days: days })]).gifts[0].line, day = (minutes, knit) => [{ date: DAY, minutes, ...(knit === undefined ? {} : { knit }) }];
  assert.equal(TL.todayLine(e, DAY).text, "Done for today");
  assert.deepEqual([card([], 89), card([], 89, "row"), card(day(20), 89), card(day(65, 20), 48), card(day(45, 0), 48)], ["Today's round goal met · No time logged", "Today's row goal met · No time logged", ...Array(3).fill("Today's round goal met")], "a wait is time logged");
  assert.deepEqual([card(day(89), 89), card(day(90), 89), card([], null)], Array(3).fill("Done for today"));
  const going = est(scarfInput()); assert.equal(page3([entry("a", "A", going)]).gifts[0].line, TL.todayLine(going, DAY).text, "rounds still to go: the counter's own line");
});

console.log(`\n${passed} passed${failures.length ? `, ${failures.length} failed` : ""}`);
if (failures.length) process.exit(1);
