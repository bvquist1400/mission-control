#!/usr/bin/env node
// Pure tests for capacity and the planned-for-today group (baseline-redesign-v2
// step 3, part 3: D4 and D5). No database.
//
// D5: capacity counts the New York day, never the server's local midnight (the
// process runs with TZ=UTC here, as Vercel does). A task counts for a day when
// its plan day is that day; when its plan has passed and the day is really
// today (it rolls forward, unless it is overdue); or when it has no plan and is
// due that day. Top-3 tasks still count.
// D4: the planned-for-today group and the line "1 due today · 2 planned ahead ·
// 1 overdue"; due today and overdue stay on the due date.
//
// Every test runs even if an earlier one fails, so a run on the old code shows
// each missing behaviour separately.
//
//   npm run test:capacity

process.env.TZ = "UTC";

import assert from "node:assert/strict";

async function load(path) {
  try {
    return await import(path);
  } catch (error) {
    return { __missing: error.message.split("\n")[0] };
  }
}

const capacity = await load("../src/lib/capacity.ts");
const planToday = await load("../src/lib/briefing/plan-today.ts");
const snapshotModule = await load("../src/lib/work-intelligence/snapshot.ts");

function need(mod, ...names) {
  if (mod.__missing) assert.fail(`module missing: ${mod.__missing}`);
  for (const name of names) assert.equal(typeof mod[name], "function", `${name} is not exported`);
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`not ok - ${name}\n  ${String(error.message).split("\n").join("\n  ")}`);
  }
}

// End of an ET day, as the app writes due dates (23:59:59.999 New York); December is EST (UTC-5).
const EOD = (day) => new Date(Date.parse(`${day}T23:59:59.999-05:00`)).toISOString();
const at = (day, hhmm) => new Date(Date.parse(`${day}T${hhmm}:00-05:00`));

let seq = 0;
function task(fields = {}) {
  seq += 1;
  return {
    id: `t${seq}`,
    title: `Task ${seq}`,
    status: "Planned",
    priority_score: 50,
    estimated_minutes: 10,
    actual_minutes: null,
    due_at: null,
    plan_day: null,
    ...fields,
  };
}
const required = (tasks, options, top = new Set()) => capacity.calculateRequiredMinutes(tasks, top, options);

await test("ET boundary at 11:30 PM ET (already the next day in UTC): a task due today (ET) still counts, one due tomorrow (ET) doesn't", () => {
  need(capacity, "calculateRequiredMinutes");
  const now = at("2026-12-22", "23:30"); // Tue 12/22 11:30 PM EST = Wed 04:30 UTC
  const dueTue5pm = task({ due_at: new Date(Date.parse("2026-12-22T17:00:00-05:00")).toISOString(), estimated_minutes: 30 });
  const dueWed = task({ due_at: EOD("2026-12-23"), estimated_minutes: 200 });
  assert.equal(required([dueTue5pm, dueWed], { now }), 30);
});

await test("ET boundary at 12:30 AM ET: the new ET day; yesterday's task (due 11:59 PM ET, the same UTC day) no longer counts, today's does", () => {
  need(capacity, "calculateRequiredMinutes");
  const now = at("2026-12-23", "00:30"); // Wed 12/23 12:30 AM EST = Wed 05:30 UTC
  const dueTue = task({ due_at: EOD("2026-12-22"), estimated_minutes: 30 }); // Wed 04:59 UTC
  const dueWed = task({ due_at: EOD("2026-12-23"), estimated_minutes: 200 }); // Thu 04:59 UTC
  assert.equal(required([dueTue, dueWed], { now }), 200);
});

await test("calculateCapacity: focus tasks use the same ET day (12:30 AM ET, a UTC server)", () => {
  need(capacity, "calculateCapacity");
  const now = at("2026-12-23", "00:30");
  const dueTue = task({ due_at: EOD("2026-12-22") });
  const dueWed = task({ due_at: EOD("2026-12-23") });
  const dueWed2 = task({ due_at: EOD("2026-12-23") });
  const result = capacity.calculateCapacity([dueTue, dueWed, dueWed2], new Set(), 0, undefined, { now });
  assert.equal(result.breakdown.buffer_minutes, capacity.calculateBufferMinutes(2), "two focus tasks (both due Wed)");
  assert.equal(result.required_minutes, 20);
});

await test("D5: planned for today counts; a passed plan counts (rolls to today); no plan and due today counts; a plan for another day and an undated unplanned task don't", () => {
  need(capacity, "calculateRequiredMinutes");
  const now = at("2026-12-18", "10:00"); // Fri 12/18
  const tasks = [
    task({ plan_day: "2026-12-18", due_at: EOD("2026-12-22"), estimated_minutes: 1 }),
    task({ plan_day: "2026-12-16", due_at: EOD("2026-12-22"), estimated_minutes: 2 }),
    task({ plan_day: "2026-12-16", estimated_minutes: 4 }), // undated, passed plan
    task({ due_at: EOD("2026-12-18"), estimated_minutes: 8 }),
    task({ plan_day: "2026-12-21", due_at: EOD("2026-12-22"), estimated_minutes: 16 }),
    task({ estimated_minutes: 32 }),
    task({ due_at: EOD("2026-12-22"), estimated_minutes: 64 }),
  ];
  assert.equal(required(tasks, { now }), 1 + 2 + 4 + 8);
});

