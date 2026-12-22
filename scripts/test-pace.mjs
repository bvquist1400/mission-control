// Pure tests for pace tracking (slice 1): the forecast module
// (src/lib/pace.ts) and the work-session input helpers
// (src/lib/work-sessions/parse.ts). No database.
//
//   npm run test:pace

import assert from "node:assert/strict";

const pace = await import("../src/lib/pace.ts");
const parse = await import("../src/lib/work-sessions/parse.ts");
const backfill = await import("../src/lib/work-sessions/backfill.ts");
const {
  computeForecast,
  computePlanSpeeds,
  buildUnitEntries,
  allocateSessions,
  computeMeasuredSpeeds,
  parsePaceSettings,
  formatForecastLine,
  SAMPLE_SPEED_LABEL,
} = pace;

let passed = 0;
const failures = [];
// Every test runs even if an earlier one fails, so one run shows everything that's broken.
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n    ${String(error?.message ?? error).split("\n").slice(0, 4).join("\n    ")}`);
  }
}
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ""} expected ≈${expected}, got ${actual}`);

// ── Builders ────────────────────────────────────────────────────────────────

function task(id, extra = {}) {
  return {
    id,
    status: "Planned",
    estimated_minutes: 0,
    unit_count: null,
    work_type: null,
    is_sample: false,
    section_id: null,
    ...extra,
  };
}
function item(id, taskId, units, workType, extra = {}) {
  return { id, task_id: taskId, is_done: false, unit_count: units, work_type: workType, ...extra };
}
let sessionSeq = 0;
function session(extra) {
  sessionSeq += 1;
  return {
    id: `s${String(sessionSeq).padStart(3, "0")}`,
    task_id: null,
    session_date: "2026-10-04",
    minutes: 10,
    exclude_from_stats: false,
    item_ids: [],
    extra_units: null,
    extra_work_type: null,
    ...extra,
  };
}
function input(extra) {
  return {
    project: { unit_label: "stitches", target_date: "2026-12-05", pace_settings: null },
    sections: [],
    tasks: [],
    items: [],
    sessions: [],
    today: "2026-10-04",
    otherProjectRates: [],
    ...extra,
  };
}

const BLANKET_SIZE = {
  size: { label: "width", current: 195, step: 12, offset: 3, min: 27, unit: "stitches", work_types: ["chain", "sc", "plain-dc", "waffle", "colorwork-dc"] },
};

/**
 * The Christmas Tree Blanket as tagged by the backfill (structure only):
 * swatch steps 2–4 at width 27 (sample), body steps 9–19 at 195, border rounds
 * as task-level sc, unit-less steps 5–8 and 22–23. Sessions as on Oct 4.
 */
function blanket({ today = "2026-10-04", sessions: withSessions = true } = {}) {
  const tasks = [];
  const items = [];
  const sections = [
    { id: "sec-swatch", planned_start: "2026-10-03" },
    { id: "sec-yarn", planned_start: "2026-10-10" },
    { id: "sec-body", planned_start: "2026-10-19" },
    { id: "sec-finish", planned_start: "2026-11-30" },
  ];
  const add = (t, rows) => {
    tasks.push(t);
    rows.forEach(([text, units, type, done], index) =>
      items.push({ id: `${t.id}-r${index}`, task_id: t.id, text, is_done: Boolean(done), unit_count: units, work_type: type })
    );
  };
  add(task("step1", { status: "Done", estimated_minutes: 30, section_id: "sec-swatch" }), [["Chain 15 and work 2 rows of dc", null, null, true]]);
  add(task("step2", { status: "Done", estimated_minutes: 60, is_sample: true, section_id: "sec-swatch" }), [
    ["Chain 28", 28, "chain", true],
    ["Row 1: sc across (27 stitches)", 27, "sc", true],
    ["Row 2: waffle setup row, dc across", 27, "plain-dc", true],
    ["Row 3: waffle Row A", 27, "waffle", true],
    ["Row 4: waffle Row B", 27, "waffle", true],
    ["Row 5: waffle Row A", 27, "waffle", true],
    ["Row 6: waffle Row B", 27, "waffle", true],
    ["Count the last row: 27 stitches", null, null, true],
  ]);
  const step3Rows = [["Row 7 (band row 1): dc across in cream", 27, "plain-dc", true]];
  for (let row = 8; row <= 19; row += 1) step3Rows.push([`Row ${row} (band row ${row - 6}): 3-wide row`, 27, "colorwork-dc", row <= 15]);
  step3Rows.push(["Count the last row: 27 stitches", null, null, false]);
  add(task("step3", { estimated_minutes: 150, is_sample: true, section_id: "sec-swatch" }), step3Rows);
  add(task("step4", { estimated_minutes: 30, is_sample: true, section_id: "sec-swatch" }), [
    ["Row 20: waffle setup row, dc across", 27, "plain-dc"],
    ["Row 21: waffle Row A", 27, "waffle"],
    ["Row 22: waffle Row B", 27, "waffle"],
    ["Count the last row: 27 stitches", null, null],
    ["Fasten off", null, null],
  ]);
  for (const [id, section] of [["step5", "sec-swatch"], ["step6", "sec-swatch"], ["step7", "sec-yarn"], ["step8", "sec-yarn"]]) {
    add(task(id, { estimated_minutes: 30, section_id: section }), [["a check", null, null]]);
  }
  add(task("step9", { status: "Backlog", estimated_minutes: 60, section_id: "sec-body" }), [
    ["Chain 196", 196, "chain"],
    ["Row 1: sc in the 2nd chain from the hook and across", 195, "sc"],
    ["Count: 195 stitches", null, null],
  ]);
  let rowNo = 2;
  for (let band = 0; band < 9; band += 1) {
    const waffle = band % 2 === 0;
    const rows = [];
    if (waffle) {
      rows.push([`Row ${rowNo++}: waffle setup row, dc across`, 195, "plain-dc"]);
      for (let r = 0; r < 12; r += 1) rows.push([`Row ${rowNo++}: waffle Row ${r % 2 ? "B" : "A"}`, 195, "waffle"]);
    } else {
      rows.push([`Row ${rowNo++} (band row 1): dc across in cream`, 195, "plain-dc"]);
      for (let r = 0; r < 18; r += 1) rows.push([`Row ${rowNo++} (band row ${r + 2}): 5-wide row`, 195, "colorwork-dc"]);
    }
    rows.push(["Count the last row: 195 stitches", null, null]);
    add(task(`band${band}`, { status: "Backlog", estimated_minutes: waffle ? 260 : 475, section_id: "sec-body" }), rows);
  }
  add(task("step19", { status: "Backlog", estimated_minutes: 20, section_id: "sec-body" }), [["Row 143: sc across", 195, "sc"]]);
  tasks.push(task("border1", { status: "Backlog", estimated_minutes: 90, unit_count: 970, work_type: "sc", section_id: "sec-finish" }));
  tasks.push(task("border2", { status: "Backlog", estimated_minutes: 75, unit_count: 980, work_type: "sc", section_id: "sec-finish" }));
  add(task("step22", { status: "Backlog", estimated_minutes: 90, section_id: "sec-finish" }), [["Green ends", null, null]]);
  add(task("step23", { status: "Backlog", estimated_minutes: 30, section_id: "sec-finish" }), [["Wash", null, null]]);

  const step2Units = items.filter((i) => i.task_id === "step2" && i.unit_count).map((i) => i.id);
  const step3Item = (row) => items.find((i) => i.task_id === "step3" && i.text.startsWith(`Row ${row} `)).id;
  const sessions = withSessions
    ? [
        session({ id: "oct3", session_date: "2026-10-03", minutes: 300, exclude_from_stats: true, item_ids: [...step2Units, step3Item(7), step3Item(8), step3Item(9)] }),
        session({ id: "row10", task_id: "step3", session_date: "2026-10-04", minutes: 13, exclude_from_stats: true, item_ids: [step3Item(10)], ended_at: "2026-10-04T17:33:00.000Z" }),
        session({ id: "rows11-15", task_id: "step3", session_date: "2026-10-04", minutes: 61, item_ids: [11, 12, 13, 14, 15].map(step3Item), ended_at: "2026-10-04T18:39:00.000Z" }),
      ]
    : [];
  return input({
    project: { unit_label: "stitches", target_date: "2026-12-05", pace_settings: BLANKET_SIZE },
    sections,
    tasks,
    items,
    sessions,
    today,
  });
}

// ── Settings ────────────────────────────────────────────────────────────────

test("pace_settings: the blanket shape parses; bad shapes are rejected with a reason", () => {
  const ok = parsePaceSettings(BLANKET_SIZE);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.size.current, 195);
  assert.deepEqual(parsePaceSettings(null), { ok: true, value: null });
  assert.equal(parsePaceSettings({ sise: {} }).ok, false, "unknown key");
  assert.equal(parsePaceSettings({ size: { ...BLANKET_SIZE.size, current: 196 } }).ok, false, "196 is not 3 + 12k");
  assert.equal(parsePaceSettings({ size: { ...BLANKET_SIZE.size, min: 0 } }).ok, false);
  assert.equal(parsePaceSettings({ size: { ...BLANKET_SIZE.size, work_types: ["Bad Type"] } }).ok, false);
  assert.equal(parsePaceSettings([]).ok, false);
});

test("work_type and unit_count normalisers mirror the SQL checks", () => {
  assert.deepEqual(pace.normalizeWorkType(" Colorwork-DC "), { ok: true, value: "colorwork-dc" });
  assert.deepEqual(pace.normalizeWorkType(""), { ok: true, value: null });
  assert.equal(pace.normalizeWorkType("-x").ok, false);
  assert.equal(pace.normalizeWorkType("a".repeat(41)).ok, false);
  assert.equal(pace.normalizeUnitCount(-1).ok, false);
  assert.deepEqual(pace.normalizeUnitCount(13.5), { ok: true, value: 13.5 });
});

// ── Units and plan speeds ──────────────────────────────────────────────────

test("units: row type overrides task type; a task with no unit rows uses its own units; rows without units add nothing", () => {
  const tasks = [
    task("t1", { work_type: "sc" }),
    task("t2", { unit_count: 970, work_type: "sc", status: "Done" }),
    task("t3", { status: "Done" }),
  ];
  const items = [item("a", "t1", 10, null), item("b", "t1", 5, "waffle"), item("c", "t1", null, "waffle"), item("d", "t3", 7, "sc")];
  const entries = buildUnitEntries(tasks, items);
  assert.deepEqual(entries.map((e) => [e.key, e.work_type, e.units, e.done]), [
    ["a", "sc", 10, false],
    ["b", "waffle", 5, false],
    ["task:t2", "sc", 970, true],
    ["d", "sc", 7, true],
  ], "rows of a Done task count as done");
});

test("plan speeds: unit-weighted mean of task rates; sample tasks and tasks without estimates are ignored", () => {
  const forecast = computeForecast(blanket({ sessions: false }));
  const plan = Object.fromEntries(forecast.plan_speeds.map((p) => [p.work_type, p.seconds_per_unit]));
  near(plan.waffle, 6.15, 0.01, "waffle");
  near(plan["colorwork-dc"], 7.69, 0.01, "colorwork-dc");
  near(plan["plain-dc"], 6.84, 0.01, "plain-dc ≈ 6.8");
  near(plan.sc, 5.51, 0.01, "sc ≈ 5.5");
  const tasks = [task("x", { is_sample: true, estimated_minutes: 60 }), task("y", { estimated_minutes: 0 })];
  const items = [item("i", "x", 10, "sc"), item("j", "y", 10, "waffle")];
  assert.equal(computePlanSpeeds(tasks, buildUnitEntries(tasks, items)).size, 0);
});

// ── Measured speeds ─────────────────────────────────────────────────────────

test("measured speed is a ratio of sums, not a mean of per-session speeds", () => {
  const tasks = [task("t", { work_type: "sc" })];
  const items = [item("a", "t", 10, null), item("b", "t", 90, null)];
  const sessions = [session({ task_id: "t", minutes: 10, item_ids: ["a"] }), session({ task_id: "t", minutes: 30, item_ids: ["b"] })];
  const forecast = computeForecast(input({ tasks, items, sessions }));
  const sc = forecast.measured_speeds.find((s) => s.work_type === "sc");
  // Σmin×60 ÷ Σunits = 40×60/100 = 24 (the mean of 60 and 20 would be 40).
  assert.equal(sc.seconds_per_unit, 24);
  assert.equal(sc.n_sessions, 2);
  assert.equal(sc.scope, "main");
});

test("a mixed session splits its minutes by units × plan speed (equal per unit when a type has no plan)", () => {
  const tasks = [task("plan", { estimated_minutes: 100 }), task("work")];
  const items = [
    item("p1", "plan", 100, "waffle"), // plan: 100 min / 300 units = 20 s/unit for both types
    item("p2", "plan", 200, "sc"),
    item("w1", "work", 10, "waffle"),
    item("w2", "work", 30, "sc"),
  ];
  const entries = buildUnitEntries(tasks, items);
  const plan = computePlanSpeeds(tasks, entries);
  // Re-weight: make waffle twice as slow in the plan by giving it its own task.
  const tasks2 = [task("pw", { estimated_minutes: 40 }), task("ps", { estimated_minutes: 20 }), task("work")];
  const items2 = [item("p1", "pw", 60, "waffle"), item("p2", "ps", 60, "sc"), item("w1", "work", 10, "waffle"), item("w2", "work", 10, "sc")];
  const entries2 = buildUnitEntries(tasks2, items2);
  const plan2 = computePlanSpeeds(tasks2, entries2); // waffle 40 s, sc 20 s
  const allocs = allocateSessions([session({ id: "mix", minutes: 30, item_ids: ["w1", "w2"] })], tasks2, entries2, plan2);
  const byType = Object.fromEntries(allocs.map((a) => [a.work_type, a.minutes]));
  near(byType.waffle, 20, 1e-9, "10 waffle × 40 s : 10 sc × 20 s = 2 : 1");
  near(byType.sc, 10, 1e-9);
  // A type with no plan speed → equal weight per unit.
  const allocs2 = allocateSessions(
    [session({ id: "mix2", minutes: 40, item_ids: ["w1", "w2"], extra_units: 20, extra_work_type: "chain" })],
    tasks, entries, plan
  );
  const split = Object.fromEntries(allocs2.map((a) => [a.work_type, a.minutes]));
  assert.deepEqual(split, { waffle: 40 * 10 / 60, sc: 40 * 30 / 60, chain: 40 * 20 / 60 });
});

test("measured speed uses only the most recent 8 counted sessions per (type, scope)", () => {
  const tasks = [task("t", { work_type: "sc" })];
  const items = [];
  const sessions = [];
  for (let day = 1; day <= 10; day += 1) {
    const id = `i${day}`;
    items.push(item(id, "t", 10, null));
    // The two oldest are slow (60 s/unit); the newest 8 are 6 s/unit.
    sessions.push(session({ task_id: "t", session_date: `2026-10-${String(day).padStart(2, "0")}`, minutes: day <= 2 ? 10 : 1, item_ids: [id] }));
  }
  const speeds = computeMeasuredSpeeds(allocateSessions(sessions, tasks, buildUnitEntries(tasks, items), new Map()));
  assert.equal(speeds[0].n_sessions, 8);
  assert.equal(speeds[0].seconds_per_unit, 6);
});

test("excluded sessions count toward cadence but never toward speed", () => {
  const tasks = [task("t", { work_type: "sc", estimated_minutes: 10 })];
  const items = [item("a", "t", 100, null), item("b", "t", 100, null), item("c", "t", 100, null)];
  const sessions = [
    session({ task_id: "t", minutes: 140, item_ids: ["a"], exclude_from_stats: true }),
    session({ task_id: "t", minutes: 28, item_ids: ["b"] }),
  ];
  const forecast = computeForecast(input({ tasks, items, sessions }));
  assert.equal(forecast.measured_speeds[0].seconds_per_unit, 16.8, "only the counted 28 min / 100");
  assert.equal(forecast.cadence_minutes_per_day, 168, "E1: (140 + 28) ÷ 1 day (both today, the first day; was ÷ 14)");
  assert.equal(forecast.counted_sessions, 1);
  assert.equal(forecast.excluded_sessions, 1);
});

test("rows ticked with no session count as progress but never as speed", () => {
  const tasks = [task("t", { work_type: "sc", estimated_minutes: 50 })];
  const items = [item("a", "t", 100, null, { is_done: true }), item("b", "t", 100, null)];
  const forecast = computeForecast(input({ tasks, items }));
  assert.equal(forecast.measured_speeds.length, 0, "no speed without a session");
  assert.equal(forecast.work_left[0].units_left, 100, "the ticked row is progress");
  assert.equal(forecast.work_left[0].source, "plan");
});

test("cadence window is the last 14 days including today", () => {
  const sessions = [
    session({ session_date: "2026-09-20", minutes: 1000 }), // 14 days before today: outside
    session({ session_date: "2026-09-20", minutes: 1000 }),
    session({ session_date: "2026-09-21", minutes: 70 }), // 13 days before: the first day in the window
    session({ session_date: "2026-10-04", minutes: 70 }),
    session({ session_date: "2026-10-05", minutes: 999 }), // future: outside
  ];
  const forecast = computeForecast(input({ sessions }));
  assert.equal(forecast.cadence_minutes_per_day, 10);
  assert.equal(forecast.sessions_in_cadence_window, 2);
});

// ── Speed resolution tiers ──────────────────────────────────────────────────

function tierFixture({ main = false, sample = false, other = false, ratio = false, plan = true } = {}) {
  const tasks = [
    task("body", { estimated_minutes: plan ? 20 : 0 }),
    task("swatch", { is_sample: true }),
    task("ratioTask", { estimated_minutes: 10 }),
  ];
  const items = [
    item("body1", "body", 100, "waffle"),
    item("body2", "body", 100, "waffle"),
    item("sw1", "swatch", 10, "waffle"),
    item("r1", "ratioTask", 50, "sc"),
    item("r2", "ratioTask", 50, "sc"),
  ];
  const sessions = [];
  if (main) sessions.push(session({ task_id: "body", minutes: 30, item_ids: ["body1"] }));
  if (sample) sessions.push(session({ task_id: "swatch", minutes: 5, item_ids: ["sw1"] }));
  if (ratio) sessions.push(session({ task_id: "ratioTask", minutes: 15, item_ids: ["r1"] })); // plan 6 s × 50 = 5 min → 3×
  return input({
    tasks,
    items,
    sessions,
    otherProjectRates: other ? [{ work_type: "waffle", seconds_per_unit: 9, n_sessions: 4 }] : [],
  });
}
const waffleRow = (forecast) => forecast.work_left.find((row) => row.work_type === "waffle");