await test("D5: a task due today but planned for an earlier day counts once; an overdue task's passed plan doesn't make it count", () => {
  need(capacity, "calculateRequiredMinutes");
  const now = at("2026-12-18", "10:00");
  const tasks = [
    task({ plan_day: "2026-12-16", due_at: EOD("2026-12-18"), estimated_minutes: 5 }),
    task({ plan_day: "2026-12-15", due_at: EOD("2026-12-17"), estimated_minutes: 50 }), // overdue
    task({ due_at: EOD("2026-12-17"), estimated_minutes: 500 }), // overdue, no plan (as before)
  ];
  assert.equal(required(tasks, { now }), 5);
});

await test("D5: a task due Fri and planned Wed counts on Wed, not Fri (looking ahead); only once Fri comes with it still open does its passed plan roll to Fri", () => {
  need(capacity, "calculateRequiredMinutes", "countsForCapacityDay");
  const t = task({ plan_day: "2027-01-06", due_at: EOD("2027-01-08"), estimated_minutes: 45 });
  const monday = at("2027-01-04", "09:00");
  assert.equal(required([t], { today: "2027-01-06", now: monday }), 45, "Wed");
  assert.equal(required([t], { today: "2027-01-07", now: monday }), 0, "Thu");
  assert.equal(required([t], { today: "2027-01-08", now: monday }), 0, "Fri (computed ahead)");
  assert.equal(required([t], { now: at("2027-01-08", "09:00") }), 45, "Fri, still open: rolled forward");
  assert.equal(capacity.countsForCapacityDay(t, "2027-01-06"), true);
  assert.equal(capacity.countsForCapacityDay(t, "2027-01-08", "2027-01-04"), false);
});

await test("D5: top-3 tasks still count whatever their plan or due date; Done tasks never count", () => {
  need(capacity, "calculateRequiredMinutes");
  const now = at("2026-12-18", "10:00");
  const top = task({ plan_day: "2026-12-29", due_at: EOD("2026-12-30"), estimated_minutes: 7 });
  const done = task({ status: "Done", plan_day: "2026-12-18", estimated_minutes: 70 });
  assert.equal(required([top, done], { now }, new Set([top.id])), 7);
});

await test("calculateWeekCapacity: each day counts its own planned tasks (a plan is not counted again on later days)", () => {
  need(capacity, "calculateWeekCapacity");
  // Far ahead of the real clock (calculateWeekCapacity reads it), so no day here is ever really today.
  const t = task({ plan_day: "2031-01-08", due_at: EOD("2031-01-10"), estimated_minutes: 45, status: "Backlog" });
  const week = capacity.calculateWeekCapacity(new Map([["2031-01-08", [t]], ["2031-01-09", [t]], ["2031-01-10", [t]]]));
  assert.deepEqual([...week.values()].map((day) => day.required_minutes), [45, 0, 0]);
});

await test("D4 buildPlanDayToday: plan today, a passed plan (rolled_from) and an undated planned task are in the group; overdue and closed ones aren't; counts and the line", () => {
  need(planToday, "buildPlanDayToday");
  const today = "2026-12-18";
  const rows = [
    task({ id: "planToday", plan_day: today, due_at: EOD("2026-12-22") }),
    task({ id: "passed", plan_day: "2026-12-16", due_at: EOD("2026-12-23") }),
    task({ id: "undated", plan_day: "2026-12-17" }),
    task({ id: "dueAndPlanned", plan_day: today, due_at: EOD(today) }),
    task({ id: "dueToday", due_at: EOD(today) }),
    task({ id: "overduePlanned", plan_day: "2026-12-15", due_at: EOD("2026-12-17") }),
    task({ id: "future", plan_day: "2026-12-21", due_at: EOD("2026-12-22") }),
    task({ id: "done", status: "Done", plan_day: today }),
    task({ id: "parked", status: "Parked", plan_day: "2026-12-16" }),
  ];
  const result = planToday.buildPlanDayToday(rows, today, at(today, "14:00"));
  assert.deepEqual(result.tasks.map((row) => [row.id, row.rolled_from, row.due_today]), [
    ["planToday", null, false],
    ["passed", "2026-12-16", false],
    ["undated", "2026-12-17", false],
    ["dueAndPlanned", null, true],
  ]);
  assert.equal(result.count, 4);
  assert.equal(result.planned_ahead, 3);
  assert.equal(result.due_today, 2, "by the due date only");
  assert.equal(result.overdue, 1, "by the due date only");
  assert.equal(result.line, "2 due today · 3 planned ahead · 1 overdue");
});