test("speed tier 1: measured (main scope)", () => {
  const row = waffleRow(computeForecast(tierFixture({ main: true, sample: true, other: true, ratio: true })));
  assert.equal(row.source, "measured");
  assert.equal(row.seconds_per_unit, 18);
  assert.equal(row.n_sessions, 1);
  assert.equal(row.label, null);
});

test("speed tier 2: measured_sample, labelled as from the swatch/sample", () => {
  const forecast = computeForecast(tierFixture({ sample: true, other: true, ratio: true }));
  const row = waffleRow(forecast);
  assert.equal(row.source, "measured_sample");
  assert.equal(row.seconds_per_unit, 30);
  assert.equal(row.label, SAMPLE_SPEED_LABEL);
  assert.match(row.label, /swatch\/sample — rows are narrower/);
  const measured = forecast.measured_speeds.find((s) => s.work_type === "waffle");
  assert.equal(measured.scope, "sample");
  assert.equal(measured.label, SAMPLE_SPEED_LABEL, "every returned sample speed carries the label");
});

test("speed tier 3: other_projects (same unit, main scope)", () => {
  const row = waffleRow(computeForecast(tierFixture({ other: true, ratio: true })));
  assert.equal(row.source, "other_projects");
  assert.equal(row.seconds_per_unit, 9);
  assert.equal(row.n_sessions, 4);
});

test("speed tier 4: plan_x_ratio (plan speed × measured plan ratio)", () => {
  const forecast = computeForecast(tierFixture({ ratio: true }));
  assert.equal(forecast.plan_ratio.ratio, 3);
  assert.equal(forecast.plan_ratio.basis, "main");
  assert.equal(forecast.plan_ratio.sample_based, false);
  const row = waffleRow(forecast);
  assert.equal(row.source, "plan_x_ratio");
  assert.equal(row.seconds_per_unit, 18, "plan 6 s × 3");
});

test("speed tier 5: plan; tier 6: none (units left but no way to price them)", () => {
  assert.equal(waffleRow(computeForecast(tierFixture())).source, "plan");
  const forecast = computeForecast(tierFixture({ plan: false }));
  const row = waffleRow(forecast);
  assert.equal(row.source, "none");
  assert.equal(row.seconds_per_unit, null);
  assert.equal(row.minutes_left, null);
  assert.deepEqual(forecast.unpriced_types, ["waffle"]);
});

// ── Work left, available days, health ───────────────────────────────────────

test("unit-less open tasks add estimate × (1 − ticked share); closed tasks add nothing", () => {
  const tasks = [task("a", { estimated_minutes: 40 }), task("b", { estimated_minutes: 100, status: "Done" }), task("c", { estimated_minutes: 30 })];
  const items = [item("a1", "a", null, null, { is_done: true }), item("a2", "a", null, null), item("a3", "a", null, null), item("a4", "a", null, null)];
  const forecast = computeForecast(input({ tasks, items }));
  assert.equal(forecast.unitless_minutes_left, 60, "40 × 3/4 + 30");
  assert.equal(forecast.work_left_minutes, 60);
});

test("available days start at the earliest planned start of a section that still has unit work, never before today", () => {
  const tasks = [task("later", { section_id: "s2", estimated_minutes: 10 }), task("done", { section_id: "s1", status: "Done" })];
  const items = [item("x", "later", 10, "sc"), item("y", "done", 10, "sc")];
  const sections = [{ id: "s1", planned_start: "2026-10-01" }, { id: "s2", planned_start: "2026-10-20" }];
  let forecast = computeForecast(input({ tasks, items, sections, project: { unit_label: "x", target_date: "2026-10-29", pace_settings: null } }));
  assert.equal(forecast.available_from, "2026-10-20", "s1 has no unit work left, so s2's start counts");
  assert.equal(forecast.available_days, 10);
  sections[1].planned_start = "2026-09-01";
  forecast = computeForecast(input({ tasks, items, sections, project: { unit_label: "x", target_date: "2026-10-29", pace_settings: null } }));
  assert.equal(forecast.available_from, "2026-10-04", "never before today");
  assert.equal(forecast.available_days, 26);
  forecast = computeForecast(input({ tasks, items, project: { unit_label: "x", target_date: null, pace_settings: null } }));
  assert.equal(forecast.available_days, null);
  assert.equal(forecast.needed_minutes_per_day, null);
});

test("health: insufficient_data under 3 counted sessions; then on_track / behind by projected finish", () => {
  const tasks = [task("t", { work_type: "sc" })];
  const items = Array.from({ length: 10 }, (_, i) => item(`i${i}`, "t", 60, null, { is_done: i < 3 }));
  // E1: the sittings fall on three different days (Oct 2, 3, 4), each with a row.
  const mk = (n, minutes) => Array.from({ length: n }, (_, i) => session({ task_id: "t", minutes, item_ids: [`i${i}`], session_date: `2026-10-0${4 - (i % 3)}` }));
  const base = { tasks, items, project: { unit_label: "x", target_date: "2026-10-10", pace_settings: null } };
  // 2 counted + many excluded → still insufficient.
  const excluded = mk(5, 60).map((s) => ({ ...s, exclude_from_stats: true, item_ids: [] }));
  assert.equal(computeForecast(input({ ...base, sessions: [...mk(2, 60), ...excluded] })).health, "insufficient_data");
  // E1: three counted sittings with rows but all on one day → still insufficient (3 days needed).
  assert.equal(computeForecast(input({ ...base, sessions: mk(3, 60).map((s) => ({ ...s, session_date: "2026-10-04" })) })).health, "insufficient_data");
  // 3 counted at 60 s/unit: 7 rows × 60 units × 60 s = 420 min left; cadence 180 ÷ 3 days = 60 → 7 days of work. Today is a working
  // day (the needed minutes count it, and the due date), so those 7 days are Oct 4 to Oct 10: it finishes on Oct 10 (Pace fixes FR1:
  // this was Oct 11, a day later than the needed minutes assume, so exactly enough time read "Behind").
  const exact = computeForecast(input({ ...base, sessions: mk(3, 60) }));
  assert.equal(exact.needed_minutes_per_day, 60, "420 min over Oct 4 to Oct 10, 7 days");
  assert.equal(exact.projected_finish, "2026-10-10");
  assert.equal(exact.health, "on_track", "its pace is exactly what it needs");
  assert.equal(exact.slack_days, 0);
  // A day less time to the due date: the same 7 days end a day late.
  const behind = computeForecast(input({ ...base, project: { ...base.project, target_date: "2026-10-09" }, sessions: mk(3, 60) }));
  assert.equal(behind.health, "behind");
  assert.equal(behind.projected_finish, "2026-10-10");
  assert.equal(behind.slack_days, -1);
  // Work that fits in today finishes today (no days of work after today's); no work left is today too.
  const small = computeForecast(input({ ...base, items: items.map((it, i) => (i < 9 ? { ...it, is_done: true } : it)), sessions: mk(3, 60) }));
  assert.equal(small.projected_finish, "2026-10-04", "60 min left at 60 a day is one day: today");
  // Same but a far target → on track.
  const onTrack = computeForecast(input({ ...base, project: { ...base.project, target_date: "2026-12-31" }, sessions: mk(3, 60) }));
  assert.equal(onTrack.health, "on_track");
  assert.ok(onTrack.slack_days > 0);
});

// ── Size fit ────────────────────────────────────────────────────────────────

test("size fit: widest width per cadence, minutes(w) = fixed + scaled × w ÷ current", () => {
  const tasks = [task("body", { estimated_minutes: 100 }), task("unitless", { estimated_minutes: 50 })];
  const items = [item("b1", "body", 100, "sc")];
  const project = {
    unit_label: "stitches",
    target_date: "2026-10-13", // 10 days
    pace_settings: { size: { label: "width", current: 100, step: 10, offset: 0, min: 20, unit: "stitches", work_types: ["sc"] } },
  };
  const forecast = computeForecast(input({ tasks, items, project }));
  // scaled 100 min (plan 60 s × 100), fixed 50. At 60/day: budget 600 → all widths fit → 100.
  assert.equal(forecast.size_fit.scaled_minutes_left, 100);
  assert.equal(forecast.size_fit.fixed_minutes_left, 50);
  assert.deepEqual(forecast.size_fit.fits.map((f) => [f.minutes_per_day, f.source, f.widest]), [[60, "fixed", 100], [90, "fixed", 100], [120, "fixed", 100]]);
  assert.equal(forecast.size_fit.widths[0].size, 20);
  assert.equal(forecast.size_fit.widths.at(-1).minutes_left, 150);
});

test("size fit: none fits → null; a done main-scope row of a scaled type → locked", () => {
  const project = {
    unit_label: "stitches",
    target_date: "2026-10-04", // 1 day
    pace_settings: { size: { label: "width", current: 100, step: 10, offset: 0, min: 20, unit: "stitches", work_types: ["sc"] } },
  };
  const tasks = [task("body", { estimated_minutes: 480 }), task("unitless", { estimated_minutes: 200 })];
  const items = [item("b1", "body", 100, "sc"), item("b2", "body", 100, "sc")];
  const forecast = computeForecast(input({ tasks, items, project }));
  // fixed 200 alone exceeds 1 day × 120.
  assert.ok(forecast.size_fit.fits.every((fit) => fit.widest === null));
  assert.match(formatForecastLine(forecast), /not even a 20-stitch width fits/);
  items[0].is_done = true;
  const locked = computeForecast(input({ tasks, items, project }));
  assert.equal(locked.size_fit, null);
  assert.equal(locked.size_fit_reason, "locked");
  // A done SAMPLE row doesn't lock it.
  const sampleDone = computeForecast(input({
    tasks: [...tasks, task("sw", { is_sample: true })],
    items: [item("b1", "body", 100, "sc"), item("s1", "sw", 10, "sc", { is_done: true })],
    project,
  }));
  assert.notEqual(sampleDone.size_fit, null);
});

test("size fit includes the measured cadence when there is one", () => {
  const forecast = computeForecast(blanket());
  assert.deepEqual(forecast.size_fit.fits.map((f) => f.source), ["measured", "fixed", "fixed", "fixed"]);
});

// ── The blanket (acceptance shape) ─────────────────────────────────────────

test("blanket on Oct 4: 27.1 s/stitch from the swatch, Oct 3 and row 10 excluded, cadence 187 (2 days, E1), ratio ≈ 3.5×", () => {
  const forecast = computeForecast(blanket());
  const colorwork = forecast.work_left.find((row) => row.work_type === "colorwork-dc");
  assert.equal(colorwork.source, "measured_sample");
  near(colorwork.seconds_per_unit, 27.1, 0.05);
  assert.equal(colorwork.n_sessions, 1);
  assert.equal(forecast.counted_sessions, 1);
  assert.equal(forecast.excluded_sessions, 2);
  // E1 (the Aug 2027 fix): Oct 3 was the first sitting, so 374 min are over 2 days, not 14 (was 26.7).
  near(forecast.cadence_minutes_per_day, 187, 0.05, "374 ÷ 2");
  assert.deepEqual([forecast.cadence_from, forecast.cadence_days], ["2026-10-03", 2]);
  near(forecast.plan_ratio.ratio, 3.52, 0.01);
  assert.equal(forecast.plan_ratio.basis, "sample");
  for (const type of ["waffle", "plain-dc", "sc", "chain"]) {
    assert.equal(forecast.work_left.find((row) => row.work_type === type).source, "plan_x_ratio", type);
  }
  assert.equal(forecast.health, "insufficient_data");
  assert.notEqual(forecast.size_fit, null, "body not started");
  assert.equal(forecast.available_days, 63);
  near(forecast.needed_minutes_per_day, 198, 1);
  assert.equal(forecast.size_fit.fits.find((f) => f.minutes_per_day === 60).widest, 51);
  const line = formatForecastLine(forecast, "colorwork-dc");
  assert.match(line, /^Colorwork dc 27\.1 s\/stitch \(swatch, 1 session\) · needs 19[78] min\/day to finish by Dec 5 · at 60 min\/day a 51-stitch width fits/);
});

// ── Session input helpers ───────────────────────────────────────────────────

test("rows shorthand: ranges, lists, 'row N', en dashes; bad input is an error", () => {
  assert.deepEqual(parse.parseRowsSpec("11-15").value, [11, 12, 13, 14, 15]);
  assert.deepEqual(parse.parseRowsSpec("rows 11–15").value, [11, 12, 13, 14, 15]);
  assert.deepEqual(parse.parseRowsSpec("11, 12").value, [11, 12]);
  assert.deepEqual(parse.parseRowsSpec("row 10").value, [10]);
  assert.deepEqual(parse.parseRowsSpec("16 to 17 and 19").value, [16, 17, 19]);
  assert.equal(parse.parseRowsSpec("15-11").ok, false);
  assert.equal(parse.parseRowsSpec("the green ones").ok, false);
});

test("row matching: 'Row N' prefix only, never guesses (missing and ambiguous are reported)", () => {
  const items = [
    { id: "a", task_id: "t1", text: "Row 10 (band row 4): 5-wide row" },
    { id: "b", task_id: "t1", text: "Row 100: waffle Row B" },
    { id: "c", task_id: "t2", text: "Row 3: waffle Row A" },
    { id: "d", task_id: "t3", text: "row 3: waffle Row A (pair 1)" },
    { id: "e", task_id: "t3", text: "Count the last row: 27 stitches" },
  ];
  assert.equal(parse.itemRowNumber("Row 10 (band row 4)"), 10);
  assert.equal(parse.itemRowNumber("waffle Row A"), null);
  const match = parse.matchRows([10, 3, 7], items);
  assert.deepEqual(match.item_ids, ["a"], "Row 10 is not Row 100");
  assert.deepEqual(match.missing, [7]);
  assert.deepEqual(match.ambiguous.map((entry) => [entry.row, entry.items.map((i) => i.id)]), [[3, ["c", "d"]]]);
});

test("times: ET clock times convert to UTC across DST; minutes may not exceed start–end by more than 1 minute", () => {
  assert.equal(parse.parseClockTime("13:38"), 818);
  assert.equal(parse.parseClockTime("1:38 PM"), 818);
  assert.equal(parse.parseClockTime("12:05 am"), 5);
  assert.equal(parse.parseClockTime("13"), null, "a bare hour needs am/pm");
  assert.equal(parse.etLocalToUtcIso("2026-10-04", 818), "2026-10-04T17:38:00.000Z", "EDT");
  assert.equal(parse.etLocalToUtcIso("2026-12-05", 818), "2026-12-05T18:38:00.000Z", "EST");
  const timing = parse.resolveSessionTiming({ date: "2026-10-04", start: "13:38", end: "2:39 PM" });
  assert.deepEqual(timing.value, { session_date: "2026-10-04", started_at: "2026-10-04T17:38:00.000Z", ended_at: "2026-10-04T18:39:00.000Z", minutes: 61 });
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04", start: "13:38", end: "14:39", minutes: 62 }).ok, true, "within 1");
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04", start: "13:38", end: "14:39", minutes: 50 }).ok, true, "F0: fewer minutes = breaks taken off");
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04", start: "13:38", end: "14:39", minutes: 63 }).ok, false, "more than start–end + 1");
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04", start: "14:00", end: "13:00" }).ok, false);
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04" }).ok, false, "minutes or start+end");
  const defaulted = parse.resolveSessionTiming({ minutes: 20 }, new Date("2026-10-05T02:30:00Z"));
  assert.equal(defaulted.value.session_date, "2026-10-04", "10:30 PM ET is still Oct 4");
  const iso = parse.resolveSessionTiming({ start: "2026-10-05T01:00:00Z", minutes: 30 });
  assert.equal(iso.value.session_date, "2026-10-04", "an ISO start sets the ET date");
});

// ── Backfill (dry-run plan) ─────────────────────────────────────────────────

test("backfill: TIMELOG comments parse (aliases, clean=no → excluded with the right reason)", () => {
  const row10 = backfill.parseTimelogComment("TIMELOG | 2026-10-04 | row 10 | type=tree-dc-colorwork | stitches=27 | start=13:20 | end=13:33 | minutes=13 | clean=no | note=upper bound; includes reading instructions for the row");
  assert.deepEqual([row10.date, row10.rows, row10.start, row10.end, row10.minutes, row10.exclude, row10.excludeReason, row10.workType, row10.stitches],
    ["2026-10-04", [10], 800, 813, 13, true, "reading-instructions", "colorwork-dc", 27]);
  const rows = backfill.parseTimelogComment("TIMELOG | 2026-10-04 | rows 11-15 | type=tree-dc-colorwork | stitches=135 | start=13:38 | end=14:39 | minutes=61 | clean=unknown | note=wall-clock");
  assert.deepEqual([rows.rows, rows.exclude, rows.flags], [[11, 12, 13, 14, 15], false, ["clean=unknown (counted)"]]);
  assert.equal(backfill.parseTimelogComment("TIMELOG | 2026-10-04 | row 9 | minutes=5 | clean=no | note=dropped a stitch").excludeReason, "unclean");
  assert.equal(backfill.parseTimelogComment("Brent: nice"), null);
});

test("backfill: 'Session ·' comments parse (year from the comment, shared PM, optional learning and minutes)", () => {
  const parsed = backfill.parseSessionComment("Session · Oct 5 · 7:40–8:42 PM · 62 min · rows 11–12 · learning · note: first body rows · slow", "2026-10-06T01:00:00Z");
  assert.deepEqual([parsed.date, parsed.start, parsed.end, parsed.minutes, parsed.rows, parsed.exclude, parsed.excludeReason, parsed.note],
    ["2026-10-05", 19 * 60 + 40, 20 * 60 + 42, 62, [11, 12], true, "learning", "first body rows · slow"]);
  const noon = backfill.parseSessionComment("Session · Oct 6 · 11:30–12:15 PM · row 13", "2026-10-06T18:00:00Z");
  assert.deepEqual([noon.start, noon.end, noon.minutes, noon.exclude], [11 * 60 + 30, 12 * 60 + 15, null, false]);
  assert.ok("error" in backfill.parseSessionComment("Session · sometime · 20 min", "2026-10-06T18:00:00Z"));
});