await test("D4 work-intelligence snapshot: coreCounts (overdue, due soon, planned) are unchanged by plans; the planned-for-today group and line are separate", () => {
  need(snapshotModule, "buildWorkIntelligenceSnapshot");
  const now = at("2026-12-18", "10:00");
  const base = { user_id: "u", description: null, implementation_id: null, project_id: null, sprint_id: null, task_type: "Task", recurrence: null, estimate_source: "manual", needs_review: false, blocker: false, waiting_on: null, follow_up_at: null, stakeholder_mentions: [], tags: [], source_type: "manual", source_url: null, inbox_item_id: null, pinned_excerpt: null, pinned: false, created_at: "2026-12-10T14:00:00.000Z", updated_at: "2026-12-17T14:00:00.000Z", implementation: null, project: null, sprint: null };
  const make = (fields) => ({ ...base, ...task(fields) });
  const tasks = [
    make({ id: "overdue", plan_day: "2026-12-16", due_at: EOD("2026-12-17") }),
    make({ id: "dueToday", due_at: EOD("2026-12-18") }),
    make({ id: "planned", plan_day: "2026-12-18", due_at: EOD("2026-12-30") }),
    make({ id: "rolled", plan_day: "2026-12-16" }),
  ];
  const window = { requestedDate: "2026-12-18", since: "2026-12-18T05:00:00.000Z", dayStartIso: "2026-12-18T05:00:00.000Z", dayEndExclusiveIso: "2026-12-19T05:00:00.000Z", timezone: "America/New_York" };
  const build = (rows) => snapshotModule.buildWorkIntelligenceSnapshot({ now, window, tasks: rows, events: [], taskComments: [], currentSprint: null });
  const withPlans = build(tasks);
  const withoutPlans = build(tasks.map((row) => ({ ...row, plan_day: null })));
  assert.deepEqual(withPlans.coreCounts, withoutPlans.coreCounts, "plans never change the existing counts");
  assert.equal(withPlans.coreCounts.overdue, 1);
  assert.equal("planDayToday" in withPlans.coreCounts, false, "the counts object keeps its shape");
  assert.deepEqual(withPlans.planDayTodayTasks.map((row) => row.id), ["planned", "rolled"]);
  assert.equal(withPlans.planDayPlannedAhead, 2);
  assert.equal(withPlans.planDayLine, "1 due today · 2 planned ahead · 1 overdue");
  assert.deepEqual(withoutPlans.planDayTodayTasks, []);
});

// Fable P3-1: one overdue answer. The line's overdue is the digest's counts.overdue rule (the due
// instant, task-range isPastDue), so a task due at 9:00 AM today, read at 2:00 PM, is overdue in both
// and is not "due today" in the line; a task planned for today but already past its due time leaves the group.
await test("P3-1: the planned-for-today line's overdue equals the snapshot's overdue count (the due instant), also for a timed due earlier today", () => {
  need(snapshotModule, "buildWorkIntelligenceSnapshot");
  need(planToday, "buildPlanDayToday");
  const now = at("2026-12-18", "14:00");
  const base = { user_id: "u", description: null, implementation_id: null, project_id: null, sprint_id: null, task_type: "Task", recurrence: null, estimate_source: "manual", needs_review: false, blocker: false, waiting_on: null, follow_up_at: null, stakeholder_mentions: [], tags: [], source_type: "manual", source_url: null, inbox_item_id: null, pinned_excerpt: null, pinned: false, created_at: "2026-12-10T14:00:00.000Z", updated_at: "2026-12-17T14:00:00.000Z", implementation: null, project: null, sprint: null };
  const make = (fields) => ({ ...base, ...task(fields) });
  const tasks = [
    make({ id: "overdueYesterday", plan_day: "2026-12-16", due_at: EOD("2026-12-17") }),
    make({ id: "due9am", due_at: at("2026-12-18", "09:00").toISOString() }),
    make({ id: "plannedDue10am", plan_day: "2026-12-18", due_at: at("2026-12-18", "10:00").toISOString() }),
    make({ id: "dueTonight", due_at: EOD("2026-12-18") }),
    make({ id: "planned", plan_day: "2026-12-18", due_at: EOD("2026-12-30") }),
  ];
  const window = { requestedDate: "2026-12-18", since: "2026-12-18T05:00:00.000Z", dayStartIso: "2026-12-18T05:00:00.000Z", dayEndExclusiveIso: "2026-12-19T05:00:00.000Z", timezone: "America/New_York" };
  const snap = snapshotModule.buildWorkIntelligenceSnapshot({ now, window, tasks, events: [], taskComments: [], currentSprint: null });
  assert.equal(snap.coreCounts.overdue, 3, "the existing count: yesterday's, 9 AM's and 10 AM's due times have passed");
  assert.equal(snap.planDayLine, "1 due today · 1 planned ahead · 3 overdue", "the line says the same 3");
  assert.deepEqual(snap.planDayTodayTasks.map((row) => row.id), ["planned"], "a task past its due time is overdue, not planned for today");
  const direct = planToday.buildPlanDayToday(tasks, "2026-12-18", now);
  assert.equal(direct.overdue, snap.coreCounts.overdue);
  assert.equal(direct.due_today, 1);
  // Before 9 AM nothing of today's is overdue yet: both say 1.
  const early = planToday.buildPlanDayToday(tasks, "2026-12-18", at("2026-12-18", "08:00"));
  assert.equal(early.overdue, 1);
  assert.equal(early.due_today, 3);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