test("backfill plan: tags, Oct 3 session, comment sessions, completed_at, unmatched lines", () => {
  const items = (prefix, texts, doneUpTo = -1) => texts.map((text, index) => ({ id: `${prefix}-${index}`, text, is_done: index <= doneUpTo, sort_order: index }));
  const snapshot = {
    project: { id: backfill.BLANKET_PROJECT_ID, name: "Blanket", target_date: "2026-12-05" },
    sections: [
      { id: "sw", name: "1. Swatch", planned_start: "2026-10-03", planned_end: "2026-10-10" },
      { id: "body", name: "3. Blanket body", planned_start: "2026-10-19", planned_end: "2026-11-29" },
      { id: "fin", name: "4. Finishing", planned_start: "2026-11-30", planned_end: "2026-12-05" },
    ],
    tasks: [
      { id: "t1", title: "Step 1: Warm-up on a scrap chain", status: "Done", section_id: "sw", estimated_minutes: 30, checklist: items("t1", ["Chain 15 and work 2 rows of dc"], 0), comments: [] },
      { id: "t2", title: "Step 2: Swatch rows 1–6", status: "Done", section_id: "sw", estimated_minutes: 60,
        checklist: items("t2", ["Chain 28", "Row 1: sc across (27 stitches)", "Row 2: waffle setup row, dc across", "Row 3: waffle Row A", "Count the last row: 27 stitches"], 4), comments: [] },
      { id: "t3", title: "Step 3: Swatch rows 7–19, tree band", status: "Planned", section_id: "sw", estimated_minutes: 150,
        checklist: items("t3", ["Row 7 (band row 1): dc across in cream", "Row 8 (band row 2): 3-wide trunk row. Join green", "Row 9 (band row 3): 7-wide row", "Row 10 (band row 4): 5-wide row", "Row 11 (band row 5): 3-wide row", "Row 12 (band row 6): 1-wide tip row, shifted", "Row 13: something odd"], 4),
        comments: [
          { id: "c1", created_at: "2026-10-04T17:37:43Z", content: "TIMELOG | 2026-10-04 | row 10 | type=tree-dc-colorwork | stitches=27 | start=13:20 | end=13:33 | minutes=13 | clean=no | note=includes reading instructions" },
          { id: "c2", created_at: "2026-10-04T18:39:31Z", content: "TIMELOG | 2026-10-04 | rows 11-12 | type=tree-dc-colorwork | stitches=60 | start=13:38 | end=14:39 | minutes=61 | clean=unknown | note=x" },
          { id: "c3", created_at: "2026-10-06T01:00:00Z", content: "Session · Oct 5 · 7:40–8:42 PM · rows 13 · note: odd row" },
          { id: "c4", created_at: "2026-10-06T01:00:00Z", content: "Session · Oct 5 · 7:40–8:42 PM · rows 40" },
        ] },
      { id: "t9", title: "Step 9: Foundation chain and row 1", status: "Backlog", section_id: "body", estimated_minutes: 60,
        checklist: items("t9", ["Chain 196", "Row 1: sc in the 2nd chain from the hook and across", "Count again", "Place markers at stitch 8"]), comments: [] },
      { id: "t20", title: "Step 20: Border round 1", status: "Backlog", section_id: "fin", estimated_minutes: 90, checklist: items("t20", ["First corner: 3 sc"]), comments: [] },
      { id: "t22", title: "Step 22: Weave in the ends", status: "Backlog", section_id: "fin", estimated_minutes: 90, checklist: items("t22", ["Green ends"]), comments: [] },
    ],
    existing_source_refs: ["c1"],
  };
  const plan = backfill.buildBackfillPlan(snapshot);
  const tag = (id) => plan.item_tags.find((entry) => entry.item_id === id);
  assert.deepEqual([tag("t2-0").work_type, tag("t2-0").unit_count], ["chain", 28]);
  assert.deepEqual([tag("t2-1").work_type, tag("t2-1").unit_count], ["sc", 27]);
  assert.deepEqual([tag("t2-2").work_type, tag("t3-0").work_type, tag("t3-1").work_type, tag("t3-5").work_type], ["plain-dc", "plain-dc", "colorwork-dc", "colorwork-dc"]);
  assert.deepEqual([tag("t9-0").unit_count, tag("t9-1").work_type, tag("t9-1").unit_count], [196, "sc", 195]);
  assert.equal(tag("t1-0"), undefined, "the warm-up has no units");
  assert.equal(plan.task_updates.find((update) => update.task_id === "t3").is_sample, true);
  assert.equal(plan.task_updates.find((update) => update.task_id === "t9").is_sample, false);
  assert.deepEqual(plan.task_updates.find((update) => update.task_id === "t20"), { task_id: "t20", title: "Step 20: Border round 1", is_sample: false, unit_count: 970, work_type: "sc", width: null });
  assert.equal(plan.task_updates.some((update) => update.task_id === "t22"), false);
  assert.deepEqual(plan.unmatched.map((entry) => entry.text), ["Row 13: something odd", "Session · Oct 5 · 7:40–8:42 PM · rows 40"]);
  assert.ok(plan.rules_without_hits.includes("Border round 2 → task sc 980"), "rules that never hit are reported");

  const oct3 = plan.sessions.find((entry) => entry.source_ref === "brent-chat-2026-10-04-oct3");
  assert.deepEqual([oct3.task_id, oct3.minutes, oct3.exclude_from_stats, oct3.exclude_reason], [null, 300, true, "learning"]);
  assert.deepEqual(oct3.item_ids.sort(), ["t2-0", "t2-1", "t2-2", "t2-3", "t3-0", "t3-1", "t3-2"].sort(), "step 2 unit rows + step 3 rows 7–9");
  const c1 = plan.sessions.find((entry) => entry.source_ref === "c1");
  assert.deepEqual([c1.exclude_from_stats, c1.exclude_reason, c1.already_stored, c1.item_ids], [true, "reading-instructions", true, ["t3-3"]]);
  const c2 = plan.sessions.find((entry) => entry.source_ref === "c2");
  assert.deepEqual([c2.minutes, c2.exclude_from_stats, c2.started_at, c2.ended_at], [61, false, "2026-10-04T17:38:00.000Z", "2026-10-04T18:39:00.000Z"]);
  assert.ok(plan.warnings.some((warning) => /c2: stitches=60 but its rows are tagged 54/.test(warning)), "stitches= is cross-checked");
  const c3 = plan.sessions.find((entry) => entry.source_ref === "c3");
  assert.deepEqual([c3.session_date, c3.minutes, c3.exclude_from_stats], ["2026-10-05", 62, false]);
  assert.ok(plan.warnings.some((warning) => /c3: row "Row 13: something odd" is linked but not ticked/.test(warning)));
  // Done linked rows get completed_at: the session end, or 23:59 ET for Oct 3.
  const completed = Object.fromEntries(plan.completed_at_updates.map((entry) => [entry.item_id, entry.completed_at]));
  assert.equal(completed["t3-4"], "2026-10-04T18:39:00.000Z");
  assert.equal(completed["t2-0"], "2026-10-04T03:59:00.000Z", "Oct 3 23:59 EDT");
  assert.equal(completed["t3-5"], undefined, "not done → no completed_at");
});

// ── Fix round 1 ─────────────────────────────────────────────────────────────

test("unpriced units: no speed for an unfinished type → time, finish, needed, size fit and on-track health are unknown, never 'no work left'", () => {
  const project = {
    unit_label: "stitches",
    target_date: "2026-12-05",
    pace_settings: { size: { label: "width", current: 195, step: 12, offset: 3, min: 27, unit: "stitches", work_types: ["sc"] } },
  };
  const tasks = [task("border", { unit_count: 100, work_type: "sc" }), task("other", { estimated_minutes: 30 })];
  const items = ["o1", "o2", "o3", "o4"].map((id) => item(id, "other", 10, "waffle", { is_done: id !== "o4" }));
  // E1: three sittings with rows on three days (Oct 2–4), so a health call could be made.
  const sessions = ["o1", "o2", "o3"].map((id, i) => session({ task_id: "other", minutes: 5, item_ids: [id], session_date: `2026-10-0${2 + i}` }));
  const forecast = computeForecast(input({ project, tasks, items, sessions }));
  assert.deepEqual(forecast.unpriced_units, [{ work_type: "sc", units_left: 100 }]);
  assert.deepEqual(forecast.unpriced_types, ["sc"]);
  assert.equal(forecast.work_left_minutes, null);
  assert.equal(forecast.work_left_hours, null);
  assert.equal(forecast.projected_finish, null);
  assert.equal(forecast.slack_days, null);
  assert.equal(forecast.needed_minutes_per_day, null);
  assert.equal(forecast.plan_cadence_minutes_per_day, null);
  assert.equal(forecast.size_fit, null);
  assert.equal(forecast.size_fit_reason, "unpriced_units");
  assert.equal(forecast.health, "unknown", "3 counted sessions, but the finish can't be known");
  assert.equal(forecast.priced_work_left_minutes, 5, "the priced part is still reported: 10 waffle left × 30 s measured");
  const line = formatForecastLine(forecast);
  assert.match(line, /100 sc stitches have no speed yet; log a session or set an estimate/);
  assert.doesNotMatch(line, /no work left|needs \d+ min\/day|on track|behind/);
  // Under 3 counted sessions it stays insufficient_data.
  assert.equal(computeForecast(input({ project, tasks, items, sessions: sessions.slice(0, 2) })).health, "insufficient_data");
});

test("Missed and Parked tasks don't count as work left (task-level or row units), and don't lock the size", () => {
  const tasks = [
    task("missed", { status: "Missed", unit_count: 500, work_type: "sc", estimated_minutes: 50 }),
    task("parked", { status: "Parked", estimated_minutes: 50 }),
    task("parkedNoUnits", { status: "Parked", estimated_minutes: 40 }),
    task("open", { estimated_minutes: 10 }),
  ];
  const items = [item("p1", "parked", 100, "sc"), item("x1", "open", 10, "sc")];
  const project = { unit_label: "stitches", target_date: "2026-10-13", pace_settings: { size: { label: "width", current: 100, step: 10, offset: 0, min: 20, unit: "stitches", work_types: ["sc"] } } };
  const forecast = computeForecast(input({ tasks, items, project }));
  assert.deepEqual(forecast.work_left.map((row) => [row.work_type, row.units_left]), [["sc", 10]]);
  assert.equal(forecast.unitless_minutes_left, 0, "a parked task without units adds nothing");
  assert.notEqual(forecast.size_fit, null, "parked/missed units are not 'done', so they don't lock the size");
});

test("Session-comment year: the year that puts the date on or before the comment", () => {
  const dec30 = backfill.parseSessionComment("Session · Dec 30 · 20 min · row 1", "2027-01-02T15:00:00Z");
  assert.equal(dec30.date, "2026-12-30");
  const same = backfill.parseSessionComment("Session · Oct 5 · 20 min · row 1", "2026-10-06T01:00:00Z");
  assert.equal(same.date, "2026-10-05", "Oct 5 8 PM ET comment on Oct 5");
  const sameDay = backfill.parseSessionComment("Session · Jan 2 · 20 min · row 1", "2027-01-02T15:00:00Z");
  assert.equal(sameDay.date, "2027-01-02");
});

test("timing: fractional minutes are rejected; date and an ISO start must agree; re-anchoring keeps the ET clock time", () => {
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04", minutes: 0.6 }).ok, false);
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04", minutes: 1440.4 }).ok, false);
  assert.equal(parse.resolveSessionTiming({ date: "2026-10-04", minutes: 61 }).ok, true);
  const mismatch = parse.resolveSessionTiming({ date: "2026-10-03", start: "2026-10-04T17:38:00Z", minutes: 30 });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /2026-10-04.*2026-10-03|date/);
  const endOnly = parse.resolveSessionTiming({ date: "2026-10-03", end: "2026-10-04T18:39:00Z", minutes: 30 });
  assert.equal(endOnly.ok, false, "with no start, the end must be on the date");
  const lateNight = parse.resolveSessionTiming({ date: "2026-10-04", start: "2026-10-05T03:30:00Z", end: "2026-10-05T04:30:00Z" });
  assert.equal(lateNight.ok, true, "11:30 PM–12:30 AM ET starts on the date");
  assert.equal(parse.reanchorInstant("2026-10-04T17:38:00.000Z", "2026-10-04", "2026-10-03"), "2026-10-03T17:38:00.000Z");
  assert.equal(parse.reanchorInstant("2026-11-02T18:38:00.000Z", "2026-11-02", "2026-10-30"), "2026-10-30T17:38:00.000Z", "1:38 PM ET across the DST change");
  assert.equal(parse.reanchorInstant("2026-10-05T04:30:00.000Z", "2026-10-04", "2026-10-03"), "2026-10-04T04:30:00.000Z", "an end past midnight moves with its day");
  // A date-only move keeps the start's clock time and the minutes (the end follows the start), even across the DST change.
  assert.deepEqual(
    parse.reanchorSession({ started_at: "2026-10-31T04:30:00.000Z", ended_at: "2026-10-31T07:30:00.000Z", minutes: 180 }, "2026-10-31", "2026-11-01"),
    { started_at: "2026-11-01T04:30:00.000Z", ended_at: "2026-11-01T07:30:00.000Z" }
  );
  assert.deepEqual(
    parse.reanchorSession({ started_at: null, ended_at: "2026-10-04T18:39:00.000Z", minutes: 61 }, "2026-10-04", "2026-10-03"),
    { started_at: null, ended_at: "2026-10-03T18:39:00.000Z" }
  );
});

// ── Slice 2: perimeter, gauge, lane projections ─────────────────────────────

const BORDER_ID = "00000000-0000-4000-8000-0000000000b1";
const BORDER2_ID = "00000000-0000-4000-8000-0000000000b2";
const SIZE_BASE = { label: "width", current: 195, step: 12, offset: 3, min: 27, unit: "stitches", work_types: ["waffle", "sc"] };

/**
 * A blanket-shaped project priced entirely by plan speed (6 s per unit), so the
 * arithmetic is exact: body 100 min (waffle, scales with width), row 157 20 min
 * (sc, scales with width), border 100 min (sc, scales with the perimeter).
 * Today Oct 4, target Dec 5 → 63 available days.
 */
function perimeterProject(sizeExtra = {}, projectExtra = {}) {
  return input({
    project: {
      unit_label: "stitches",
      target_date: "2026-12-05",
      pace_settings: { size: { ...SIZE_BASE, perimeter: { task_ids: [BORDER_ID], side: 300 }, ...sizeExtra } },
      ...projectExtra,
    },
    tasks: [
      task("body", { unit_count: 1000, work_type: "waffle", estimated_minutes: 100 }),
      task("row157", { unit_count: 200, work_type: "sc", estimated_minutes: 20 }),
      task(BORDER_ID, { unit_count: 1000, work_type: "sc", estimated_minutes: 100 }),
    ],
  });
}

test("perimeter: border units scale by (w+side)/(current+side) and stay out of the linear scaling; row 157 sc stays linear", () => {
  const forecast = computeForecast(perimeterProject());
  const fit = forecast.size_fit;
  assert.notEqual(fit, null);
  near(fit.scaled_minutes_left, 120, 0.1, "waffle 100 + row 157 sc 20 scale linearly (sc is in work_types but the border is not)");
  near(fit.perimeter_minutes_left, 100, 0.1, "the border task's minutes");
  near(fit.fixed_minutes_left, 0, 0.1);
  const at = (size) => fit.widths.find((entry) => entry.size === size);
  // 120 × 27/195 + 100 × (27+300)/(195+300) = 16.6 + 66.1
  near(at(27).minutes_left, 83, 0.6, "27 wide: border barely shrinks (the sides stay), plain linear scaling would say 30");
  near(at(195).minutes_left, 220, 0.6, "full width is the whole plan");
  near(at(99).minutes_left, 120 * 99 / 195 + 100 * 399 / 495, 0.6);
  near(at(27).needed_minutes_per_day, 83 / 63, 0.05, "needed per day at 27 wide");
  // Without the perimeter the same project scales everything linearly: 220 × 27/195 = 30.5.
  const linear = computeForecast(perimeterProject({ perimeter: undefined })).size_fit;
  near(linear.widths.find((entry) => entry.size === 27).minutes_left, 30, 0.6, "no perimeter → linear, as in slice 1");
  assert.equal(linear.perimeter_minutes_left, 0);
});

test("perimeter: every row of a perimeter task is excluded from the linear scaling, whatever its type", () => {
  const base = perimeterProject();
  const tasks = [
    ...base.tasks.filter((entry) => entry.id !== BORDER_ID),
    task(BORDER_ID, { estimated_minutes: 100 }),
    task(BORDER2_ID, { unit_count: 500, work_type: "sc", estimated_minutes: 50 }),
  ];
  const items = [item("b-r1", BORDER_ID, 600, "waffle"), item("b-r2", BORDER_ID, 400, "sc")];
  const project = {
    ...base.project,
    pace_settings: { size: { ...SIZE_BASE, perimeter: { task_ids: [BORDER_ID, BORDER2_ID], side: 300 } } },
  };
  const fit = computeForecast({ ...base, tasks, items, project }).size_fit;
  near(fit.perimeter_minutes_left, 150, 0.1, "rows of the border task and the second border task");
  near(fit.scaled_minutes_left, 120, 0.1);
});

test("perimeter and gauge settings: shapes are validated, with a reason", () => {
  const ok = parsePaceSettings({ size: { ...SIZE_BASE, perimeter: { task_ids: [BORDER_ID], side: 318 }, gauge: { units: 13, length: 4, length_unit: "in" } } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.size.perimeter, { task_ids: [BORDER_ID], side: 318 });
  assert.deepEqual(ok.value.size.gauge, { units: 13, length: 4, length_unit: "in" });
  const plain = parsePaceSettings({ size: SIZE_BASE });
  assert.equal(plain.ok, true);
  assert.equal(plain.value.size.perimeter, undefined, "both are optional");
  assert.equal(plain.value.size.gauge, undefined);
  const bad = (size, pattern) => {
    const result = parsePaceSettings({ size: { ...SIZE_BASE, ...size } });
    assert.equal(result.ok, false, JSON.stringify(size));
    if (pattern) assert.match(result.error, pattern);
  };
  bad({ perimeter: { task_ids: ["not-a-uuid"], side: 300 } }, /task_ids.*uuid/i);
  bad({ perimeter: { task_ids: [], side: 300 } }, /task_ids/);
  bad({ perimeter: { task_ids: [BORDER_ID], side: 0 } }, /side.*positive/);
  bad({ perimeter: { task_ids: [BORDER_ID], side: -5 } }, /side/);
  bad({ perimeter: { task_ids: [BORDER_ID], side: "318" } }, /side/);
  bad({ perimeter: { task_ids: [BORDER_ID] } }, /side/);
  bad({ perimeter: { task_ids: [BORDER_ID], side: 300, extra: 1 } }, /unknown/);
  bad({ perimeter: [BORDER_ID] }, /perimeter/);
  bad({ gauge: { units: 0, length: 4, length_unit: "in" } }, /gauge\.units/);
  bad({ gauge: { units: 18, length: 0, length_unit: "in" } }, /gauge\.length/);
  bad({ gauge: { units: 18, length: 4, length_unit: "ft" } }, /length_unit/);
  bad({ gauge: { units: 18, length: 4 } }, /length_unit/);
  bad({ gauge: { units: 18, length: 4, length_unit: "in", extra: 1 } }, /unknown/);
});

test("gauge: each width returns its length (w ÷ units × length, 1 decimal) with the unit; no gauge, no length", () => {
  const withGauge = computeForecast(perimeterProject({ gauge: { units: 18, length: 4, length_unit: "in" } })).size_fit;
  const at = (size) => withGauge.widths.find((entry) => entry.size === size);
  assert.equal(at(195).length, 43.3, "195 ÷ 18 × 4");
  assert.equal(at(27).length, 6);
  assert.equal(at(27).length_unit, "in");
  assert.equal(at(39).length, 8.7);
  const metric = computeForecast(perimeterProject({ gauge: { units: 20, length: 10, length_unit: "cm" } })).size_fit;
  assert.equal(metric.widths.find((entry) => entry.size === 195).length, 97.5);
  assert.equal(metric.widths.find((entry) => entry.size === 195).length_unit, "cm");
  // The widest-fitting width of each cadence carries its length too, and so does the plan's full width.
  const fits90 = withGauge.fits.find((fit) => fit.source === "fixed" && fit.minutes_per_day === 90);
  assert.equal(fits90.widest_length, Math.round((fits90.widest / 18) * 4 * 10) / 10);
  assert.equal(withGauge.current_length, 43.3);
  assert.equal(withGauge.length_unit, "in");
  const none = computeForecast(perimeterProject()).size_fit;
  assert.equal("length" in none.widths[0], false, "no gauge → no length key");
  assert.equal("length_unit" in none.widths[0], false);
  assert.equal(none.current_length, null);
  assert.equal(none.length_unit, null);
  assert.equal(none.fits[0].widest_length, null);
});

/**
 * Four lanes priced by plan speed (6 s per unit) with three counted sittings at 6 min a day. E1: the sittings
 * each finish a row (a row with no units, on a done task) on three days, the first 13 days back, so the
 * cadence still divides by 14 (84 ÷ 14 = 6) and a time call can be made.
 */
function lanes(extra = {}) {
  const sessions = ["2026-09-21", "2026-09-28", "2026-10-04"].map((date, n) => session({ id: `ls${n + 1}`, session_date: date, minutes: 28, item_ids: [`lane-row${n + 1}`] }));
  return input({
    project: { unit_label: "stitches", target_date: "2026-12-05", pace_settings: null },
    sections: [
      { id: "sec-c", planned_start: "2026-11-30", planned_end: "2026-12-05" },
      { id: "sec-a", planned_start: "2026-10-04", planned_end: "2026-10-10" },
      { id: "sec-b", planned_start: "2026-10-19", planned_end: "2026-11-29" },
      { id: "sec-d", planned_start: "2026-12-06", planned_end: "2026-12-10" },
    ],
    tasks: [
      task("tA", { unit_count: 600, work_type: "sc", estimated_minutes: 60, section_id: "sec-a" }),
      task("tB", { unit_count: 300, work_type: "sc", estimated_minutes: 30, section_id: "sec-b" }),
      task("tC", { unit_count: 60, work_type: "sc", estimated_minutes: 6, section_id: "sec-c" }),
      task("tU", { estimated_minutes: 6, section_id: "sec-c" }),
      task("tD", { estimated_minutes: 20, section_id: "sec-d" }),
      task("tRows", { status: "Done" }),
    ],
    items: [1, 2, 3].map((n) => item(`lane-row${n}`, "tRows", null, null, { is_done: true })),
    sessions,
    ...extra,
  });
}
const laneOf = (forecast, id) => forecast.sections.find((entry) => entry.section_id === id);

test("sections: a running clock walks planned_start order, leaves gaps between sections, and ceil(work ÷ cadence) days each", () => {
  const forecast = computeForecast(lanes());
  assert.equal(forecast.cadence_minutes_per_day, 6, "84 min ÷ 14 days");
  assert.deepEqual(forecast.sections.map((entry) => entry.section_id), ["sec-a", "sec-b", "sec-c", "sec-d"], "planned_start order");
  const a = laneOf(forecast, "sec-a");
  assert.deepEqual(
    [a.planned_start, a.planned_end, a.units_left, a.work_left_minutes, a.projected_end, a.health, a.health_basis],
    ["2026-10-04", "2026-10-10", 600, 60, "2026-10-13", "behind", "time"],
    "starts today, 60 min ÷ 6 = 10 days, today the first: Oct 4 to Oct 13, past Oct 10 (Pace fixes FR1: the start day counts, as the project's finish does)"
  );
  const b = laneOf(forecast, "sec-b");
  assert.deepEqual([b.projected_end, b.health, b.health_basis], ["2026-10-23", "on_track", "time"], "the clock is Oct 14 (the day after A's last day) but B starts at its planned Oct 19: 5 days, Oct 19 to Oct 23");
  const c = laneOf(forecast, "sec-c");
  assert.equal(c.work_left_minutes, 12, "its unit work 6 min plus the unit-less task's estimate 6 min");
  assert.deepEqual([c.units_left, c.projected_end, c.health], [60, "2026-12-01", "on_track"], "starts Nov 30 (gap), 12 ÷ 6 = 2 days: Nov 30 and Dec 1");
  const d = laneOf(forecast, "sec-d");
  assert.deepEqual([d.units_left, d.projected_end, d.health, d.health_basis], [0, null, null, "rows"], "no unit work left → row count, and it doesn't move the clock");
});

test("sections: a break still going on → no time call (FR1); fewer than 3 counted sittings → row-count basis; unpriced units → unknown", () => {
  const old = [1, 2, 3].map((n) => session({ id: `old${n}`, session_date: `2026-08-0${n}`, minutes: 30, item_ids: [`lane-row${n}`] }));
  const idle = computeForecast(lanes({ sessions: old }));
  assert.equal(idle.cadence_minutes_per_day, 0);
  const idleA = laneOf(idle, "sec-a");
  // Craft estimates FR1 (Brent 11/23, "wait after a break"): no sitting in 14 days is a break still going on, so the
  // forecast restarts and makes no time call (it used to say Behind on cadence 0).
  assert.deepEqual([idleA.projected_end, idleA.health, idleA.health_basis], [null, null, "rows"], "after a break: no time call");
  assert.deepEqual([idle.sittings_with_rows, idle.finish_ready, idle.health], [0, false, "insufficient_data"]);
  assert.equal(laneOf(idle, "sec-c").projected_end, null);
  assert.equal(laneOf(idle, "sec-d").health, null);

  const few = computeForecast(lanes({ sessions: [session({ id: "only", session_date: "2026-10-04", minutes: 60 })] }));
  const fewA = laneOf(few, "sec-a");
  assert.deepEqual([fewA.health, fewA.health_basis], [null, "rows"], "1 counted sitting: not enough for a time call");
  assert.equal(fewA.projected_end, "2026-10-04", "the projection is still returned (E1: 60 min ÷ 60 a day over 1 day = 1 day: today)");
  const excluded = computeForecast(lanes({ sessions: [1, 2, 3].map((n) => session({ id: `x${n}`, session_date: "2026-10-04", minutes: 28, exclude_from_stats: true })) }));
  assert.equal(laneOf(excluded, "sec-a").health_basis, "rows", "excluded sittings are not counted");

  const base = lanes();
  const unpriced = computeForecast({
    ...base,
    tasks: [...base.tasks, task("tZ", { unit_count: 40, work_type: "mystery", section_id: "sec-b" })],
  });
  const z = laneOf(unpriced, "sec-b");
  assert.deepEqual([z.work_left_minutes, z.projected_end, z.health, z.health_basis], [null, null, "unknown", "rows"], "a lane with unpriced units keeps the row count");
  assert.equal(laneOf(unpriced, "sec-a").health, "unknown", "while any unfinished type has no speed, every lane with unit work is unknown (slice 1's rule)");
  assert.equal(laneOf(unpriced, "sec-a").health_basis, "rows");
});

test("sections: finished lanes, lanes without a planned end, and sections with no tasks", () => {
  const base = lanes();
  const forecast = computeForecast({
    ...base,
    sections: [...base.sections, { id: "sec-open", planned_start: "2026-10-01", planned_end: null }, { id: "sec-empty", planned_start: "2026-10-02", planned_end: "2026-10-03" }],
    tasks: [
      ...base.tasks.map((entry) => (entry.id === "tA" ? { ...entry, status: "Done" } : entry)),
      task("tOpen", { unit_count: 60, work_type: "sc", estimated_minutes: 6, section_id: "sec-open" }),
    ],
  });
  const a = laneOf(forecast, "sec-a");
  assert.deepEqual([a.units_left, a.work_left_minutes, a.projected_end, a.health, a.health_basis], [0, 0, null, null, "rows"], "a done lane has no unit work left");
  const open = laneOf(forecast, "sec-open");
  assert.deepEqual([open.health, open.health_basis], [null, "rows"], "no planned end → nothing to compare against");
  assert.deepEqual([laneOf(forecast, "sec-empty").units_left, laneOf(forecast, "sec-empty").health_basis], [0, "rows"]);
  assert.equal(laneOf(forecast, "sec-b").projected_end, "2026-10-23", "a finished lane doesn't hold the clock back");
});

test("sections (Pace fixes FR1): a lane counts days like the project: exactly enough days to its planned end is on track, one day short is behind", () => {
  // Lane A is Oct 4 to Oct 10, seven days, today the first; cadence 6 a day (31 plan minutes are 42 at your speed here, 32 are 43).
  const exact = computeForecast(lanes({ tasks: lanes().tasks.map((entry) => (entry.id === "tA" ? { ...entry, estimated_minutes: 31 } : entry)) }));
  const a = laneOf(exact, "sec-a");
  assert.deepEqual([a.work_left_minutes, a.projected_end, a.health], [42, "2026-10-10", "on_track"], "42 min ÷ 6 = 7 days: Oct 4 to Oct 10");
  const late = computeForecast(lanes({ tasks: lanes().tasks.map((entry) => (entry.id === "tA" ? { ...entry, estimated_minutes: 32 } : entry)) }));
  assert.deepEqual([laneOf(late, "sec-a").projected_end, laneOf(late, "sec-a").health], ["2026-10-11", "behind"], "43 min ÷ 6 = 8 days: a day past the planned end");
  // FR4 ("Same day"): the next lane takes the minutes left of the day the one before ended on (it was pinned to start the day after,
  // whole-day lanes), so two lanes released by then end where one division of all the work does: Oct 4 + ceil(all ÷ cadence) - 1.
  const chain = computeForecast(lanes({
    sections: [{ id: "x1", planned_start: "2026-10-04", planned_end: "2026-10-20" }, { id: "x2", planned_start: "2026-10-05", planned_end: "2026-10-30" }],
    tasks: [task("t1", { unit_count: 600, work_type: "sc", estimated_minutes: 31, section_id: "x1" }), task("t2", { unit_count: 600, work_type: "sc", estimated_minutes: 31, section_id: "x2" }), task("tRows", { status: "Done" })],
  }));
  const [x1, x2] = [laneOf(chain, "x1"), laneOf(chain, "x2")];
  const cad = chain.cadence_minutes_per_day;
  const endAfter = (minutes) => new Date(Date.parse("2026-10-04T00:00:00Z") + (Math.ceil(minutes / cad - 1e-9) - 1) * 86400000).toISOString().slice(0, 10);
  assert.equal(x1.projected_end, endAfter(x1.work_left_minutes));
  assert.equal(x2.projected_end, endAfter(x1.work_left_minutes + x2.work_left_minutes), "the same day-by-day clock: one division of all the work");
  assert.equal(chain.projected_finish, x2.projected_end);
});

test("finish (Pace fixes FR2/FR3): the date comes from the exact minutes and speed (never the rounded ones shown), just below, at and above every whole day", () => {
  const tasks = [task("t", { work_type: "sc" })];
  const items = Array.from({ length: 12 }, (_, i) => item(`i${i}`, "t", 60, null, { is_done: i < 3 }));
  const sittings = (minutes) => [0, 1, 2].map((i) => session({ task_id: "t", minutes: minutes[i], item_ids: [`i${i}`], session_date: `2026-10-0${4 - i}` }));
  const day = (n) => new Date(Date.parse("2026-10-04T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  // 9 rows of 60 min left at 60 a day: 540 min is 9 days, Oct 4 to Oct 12. Any more than that is another day (FR3: 0.4 min over is 10 days; the work shows as 540 and the date does not forgive it).
  for (const [extra, days] of [[0, 9], [0.4, 10], [0.6, 10], [1, 10], [59, 10], [60, 10], [61, 11]]) {
    const f = computeForecast(input({ tasks: extra ? [...tasks, task("fin", { estimated_minutes: extra })] : tasks, items, project: { unit_label: "x", target_date: "2026-10-20", pace_settings: null }, sessions: sittings([60, 60, 60]) }));
    assert.equal(f.cadence_minutes_per_day, 60);
    assert.equal(f.projected_finish, day(days - 1), `${f.work_left_minutes} min at 60 a day: ${days} days`);
  }
  // The date follows the exact numbers, not the ones on the page: 181 min over 3 days is 60.333 a day (shown 60.3); 543.39 min is a bit more than 9 days of it, so 10.
  const f = computeForecast(input({ tasks: [...tasks, task("fin", { estimated_minutes: 0.4 })], items, project: { unit_label: "x", target_date: "2026-10-20", pace_settings: null }, sessions: sittings([60, 60, 61]) }));
  assert.equal(f.cadence_minutes_per_day, 60.3);
  near(f.work_left_exact, 540 * (181 / 180) + 0.4, 1e-6, "the exact work, 543.39, shown as 543");
  const exactDays = Math.ceil(f.work_left_exact / (181 / 3) - 1e-9);
  assert.equal(f.projected_finish, day(exactDays - 1));
  assert.equal(f.health, "on_track");
});

test("finish (Pace fixes FR2): work that starts later counts its days from the start (the project's finish, health and the lane all agree)", () => {
  const tasks = [task("t", { work_type: "sc", section_id: "sec" })];
  const items = Array.from({ length: 12 }, (_, i) => item(`i${i}`, "t", 60, null, { is_done: i < 3 }));
  const sessions = [0, 1, 2].map((i) => session({ task_id: "t", minutes: 60, item_ids: [`i${i}`], session_date: `2026-10-0${4 - i}` }));
  const make = (target, start = "2026-10-06") => computeForecast(input({ tasks, items, sessions, sections: [{ id: "sec", planned_start: start, planned_end: target }], project: { unit_label: "x", target_date: target, pace_settings: null } }));
  // 540 min at 60 a day is 9 days; the section starts Oct 6 (today is Oct 4): Oct 6 to Oct 14.
  const exact = make("2026-10-14");
  assert.equal(exact.available_from, "2026-10-06");
  assert.equal(exact.available_days, 9);
  assert.equal(exact.projected_finish, "2026-10-14", "counted from Oct 6, not from today");
  assert.equal(exact.sections[0].projected_end, "2026-10-14", "the lane clock agrees");
  assert.equal(exact.health, "on_track");
  assert.equal(exact.slack_days, 0);
  const late = make("2026-10-13");
  assert.equal(late.projected_finish, "2026-10-14");
  assert.equal(late.health, "behind");
  assert.equal(late.slack_days, -1);
  // A start that has already come counts from today, as before.
  const started = make("2026-10-12", "2026-10-01");
  assert.equal(started.projected_finish, "2026-10-12");
  assert.equal(started.sections[0].projected_end, "2026-10-12");
  // No due date: the finish still counts from the start.
  const noTarget = computeForecast(input({ tasks, items, sessions, sections: [{ id: "sec", planned_start: "2026-10-06", planned_end: null }], project: { unit_label: "x", target_date: null, pace_settings: null } }));
  assert.equal(noTarget.projected_finish, "2026-10-14");
});

test("finish (Pace fixes FR3): dates and health come from the exact work and speed: 1,821.01 min at 182/3 a day is 31 days, and 40 min at 5/14 a day is 112", () => {
  const tasks = [task("t", { work_type: "sc" })];
  const day = (n) => new Date(Date.parse("2026-10-04T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  // One stitch is 1.01111 min at 60.667 a day (60, 61, 61 min over 3 days, 60 stitches a sitting): 1,801 stitches is 1,821.01 min, due Nov 2 (30 days).
  const items = [...[0, 1, 2].map((i) => item(`d${i}`, "t", 60, null, { is_done: true })), item("big", "t", 1801, null)];
  const sittings = (list, days) => list.map((minutes, i) => session({ task_id: "t", minutes, item_ids: [`d${i}`], session_date: day(-days[i]) }));
  const f = computeForecast(input({ tasks, items, sessions: sittings([60, 61, 61], [0, 1, 2]), project: { unit_label: "x", target_date: day(29), pace_settings: null } }));
  assert.equal(f.work_left_minutes, 1821);
  assert.equal(f.cadence_minutes_per_day, 60.7);
  assert.equal(f.projected_finish, day(30), "30.017 days of work: 31 days, the 31st is Nov 3 (the shown 1,821 ÷ 60.7 is 30 days and said Nov 2)");
  assert.equal(f.health, "behind");
  // 40 min at 5/14 a day (1, 2, 2 min on days 0, 6, 13): 112 days, against a target 103 days out.
  const low = computeForecast(input({ tasks, items: [...items.slice(0, 3), item("big", "t", 1440, null)], sessions: sittings([1, 2, 2], [0, 6, 13]), project: { unit_label: "x", target_date: day(102), pace_settings: null } }));
  assert.equal(low.projected_finish, day(111));
  assert.equal(low.health, "behind");
  // A speed of 0.01 a day (0.14 min over 14 days) still gives a date; one minute of work is 100 days.
  const slow = computeForecast(input({ tasks, items: [...items.slice(0, 3), item("big", "t", 1286, null)], sessions: sittings([0.04, 0.05, 0.05], [0, 6, 13]), project: { unit_label: "x", target_date: day(120), pace_settings: null } }));
  assert.ok(slow.projected_finish && slow.projected_finish >= day(98) && slow.projected_finish <= day(101), slow.projected_finish);
});

test("lanes (Pace fixes FR3): work that can start today (no section, or a section with no planned start) comes first; the project's finish is the end of its last lane", () => {
  const sessions = [0, 1, 2].map((i) => session({ task_id: "t", minutes: 60, item_ids: [`i${i}`], session_date: `2026-10-0${4 - i}` }));
  const day = (n) => new Date(Date.parse("2026-10-04T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const rows = (taskId, count) => Array.from({ length: count }, (_, i) => item(`${taskId}r${i}`, taskId, 60, null));
  const base = [item("i0", "t", 60, null, { is_done: true }), item("i1", "t", 60, null, { is_done: true }), item("i2", "t", 60, null, { is_done: true })];
  const make = (extraTasks, extraItems, sections, target) => computeForecast(input({ tasks: [task("t", { work_type: "sc", status: "Done" }), ...extraTasks], items: [...base, ...extraItems], sessions, sections, project: { unit_label: "x", target_date: target, pace_settings: null } }));
  // 5 rows (300 min) in no section and a section of 2 rows (120 min) planned Oct 13 to 18, 60 a day, due Oct 18.
  const f = make([task("body", { work_type: "sc" }), task("s", { work_type: "sc", section_id: "S" })], [...rows("body", 5), ...rows("s", 2)], [{ id: "S", planned_start: day(9), planned_end: day(14) }], day(14));
  assert.equal(f.available_from, "2026-10-04", "other work starts today");
  assert.equal(f.available_days, 15);
  assert.equal(f.sections[0].projected_end, day(10), "Body is Oct 4 to 8; the section waits for Oct 13 and takes Oct 13 and 14");
  assert.equal(f.projected_finish, day(10));
  assert.equal(f.health, "on_track");
  // A gap between planned lanes: 120 min from Oct 6, then 180 min from Oct 13: the finish is the last lane's end, not today + 5 days.
  const gap = make([task("a", { work_type: "sc", section_id: "A" }), task("b", { work_type: "sc", section_id: "B" })], [...rows("a", 2), ...rows("b", 3)],
    [{ id: "A", planned_start: day(2), planned_end: day(3) }, { id: "B", planned_start: day(9), planned_end: day(11) }], day(11));
  assert.deepEqual(gap.sections.map((x) => x.projected_end), [day(3), day(11)]);
  assert.equal(gap.projected_finish, day(11));
  assert.equal(gap.available_days, 10);
  // A positive amount of work takes a working day: 0.4 min in the first lane, then 60 min: Oct 6, then Oct 7.
  const tiny = computeForecast(input({ tasks: [task("t", { work_type: "sc", status: "Done" }), task("a", { work_type: "sc", section_id: "A" }), task("b", { work_type: "sc", section_id: "B" })],
    items: [item("i0", "t", 150, null, { is_done: true }), item("i1", "t", 150, null, { is_done: true }), item("i2", "t", 150, null, { is_done: true }), item("a0", "a", 1, null), item("b0", "b", 150, null)],
    sessions, sections: [{ id: "A", planned_start: day(2), planned_end: day(4) }, { id: "B", planned_start: day(2), planned_end: day(4) }], project: { unit_label: "x", target_date: day(4), pace_settings: null } }));
  assert.deepEqual(tiny.sections.map((x) => x.projected_end), [day(2), day(3)], "no overlap: the next lane starts the day after");
  assert.equal(tiny.projected_finish, day(3));
});

test("lanes (Pace fixes FR4, Brent 12/1 'Same day'): a lane that ends part way through a day leaves the rest of it to the next lane, if released", () => {
  const { walkLanes } = pace;
  const D = (n) => new Date(Date.parse("2026-12-01T00:00:00Z") + (n - 1) * 86400000).toISOString().slice(0, 10);
  const walk = (lanes, cadence = 60) => walkLanes(lanes.map(([release, minutes], i) => ({ section_id: `l${i}`, release: D(release), minutes })), D(1), cadence);
  const endsOf = (lanes, cadence) => { const w = walk(lanes, cadence); return [...w.ends.values(), w.finish]; };
  // Two 90-minute sections at 60 a day from today: 180 min is 3 days, Dec 3 (whole-day lanes said Dec 4); the first ends Dec 2.
  assert.deepEqual(endsOf([[1, 90], [1, 90]]), [D(2), D(3), D(3)]);
  // 0.4 min on Dec 3, then 60: 60.4 does not fit in a day, so Dec 3 then Dec 4; 0.4 then 59 fit in the one day.
  assert.deepEqual(endsOf([[3, 0.4], [3, 60]]), [D(3), D(4), D(4)]);
  assert.deepEqual(endsOf([[3, 0.4], [3, 59]]), [D(3), D(3), D(3)]);
  assert.deepEqual(endsOf([[3, 0.4], [3, 59.6]]), [D(3), D(3), D(3)], "exactly a day");
  // A gap: 120 min from Dec 3, 180 from Dec 10: Dec 4, then Dec 10 to 12. A lane not released leaves the rest of the day unused.
  assert.deepEqual(endsOf([[3, 120], [10, 180]]), [D(4), D(12), D(12)]);
  assert.deepEqual(endsOf([[1, 30], [4, 30]]), [D(1), D(4), D(4)], "30 on Dec 1, the next lane's release is Dec 4: not Dec 1 or 2");
  // One project alone, no gaps (every lane released by the time the one before ends): first day + ceil(all work ÷ cadence) - 1.
  for (const [cadence, minutes] of [[60, [90, 90, 90]], [7.3, [1, 20.5, 33.3, 0.4]], [60, [60, 60, 60]], [60, [60, 0.4]], [0.01, [0.05, 0.07]]]) {
    const total = minutes.reduce((a, b) => a + b, 0);
    const w = walk(minutes.map((m) => [1, m]), cadence);
    assert.equal(w.finish, D(Math.ceil(total / cadence - 1e-6)), `${minutes} at ${cadence}`);
  }
  // Exact multiples are not pushed a day by float dust; no lane ends before it starts or before the one before it.
  assert.equal(walk([[1, 0.1], [1, 0.2], [1, 59.7], [1, 60]]).finish, D(2));
  const mixed = walk([[1, 100], [2, 0.0000001], [5, 30], [5, 30], [6, 61]]);
  const ends = [...mixed.ends.values()];
  assert.ok(ends.every((end, i) => i === 0 || end >= ends[i - 1]), ends.join());
  assert.equal(walk([[1, 10]], 0), null, "no cadence, nothing can be timed");
  // The forecast: two 90-minute sections from today at 60 a day, a part-day section, and the same day for both tabs' source.
  const sessions = [0, 1, 2].map((i) => session({ task_id: "t", minutes: 60, item_ids: [`i${i}`], session_date: `2026-10-0${4 - i}` }));
  const day = (n) => new Date(Date.parse("2026-10-04T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const base = [0, 1, 2].map((i) => item(`i${i}`, "t", 60, null, { is_done: true }));
  const make = (rowsOf, sections, target) => computeForecast(input({ tasks: [task("t", { work_type: "sc", status: "Done" }), ...rowsOf.map(([id, , section]) => task(id, { work_type: "sc", section_id: section }))],
    items: [...base, ...rowsOf.map(([id, units]) => item(`${id}0`, id, units, null))], sessions, sections, project: { unit_label: "x", target_date: target, pace_settings: null } }));
  const two = make([["a", 90, "A"], ["b", 90, "B"]], [{ id: "A", planned_start: day(0), planned_end: day(4) }, { id: "B", planned_start: day(0), planned_end: day(4) }], day(4));
  assert.deepEqual(two.sections.map((x) => x.projected_end), [day(1), day(2)]);
  assert.equal(two.projected_finish, day(2), "Oct 4 + 3 days of work - 1");
  const part = make([["a", 1, "A"], ["b", 59, "B"]], [{ id: "A", planned_start: day(2), planned_end: day(4) }, { id: "B", planned_start: day(2), planned_end: day(4) }], day(4));
  assert.deepEqual(part.sections.map((x) => x.projected_end), [day(2), day(2)], "1 + 59 min are one day of 60");
  const gap = make([["a", 120, "A"], ["b", 180, "B"]], [{ id: "A", planned_start: day(2), planned_end: day(4) }, { id: "B", planned_start: day(9), planned_end: day(12) }], day(12));
  assert.equal(gap.projected_finish, day(11), "the last lane's end: Oct 13 to 15");
  assert.equal(gap.health, "on_track");
});

test("no target: needed, available days and size fit are null, health reads no_target, lanes still project", () => {
  const forecast = computeForecast(lanes({ project: { unit_label: "stitches", target_date: null, pace_settings: null } }));
  assert.equal(forecast.target_date, null);
  assert.equal(forecast.available_days, null);
  assert.equal(forecast.available_from, null);
  assert.equal(forecast.needed_minutes_per_day, null);
  assert.equal(forecast.slack_days, null);
  assert.equal(forecast.health, "no_target");
  assert.ok(forecast.projected_finish, "a projected finish still comes from your pace");
  assert.equal(laneOf(forecast, "sec-b").health, "on_track", "lane health compares with each lane's own planned end");
  assert.equal(forecast.plan_cadence_minutes_per_day, null);
  const sized = computeForecast(perimeterProject({}, { target_date: null }));
  assert.equal(sized.size_fit, null);
  assert.equal(sized.size_fit_reason, "no_target");
});

test("forecast carries every work type with total, done and left (for the speed table) and the 14-day minutes", () => {
  const tasks = [task("t1", { work_type: "sc", estimated_minutes: 10 }), task("t2", { status: "Done", unit_count: 50, work_type: "waffle" })];
  const items = [item("a", "t1", 60, null, { is_done: true }), item("b", "t1", 40, null)];
  const sessions = [session({ task_id: "t1", minutes: 20, item_ids: ["a"] }), session({ session_date: "2026-09-01", minutes: 99 })];
  const forecast = computeForecast(input({ tasks, items, sessions }));
  const byType = Object.fromEntries(forecast.work_types.map((row) => [row.work_type, row]));
  assert.deepEqual([byType.sc.units_total, byType.sc.units_done, byType.sc.units_left], [100, 60, 40]);
  assert.deepEqual([byType.waffle.units_total, byType.waffle.units_done, byType.waffle.units_left], [50, 50, 0], "a finished type is still listed");
  assert.equal(byType.sc.source, "measured");
  assert.equal(byType.sc.seconds_per_unit, 20, "20 min × 60 ÷ 60 units");
  assert.equal(byType.sc.hours_left, 0.2);
  assert.equal(forecast.minutes_in_cadence_window, 20, "the old sitting is outside the 14 days");
});

// ── Slice 2: the words and numbers on the Portfolio pace line and the Pace section ──

const view = await import("../src/lib/pace-view.ts");

function stubForecast(overrides = {}) {
  return {
    today: "2026-10-04",
    unit_label: "stitches",
    target_date: "2026-12-05",
    counted_sessions: 3,
    excluded_sessions: 2,
    minutes_in_cadence_window: 436,
    plan_ratio: { ratio: 3.09, basis: "sample", sample_based: true, n_sessions: 3, label: "x" },
    measured_speeds: [{ work_type: "waffle", scope: "sample", seconds_per_unit: 20, n_sessions: 1, units: 1, minutes: 1, label: "x" }],
    cadence_minutes_per_day: 31.1,
    needed_minutes_per_day: 249.2,
    plan_cadence_minutes_per_day: 120,
    available_from: "2026-10-19",
    available_days: 48,
    work_left_minutes: 11950,
    work_left_hours: 199.2,
    unitless_minutes_left: 204,
    unpriced_units: [],
    projected_finish: "2027-10-24",
    slack_days: -323,
    health: "behind",
    size_fit_reason: null,
    size_fit: {
      label: "width", unit: "stitches", current: 195, needed_minutes_per_day_at_current: 229.4, scaled_minutes_left: 1, fixed_minutes_left: 1, perimeter_minutes_left: 0,
      fits: [
        { minutes_per_day: 31.1, source: "measured", widest: null, widest_length: null },
        { minutes_per_day: 60, source: "fixed", widest: 39, widest_length: null },
        { minutes_per_day: 90, source: "fixed", widest: 63, widest_length: null },
        { minutes_per_day: 120, source: "fixed", widest: 87, widest_length: null },
      ],
      widths: [{ size: 27, minutes_left: 2000, needed_minutes_per_day: 41.7 }],
      current_length: null,
      length_unit: null,
    },
    work_types: [],
    ...overrides,
  };
}

test("pace line: chip, plan ratio, needed at the current width from the first available day, widest width at 90 min a day", () => {
  const line = view.buildPaceLine(stubForecast());
  assert.deepEqual(line.chip, { kind: "behind", label: "Behind" });
  assert.equal(line.text, "Swatch speeds are 3.1× the plan · 195 wide needs 229 min a day from Oct 19 · at 90 min a day, 63 stitches wide fits");
  assert.equal(line.separator, false);
  const onTrack = view.buildPaceLine(stubForecast({ health: "on_track", plan_ratio: { ratio: 1.4, basis: "main", sample_based: false, n_sessions: 4, label: null } }));
  assert.deepEqual(onTrack.chip, { kind: "ok", label: "On track" });
  assert.match(onTrack.text, /^Body speeds are 1\.4× the plan · /, "main-based ratio says Body");
});

test("pace line: width locked → the width part reads \"you're at N min a day\" (no width fit)", () => {
  const line = view.buildPaceLine(stubForecast({ size_fit: null, size_fit_reason: "locked", plan_ratio: { ratio: 1.4, basis: "main", sample_based: false, n_sessions: 4, label: null } }));
  assert.equal(line.text, "Body speeds are 1.4× the plan · you're at 31 min a day");
});

test("pace line: no target → 'No target' chip and 'projected <Mon YYYY> at N min a day'", () => {
  const line = view.buildPaceLine(stubForecast({ target_date: null, health: "no_target", needed_minutes_per_day: null, available_from: null, available_days: null, size_fit: null, size_fit_reason: "no_target", projected_finish: "2026-12-29", cadence_minutes_per_day: 41 }));
  assert.deepEqual(line.chip, { kind: "none", label: "No target" });
  assert.equal(line.text, "projected Dec 2026 at 41 min a day");
  assert.equal(line.separator, true, "the page puts a dot between the chip and this sentence");
  const noCadence = view.buildPaceLine(stubForecast({ target_date: null, health: "no_target", projected_finish: null, cadence_minutes_per_day: 0, size_fit: null, size_fit_reason: "no_target" }));
  assert.equal(noCadence.text, "log a sitting to get a projection");
});

test("pace line: fewer than 3 counted sittings reads 'Measuring · n of 3 sittings'; unpriced units say so; none-fit and no-ratio cases", () => {
  // E1: the count is sittings with rows (stubs without the field fall back to counted sittings).
  assert.deepEqual(view.buildPaceLine(stubForecast({ health: "insufficient_data", counted_sessions: 1 })).chip, { kind: "measuring", label: "Measuring · 1 of 3 sittings with rows" });
  assert.deepEqual(view.buildPaceLine(stubForecast({ health: "insufficient_data", counted_sessions: 2, sittings_with_rows: 0 })).chip, { kind: "measuring", label: "Measuring · 0 of 3 sittings with rows" });
  assert.deepEqual(view.buildPaceLine(stubForecast({ health: "insufficient_data", behind_so_far: true })).chip, { kind: "behind", label: "Behind so far" }, "E1: warn early");
  const unknown = view.buildPaceLine(stubForecast({
    health: "unknown", plan_ratio: null, size_fit: null, size_fit_reason: "unpriced_units", needed_minutes_per_day: null, available_from: "2026-10-19",
    unpriced_units: [{ work_type: "mystery", units_left: 40 }],
  }));
  assert.deepEqual(unknown.chip, { kind: "none", label: "No speed yet" });
  assert.equal(unknown.text, "40 mystery stitches have no speed yet");
  const noFit = stubForecast();
  noFit.size_fit.fits = noFit.size_fit.fits.map((fit) => (fit.minutes_per_day === 90 ? { ...fit, widest: null } : fit));
  noFit.size_fit.widths = [{ size: 27, minutes_left: 1, needed_minutes_per_day: 1 }];
  assert.match(view.buildPaceLine(noFit).text, /at 90 min a day, not even 27 stitches wide fits$/);
  const noRatio = view.buildPaceLine(stubForecast({ plan_ratio: null }));
  assert.doesNotMatch(noRatio.text, /plan/, "no ratio, no plan part");
  assert.match(noRatio.text, /^195 wide needs 229 min a day from Oct 19 · /);
  const noSize = view.buildPaceLine(stubForecast({ size_fit: null, size_fit_reason: "not_configured" }));
  assert.equal(noSize.text, "Swatch speeds are 3.1× the plan · needs 249 min a day from Oct 19");
});

test("source labels are short, name their tone, and explain themselves (swatch uses slice 1's narrower-rows wording)", () => {
  const ratio = { ratio: 3.09 };
  const label = (source, n) => view.sourceLabel({ source, n_sessions: n }, ratio);
  assert.deepEqual([label("measured", 4).text, label("measured", 4).tone], ["Body · 4 sittings", "body"]);
  assert.equal(label("measured", 1).text, "Body · 1 sitting");
  assert.deepEqual([label("measured_sample", 2).text, label("measured_sample", 2).tone], ["Swatch · 2 sittings", "swatch"]);
  assert.equal(label("other_projects", 3).text, "Other projects · 3 sittings");
  assert.deepEqual([label("plan_x_ratio", 3).text, label("plan_x_ratio", 3).tone], ["Plan × 3.1", "plan"]);
  assert.deepEqual([label("plan", 0).text, label("plan", 0).tone], ["Plan", "plan"]);
  assert.deepEqual([label("none", 0).text, label("none", 0).tone], ["No speed yet", "none"]);
  assert.ok(label("measured_sample", 2).title.includes("rows are narrower"), "the swatch tooltip has the narrower-rows wording");
  for (const source of ["measured", "measured_sample", "other_projects", "plan_x_ratio", "plan", "none"]) {
    assert.ok(label(source, 1).title.length > 20, `${source} has an explanation`);
  }
});

test("tiles: four of them; Needed goes amber above your pace; no target swaps Needed for Speed vs plan", () => {
  const tiles = view.buildTiles(stubForecast());
  assert.deepEqual(tiles.map((tile) => tile.label), ["Work left", "Your pace", "Needed", "Projected finish"]);
  assert.deepEqual(tiles.map((tile) => tile.value), ["≈ 199 h", "31 min/day", "249 min/day", "Oct 2027"]);
  assert.equal(tiles[2].sub, "Oct 19 – Dec 5, at 195 wide");
  assert.deepEqual(tiles.map((tile) => tile.tone), ["", "", "warn", "warn"], "needed > pace, and the finish is after the target");
  const fine = view.buildTiles(stubForecast({ needed_minutes_per_day: 20, projected_finish: "2026-12-01" }));
  assert.deepEqual(fine.map((tile) => tile.tone), ["", "", "", ""]);
  assert.equal(fine[3].value, "Dec 1", "this year: month and day");
  const none = view.buildTiles(stubForecast({ target_date: null, health: "no_target", needed_minutes_per_day: null, available_from: null, size_fit: null, projected_finish: "2026-12-29" }));
  assert.deepEqual(none.map((tile) => tile.label), ["Work left", "Your pace", "Speed vs plan", "Projected finish"]);
  assert.equal(none[2].value, "3.1×");
  assert.equal(none[3].tone, "");
  const unpriced = view.buildTiles(stubForecast({ work_left_minutes: null, work_left_hours: null, needed_minutes_per_day: null, projected_finish: null, unpriced_units: [{ work_type: "x", units_left: 3 }] }));
  assert.equal(unpriced[0].value, "—");
  assert.equal(unpriced[3].value, "—");
});

test("speed table: one row per type with the short source, plus a 'no units' row for work priced by estimate", () => {
  const forecast = stubForecast({
    work_types: [
      { work_type: "waffle", units_total: 14592, units_done: 162, units_left: 14430, seconds_per_unit: 20, source: "measured_sample", n_sessions: 1, label: "x", hours_left: 80.2 },
      { work_type: "sc", units_total: 2477, units_done: 27, units_left: 2450, seconds_per_unit: 17.04, source: "plan_x_ratio", n_sessions: 3, label: "x", hours_left: 11.6 },
      { work_type: "mystery", units_total: 10, units_done: 0, units_left: 10, seconds_per_unit: null, source: "none", n_sessions: 0, label: "x", hours_left: null },
    ],
  });
  const rows = view.buildSpeedRows(forecast);
  assert.deepEqual(rows.map((row) => row.work_type), ["waffle", "sc", "mystery", null]);
  assert.deepEqual([rows[0].source.text, rows[0].speed, rows[0].hours_left], ["Swatch · 1 sitting", "20.0 s", "80.2"]);
  assert.deepEqual([rows[1].source.text, rows[1].speed], ["Plan × 3.1", "17.0 s"]);
  assert.deepEqual([rows[2].source.text, rows[2].speed, rows[2].hours_left], ["No speed yet", "—", "—"]);
  assert.deepEqual([rows[3].label, rows[3].hours_left, rows[3].source.text], ["no units", "3.4", "Plan"]);
  assert.equal(view.buildSpeedRows(stubForecast({ work_types: [], unitless_minutes_left: 0 })).length, 0);
});

test("width table: your 14-day pace, 60/90/120 and full width; 'None' when nothing fits; inches only with a gauge; hidden with no target or once locked", () => {
  const fit = view.buildFitView(stubForecast());
  assert.deepEqual(fit.rows.map((row) => [row.label, row.minutes_per_day, row.width, row.none]), [
    ["Your 14-day pace", 31.1, null, true],
    ["", 60, 39, false],
    ["", 90, 63, false],
    ["", 120, 87, false],
    ["Full width", 229.4, 195, false],
  ]);
  assert.equal(fit.hasGauge, false);
  assert.equal(fit.gaugeNote, "Add your gauge after measuring the swatch (step 5) to see inches");
  assert.equal(fit.rows[0].length, null);
  const withGauge = stubForecast();
  withGauge.size_fit.length_unit = "in";
  withGauge.size_fit.current_length = 60.2;
  withGauge.size_fit.fits = withGauge.size_fit.fits.map((entry) => ({ ...entry, widest_length: entry.widest ? Math.round((entry.widest / 3.25) * 10) / 10 : null }));
  const gauged = view.buildFitView(withGauge);
  assert.equal(gauged.hasGauge, true);
  assert.equal(gauged.gaugeNote, null);
  assert.deepEqual([gauged.rows[2].length, gauged.rows[4].length, gauged.rows[2].lengthUnit], [19.4, 60.2, "in"]);
  assert.equal(view.buildFitView(stubForecast({ size_fit: null, size_fit_reason: "no_target" })), null);
  assert.equal(view.buildFitView(stubForecast({ size_fit: null, size_fit_reason: "locked" })), null);
});

test("sittings list: newest first, task + rows, s/unit when one work type, excluded ones say why; a project-level sitting has no single task", () => {
  const tasks = [
    { id: "t3", title: "Step 3: Swatch rows 7–19", status: "Planned", section_id: null, work_type: null, unit_count: null },
    { id: "t4", title: "Step 4: Swatch rows 20–22", status: "Planned", section_id: null, work_type: null, unit_count: null },
  ];
  const rowsOf = (task_id, from, to, units, type) =>
    Array.from({ length: to - from + 1 }, (_, n) => ({ id: `${task_id}-${from + n}`, task_id, text: `Row ${from + n}: x`, is_done: true, unit_count: units, work_type: type }));
  const items = [...rowsOf("t3", 10, 15, 27, "colorwork-dc"), ...rowsOf("t4", 20, 22, 27, "waffle")];
  const base = { note: null, exclude_from_stats: false, exclude_reason: null, extra_units: null, extra_work_type: null, started_at: null, ended_at: null };
  const rows = view.buildSessionRows(
    [
      { ...base, id: "a", task_id: "t3", session_date: "2026-10-04", minutes: 13, exclude_from_stats: true, exclude_reason: "reading-instructions", item_ids: ["t3-10"], started_at: "2026-10-04T17:20:00Z", ended_at: "2026-10-04T17:33:00Z" },
      { ...base, id: "b", task_id: "t3", session_date: "2026-10-04", minutes: 61, item_ids: [11, 12, 13, 14, 15].map((n) => `t3-${n}`), note: "wall-clock", started_at: "2026-10-04T17:38:00Z", ended_at: "2026-10-04T18:39:00Z" },
      { ...base, id: "c", task_id: null, session_date: "2026-10-03", minutes: 300, exclude_from_stats: true, exclude_reason: "learning", item_ids: [] },
      { ...base, id: "d", task_id: "t4", session_date: "2026-10-04", minutes: 28, item_ids: ["t4-20", "t4-21", "t4-22"], started_at: "2026-10-04T20:58:00Z", ended_at: "2026-10-04T21:26:00Z" },
    ],
    tasks, items, "stitches"
  );
  assert.deepEqual(rows.map((row) => row.id), ["d", "b", "a", "c"], "newest first (by end time within a day)");
  const [d, b, a, c] = rows;
  assert.deepEqual([d.when, d.what, d.rows, d.minutes], ["Oct 4", "Step 4: Swatch rows 20–22", "rows 20–22", 28]);
  assert.equal(d.detail, "81 waffle · 20.7 s/stitch · 4:58–5:26 PM", "one type: minutes × 60 ÷ units");
  assert.equal(b.rows, "rows 11–15");
  assert.equal(b.detail, "135 colorwork-dc · 27.1 s/stitch · 1:38–2:39 PM");
  assert.equal(b.note, "wall-clock");
  assert.deepEqual([a.excluded, a.rows, a.detail], [true, "row 10", "Not counted: included reading the instructions · 1:20–1:33 PM"]);
  assert.deepEqual([c.what, c.rows, c.detail, c.excluded], ["Several tasks (no single task)", "", "Not counted: learning, not counted toward speed", true]);
  assert.equal(view.formatRowNumbers([11, 12, 13, 15, 17, 18]), "rows 11–13, 15, 17–18");
  assert.equal(view.formatRowNumbers([10]), "row 10");
});

test("the Log-a-sitting form defaults to the task holding the lowest undone row", () => {
  const tasks = [
    { id: "done", title: "Done", status: "Done", section_id: null, work_type: null, unit_count: null },
    { id: "t9", title: "Step 9", status: "Backlog", section_id: null, work_type: null, unit_count: null },
    { id: "t10", title: "Step 10", status: "Backlog", section_id: null, work_type: null, unit_count: null },
  ];
  const item = (id, task_id, text, is_done) => ({ id, task_id, text, is_done, unit_count: null, work_type: null });
  const items = [item("a", "done", "Row 1", false), item("b", "t10", "Row 2: x", false), item("c", "t9", "Row 1: x", true), item("d", "t9", "Row 7: x", false), item("e", "t9", "Count", false)];
  assert.equal(view.defaultSittingTask(tasks, items), "t10", "row 2 is the lowest undone row of an open task");
  assert.equal(view.defaultSittingTask(tasks, [item("c", "t9", "Row 1: x", true)]), null);
});

test("the Pace section's source line: sittings, counted, minutes in the last 14 days, and where the speeds come from", () => {
  const types = (...sources) => sources.map((source, index) => ({ work_type: `t${index}`, units_total: 10, units_done: 0, units_left: 10, seconds_per_unit: 5, source, n_sessions: 1, label: null, hours_left: 1 }));
  const line = (forecast, sessionTotal) => view.buildSourceLine(forecast, sessionTotal);
  assert.equal(line(stubForecast({ work_types: types("measured_sample", "plan_x_ratio") }), 5), "5 sittings logged (3 counted) · 436 min in the last 14 days · speeds from the swatch");
  assert.match(line(stubForecast({ work_types: types("measured", "measured_sample") }), 5), /speeds from your body rows and the swatch$/);
  assert.match(line(stubForecast({ work_types: types("other_projects") }), 5), /speeds from your other projects$/);
  assert.match(line(stubForecast({ work_types: types("plan_x_ratio", "plan") }), 5), /no speeds measured yet \(plan times\)$/);
  assert.equal(line(stubForecast({ counted_sessions: 0, excluded_sessions: 0, minutes_in_cadence_window: 0, work_types: types("plan") }), 0), "No sittings logged yet");
  assert.match(line(stubForecast({ counted_sessions: 1, excluded_sessions: 0, work_types: types("measured") }), 1), /^1 sitting logged \(1 counted\) · /);
});

// ── F0: the "Log a sitting" form on the scarf (Baseline 852b2b02) ───────────
// The knitting chat: "Baseline's log-a-sitting form errored for this project". Three ways the form could
// refuse a real sitting: rows that match no "Row N" step, an end after midnight, and minutes with breaks
// taken off. Each is pinned here; the form's own wiring is read from its source.

test("F0 midnight: a clock-time end at or before the start is the next morning (DST-correct); over 12 hours is still refused", () => {
  const late = parse.resolveSessionTiming({ date: "2026-11-05", start: "23:30", end: "00:15" });
  assert.equal(late.ok, true, late.error);
  assert.deepEqual(late.value, { session_date: "2026-11-05", started_at: "2026-11-06T04:30:00.000Z", ended_at: "2026-11-06T05:15:00.000Z", minutes: 45 });
  const pm = parse.resolveSessionTiming({ date: "2026-11-05", start: "10:45 PM", end: "1:05 am" });
  assert.deepEqual([pm.ok, pm.value?.minutes, pm.value?.session_date], [true, 140, "2026-11-05"], "am/pm spelling, the start sets the date");
  // Oct 31 → Nov 1 2026 is the DST change (2 AM EDT → 1 AM EST): 11 PM EDT to 2 AM EST is 4 real hours.
  const dst = parse.resolveSessionTiming({ date: "2026-10-31", start: "23:00", end: "02:00" });
  assert.deepEqual([dst.value?.started_at, dst.value?.ended_at, dst.value?.minutes], ["2026-11-01T03:00:00.000Z", "2026-11-01T07:00:00.000Z", 240]);
  // An ISO start (the stored one, when update_work_session changes only the end) with a clock-time end.
  const isoStart = parse.resolveSessionTiming({ date: "2026-11-05", start: "2026-11-06T04:30:00.000Z", end: "00:15" });
  assert.deepEqual([isoStart.ok, isoStart.value?.ended_at, isoStart.value?.minutes], [true, "2026-11-06T05:15:00.000Z", 45]);
  const withMinutes = parse.resolveSessionTiming({ date: "2026-11-05", start: "23:30", end: "00:15", minutes: 40 });
  assert.deepEqual([withMinutes.ok, withMinutes.value?.minutes], [true, 40]);
  // Typos stay errors: a daytime end before the start would be a 23-hour sitting; an end equal to the start is 24 hours.
  for (const [start, end] of [["14:00", "13:00"], ["21:00", "21:00"], ["08:00", "07:59"]]) {
    const refused = parse.resolveSessionTiming({ date: "2026-11-05", start, end });
    assert.equal(refused.ok, false, `${start}–${end}`);
    assert.match(refused.error, /^end must be after start/);
    assert.match(refused.error, /next day/, "the error says an end after midnight is allowed");
  }
  const twelve = parse.resolveSessionTiming({ date: "2026-11-05", start: "20:00", end: "08:00" });
  assert.deepEqual([twelve.ok, twelve.value?.minutes], [true, 720], "exactly 12 hours past midnight is allowed");
  // An ISO end before the start is never moved: it names its own instant.
  const isoEnd = parse.resolveSessionTiming({ date: "2026-11-05", start: "23:30", end: "2026-11-05T05:00:00Z" });
  assert.equal(isoEnd.ok, false);
});

test("F0 breaks: minutes may be less than start–end (breaks taken off); more than start–end + 1 is refused", () => {
  const breaks = parse.resolveSessionTiming({ date: "2026-11-05", start: "19:00", end: "20:00", minutes: 45 });
  assert.equal(breaks.ok, true, breaks.error);
  assert.deepEqual(breaks.value, { session_date: "2026-11-05", started_at: "2026-11-06T00:00:00.000Z", ended_at: "2026-11-06T01:00:00.000Z", minutes: 45 });
  assert.equal(parse.resolveSessionTiming({ date: "2026-11-05", start: "19:00", end: "20:00", minutes: 1 }).ok, true, "a long break");
  assert.equal(parse.resolveSessionTiming({ date: "2026-11-05", start: "19:00", end: "20:00", minutes: 61 }).ok, true, "rounding: 1 minute over");
  const over = parse.resolveSessionTiming({ date: "2026-11-05", start: "19:00", end: "20:00", minutes: 62 });
  assert.equal(over.ok, false);
  assert.equal(over.error, "minutes (62) are more than start–end (60 min); minutes can be less (breaks taken off) but not more");
});

test("F0 breaks: a date-only move keeps a short sitting's real start and end (not start + minutes)", () => {
  // 7–8 PM with 15 minutes of breaks taken off, moved to the day before.
  assert.deepEqual(
    parse.reanchorSession({ started_at: "2026-11-06T00:00:00.000Z", ended_at: "2026-11-06T01:00:00.000Z", minutes: 45 }, "2026-11-05", "2026-11-04"),
    { started_at: "2026-11-05T00:00:00.000Z", ended_at: "2026-11-05T01:00:00.000Z" }
  );
  // New minutes with the date: end = start + those minutes, as before (pinned in test:pace-db too).
  assert.deepEqual(
    parse.reanchorSession({ started_at: "2026-10-31T04:30:00.000Z", ended_at: "2026-10-31T07:30:00.000Z", minutes: 180 }, "2026-10-31", "2026-11-02", 90),
    { started_at: "2026-11-02T05:30:00.000Z", ended_at: "2026-11-02T07:00:00.000Z" }
  );
});

test("F0 rows: a rows mismatch becomes plain words and a Save without rows offer; the rows text goes into the note", () => {
  const noRowSteps = { error: "Couldn't match every row; no item starting \"Row N\" for: 84, 85", details: { missing_rows: [84, 85, 86], ambiguous_rows: [], row_items_in_scope: 0 } };
  assert.deepEqual(view.rowsProblemFrom(noRowSteps, "84–86", "task"), {
    message: "This task has no checklist steps named \"Row N\", so rows can't be ticked off here.",
    offer: "Save without rows keeps the time and puts \"Rows: 84–86\" in the note.",
  });
  assert.match(view.rowsProblemFrom(noRowSteps, "84-86", "project").message, /^This project has no checklist steps named "Row N"/);
  const someMissing = { error: "x", details: { missing_rows: [97, 98], ambiguous_rows: [], row_items_in_scope: 96 } };
  assert.equal(view.rowsProblemFrom(someMissing, "96-98", "task").message, "This task has no step named \"Row 97\" or \"Row 98\" yet, so those rows can't be ticked off.");
  const one = { error: "x", details: { missing_rows: [97], ambiguous_rows: [], row_items_in_scope: 96 } };
  assert.equal(view.rowsProblemFrom(one, "97", "task").message, "This task has no step named \"Row 97\" yet, so that row can't be ticked off.");
  const many = { error: "x", details: { missing_rows: [97, 98, 99, 100], ambiguous_rows: [], row_items_in_scope: 96 } };
  assert.equal(view.rowsProblemFrom(many, "97-100", "project").message, "This project has no steps for rows 97–100 yet, so those rows can't be ticked off.");
  const mixed = { error: "x", details: { missing_rows: [12], ambiguous_rows: [{ row: 10, items: [] }], row_items_in_scope: 40 } };
  assert.equal(view.rowsProblemFrom(mixed, "10, 12", "project").message, "This project has no step named \"Row 12\" yet, so that row can't be ticked off. Row 10 is in more than one task; pick the task above, or save without rows.");
  const ambiguous = { error: "x", details: { missing_rows: [], ambiguous_rows: [{ row: 10, items: [] }, { row: 11, items: [] }] } };
  assert.equal(view.rowsProblemFrom(ambiguous, "10-11", "project").message, "Rows 10–11 are in more than one task; pick the task above, or save without rows.");
  const unreadable = { error: "rows \"up to 96\" is not a row number or range (e.g. \"11-15\", \"11, 12\", \"row 10\")", details: { rows_unreadable: true } };
  assert.equal(view.rowsProblemFrom(unreadable, "up to 96", "task").message, "\"up to 96\" isn't a row number or range (e.g. 84–96, or 96).");
  assert.equal(view.rowsProblemFrom({ error: "end must be after start" }, "84", "task"), null, "other errors are not a rows problem");
  assert.equal(view.rowsProblemFrom(null, "84", "task"), null);
  assert.equal(view.rowsProblemFrom(noRowSteps, "", "task"), null, "no rows typed, nothing to offer");
  // The note keeps what was typed, then the rows; never over the 2,000-character note limit.
  assert.equal(view.noteWithRows("", " 84–96 "), "Rows: 84–96");
  assert.equal(view.noteWithRows("stitch count 30", "84–96"), "stitch count 30 · Rows: 84–96");
  const long = view.noteWithRows("x".repeat(1995), "84–96");
  assert.deepEqual([long.length, long.endsWith(" · Rows: 84–96")], [2000, true], "the note is cut, the rows are kept");
  assert.equal(view.SAVE_WITHOUT_ROWS_LABEL, "Save without rows");
});

const fs = await import("node:fs");
test("F0 wiring: the form offers Save without rows where the error shows, resending without rows and with them in the note", () => {
  const panel = fs.readFileSync(new URL("../src/components/projects/pace/PacePanel.tsx", import.meta.url), "utf8");
  const section = fs.readFileSync(new URL("../src/components/projects/pace/PaceSection.tsx", import.meta.url), "utf8");
  const service = fs.readFileSync(new URL("../src/lib/work-sessions/service.ts", import.meta.url), "utf8");
  assert.match(section, /rowsProblemFrom\(/, "the section turns the 400 into a rows problem");
  assert.match(panel, /SAVE_WITHOUT_ROWS_LABEL/);
  assert.match(panel, /noteWithRows\(form\.note, form\.rows\)/);
  assert.match(panel, /rows: ""/, "the resend leaves the rows out");
  // The offer sits inside the same alert as the error, before the Save button.
  const alertAt = panel.indexOf('className="pace-error" role="alert"');
  const offerAt = panel.indexOf("SAVE_WITHOUT_ROWS_LABEL}", alertAt);
  assert.ok(alertAt > 0 && offerAt > alertAt && offerAt < panel.indexOf('type="submit"', alertAt), "offer inside the error block");
  assert.match(service, /row_items_in_scope/, "the 400 says how many \"Row N\" steps the scope has");
  assert.match(service, /rows_unreadable: true/);
});

// ── F0 fix round 1: a sitting never starts in the future (REVIEW 74e25bcd P2, P3s) ──
// Brent logs right after he stops: at 00:20 ET a 23:30–00:15 sitting started YESTERDAY.

const at0020 = new Date("2026-11-07T05:20:00Z"); // Sat Nov 7, 00:20 EST

test("F0 r1: no date given (chat / MCP) at 00:20 ET: a start later than now was yesterday", () => {
  const night = parse.resolveSessionTiming({ start: "23:30", end: "00:15" }, at0020);
  assert.equal(night.ok, true, night.error);
  assert.deepEqual(night.value, { session_date: "2026-11-06", started_at: "2026-11-07T04:30:00.000Z", ended_at: "2026-11-07T05:15:00.000Z", minutes: 45 });
  // Same rule for a sitting that ended before midnight and is logged after it, and one logged the next morning.
  const evening = parse.resolveSessionTiming({ start: "21:00", end: "21:45" }, at0020);
  assert.deepEqual([evening.value?.session_date, evening.value?.started_at], ["2026-11-06", "2026-11-07T02:00:00.000Z"]);
  const nextMorning = parse.resolveSessionTiming({ start: "23:30", end: "00:15" }, new Date("2026-11-07T14:00:00Z"));
  assert.equal(nextMorning.value?.session_date, "2026-11-06", "logged at 9 AM: still last night");
  // A start already past stays today; minutes alone stay today.
  assert.equal(parse.resolveSessionTiming({ start: "00:05", end: "00:15" }, at0020).value?.session_date, "2026-11-07");
  assert.equal(parse.resolveSessionTiming({ minutes: 20 }, at0020).value?.session_date, "2026-11-07");
  // Up to 5 minutes ahead (a phone clock a little fast) is still now, not yesterday.
  assert.equal(parse.resolveSessionTiming({ start: "00:24", end: "00:30" }, at0020).value?.session_date, "2026-11-07");
});

test("F0 r1: a date given with a start later than now is refused in plain words naming the likely date", () => {
  const refused = parse.resolveSessionTiming({ date: "2026-11-07", start: "23:30", end: "00:15" }, at0020);
  assert.equal(refused.ok, false);
  assert.equal(refused.error, "start (11:30 PM on 2026-11-07) is later than now; a sitting can't start in the future. Set the date to the day it started (2026-11-06)");
  assert.equal(parse.resolveSessionTiming({ date: "2026-11-06", start: "23:30", end: "00:15" }, at0020).ok, true, "the right date saves");
  const iso = parse.resolveSessionTiming({ start: "2026-11-08T04:30:00Z", minutes: 30 }, at0020);
  assert.equal(iso.ok, false, "an ISO start in the future is never moved");
  assert.match(iso.error, /later than now/);
  const future = parse.resolveSessionTiming({ date: "2026-11-08", minutes: 30 }, at0020);
  assert.equal(future.error, "date (2026-11-08) is after today (2026-11-07, ET); a sitting can't be in the future");
  assert.equal(parse.resolveSessionTiming({ date: "2026-11-07", start: "00:24", end: "00:30" }, at0020).ok, true, "5 minutes of slack");
  assert.equal(parse.resolveSessionTiming({ date: "2026-11-07", start: "00:26", end: "00:30" }, at0020).ok, false, "6 minutes ahead is refused");
});

test("F0 r1: DST nights logged just after midnight land on the day they started", () => {
  // Fall back: Sun Nov 1 2026, logged at 00:20 EDT (04:20Z), before the 2 AM change.
  const fall = parse.resolveSessionTiming({ start: "23:00", end: "00:10" }, new Date("2026-11-01T04:20:00Z"));
  assert.deepEqual([fall.value?.session_date, fall.value?.started_at, fall.value?.minutes], ["2026-10-31", "2026-11-01T03:00:00.000Z", 70]);
  // Fall back, logged at 1:50 EST (06:50Z), after the change: 11 PM EDT to 1:30 (the first, EDT, 1:30) is 150 min.
  const fallLate = parse.resolveSessionTiming({ start: "23:00", end: "01:30" }, new Date("2026-11-01T06:50:00Z"));
  assert.equal(fallLate.value?.session_date, "2026-10-31");
  assert.equal(fallLate.value?.started_at, "2026-11-01T03:00:00.000Z");
  // Spring forward: Sun Mar 14 2027, logged at 00:20 EST (05:20Z).
  const spring = parse.resolveSessionTiming({ start: "23:30", end: "00:15" }, new Date("2027-03-14T05:20:00Z"));
  assert.deepEqual(spring.value, { session_date: "2027-03-13", started_at: "2027-03-14T04:30:00.000Z", ended_at: "2027-03-14T05:15:00.000Z", minutes: 45 });
});

test("F0 r1: the form at 00:20 ET leaves today's untouched date out, so the server puts the sitting on the day it started", () => {
  const form = { task_id: "t1", date: "2026-11-07", date_touched: false, start: "23:30", end: "00:15", minutes: "", rows: "", note: "", exclude_from_stats: false, idempotency_key: "k1" };
  const body = view.buildLogSittingBody(form, "p1", at0020);
  assert.equal("date" in body, false, "the prefilled today is left to the server");
  assert.deepEqual(body, { exclude_from_stats: false, idempotency_key: "k1", task_id: "t1", start: "23:30", end: "00:15" });
  const saved = parse.resolveSessionTiming({ date: body.date, start: body.start, end: body.end, minutes: body.minutes }, at0020);
  assert.deepEqual([saved.value?.session_date, saved.value?.started_at], ["2026-11-06", "2026-11-07T04:30:00.000Z"]);
  assert.equal(view.savedOnText(form, "2026-11-06"), "Saved on Nov 6, the day it started.");
  assert.equal(view.savedOnText(form, "2026-11-07"), null);
  // A date the user picked is sent (and a future start on it is refused, above); so is a prefill that is no longer today.
  assert.equal(view.buildLogSittingBody({ ...form, date_touched: true }, "p1", at0020).date, "2026-11-07");
  assert.equal(view.buildLogSittingBody({ ...form, date: "2026-11-06" }, "p1", at0020).date, "2026-11-06", "form opened yesterday evening");
  assert.equal(view.savedOnText({ ...form, date_touched: true }, "2026-11-06"), null);
  // The rest of the body is what the form always sent.
  const full = view.buildLogSittingBody({ ...form, task_id: "", minutes: " 40 ", rows: " 84-96 ", note: " ok ", date_touched: true }, "p1", at0020);
  assert.deepEqual(full, { date: "2026-11-07", exclude_from_stats: false, idempotency_key: "k1", project_id: "p1", start: "23:30", end: "00:15", minutes: 40, rows: "84-96", note: "ok" });
  const panel = fs.readFileSync(new URL("../src/components/projects/pace/PacePanel.tsx", import.meta.url), "utf8");
  const section = fs.readFileSync(new URL("../src/components/projects/pace/PaceSection.tsx", import.meta.url), "utf8");
  assert.match(section, /buildLogSittingBody\(input, projectId\)/, "the section sends what the pure builder makes");
  assert.match(section, /savedOnText\(/);
  assert.match(panel, /date_touched: true/, "picking a date marks it as given");
});

test("F0 r1 P3: the note cut never splits an emoji; two same-numbered steps inside one task get task words", () => {
  const emoji = view.noteWithRows("a" + "😀".repeat(1000), "84–96");
  assert.ok(emoji.length <= 2000, `length ${emoji.length}`);
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emoji), false, "no lone surrogate");
  assert.ok(emoji.endsWith(" · Rows: 84–96"));
  const twoInTask = { error: "x", details: { missing_rows: [], ambiguous_rows: [{ row: 10, items: [] }], row_items_in_scope: 12 } };
  assert.equal(view.rowsProblemFrom(twoInTask, "10", "task").message, "This task has more than one step named \"Row 10\", so rows can't be matched; save without rows, or rename the extra step.");
  const twoRows = { error: "x", details: { missing_rows: [], ambiguous_rows: [{ row: 10, items: [] }, { row: 11, items: [] }], row_items_in_scope: 12 } };
  assert.match(view.rowsProblemFrom(twoRows, "10-11", "task").message, /^This task has more than one step for rows 10–11, so rows can't be matched;/);
  assert.equal(view.rowsProblemFrom(twoRows, "10-11", "project").message, "Rows 10–11 are in more than one task; pick the task above, or save without rows.", "project words unchanged");
});

// ── F0 fix round 2: the start's day is found BEFORE the length and minutes are checked (Codex 70189643 P2) ──

test("F0 r2: fall back, no date, logged at 3:20 AM EST: 23:30–02:15 with 200 minutes is an Oct 31 sitting of 225 real minutes", () => {
  const now = new Date("2026-11-01T08:20:00Z"); // Sun Nov 1, 03:20 EST
  const night = parse.resolveSessionTiming({ start: "23:30", end: "02:15", minutes: 200 }, now);
  assert.equal(night.ok, true, night.error);
  assert.deepEqual(night.value, { session_date: "2026-10-31", started_at: "2026-11-01T03:30:00.000Z", ended_at: "2026-11-01T07:15:00.000Z", minutes: 200 });
  // The form path: the untouched prefill (today) is left out, so the server takes the same route.
  const form = { task_id: "t1", date: "2026-11-01", date_touched: false, start: "23:30", end: "02:15", minutes: "200", rows: "", note: "", exclude_from_stats: false, idempotency_key: "k2" };
  const body = view.buildLogSittingBody(form, "p1", now);
  assert.equal("date" in body, false);
  const viaForm = parse.resolveSessionTiming({ date: body.date, start: body.start, end: body.end, minutes: body.minutes }, now);
  assert.deepEqual([viaForm.ok, viaForm.value?.session_date, viaForm.value?.minutes], [true, "2026-10-31", 200]);
  // Without minutes: the real length.
  assert.equal(parse.resolveSessionTiming({ start: "23:30", end: "02:15" }, now).value?.minutes, 225);
  // More minutes than the real 225 is still refused, against the right night.
  assert.match(parse.resolveSessionTiming({ start: "23:30", end: "02:15", minutes: 230 }, now).error, /are more than start–end \(225 min\)/);
});

test("F0 r2: spring forward, no date, logged at 5:20 AM EDT: 16:30–05:00 is a Mar 13 sitting of 690 real minutes", () => {
  const now = new Date("2027-03-14T09:20:00Z"); // Sun Mar 14, 05:20 EDT
  const night = parse.resolveSessionTiming({ start: "16:30", end: "05:00" }, now);
  assert.equal(night.ok, true, night.error);
  assert.deepEqual(night.value, { session_date: "2027-03-13", started_at: "2027-03-13T21:30:00.000Z", ended_at: "2027-03-14T09:00:00.000Z", minutes: 690 });
  const explicit = parse.resolveSessionTiming({ date: "2027-03-13", start: "16:30", end: "05:00" }, now);
  assert.deepEqual(explicit.value, night.value, "the same as with the date given");
  // A start already past today still stays today, and a typo is still refused on today's date.
  assert.equal(parse.resolveSessionTiming({ start: "04:00", end: "05:00" }, now).value?.session_date, "2027-03-14");
  assert.equal(parse.resolveSessionTiming({ start: "05:00", end: "04:00" }, now).ok, false);
});

test("F0 r2 P3: the form hint says the last-night rule only holds with today's date left as is", () => {
  const panel = fs.readFileSync(new URL("../src/components/projects/pace/PacePanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /Leave the date as today and a start later than now counts as last night; a date you pick is kept, so a future start on it is refused\./);
});


// ── S3 (074): rows in progress ───────────────────────────────────────────────
// A row worked on but not finished in a sitting adds that sitting's share of the minutes to the
// row's work type with 0 units; the sitting that finishes it adds the units. No in-progress links
// = identical numbers (every case above is unchanged).

const withProgress = (base, map) => ({ ...base, sessions: base.sessions.map((s) => ({ ...s, in_progress_item_ids: map[s.id] ?? [] })) });

test("S3 pinned: with no in-progress links the forecast is identical (an empty in_progress_item_ids changes nothing)", () => {
  const before = computeForecast(blanket());
  const after = computeForecast(withProgress(blanket(), {}));
  assert.deepEqual(after, before);
});

test("S3: a row over two sittings: the first sitting's minutes land with the row (old engine dropped it as no linked rows)", () => {
  const tasks = [task("t", { work_type: "sc" })];
  const items = [item("r63", "t", 195, null)];
  const sessions = [
    session({ id: "s1", task_id: "t", session_date: "2026-10-01", minutes: 30, item_ids: [], in_progress_item_ids: ["r63"] }),
    session({ id: "s2", task_id: "t", session_date: "2026-10-02", minutes: 20, item_ids: ["r63"] }),
  ];
  const sc = computeForecast(input({ tasks, items, sessions })).measured_speeds.find((s) => s.work_type === "sc");
  near(sc.seconds_per_unit, (50 * 60) / 195, 0.005, "(30 + 20) min over 195 stitches");
  assert.equal(sc.n_sessions, 2);
  assert.equal(sc.units, 195);
  const old = computeForecast(input({ tasks, items, sessions: sessions.map((rest) => ({ ...rest, in_progress_item_ids: [] })) }))
    .measured_speeds.find((s) => s.work_type === "sc");
  near(old.seconds_per_unit, (20 * 60) / 195, 0.005, "the old engine counted only the finishing sitting");
});

test("S3: a row over three evenings: in progress in sittings 1–2, finished in 3; one speed from all 75 minutes", () => {
  const tasks = [task("t", { work_type: "colorwork-dc" })];
  const items = [item("r59", "t", 195, null)];
  const sessions = [
    session({ id: "e1", task_id: "t", session_date: "2026-10-01", minutes: 20, in_progress_item_ids: ["r59"] }),
    session({ id: "e2", task_id: "t", session_date: "2026-10-02", minutes: 30, in_progress_item_ids: ["r59"] }),
    session({ id: "e3", task_id: "t", session_date: "2026-10-03", minutes: 25, item_ids: ["r59"] }),
  ];
  const allocs = allocateSessions(sessions, tasks, buildUnitEntries(tasks, items), new Map());
  assert.deepEqual(allocs.map((a) => [a.session_id, a.units, a.minutes]), [["e1", 0, 20], ["e2", 0, 30], ["e3", 195, 25]]);
  const [speed] = computeMeasuredSpeeds(allocs);
  near(speed.seconds_per_unit, (75 * 60) / 195, 1e-9);
  assert.equal(speed.n_sessions, 3);
});

test("S3: an in-progress-only sitting gives minutes but no speed on its own; it still counts toward cadence", () => {
  const tasks = [task("t", { work_type: "border" })];
  const items = [item("rnd1", "t", 970, null)];
  const sessions = [session({ id: "only", task_id: "t", minutes: 90, in_progress_item_ids: ["rnd1"] })];
  const allocs = allocateSessions(sessions, tasks, buildUnitEntries(tasks, items), new Map());
  assert.deepEqual(allocs.map((a) => [a.work_type, a.units, a.minutes]), [["border", 0, 90]]);
  assert.deepEqual(computeMeasuredSpeeds(allocs), [], "no units yet: no measured speed");
  const forecast = computeForecast(input({ tasks, items, sessions }));
  assert.equal(forecast.work_left.find((row) => row.work_type === "border").source, "none");
  near(forecast.cadence_minutes_per_day, 90, 0.05, "E1: 90 min on the first (and only) day, today");
  assert.equal(forecast.sittings_with_rows, 0, "a row in progress is not a row yet: it doesn't count toward the 3");
});

test("S3: mixed finished + in progress: the sitting's minutes are shared by units × plan speed, the in-progress row adding 0 units", () => {
  const tasks = [task("pw", { estimated_minutes: 40 }), task("ps", { estimated_minutes: 20 }), task("work")];
  const items = [item("p1", "pw", 60, "waffle"), item("p2", "ps", 60, "sc"), item("w1", "work", 10, "waffle"), item("w2", "work", 10, "sc")];
  const entries = buildUnitEntries(tasks, items);
  const plan = computePlanSpeeds(tasks, entries); // waffle 40 s, sc 20 s
  const allocs = allocateSessions([session({ id: "mix", minutes: 30, item_ids: ["w1"], in_progress_item_ids: ["w2"] })], tasks, entries, plan);
  const byType = Object.fromEntries(allocs.map((a) => [a.work_type, [a.units, a.minutes]]));
  assert.deepEqual(Object.keys(byType).sort(), ["sc", "waffle"]);
  assert.equal(byType.waffle[0], 10);
  near(byType.waffle[1], 20, 1e-9, "10 waffle × 40 s : 10 sc × 20 s = 2 : 1, as if both were finished");
  assert.equal(byType.sc[0], 0, "the row in progress adds no units");
  near(byType.sc[1], 10, 1e-9);
  // Same type: the finished row's share is in speed; the row in progress keeps its own, not in speed until a sitting finishes it.
  const same = allocateSessions([session({ id: "same", minutes: 35, item_ids: ["w1"], in_progress_item_ids: ["p1"] })], tasks, entries, plan);
  assert.deepEqual(same.map((a) => [a.work_type, a.units, a.minutes, a.counted]), [["waffle", 10, 5, true], ["waffle", 0, 30, false]]);
  // A row listed as both (not possible in the database) counts once, as finished.
  const both = allocateSessions([session({ id: "both", minutes: 30, item_ids: ["w1"], in_progress_item_ids: ["w1"] })], tasks, entries, plan);
  assert.deepEqual(both.map((a) => [a.work_type, a.units, a.minutes]), [["waffle", 10, 30]]);
});

test("S3: a sitting left out of speed (exclude_from_stats, e.g. ripped back) adds its in-progress minutes to nothing but cadence", () => {
  const tasks = [task("t", { work_type: "sc" })];
  const items = [item("a", "t", 100, null), item("b", "t", 100, null)];
  const sessions = [
    session({ id: "x", task_id: "t", session_date: "2026-10-03", minutes: 50, in_progress_item_ids: ["b"], exclude_from_stats: true, exclude_reason: "ripped back rows 1–2" }),
    session({ id: "y", task_id: "t", session_date: "2026-10-04", minutes: 20, item_ids: ["a"] }),
  ];
  const forecast = computeForecast(input({ tasks, items, sessions }));
  assert.equal(forecast.measured_speeds[0].seconds_per_unit, 12, "20 min / 100 only");
  assert.equal(forecast.measured_speeds[0].n_sessions, 1);
  assert.equal(forecast.cadence_minutes_per_day, 35, "E1: (50 + 20) ÷ 2 days (Oct 3 and 4; was ÷ 14)");
});

test("S3: the 8-sitting window counts in-progress sittings of that type; the plan ratio includes their minutes", () => {
  const tasks = [task("plan", { estimated_minutes: 10, work_type: "sc" }), task("t", { work_type: "sc" })];
  const items = [item("plan1", "plan", 100, null)];
  const sessions = [];
  for (let day = 1; day <= 9; day += 1) {
    items.push(item(`r${day}`, "t", 10, null));
    // Odd days finish a row in 1 min; even days are 2 min on the row the next day finishes (slice 3: only then do they count).
    sessions.push(session({ id: `d${day}`, task_id: "t", session_date: `2026-10-${String(day).padStart(2, "0")}`, minutes: day % 2 ? 1 : 2,
      ...(day % 2 ? { item_ids: [`r${day}`] } : { in_progress_item_ids: [`r${day + 1}`] }) }));
  }
  const entries = buildUnitEntries(tasks, items);
  const planSpeeds = computePlanSpeeds(tasks, entries); // 6 s per stitch
  const allocs = allocateSessions(sessions, tasks, entries, planSpeeds);
  const [speed] = computeMeasuredSpeeds(allocs);
  assert.equal(speed.n_sessions, 8, "days 2–9");
  assert.equal(speed.units, 40, "days 3, 5, 7, 9");
  assert.equal(speed.minutes, 12, "4 × 1 + 4 × 2");
  near(speed.seconds_per_unit, 18, 1e-9);
  const ratio = pace.computePlanRatio(allocs, planSpeeds);
  near(ratio.ratio, (5 + 8) / ((50 * 6) / 60), 1e-9, "13 measured minutes ÷ 5 plan minutes for the 50 finished stitches");
});

test("C3: a sitting that finished nothing counts toward speed only once a counted sitting finishes its row: not while it is open, nor when it was finished with the timer off or in a sitting left out", () => {
  const tasks = [task("t", { work_type: "knit" })];
  const items = ["r1", "r2", "r3"].map((id) => item(id, "t", 60, null));
  const sessions = (...more) => [session({ id: "a", task_id: "t", session_date: "2026-10-01", minutes: 20, item_ids: ["r1", "r2"] }), ...more];
  const paused = { id: "b", task_id: "t", session_date: "2026-10-02", minutes: 30 };
  const read = (list) => { const allocs = allocateSessions(list, tasks, buildUnitEntries(tasks, items), new Map()); const [speed] = computeMeasuredSpeeds(allocs); return [speed.seconds_per_unit, speed.n_sessions]; };
  for (const link of ["in_progress_item_ids", "partway_round_ids"]) {
    const b = session({ ...paused, [link]: ["r3"] });
    assert.deepEqual(read(sessions(b)), [10, 1], `${link}: r3 is in no sitting (open, or finished with the timer off)`);
    assert.deepEqual(read(sessions(b, session({ id: "c", task_id: "t", session_date: "2026-10-03", minutes: 4, item_ids: ["r3"] }))), [18, 3], `${link}: 54 min over 180 stitches`);
    assert.deepEqual(read(sessions(b, session({ id: "c", task_id: "t", session_date: "2026-10-03", minutes: 4, item_ids: ["r3"], exclude_from_stats: true }))), [10, 1], `${link}: finished in a sitting left out of speed`);
  }
  const forecast = computeForecast(input({ tasks, items, sessions: sessions(session({ ...paused, in_progress_item_ids: ["r3"] })) }));
  assert.equal(forecast.minutes_in_cadence_window, 50, "the days still count all of it");
});

const { minutesToLastTap } = await import("../src/lib/work-sessions/speed-minutes.ts").catch(() => ({}));
test("C3: a sitting the timer ended counts up to its last tap in speed, all of it in the day; with an Adjust, never more than it has", () => {
  const at = (time) => Date.parse(`2026-10-02T${time}:00Z`), sit = (minutes, start = "17:00") => ({ minutes, started_at: start && `2026-10-02T${start}:00Z`, ended_at: "2026-10-02T18:05:00Z" });
  const taps = [at("16:50"), at("17:10"), at("17:20"), at("19:00")];
  assert.equal(minutesToLastTap(sit(65), taps, true), 20, "17:00 to 17:20; the 45 minute wait is out");
  assert.equal(minutesToLastTap(sit(50), taps, true), 20, "taken down to 50: he still knitted 20 to the last tap");
  assert.equal(minutesToLastTap(sit(15), taps, true), 15, "taken down to 15: 15");
  assert.equal(minutesToLastTap(sit(95, "16:30"), taps, true), 50, "30 more at the start (he forgot to start)");
  assert.equal(minutesToLastTap(sit(65, null), taps, true), 20, "no start: the minutes before its end");
  assert.equal(minutesToLastTap(sit(65), [at("17:00")], true), 1, "a tap right at the start: a minute, as a pause there would save");
  assert.equal(minutesToLastTap(sit(65), [at("16:50")], false), 0, "no tap in it: all of it is the wait");
  assert.equal(minutesToLastTap(sit(65), [], true), null, "rounds in it, but none of their taps left: not known, so it counts as it is");
  assert.equal(minutesToLastTap({ minutes: 65, started_at: null, ended_at: null }, taps, true), null);
  const tasks = [task("t", { work_type: "knit" })], items = ["r1", "r2"].map((id) => item(id, "t", 60, null));
  const forecast = computeForecast(input({ tasks, items, sessions: [session({ id: "a", task_id: "t", session_date: "2026-10-02", minutes: 65, speed_minutes: 20, item_ids: ["r1", "r2"] })] }));
  assert.equal(forecast.measured_speeds[0].seconds_per_unit, 10);
  assert.deepEqual([forecast.minutes_in_cadence_window, forecast.wait_in_cadence_window, forecast.longest_day_minutes, forecast.cadence_minutes_per_day], [20, 45, 20, Math.round(200 / forecast.cadence_days) / 10], "minutes a day and the longest day go by the knitting too; the wait is told apart");
});

test("C3 r1: each round's share of a sitting counts toward speed by itself, split over all its rounds first; a share left out goes to no other round; every minute stays in the days", () => {
  const ids = ["r1", "r2", "r3"], day = (n) => `2026-10-0${n}`, sit = (id, n, minutes, extra) => session({ id, session_date: day(n), minutes, ...extra });
  const read = (types, sessions) => {
    const tasks = [task("t")], items = ids.map((id, i) => item(id, "t", 60, types[i]));
    const forecast = computeForecast(input({ today: day(5), tasks, items, sessions })), sum = (list) => list.reduce((n, a) => n + a.minutes, 0);
    const allocs = allocateSessions(sessions, tasks, buildUnitEntries(tasks, items), new Map());
    near(sum(allocs), sessions.reduce((n, s) => n + s.minutes, 0), 1e-9, "nothing is lost or made up"); assert.equal(forecast.minutes_in_cadence_window, sessions.reduce((n, s) => n + s.minutes, 0));
    return Object.fromEntries(forecast.measured_speeds.map((speed) => [speed.work_type, [speed.minutes, speed.units]]));
  };
  for (const [one, other] of [["knit", "purl"], ["seam", "hem"], ["pages", "notes"]]) for (const link of ["in_progress_item_ids", "partway_round_ids"]) {
    const both = sit("a", 1, 40, { [link]: ["r1", "r2"] }), first = sit("b", 2, 10, { item_ids: ["r1"] }), second = (extra) => sit("c", 3, 6, { item_ids: ["r2"], ...extra });
    const same = [one, one, one], mixed = [one, other, one], why = `${one} ${link}`;
    // Codex's: 40 minutes partway on two, the first finished in 10 counted minutes, the second with the timer off.
    assert.deepEqual(read(same, [both, first]), { [one]: [30, 60] }, `${why}: 20 + 10`); assert.deepEqual(read(mixed, [both, first]), { [one]: [30, 60] }, `${why}: another stitch, the same`);
    assert.deepEqual(read(same, [both, first, second({ exclude_from_stats: true })]), { [one]: [30, 60] }, `${why}: finished in a sitting left out`);
    assert.deepEqual(read(same, [both, first, second()]), { [one]: [56, 120] }, `${why}: both finished`); assert.deepEqual(read(mixed, [both, first, second()]), { [one]: [30, 60], [other]: [26, 60] });
    // A finished and an unfinished round in one sitting: only the finished one's half, until the other is finished.
    const half = sit("a", 1, 40, { item_ids: ["r1"], [link]: ["r2"] });
    assert.deepEqual(read(same, [half]), { [one]: [20, 60] }, why); assert.deepEqual(read(mixed, [half]), { [one]: [20, 60] }, why);
    assert.deepEqual(read(same, [half, second()]), { [one]: [46, 120] }, why); assert.deepEqual(read(mixed, [half, second()]), { [one]: [20, 60], [other]: [26, 60] }, why);
    // One round over three sittings: none of it, then all of it.
    const parts = [sit("a", 1, 9, { [link]: ["r3"] }), sit("b", 2, 8, { [link]: ["r3"] })];
    assert.deepEqual(read(same, parts), {}, why); assert.deepEqual(read(same, [...parts, sit("c", 3, 7, { item_ids: ["r3"] })]), { [one]: [24, 60] }, why);
  }
});

test("C3 r1 control: sittings that only finished rows keep the split they had, to the last bit", () => {
  let seed = 7; const next = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 300; round += 1) {
    const types = ["a", "b", "c"], tasks = types.map((type) => task(type, { work_type: type, estimated_minutes: next(2) ? 10 + next(90) : 0 })), items = Array.from({ length: 12 }, (_, i) => item(`i${i}`, types[next(3)], 1 + next(200), null));
    const entries = buildUnitEntries(tasks, items), plan = computePlanSpeeds(tasks, entries), typeOf = new Map(items.map((x) => [x.id, x.task_id]));
    const sessions = Array.from({ length: 4 }, (_, i) => session({ id: `s${i}`, minutes: 1 + next(90), item_ids: items.slice(i * 3, i * 3 + 1 + next(3)).map((x) => x.id), exclude_from_stats: next(4) === 0 }));
    const was = sessions.flatMap((s) => {
      const parts = new Map(); for (const x of items.filter((y) => s.item_ids.includes(y.id))) parts.set(typeOf.get(x.id), (parts.get(typeOf.get(x.id)) ?? 0) + x.unit_count);
      const all = [...parts].every(([type]) => plan.has(type)), weights = [...parts].map(([type, units]) => units * (all ? plan.get(type) : 1)), total = weights.reduce((n, w) => n + w, 0);
      return [...parts].map(([type, units], i) => [s.id, type, units, (s.minutes * weights[i]) / total, !s.exclude_from_stats]);
    });
    assert.deepEqual(allocateSessions(sessions, tasks, entries, plan).map((a) => [a.session_id, a.work_type, a.units, a.minutes, a.counted]), was);
  }
});

test("C3 r1 (Fable): four days of three 10-minute rounds, paused or left to the timer: the same finish date, state, needs and longest day; added back, all of it counts again", () => {
  const items = Array.from({ length: 60 }, (_, i) => item(`r${i + 1}`, "t", 60, null, { is_done: i < 12 })), tasks = [task("t", { work_type: "knit" })];
  const make = (minutes, speed, extra = []) => computeForecast(input({ project: { unit_label: "stitches", target_date: "2027-01-01", pace_settings: null }, tasks, items, today: "2026-12-22",
    sessions: [...["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"].map((date, d) => session({ id: `d${d}`, task_id: "t", session_date: date, minutes, ...(speed === undefined ? {} : { speed_minutes: speed }), item_ids: [1, 2, 3].map((n) => `r${d * 3 + n}`) })), ...extra] }));
  const paused = make(30), broke = make(75, 30);
  assert.deepEqual([paused.projected_finish, paused.health], ["2027-01-10", "behind"]);
  assert.equal(broke.projected_finish, paused.projected_finish, "the same knitting must give the same finish date");
  assert.deepEqual({ ...broke, wait_in_cadence_window: 0 }, { ...paused, wait_in_cadence_window: 0 }, "and everything else the same"); assert.equal(broke.wait_in_cadence_window, 180); assert.ok(!("wait_in_cadence_window" in paused));
  const back = make(75); assert.deepEqual([back.cadence_minutes_per_day, back.measured_speeds[0].minutes, back.longest_day_minutes], [60, 300, 75]);
  // A timer left on with no tap at all is no knitting: a day of its own starts nothing.
  const left = make(30, undefined, [session({ id: "left", task_id: "t", session_date: "2026-12-10", minutes: 45, speed_minutes: 0 })]);
  assert.deepEqual([left.cadence_days, left.projected_finish, left.wait_in_cadence_window], [paused.cadence_days, paused.projected_finish, 45]);
});

test("C3 r1 project page: a sitting's speed is the one in the forecast, and its wait is named beside its minutes; the 14-day total says the wait too", () => {
  const tasks = [task("t", { title: "Hat", work_type: "knit" })], items = ["a", "b"].map((id, i) => ({ ...item(id, "t", 60, null), text: `Row ${i + 1}` })), row = (extra) => ({ started_at: null, ended_at: null, note: null, ...session({ task_id: "t", item_ids: ["a"], ...extra }) });
  const cut = row({ id: "cut", minutes: 65, speed_minutes: 20 }), half = row({ id: "half", minutes: 40, in_progress_item_ids: ["b"] }), plain = row({ id: "plain", minutes: 10 });
  const read = (list) => pace.minutesInSpeed(input({ tasks, items, sessions: list }));
  assert.deepEqual([[...read([cut])], [...read([half])], [...read([plain])], [...read([{ ...cut, exclude_from_stats: true }])]], [[["cut", 20]], [["half", 20]], [], [["cut", 20]]]);
  const [shown] = view.buildSessionRows([{ ...cut, wait_minutes: 45 }], tasks, items, "stitches"); assert.equal(shown.minutes, 65); assert.match(shown.detail, /60 knit · 20\.0 s\/stitch · 45 min of it is the wait before the timer stopped/);
  const line = (list) => view.buildSourceLine(computeForecast(input({ tasks, items, sessions: list })), list.length);
  assert.match(line([cut]), / · 65 min in the last 14 days \(45 waiting for the timer to stop, not in your pace\) · /); assert.match(line([plain]), / · 10 min in the last 14 days · /);
});

test("S3 project page sittings: a row in progress reads \"part of row 63\", never as a finished row; a ripped-back sitting shows its reason", () => {
  const tasks = [{ id: "band", title: "Tree 2", status: "Planned", section_id: null, work_type: "colorwork-dc", unit_count: null }];
  const items = [61, 62, 63].map((n) => ({ id: `r${n}`, task_id: "band", text: `Row ${n}`, is_done: n < 63, unit_count: 195, work_type: null }));
  const base = { note: null, exclude_from_stats: false, exclude_reason: null, extra_units: null, extra_work_type: null, started_at: null, ended_at: null };
  const rows = view.buildSessionRows([
    { ...base, id: "s1", task_id: "band", session_date: "2026-11-12", minutes: 48, item_ids: ["r61", "r62"], in_progress_item_ids: ["r63"] },
    { ...base, id: "s0", task_id: "band", session_date: "2026-11-11", minutes: 20, item_ids: [], in_progress_item_ids: ["r63"] },
    { ...base, id: "x", task_id: "band", session_date: "2026-11-10", minutes: 30, item_ids: [], exclude_from_stats: true, exclude_reason: "ripped back rows 58–60" },
  ], tasks, items, "stitches");
  assert.deepEqual(rows.map((row) => [row.id, row.rows]), [["s1", "rows 61–62 · part of row 63"], ["s0", "part of row 63"], ["x", ""]]);
  assert.equal(rows[0].detail, "390 colorwork-dc · 7.4 s/stitch", "the units are the two finished rows only");
  assert.equal(rows[2].detail, "Not counted: ripped back rows 58–60");
});

console.log(`\n${passed} passed${failures.length ? `, ${failures.length} failed` : ""}`);
if (failures.length) process.exit(1);
