#!/usr/bin/env node
// Today: past (and any non-current) weeks show the whole story (Brent 12/7:
// Week 49 said "nothing done" on every day though 32 tasks were Done that
// week). Offline (no database, network or browser).
// Run: npm run test:today-past-weeks
//
// What it pins:
//   1. Moved (pure, src/lib/today/week-history.ts): a task due on a day of the
//      week and moved since shows once, on its EARLIEST recorded due day, with
//      where it is due now; moved back = not shown; several moves = once; a
//      move whose first record is in another week stays out; a deleted or
//      out-of-scope task stays out; the brief's prior_due snapshot reads.
//   2. The week-history read (src/lib/today/week-history-queries.ts) over an
//      in-memory fake of the PostgREST builder, a Week 49 fixture: Done and
//      Missed by due day, Moved from the cascade log, the unblock record and
//      the brief, every read filtered by user, and Work / Personal / All
//      applied to all three.
//   3. The board's pieces: done lines for another week merge its history with
//      the board's own done list (no task open and done at once), Missed by
//      day, Moved by original day; late copies still land on a past week's
//      days; the current week takes nothing from history.
//   4. The route: GET /api/today/week-history (400 on a bad week_start, the
//      FamCal and actions keys refused, the filters it sends).
//   5. Rendered: the Missed / Moved lines (faded, open the task only, named
//      for a screen reader), and the whole current-week board rendered
//      byte-for-byte as origin/main 5d7b223 renders it
//      (scripts/fixtures/today-current-week.snapshot.html).
//   6. Wiring: WeekBoard fetches the history for other weeks only, re-reads
//      after a refresh, draws the copies after the late copies on weekdays and
//      the weekend, and the day list uses the same done lines.
//   7. Fix round 1 (Brent 12/7, "Yes, day finished" and "Yes, record moves"):
//      done lines sit on the day the task was FINISHED (its latest move into
//      Done in task_status_transitions), every week including the current one,
//      else on the due day; a task finished in another week than its due week
//      shows in the week it was finished; reopened + re-done = the latest Done;
//      re-done without a row = the due day. Moves: the 080 move log
//      (task_due_moves) makes plain and bulk moves show as Moved, chains start
//      at their real first day, the older records it also holds are dropped,
//      and a database without 080 still reads.
//   8. Fix round 2 (Brent 12/7, "Yes, once per week"): one Moved line per task
//      per week it was moved OUT OF, on the day its earliest move out of that
//      week left, "to <where it is due now>"; a task rolled forward week to
//      week shows in each week it passed through (Opus repro: Fri 27 Nov →
//      Mon 30 Nov → Mon 7 Dec shows in Week 48 AND Week 49); several moves
//      inside one week = one line; moved back = not drawn. 080: moved_at is
//      clock_timestamp().
//   9. Fix round 3 (Codex first review): the log write never waits (NOWAIT on
//      the log, lock_timeout 50ms otherwise) and keeps one row per task per
//      transaction (Codex's Mon 30 Nov → Fri 27 Nov → Thu 3 Dec in one save is
//      one line on Mon, none in Week 48); the done and missed reads read every
//      candidate before placement and apply the limit last (Codex: 200 tasks
//      finished in Week 48 no longer hide a fallback line), in two rounds of
//      parallel reads.
//  10. Fix round 4 (Brent 12/7, simplify): the log has no key to auth.users
//      (a held user row is never waited on) and gives up on any other lock
//      once per transaction (50 ms at most in all); 080 writes an install
//      marker and from then on the log is the only source of moves, so an
//      edit plus an unblock or a cascade in one save draws the date before
//      the save (Codex: Wed 2 Dec, not Mon 30 Nov); moves before 080 still
//      read from the older records, each once.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = path.resolve(process.env.TODAY_PAST_WEEKS_TEST_ROOT || process.cwd());
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const source = fs.readFileSync(fileURLToPath(url), "utf8");
      const output = ts.transpileModule(source, {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
        fileName: fileURLToPath(url),
      });
      return { format: "module", source: output.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const LEGACY_KEY = "test-legacy-key-pppppppppppppppp";
const ACTIONS_KEY = "test-actions-key-qqqqqqqqqqqqqqqq";
const FAMCAL_KEY = "test-famcal-key-rrrrrrrrrrrrrrrr";
const USER = "00000000-0000-4000-8000-000000000001";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.MISSION_CONTROL_API_KEY = LEGACY_KEY;
process.env.MISSION_CONTROL_ACTIONS_API_KEY = ACTIONS_KEY;
process.env.MISSION_CONTROL_FAMCAL_API_KEY = FAMCAL_KEY;
process.env.MISSION_CONTROL_USER_ID = USER;
process.env.DEPLOYMENT_ROLE = "main";

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${String(error?.stack ?? error?.message ?? error).split("\n").slice(0, 8).join("\n     ")}`);
  }
}
async function load(rel) {
  try {
    return await import(pathToFileURL(path.join(root, rel)).href);
  } catch (error) {
    console.log(`(${rel} did not load: ${String(error?.message ?? error).split("\n")[0]})`);
    return null;
  }
}
function need(mod, name) {
  assert.ok(mod, `${name} exists and loads`);
  return mod;
}

const history = await load("src/lib/today/week-history.ts");
const historyQueries = await load("src/lib/today/week-history-queries.ts");
const board = await load("src/lib/today/today-board.ts");
const cards = await load("src/components/today/cards/BoardTaskCard.tsx");
const { createElement: h } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");

// Week 49: Mon 30 Nov – Sun 6 Dec 2026 (EST, UTC-5). "Now" is Mon 7 Dec 2026, 10 AM ET (Week 50).
const WEEK49 = "2026-11-30";
const NOW = new Date("2026-12-07T15:00:00.000Z");
const endOf = (date) => need(board, "today-board").dueAtForBoardDay(date);
const at = (date, time = "12:00") => new Date(`${date}T${time}:00-05:00`).toISOString();
const id = (n) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OTHER_USER = "00000000-0000-4000-8000-000000000999";
const PERSONAL_PROJECT = { id: "p-home", name: "Home", tags: ["personal"], implementation_id: null };

const rawTask = (n, title, dueDate, extra = {}) => ({
  id: id(n), user_id: USER, title, description: null, implementation_id: null, project_id: null, section_id: null, sprint_id: null,
  status: "Planned", task_type: "Task", priority_score: 50, base_priority: 50, estimated_minutes: 30, actual_minutes: null,
  recurrence: null, recurring_template_id: null, is_recurring_template: false, latest_instance_id: null, last_generated_at: null,
  estimate_source: "default", start_at: null, due_at: dueDate ? endOf(dueDate) : null, needs_review: false, blocker: false, waiting_on: null,
  blocked_reason: null, follow_up_at: null, stakeholder_mentions: [], tags: [], source_type: "Manual", source_url: null,
  external_source_system: null, external_source_id: null, inbox_item_id: null, pinned_excerpt: null, pinned: false,
  owner: "brent", owner_label: null, status_line: null, unit_count: null, work_type: null, is_sample: false,
  due_change_id: null, parent_task_id: null, source_checklist_item_id: null, unblocked_at: null,
  created_at: "2026-10-01T12:00:00.000Z", updated_at: "2026-10-01T12:00:00.000Z",
  implementation: null, project: null, sprint: null, checklist_rows: [], step_tasks: [],
  ...extra,
});

// ── 1. Moved: the pure rule ───────────────────────────────────────────────

const rec = (task, oldDate, newDate, when, source = "cascade_root") => ({
  task_id: id(task), old_due_at: oldDate ? endOf(oldDate) : null, new_due_at: newDate ? endOf(newDate) : null, at: when, source,
});

await test("moved: a task moved several times inside one week shows once, on its earliest due day there, saying where it is due now", () => {
  const lib = need(history, "week-history");
  const records = [
    rec(1, "2026-12-02", "2026-12-04", at("2026-12-01"), "brief"), // Wed → Fri, the second move
    rec(1, "2026-11-30", "2026-12-02", at("2026-11-29"), "cascade_root"), // Mon → Wed, the first move
  ];
  const placed = lib.movedInWeek(records, new Map([[id(1), endOf("2026-12-11")]]), WEEK49);
  assert.deepEqual(placed.map((p) => [p.task_id, p.from_date, p.to_date, p.source]), [[id(1), "2026-11-30", "2026-12-11", "cascade_root"]]);
});

await test("moved: moved back to its original day = not shown; a task that came into this week from an earlier one and left again shows in both", () => {
  const lib = need(history, "week-history");
  const back = [rec(2, "2026-12-01", "2026-12-03", at("2026-11-30"), "cascade_move")];
  assert.deepEqual(lib.movedInWeek(back, new Map([[id(2), endOf("2026-12-01")]]), WEEK49), [], "moved Tue → Thu, then put back on Tue");
  const earlier = [rec(3, "2026-11-27", "2026-12-01", at("2026-11-26")), rec(3, "2026-12-01", "2026-12-14", at("2026-12-01"))];
  assert.deepEqual(
    lib.movedInWeek(earlier, new Map([[id(3), endOf("2026-12-14")]]), WEEK49).map((p) => [p.from_date, p.to_date]),
    [["2026-12-01", "2026-12-14"]],
    "Week 49: on Tue 1 Dec (the day it left this week), to where it is due now"
  );
  assert.deepEqual(
    lib.movedInWeek(earlier, new Map([[id(3), endOf("2026-12-14")]]), "2026-11-23").map((p) => [p.from_date, p.to_date]),
    [["2026-11-27", "2026-12-14"]],
    "Week 48: on Fri 27 Nov, also to where it is due now (not 'to Tue 1 Dec')"
  );
});

await test("moved: a task not in the current-due map (deleted, or out of the scope) and records without an old date are skipped; no date now = to_date null", () => {
  const lib = need(history, "week-history");
  const records = [rec(4, "2026-12-03", "2026-12-08", at("2026-12-02")), rec(5, null, "2026-12-08", at("2026-12-02")), rec(6, "2026-12-04", "2026-12-10", at("2026-12-03"))];
  const placed = lib.movedInWeek(records, new Map([[id(5), endOf("2026-12-08")], [id(6), null]]), WEEK49);
  assert.deepEqual(placed.map((p) => [p.task_id, p.from_date, p.to_date]), [[id(6), "2026-12-04", null]]);
});

await test("moved: the brief's prior_due snapshot (064) reads as records timed by acted_at; junk entries are dropped", () => {
  const lib = need(history, "week-history");
  const records = lib.briefPriorDueRecords({
    prior_due: [{ id: id(7), due_at: endOf("2026-12-01"), applied_due_at: endOf("2026-12-02") }, { id: id(8), due_at: null }, "junk", { due_at: endOf("2026-12-01") }],
    acted_at: at("2026-12-01", "16:30"),
    updated_at: at("2026-12-01", "17:00"),
  });
  assert.deepEqual(records, [{ task_id: id(7), old_due_at: endOf("2026-12-01"), new_due_at: endOf("2026-12-02"), at: at("2026-12-01", "16:30"), source: "brief" }]);
  assert.deepEqual(lib.briefPriorDueRecords({ prior_due: null, acted_at: null, updated_at: null }), []);
});

await test("week_start: any real day is taken to its Monday; anything else is null", () => {
  const lib = need(history, "week-history");
  assert.equal(lib.parseWeekStartParam("2026-12-03"), WEEK49);
  assert.equal(lib.parseWeekStartParam("2026-12-06"), WEEK49, "a Sunday belongs to the week before it");
  assert.equal(lib.parseWeekStartParam(WEEK49), WEEK49);
  for (const bad of ["2026-02-30", "2026-12-3", "", null, "1999-12-27", ["2026-12-01", "2026-12-02"]]) assert.equal(lib.parseWeekStartParam(bad), null, String(bad));
});

// ── 2. The week-history read over a fake PostgREST builder ────────────────

/** A small in-memory stand-in for the supabase-js query builder (the filters these reads use). */
function fakeClient(tables) {
  const calls = [];
  const cmp = (a, b) => {
    const ta = typeof a === "string" && /T\d\d:/.test(a) ? Date.parse(a) : NaN;
    const tb = typeof b === "string" && /T\d\d:/.test(b) ? Date.parse(b) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
    return a < b ? -1 : a > b ? 1 : 0;
  };
  function builder(table) {
    const filters = [];
    const orders = [];
    let max = Infinity;
    const call = { table, filters };
    calls.push(call);
    const api = {
      select() { return api; },
      eq(col, val) { filters.push(["eq", col, val]); return api; },
      gt(col, val) { filters.push(["gt", col, val]); return api; },
      gte(col, val) { filters.push(["gte", col, val]); return api; },
      lte(col, val) { filters.push(["lte", col, val]); return api; },
      in(col, vals) { filters.push(["in", col, vals]); return api; },
      not(col, op, val) { assert.equal(op, "is"); assert.equal(val, null); filters.push(["notnull", col]); return api; },
      order(col, opts) { orders.push([col, opts?.ascending !== false]); return api; },
      limit(n) { max = n; return api; },
      then(resolve, reject) {
        try {
          let rows = (tables[table] ?? []).filter((row) => filters.every(([op, col, val]) => {
            const v = row[col];
            if (op === "eq") return v === val;
            if (op === "gt") return v != null && cmp(v, val) > 0;
            if (op === "gte") return v != null && cmp(v, val) >= 0;
            if (op === "lte") return v != null && cmp(v, val) <= 0;
            if (op === "in") return val.includes(v);
            if (op === "notnull") return v !== null && v !== undefined;
            return false;
          }));
          for (const [col, asc] of [...orders].reverse()) rows = [...rows].sort((a, b) => (asc ? 1 : -1) * cmp(a[col], b[col]));
          resolve({ data: rows.slice(0, max), error: null });
        } catch (error) {
          reject(error);
        }
      },
    };
    return api;
  }
  return { client: { from: (table) => builder(table) }, calls };
}

// Week 49, Brent's kinds of day: done, late, missed, moved (work and personal).
const W49 = {
  tasks: [
    rawTask(1, "Send the Q4 export", "2026-11-30", { status: "Done" }),
    rawTask(2, "Book the dentist", "2026-12-02", { status: "Done", tags: ["personal"] }),
    rawTask(3, "Done before the week", "2026-11-27", { status: "Done" }),
    rawTask(4, "Daily standup notes", "2026-12-01", { status: "Missed", recurring_template_id: id(90) }),
    rawTask(5, "Water the plants", "2026-12-03", { status: "Missed", tags: ["personal"] }),
    rawTask(6, "Review the OnCore build", "2026-12-11"), // moved Mon 30 Nov → Wed 2 Dec (cascade) → Fri 11 Dec (brief)
    rawTask(7, "Draft the budget", "2026-12-01"), // moved Tue → Thu, then put back on Tue
    rawTask(8, "Garage shelves", "2026-12-07", { project_id: PERSONAL_PROJECT.id, project: PERSONAL_PROJECT }), // unblock moved Fri 4 Dec → Mon 7 Dec
    rawTask(9, "Moved from Week 48", "2026-12-14"), // Fri 27 Nov → Tue 1 Dec → Mon 14 Dec
    rawTask(10, "Chase the vendor", "2026-12-03"), // still open: a late copy, not history
    rawTask(11, "Dependent step", "2026-12-09"), // a cascade target: Thu 3 Dec → Wed 9 Dec
    rawTask(12, "Someone else's", "2026-12-01", { status: "Done", user_id: OTHER_USER }),
  ],
  task_date_cascades: [
    { id: "c1", user_id: USER, root_task_id: id(6), root_old_due_at: endOf("2026-11-30"), root_new_due_at: endOf("2026-12-02"), created_at: at("2026-11-29") },
    { id: "c2", user_id: USER, root_task_id: id(9), root_old_due_at: endOf("2026-11-27"), root_new_due_at: endOf("2026-12-01"), created_at: at("2026-11-26") },
    { id: "c3", user_id: USER, root_task_id: id(9), root_old_due_at: endOf("2026-12-01"), root_new_due_at: endOf("2026-12-14"), created_at: at("2026-12-01") },
    { id: "c4", user_id: USER, root_task_id: id(9), root_old_due_at: null, root_new_due_at: endOf("2026-12-01"), created_at: at("2026-11-20") },
    { id: "c9", user_id: OTHER_USER, root_task_id: id(12), root_old_due_at: endOf("2026-12-01"), root_new_due_at: endOf("2026-12-05"), created_at: at("2026-11-30") },
  ],
  task_date_cascade_moves: [
    { id: "m1", user_id: USER, task_id: id(7), old_due_at: endOf("2026-12-01"), new_due_at: endOf("2026-12-03"), created_at: at("2026-11-30") },
    { id: "m2", user_id: USER, task_id: id(11), old_due_at: endOf("2026-12-03"), new_due_at: endOf("2026-12-09"), created_at: at("2026-12-02") },
  ],
  task_unblocks: [
    { id: "u1", user_id: USER, task_id: id(8), prior_due_at: endOf("2026-12-04"), new_due_at: endOf("2026-12-07"), due_changed: true, unblocked_at: at("2026-12-07", "09:00") },
    { id: "u2", user_id: USER, task_id: id(10), prior_due_at: endOf("2026-12-03"), new_due_at: endOf("2026-12-03"), due_changed: false, unblocked_at: at("2026-12-03") },
  ],
  brief_items: [
    { id: "b1", user_id: USER, prior_due: [{ id: id(6), due_at: endOf("2026-12-02"), applied_due_at: endOf("2026-12-11") }], acted_at: at("2026-12-02", "16:30"), updated_at: at("2026-12-02", "16:30") },
    { id: "b2", user_id: USER, prior_due: null, acted_at: null, updated_at: at("2026-12-02") },
  ],
};

async function readWeek(scope) {
  const q = need(historyQueries, "week-history-queries");
  const fake = fakeClient(W49);
  const result = await q.queryWeekHistory(fake.client, USER, WEEK49, scope);
  return { result, calls: fake.calls };
}
const titles = (rows) => rows.map((row) => row.title).sort();

await test("week history (All): Done and Missed by due day in the week, Moved once on its original day, nothing of another user's", async () => {
  const { result } = await readWeek("all");
  assert.equal(result.week_start, WEEK49);
  assert.equal(result.week_end, "2026-12-06");
  assert.deepEqual(result.failed, []);
  assert.deepEqual(titles(result.done), ["Book the dentist", "Send the Q4 export"], "Done due 30 Nov – 6 Dec only (not 27 Nov, not another user's)");
  assert.deepEqual(titles(result.missed), ["Daily standup notes", "Water the plants"]);
  assert.deepEqual(
    result.moved.map((m) => [m.task.title, m.from_date, m.to_date]),
    [
      ["Review the OnCore build", "2026-11-30", "2026-12-11"],
      ["Moved from Week 48", "2026-12-01", "2026-12-14"],
      ["Dependent step", "2026-12-03", "2026-12-09"],
      ["Garage shelves", "2026-12-04", "2026-12-07"],
    ],
    "OnCore once on Mon (not again on Wed); Week 48's task on Tue, the day it left this week; Draft the budget (moved back) left out"
  );
});

await test("week history: Work / Personal / All applies to Done, Missed and Moved", async () => {
  const work = (await readWeek("work")).result;
  assert.deepEqual(titles(work.done), ["Send the Q4 export"]);
  assert.deepEqual(titles(work.missed), ["Daily standup notes"]);
  assert.deepEqual(titles(work.moved.map((m) => m.task)), ["Dependent step", "Moved from Week 48", "Review the OnCore build"]);
  const personal = (await readWeek("personal")).result;
  assert.deepEqual(titles(personal.done), ["Book the dentist"]);
  assert.deepEqual(titles(personal.missed), ["Water the plants"]);
  assert.deepEqual(titles(personal.moved.map((m) => m.task)), ["Garage shelves"], "personal by its project's tag");
});

await test("week history: every read is filtered by user; Done/Missed by status and the ET week's bounds", async () => {
  const { calls } = await readWeek("all");
  assert.ok(calls.length >= 8, "done, missed, three logs, brief, the candidates' logs and tasks");
  // fr4: the install marker is one row for everybody (when 080 started), no user data.
  for (const call of calls.filter((c) => c.table !== "task_due_moves_install")) assert.ok(call.filters.some(([op, col, val]) => op === "eq" && col === "user_id" && val === USER), `${call.table} filtered by user`);
  const statusReads = calls.filter((c) => c.table === "tasks" && c.filters.some(([op, col]) => op === "eq" && col === "status"));
  assert.deepEqual([...new Set(statusReads.map((c) => c.filters.find(([, col]) => col === "status")[2]))].sort(), ["Done", "Missed"], "each read paged to its empty page (fr3)");
  for (const call of statusReads) {
    assert.deepEqual(call.filters.find(([op, col]) => op === "gte" && col === "due_at")[2], "2026-11-30T05:00:00.000Z", "Mon 00:00 ET");
    assert.deepEqual(call.filters.find(([op, col]) => op === "lte" && col === "due_at")[2], "2026-12-07T04:59:59.999Z", "Sun 23:59:59.999 ET");
  }
});

await test("week history: a part that fails comes back in `failed`, the others still load", async () => {
  const q = need(historyQueries, "week-history-queries");
  const fake = fakeClient(W49);
  const client = { from: (table) => (table === "task_unblocks" ? { select: () => { throw new Error("down"); } } : fake.client.from(table)) };
  const errors = console.error;
  console.error = () => {};
  try {
    const result = await q.queryWeekHistory(client, USER, WEEK49, "all");
    assert.deepEqual(result.failed, ["moved"]);
    assert.equal(result.moved.length, 0);
    assert.equal(result.done.length, 2);
  } finally {
    console.error = errors;
  }
});

// ── 3. The board's pieces ─────────────────────────────────────────────────

await test("board: another week's done lines = the board's own done list + its history, each once, none that is open again", async () => {
  const lib = need(history, "week-history");
  const { result } = await readWeek("all");
  const justTicked = rawTask(20, "Ticked Done just now", "2026-12-03", { status: "Done" });
  const reopened = result.done.find((t) => t.title === "Book the dentist");
  const days = lib.weekHistoryDays({ weekStart: WEEK49, boardDone: [justTicked, result.done[0]], history: result, openIds: new Set([reopened.id]) });
  assert.deepEqual(titles(days.done), ["Send the Q4 export", "Ticked Done just now"], "the reopened task isn't a done line; the first done task once");
  assert.deepEqual(days.missedByDate.get("2026-12-01").map((t) => t.title), ["Daily standup notes"]);
  assert.deepEqual(days.missedByDate.get("2026-12-03").map((t) => t.title), ["Water the plants"]);
  assert.deepEqual(days.movedByDate.get("2026-11-30").map((m) => m.to_date), ["2026-12-11"]);
  assert.deepEqual(days.movedByDate.get("2026-12-02"), [], "not again on Wed");
});

await test("board: the current week takes nothing from history (its done list is the streamed one, untouched)", () => {
  const lib = need(history, "week-history");
  const boardDone = [rawTask(21, "Done this week", "2026-12-08", { status: "Done" })];
  const days = lib.weekHistoryDays({ weekStart: "2026-12-07", boardDone, history: null, openIds: new Set() });
  assert.equal(days.done, boardDone, "the same array");
  assert.ok([...days.missedByDate.values()].every((list) => list.length === 0));
  assert.ok([...days.movedByDate.values()].every((list) => list.length === 0));
});

await test("board: late copies still land on a past week's days (an open task due Thu 3 Dec is Overdue, with its copy on Thu)", () => {
  const lib = need(board, "today-board");
  const open = [rawTask(10, "Chase the vendor", "2026-12-03"), rawTask(30, "Due today", "2026-12-07")];
  const split = lib.splitTodayBoard({ tasks: open, waiting: [], todayDate: "2026-12-07", now: NOW });
  const copies = lib.lateCopiesByDay(split.overdue, WEEK49);
  assert.deepEqual(copies.get("2026-12-03").map((t) => t.title), ["Chase the vendor"]);
});

await test("labels: Missed and Moved say what happened and when, for a screen reader", () => {
  const lib = need(history, "week-history");
  assert.equal(lib.missedCopyLabel("Water the plants ", "2026-12-03"), "Water the plants: missed, was due Thu 3 Dec.");
  assert.equal(lib.movedToText("2026-12-11"), "to Fri 11 Dec");
  assert.equal(lib.movedToText(null), "no date now");
  assert.equal(lib.movedCopyLabel("Review", "2026-11-30", "2026-12-11"), "Review: moved to Fri 11 Dec (was due Mon 30 Nov).");
  assert.equal(lib.movedCopyLabel("Review", "2026-11-30", null), "Review: moved, no due date now (was due Mon 30 Nov).");
});

// ── 4. The route ──────────────────────────────────────────────────────────

const restUrls = [];
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input.url;
  restUrls.push(decodeURIComponent(url));
  return new Response("[]", { status: 200, headers: { "content-type": "application/json", "content-range": "0-0/0" } });
};
const routeMod = await load("src/app/api/today/week-history/route.ts");
const { NextRequest } = await import("next/server");
const get = (query, key = LEGACY_KEY) =>
  need(routeMod, "week-history route").GET(new NextRequest(`http://localhost/api/today/week-history${query}`, { headers: { "X-Mission-Control-Key": key } }));

await test("route: a bad or missing week_start is a 400 before any read", async () => {
  for (const query of ["", "?week_start=2026-13-01", "?week_start=soon", "?week_start=2026-12-01&week_start=2026-12-02"]) {
    restUrls.length = 0;
    const response = await get(query);
    assert.equal(response.status, 400, query);
    assert.equal(restUrls.filter((url) => url.includes("/rest/v1/")).length, 0, `${query}: no table read (the key check reads the user first)`);
  }
});

await test("route: the FamCal and actions keys are refused (personal-task routes / their allowlist only)", async () => {
  assert.equal((await get("?week_start=2026-12-01", FAMCAL_KEY)).status, 403);
  assert.equal((await get("?week_start=2026-12-01", ACTIONS_KEY)).status, 403);
});

await test("route: 200 with done / missed / moved; the reads carry the user, the Monday-based ET week and the statuses", async () => {
  restUrls.length = 0;
  const response = await get("?week_start=2026-12-03&scope=work");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["done", "failed", "missed", "moved", "week_end", "week_start"]);
  assert.equal(body.week_start, WEEK49);
  const taskReads = restUrls.filter((url) => url.includes("/rest/v1/tasks?"));
  assert.ok(taskReads.some((url) => url.includes("status=eq.Done") && url.includes("due_at=gte.2026-11-30T05:00:00.000Z") && url.includes("due_at=lte.2026-12-07T04:59:59.999Z")));
  assert.ok(taskReads.some((url) => url.includes("status=eq.Missed")));
  for (const table of ["task_date_cascades", "task_date_cascade_moves", "task_unblocks", "brief_items"]) {
    assert.ok(restUrls.some((url) => url.includes(`/rest/v1/${table}?`)), `${table} read`);
  }
  // fr4: the install marker is one row for everybody (when 080 started), no user data.
  for (const url of restUrls.filter((u) => u.includes("/rest/v1/") && !u.includes("/rest/v1/task_due_moves_install?"))) assert.ok(url.includes(`user_id=eq.${USER}`), `filtered by user: ${url.slice(0, 120)}`);
});

// ── 5. Rendered ───────────────────────────────────────────────────────────

const cardData = (extra = {}) => ({
  id: id(40), title: "Water the plants", tags: [], estimatedMinutes: 30, dueAt: endOf("2026-12-03"), dueState: "Overdue", status: "Missed",
  blocker: false, pinned: false, syncedToday: false, implementationName: null, squareInput: null, dependencyBlocked: false, updatedAt: null,
  unblockedAt: null, range: null, priorityScore: 50, projectName: null, waitingOn: null, followUpAt: null, isPersonal: false, needsReview: false,
  owner: "brent", ownerLabel: null, statusLine: null, ...extra,
});

await test("rendered: a Missed line and a Moved line are faded copies that only open the task (no Done, no Move to…, not draggable)", () => {
  const { HistoryCopy } = need(cards, "BoardTaskCard");
  assert.ok(HistoryCopy, "HistoryCopy is exported");
  const missed = renderToStaticMarkup(h(HistoryCopy, { task: cardData(), kind: "missed", label: "Water the plants: missed, was due Thu 3 Dec.", onOpen: () => {} }));
  assert.match(missed, /^<button type="button" class="tb-lc" data-copy="missed" data-task-open="e0000000-0000-4000-8000-000000000040"/);
  assert.match(missed, /aria-label="Water the plants: missed, was due Thu 3 Dec\."/);
  assert.match(missed, />Missed</);
  const moved = renderToStaticMarkup(h(HistoryCopy, { task: cardData({ title: "Review" }), kind: "moved", label: "Review: moved to Fri 11 Dec (was due Mon 30 Nov).", detail: "to Fri 11 Dec", onOpen: () => {} }));
  assert.match(moved, /data-copy="moved"/);
  assert.match(moved, />Moved</);
  assert.match(moved, /class="tb-lc-to" aria-hidden="true">to Fri 11 Dec</);
  for (const html of [missed, moved]) {
    assert.doesNotMatch(html, /Done|Move to|draggable/, "no actions");
  }
});

// The whole board for the CURRENT week, as Today renders it (Thu 5 Nov 2026, 3 PM ET), compared with the
// markup origin/main 5d7b223 renders for the same fixture (UPDATE_SNAPSHOT=1 rewrites it, only on purpose).
const SNAPSHOT = "scripts/fixtures/today-current-week.snapshot.html";
// baseline-redesign-v2 Slice A adds exactly one thing to the current board: a quiet link into the Today
// preview. The snapshots stay origin/main's markup; the link is checked to be there once, then set aside.
const TRY_LINK = '<span class="tb-try"><a href="/preview/today"><span class="tb-try-long">Try the new Today</span><span class="tb-try-short">New Today</span></a></span>';
function withoutTryLink(html) {
  assert.equal(html.split(TRY_LINK).length - 1, 1, "the board carries the one link into the Today preview");
  return html.replace(TRY_LINK, "");
}
async function renderCurrentWeek(extraDone = []) {
  const NOW_S4 = new Date("2026-11-05T20:00:00.000Z");
  const WeekBoardMod = need(await load("src/components/today/sections/WeekBoard.tsx"), "WeekBoard");
  const { TaskPanelProvider } = need(await load("src/components/tasks/panel/TaskPanelProvider.tsx"), "TaskPanelProvider");
  const { DateCascadeProvider } = need(await load("src/components/tasks/DateCascadeProvider.tsx"), "DateCascadeProvider");
  const { ToastProvider } = need(await load("src/components/ui/Toast.tsx"), "Toast");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
  const { SearchParamsContext, PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
  const noop = () => {};
  const router = { push: noop, replace: noop, refresh: noop, back: noop, forward: noop, prefetch: noop };
  const day = (n, title, date, extra) => rawTask(n, title, date, extra);
  const props = {
    weekBoardTasks: [
      day(50, "Open today A", "2026-11-05"),
      day(51, "Open Friday", "2026-11-06", { tags: ["personal"] }),
      day(52, "Open Sunday", "2026-11-08"),
      day(53, "Late from Monday", "2026-11-02"),
      day(54, "Late from last week", "2026-10-28"),
      day(55, "Range this week", "2026-11-06", { start_at: endOf("2026-11-03") }),
    ],
    waitingTasks: [day(56, "Waiting on Joe", "2026-11-04", { status: "Blocked/Waiting", waiting_on: "Joe" })],
    doneTasks: [day(57, "Done Monday", "2026-11-02", { status: "Done" }), day(58, "Done today", "2026-11-05", { status: "Done" }), ...extraDone],
    needsReviewCount: 2, syncedTaskIds: [], updatedAt: NOW_S4.toISOString(), hasError: false, mode: "work", meetings: [], meetingsFailed: false,
  };
  const RealDate = globalThis.Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      super(...(args.length === 0 ? [NOW_S4.getTime()] : args));
    }
    static now() {
      return NOW_S4.getTime();
    }
  }
  globalThis.Date = FixedDate;
  try {
    return renderToStaticMarkup(
      h(AppRouterContext.Provider, { value: router },
        h(PathnameContext.Provider, { value: "/" },
          h(SearchParamsContext.Provider, { value: new URLSearchParams("") },
            h(ToastProvider, null, h(DateCascadeProvider, null, h(TaskPanelProvider, { widths: { today: 500, tasks: 660, other: 560 } }, h(WeekBoardMod.WeekBoard, props))))
          )
        )
      )
    );
  } finally {
    globalThis.Date = RealDate;
  }
}

await test("rendered: the current week's whole board is byte-for-byte what origin/main renders (done, late, lane, weekend, rail)", async () => {
  const html = withoutTryLink(await renderCurrentWeek());
  if (process.env.UPDATE_SNAPSHOT === "1") fs.writeFileSync(path.join(root, SNAPSHOT), html);
  assert.ok(html.includes("Late from Monday") && html.includes("Done today") && html.includes("Range this week"), "the fixture drew");
  assert.doesNotMatch(html, /data-copy=|data-history/, "no missed / moved lines on the current week");
  assert.equal(html, read(SNAPSHOT), "same markup as origin/main 5d7b223");
});

// ── 6. Wiring ─────────────────────────────────────────────────────────────

await test("wiring: WeekBoard reads the history for other weeks only, by week and scope, again after a refresh", () => {
  const src = read("src/components/today/sections/WeekBoard.tsx");
  const effect = src.slice(src.indexOf("fetch(`/api/today/week-history?"), src.indexOf("fetch(`/api/today/week-history?") + 1600);
  assert.ok(src.includes("fetch(`/api/today/week-history?"), "the board fetches the history");
  const before = src.slice(0, src.indexOf("fetch(`/api/today/week-history?"));
  assert.match(before.slice(before.lastIndexOf("useEffect(")), /if \(isCurrentWeek\) return;/, "not for the current week");
  assert.match(before.slice(before.lastIndexOf("useEffect(")), /new URLSearchParams\(\{ week_start: selectedWeekStart, scope: mode \}\)/);
  assert.match(effect, /\}, \[historyVersion, isCurrentWeek, mode, selectedWeekEnd, selectedWeekStart\]\);/, "re-reads after a refresh (historyVersion)");
  assert.match(src, /setSeen\(\{ weekBoardTasks, waitingTasks, doneTasks \}\);\s*setHistoryVersion\(/, "fresh props bump the version");
  assert.match(src, /const shownHistory = isCurrentWeek \? null : weekHistory\[historyKey\] \?\? null;/);
});

await test("wiring: done lines, the day list and the day tabs use the same week's done list; copies follow the late copies (weekdays and weekend)", () => {
  const src = read("src/components/today/sections/WeekBoard.tsx");
  assert.match(src, /for \(const task of weekDone\) \{/, "done lines by day from weekDone");
  assert.match(src, /groupDayList\(\{ board: split\.board, overdue: split\.overdue, done: weekDone, day \}\)/);
  assert.match(src, /\{renderLateCopies\(column\.date\)\}\s*\{renderHistoryCopies\(column\.date\)\}/, "weekday: after the late copies, outside .tb-full");
  assert.match(src, /\{renderLateCopies\(date\)\}\s*\{renderHistoryCopies\(date\)\}/, "weekend: after the late copies");
  const render = src.slice(src.indexOf("const renderHistoryCopies"), src.indexOf("const weekendItems"));
  assert.doesNotMatch(render, /onDone|move=|draggable|canDrag/, "copies only open the task");
});

await test("css: missed / moved lines keep the late copy's look (dashed, faded) with their own tag colour; 12 px floor", () => {
  const css = read("src/components/today/today-board.css");
  assert.match(css, /\.tb-lc\[data-copy="missed"\] \.tb-lc-tag \{\s*color: var\(--tb-behind\);/);
  assert.match(css, /\.tb-lc\[data-copy="moved"\] \.tb-lc-tag \{\s*color: var\(--ink-3\);/);
  assert.match(css, /\.tb-lc-to \{\s*font: 400 12px/);
});

// ── 7. Fix round 1: done on the day finished; every due-date move recorded ──

const doneDay = await load("src/lib/today/done-day.ts");
const todayDay = await load("src/lib/today/today-day.ts");
const tr = (task, toStatus, when, fromStatus = null, n = 0) => ({
  id: `t${String(task).padStart(3, "0")}-${n}-${when}`, user_id: USER, task_id: id(task), from_status: fromStatus, to_status: toStatus, transitioned_at: when, created_at: when,
});

await test("done day (pure): the latest move into Done wins; left Done after it = unknown; no row = no entry; the line falls back to the due day", () => {
  const lib = need(doneDay, "done-day");
  const times = lib.finishTimesFromTransitions([
    tr(1, "Done", at("2026-11-25"), "In Progress", 1),
    tr(1, "Planned", at("2026-11-26"), "Done", 2),
    tr(1, "Done", at("2026-12-02", "16:00"), "Planned", 3), // reopened then re-done: the latest Done
    tr(2, "Done", at("2026-12-01"), "Planned", 1),
    tr(2, "In Progress", at("2026-12-02"), "Done", 2), // re-done since by a path that left no row: unknown
    tr(3, "In Progress", at("2026-12-01"), "Planned", 1), // never Done
  ]);
  assert.equal(times.get(id(1)), new Date(at("2026-12-02", "16:00")).toISOString());
  assert.equal(times.get(id(2)), null);
  assert.equal(times.has(id(3)), false);
  assert.equal(lib.doneDayOf({ due_at: endOf("2026-12-04"), finished_at: at("2026-11-30", "09:00") }), "2026-11-30", "the day it was finished");
  assert.equal(lib.doneDayOf({ due_at: endOf("2026-12-04"), finished_at: null }), "2026-12-04", "unknown: its due day");
  assert.equal(lib.doneDayOf({ due_at: endOf("2026-12-04") }), "2026-12-04", "no finish field: its due day");
  assert.equal(lib.doneDayOf({ due_at: null, finished_at: at("2026-12-01", "23:30") }), "2026-12-01", "ET day (23:30 ET is 04:30 UTC the next day)");
  assert.equal(lib.doneDayOf({ due_at: null, finished_at: null }), null);
});

// Week 49 and its neighbours, by finish time.
const FIN = {
  tasks: [
    rawTask(101, "Due Wed, finished Mon", "2026-12-02", { status: "Done" }),
    rawTask(102, "Due Week 48, finished Tue 1 Dec", "2026-11-27", { status: "Done" }),
    rawTask(103, "Due Thu, finished Week 50", "2026-12-03", { status: "Done" }),
    rawTask(104, "Reopened and re-done", "2026-11-20", { status: "Done" }),
    rawTask(105, "Reopened, still open", "2026-12-01", { status: "Planned" }),
    rawTask(106, "Done before the log (no row)", "2026-11-30", { status: "Done" }),
    rawTask(107, "Re-done with no row", "2026-12-04", { status: "Done" }),
    rawTask(108, "No due date, finished Fri", null, { status: "Done", tags: ["personal"] }),
    rawTask(109, "Someone else's finished", "2026-12-01", { status: "Done", user_id: OTHER_USER }),
  ],
  task_status_transitions: [
    tr(101, "Done", at("2026-11-30", "10:00"), "In Progress"),
    tr(102, "Done", at("2026-12-01", "15:00"), "Planned"),
    tr(103, "Done", at("2026-12-07", "09:00"), "Planned"),
    tr(104, "Done", at("2026-11-21"), "Planned", 1),
    tr(104, "In Progress", at("2026-11-24"), "Done", 2),
    tr(104, "Done", at("2026-12-03", "11:00"), "In Progress", 3),
    tr(105, "Done", at("2026-12-01", "10:00"), "Planned", 1),
    tr(105, "Planned", at("2026-12-01", "12:00"), "Done", 2),
    tr(107, "Done", at("2026-12-01", "10:00"), "Planned", 1),
    tr(107, "Planned", at("2026-12-02", "10:00"), "Done", 2),
    tr(108, "Done", at("2026-12-04", "17:00"), "Planned"),
    { ...tr(109, "Done", at("2026-12-01"), "Planned"), user_id: OTHER_USER },
  ],
};
const bounds = (weekStart) => need(historyQueries, "week-history-queries").weekBoundsOf(weekStart);
async function doneOf(weekStart, scope = "all", tables = FIN) {
  const q = need(await load("src/lib/today/queries.ts"), "queries");
  const fake = fakeClient(tables);
  const { start, end } = bounds(weekStart);
  return { rows: await q.queryWeekDoneTasks(fake.client, USER, start, end, scope), calls: fake.calls };
}
const placedDays = (rows) => Object.fromEntries(rows.map((task) => [task.title, need(doneDay, "done-day").doneDayOf(task)]));

await test("done read: lines sit on the day finished (incl. cross-week, reopen + re-done), else the due day; reopened-and-open is no line", async () => {
  const { rows } = await doneOf(WEEK49);
  assert.deepEqual(placedDays(rows), {
    "Due Wed, finished Mon": "2026-11-30",
    "Due Week 48, finished Tue 1 Dec": "2026-12-01",
    "Reopened and re-done": "2026-12-03",
    "Done before the log (no row)": "2026-11-30",
    "Re-done with no row": "2026-12-04",
    "No due date, finished Fri": "2026-12-04",
  });
  const byTitle = new Map(rows.map((task) => [task.title, task]));
  assert.equal(byTitle.get("Done before the log (no row)").finished_at, null, "fallback: finished_at null");
  assert.equal(byTitle.get("Re-done with no row").finished_at, null, "left Done after its last Done row: due day");
  assert.equal(byTitle.get("Due Wed, finished Mon").finished_at, new Date(at("2026-11-30", "10:00")).toISOString());
  assert.ok(!byTitle.has("Due Thu, finished Week 50"), "finished in Week 50: not a Week 49 line, though due in it");
  assert.ok(!byTitle.has("Reopened, still open"), "reopened and not done again: not a done line");
  assert.ok(!byTitle.has("Someone else's finished"));
});

await test("done read: a task finished in another week than its due week shows in the week it was finished, and only there", async () => {
  const w48 = (await doneOf("2026-11-23")).rows.map((task) => task.title);
  assert.ok(!w48.includes("Due Week 48, finished Tue 1 Dec"), "not in its due week");
  assert.ok(w48.includes("Done before the log (no row)") === false, "due Mon 30 Nov: Week 49");
  const w50 = (await doneOf("2026-12-07")).rows;
  assert.deepEqual(placedDays(w50), { "Due Thu, finished Week 50": "2026-12-07" }, "the current week uses the same rule");
});

await test("done read: Work / Personal / All, and every read (tasks and status rows) filtered by user", async () => {
  assert.deepEqual(Object.keys(placedDays((await doneOf(WEEK49, "personal")).rows)), ["No due date, finished Fri"]);
  assert.ok(!Object.keys(placedDays((await doneOf(WEEK49, "work")).rows)).includes("No due date, finished Fri"));
  const { calls } = await doneOf(WEEK49);
  assert.ok(calls.some((c) => c.table === "task_status_transitions"), "status rows read");
  // fr4: the install marker is one row for everybody (when 080 started), no user data.
  for (const call of calls.filter((c) => c.table !== "task_due_moves_install")) assert.ok(call.filters.some(([op, col, val]) => op === "eq" && col === "user_id" && val === USER), `${call.table} filtered by user`);
  const inWeek = calls.find((c) => c.table === "task_status_transitions" && c.filters.some(([op, col]) => op === "gte" && col === "transitioned_at"));
  assert.ok(inWeek.filters.some(([op, col, val]) => op === "eq" && col === "to_status" && val === "Done"));
  assert.equal(inWeek.filters.find(([op, col]) => op === "gte" && col === "transitioned_at")[2], "2026-11-30T05:00:00.000Z");
  assert.equal(inWeek.filters.find(([op, col]) => op === "lte" && col === "transitioned_at")[2], "2026-12-07T04:59:59.999Z");
});

await test("day list: a done task is in the list of the day it was finished, not its due day", () => {
  const lib = need(todayDay, "today-day");
  const task = rawTask(110, "Due Fri, finished Tue", "2026-12-04", { status: "Done", finished_at: at("2026-12-01", "14:00") });
  assert.deepEqual(lib.groupDayList({ board: [], overdue: [], done: [task], day: "2026-12-01" }).done.map((t) => t.title), ["Due Fri, finished Tue"]);
  assert.deepEqual(lib.groupDayList({ board: [], overdue: [], done: [task], day: "2026-12-04" }).done, []);
  const old = rawTask(111, "No finish time", "2026-12-04", { status: "Done" });
  assert.deepEqual(lib.groupDayList({ board: [], overdue: [], done: [old], day: "2026-12-04" }).done.map((t) => t.title), ["No finish time"]);
});

const SNAPSHOT_FINISHED = "scripts/fixtures/today-current-week-finished.snapshot.html";
await test("rendered: the current week puts done lines on the day finished (Tue for a task due Fri; Wed for one due last week); the rest is unchanged", async () => {
  const day = (n, title, date, extra) => rawTask(n, title, date, extra);
  const extra = [
    day(59, "Finished early", "2026-11-06", { status: "Done", finished_at: at("2026-11-03", "10:00") }),
    day(60, "Due last week, finished Wed", "2026-10-29", { status: "Done", finished_at: at("2026-11-04", "09:00") }),
  ];
  const html = withoutTryLink(await renderCurrentWeek(extra));
  if (process.env.UPDATE_SNAPSHOT === "1") fs.writeFileSync(path.join(root, SNAPSHOT_FINISHED), html);
  // A day: from its header ("Open Tuesday 3 Nov as a list") to the next day's header.
  const column = (name) => {
    const at0 = html.indexOf(`aria-label="Open ${name} as a list`);
    assert.ok(at0 >= 0, `column ${name}`);
    const next = html.indexOf('aria-label="Open ', at0 + 10);
    return html.slice(at0, next === -1 ? undefined : next);
  };
  assert.match(column("Tuesday 3 Nov"), /Finished early/, "on Tue, the day finished");
  assert.doesNotMatch(column("Friday 6 Nov"), /Finished early/, "not on Fri, its due day");
  assert.match(column("Wednesday 4 Nov"), /Due last week, finished Wed/);
  assert.equal(html, read(SNAPSHOT_FINISHED), "the deliberate snapshot (see the fix-round-1 handoff for the diff against 043c985)");
});

await test("wiring: the board and the day list place done lines with doneDayOf; Done on a card stamps finished_at now (today's line at once)", () => {
  const src = read("src/components/today/sections/WeekBoard.tsx");
  const loop = src.slice(src.indexOf("for (const task of weekDone) {"), src.indexOf("for (const task of weekDone) {") + 300);
  assert.match(loop, /const date = doneDayOf\(task\);/);
  assert.match(src, /setDone\(\(prev\) => \(prev\.some\(\(item\) => item\.id === taskId\) \? prev : \[\.\.\.prev, \{ \.\.\.task, status: "Done", finished_at: new Date\(\)\.toISOString\(\) \}\]\)\);/);
  assert.match(read("src/lib/today/today-day.ts"), /doneDayOf\(task\) === input\.day/);
  assert.match(read("src/components/today/sections/WeekBoardSection.tsx"), /queryWeekDoneTasks\(supabase, userId, week\.start, week\.end, mode\)/, "the current week uses the one shared read");
});

// Moves: the 080 log.
const mv = (n, task, oldDate, newDate, when, extra = {}) => ({
  id: `dm${String(n).padStart(3, "0")}`, user_id: USER, task_id: id(task), old_due_at: oldDate ? endOf(oldDate) : null, new_due_at: newDate ? endOf(newDate) : null, moved_at: when, source: "authenticated", ...extra,
});
const MOVES = {
  tasks: [
    rawTask(201, "Plain edit Mon to Thu", "2026-12-03"),
    rawTask(202, "Bulk A", "2026-12-08"),
    rawTask(203, "Bulk B", "2026-12-08", { tags: ["personal"] }),
    rawTask(204, "Bulk C", "2026-12-08"),
    rawTask(205, "Chain Mon, Tue, Thu", "2026-12-03"),
    rawTask(206, "Cascade, logged twice", "2026-12-09"),
    rawTask(207, "Moved and moved back", "2026-12-02"),
    rawTask(208, "Time only, same day", "2026-12-01"),
    rawTask(209, "Someone else's move", "2026-12-10", { user_id: OTHER_USER }),
  ],
  task_due_moves: [
    mv(1, 201, "2026-11-30", "2026-12-03", at("2026-11-30", "09:00")),
    mv(2, 202, "2026-12-01", "2026-12-08", at("2026-12-01", "17:00")),
    mv(3, 203, "2026-12-01", "2026-12-08", at("2026-12-01", "17:00")),
    mv(4, 204, "2026-12-02", "2026-12-08", at("2026-12-01", "17:00")),
    mv(5, 205, "2026-11-30", "2026-12-01", at("2026-11-29")),
    mv(6, 205, "2026-12-01", "2026-12-03", at("2026-11-30")),
    mv(7, 206, "2026-12-03", "2026-12-09", at("2026-12-02", "10:00")),
    mv(8, 207, "2026-12-02", "2026-12-04", at("2026-12-01")),
    mv(9, 207, "2026-12-04", "2026-12-02", at("2026-12-01", "15:00")),
    { ...mv(10, 208, null, null, at("2026-12-01")), old_due_at: new Date(at("2026-12-01", "09:00")).toISOString(), new_due_at: endOf("2026-12-01") },
    mv(11, 209, "2026-12-01", "2026-12-10", at("2026-12-01"), { user_id: OTHER_USER }),
    mv(12, 201, null, "2026-11-30", at("2026-11-20")), // a first date given to an undated task: not a move
  ],
  task_date_cascades: [
    { id: "c61", user_id: USER, root_task_id: id(206), root_old_due_at: endOf("2026-12-03"), root_new_due_at: endOf("2026-12-09"), created_at: at("2026-12-02", "10:00") },
  ],
  task_date_cascade_moves: [],
  task_unblocks: [],
  brief_items: [],
};
async function movedOf(scope = "all", tables = MOVES) {
  const fake = fakeClient(tables);
  const result = await need(historyQueries, "week-history-queries").queryWeekHistory(fake.client, USER, WEEK49, scope);
  return { result, calls: fake.calls, lines: result.moved.map((m) => [m.task.title, m.from_date, m.to_date, m.source]) };
}

await test("moved (080 log): a plain edit shows on the day it was moved from, saying where it is due now", async () => {
  const { lines, result } = await movedOf();
  assert.deepEqual(result.failed, []);
  assert.deepEqual(lines.filter(([title]) => title === "Plain edit Mon to Thu"), [["Plain edit Mon to Thu", "2026-11-30", "2026-12-03", "due_move"]]);
});

await test("moved (080 log): a bulk due set shows every task it moved (scope applies)", async () => {
  const all = (await movedOf()).lines.filter(([title]) => title.startsWith("Bulk"));
  assert.deepEqual(all, [["Bulk A", "2026-12-01", "2026-12-08", "due_move"], ["Bulk B", "2026-12-01", "2026-12-08", "due_move"], ["Bulk C", "2026-12-02", "2026-12-08", "due_move"]]);
  assert.deepEqual((await movedOf("work")).lines.filter(([title]) => title.startsWith("Bulk")).map(([title]) => title), ["Bulk A", "Bulk C"]);
  assert.deepEqual((await movedOf("personal")).lines.map(([title]) => title), ["Bulk B"]);
});

await test("moved (080 log): a chain starts at its real first day; moved back and same-day time edits are not drawn; another user's never", async () => {
  const { lines } = await movedOf();
  const titles = lines.map(([title]) => title);
  assert.deepEqual(lines.filter(([title]) => title.startsWith("Chain")), [["Chain Mon, Tue, Thu", "2026-11-30", "2026-12-03", "due_move"]], "once, on Mon (not Tue), to Thu");
  for (const gone of ["Moved and moved back", "Time only, same day", "Someone else's move"]) assert.ok(!titles.includes(gone), gone);
});

await test("moved: a cascade move logged by both the cascade log and 080 is one record (dedupe on read keeps the move log's)", async () => {
  const lib = need(history, "week-history");
  const cascade = { task_id: id(206), old_due_at: endOf("2026-12-03"), new_due_at: endOf("2026-12-09"), at: at("2026-12-02", "10:00"), source: "cascade_root" };
  const logged = { ...cascade, at: new Date(Date.parse(at("2026-12-02", "10:00")) - 3000).toISOString(), source: "due_move" };
  const brief = { task_id: id(206), old_due_at: endOf("2026-12-09").replace(".999Z", ".999+00:00"), new_due_at: endOf("2026-12-10"), at: at("2026-12-02", "16:00"), source: "brief" };
  const briefLogged = { ...brief, old_due_at: endOf("2026-12-09"), source: "due_move" };
  const older = { ...cascade, at: at("2026-11-20") }; // same pair weeks earlier (before 080): a different move, kept
  const kept = lib.dedupeDueChanges([cascade, logged, brief, briefLogged, older]);
  assert.deepEqual(kept.map((r) => [r.source, r.at]), [["due_move", logged.at], ["due_move", briefLogged.at], ["cascade_root", older.at]]);
  const { lines } = await movedOf();
  assert.deepEqual(lines.filter(([title]) => title.startsWith("Cascade")), [["Cascade, logged twice", "2026-12-03", "2026-12-09", "due_move"]]);
});

await test("moved: before 080 is applied (no task_due_moves table) the older records still read and nothing fails", async () => {
  const fake = fakeClient(W49);
  const client = {
    from: (table) =>
      table === "task_due_moves" || table === "task_due_moves_install"
        ? { select: () => { const err = { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` }; const q = { eq: () => q, gt: () => q, gte: () => q, lte: () => q, in: () => q, not: () => q, order: () => q, limit: () => Promise.resolve({ data: null, error: err }) }; return q; } }
        : fake.client.from(table),
  };
  const result = await need(historyQueries, "week-history-queries").queryWeekHistory(client, USER, WEEK49, "all");
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.moved.map((m) => m.task.title), ["Review the OnCore build", "Moved from Week 48", "Dependent step", "Garage shelves"]);
});

await test("moved: every date-change log is read by user and by old due in the week only (a task's moves out of other weeks can't change this week's line)", async () => {
  const { calls } = await movedOf();
  const reads = calls.filter((c) => c.table === "task_due_moves");
  for (const call of reads) {
    assert.ok(call.filters.some(([op, col, val]) => op === "eq" && col === "user_id" && val === USER));
    assert.ok(call.filters.some(([op, col]) => op === "notnull" && col === "old_due_at"));
  }
  const byWeek = reads.filter((c) => c.filters.some(([op, col]) => op === "gte" && col === "old_due_at"));
  assert.ok(reads.length >= 1 && byWeek.length === reads.length, "only the week's rows (keyset pages), no whole-history read by task");
  for (const table of ["task_due_moves", "task_date_cascade_moves", "task_date_cascades", "task_unblocks"]) {
    const logReads = calls.filter((c) => c.table === table);
    assert.ok(logReads.length >= 1, table);
    assert.ok(logReads.every((c) => !c.filters.some(([op]) => op === "in")), `${table}: no by-task read`);
  }
  assert.equal(byWeek[0].filters.find(([op, col]) => op === "gte" && col === "old_due_at")[2], "2026-11-30T05:00:00.000Z");
  assert.equal(byWeek[0].filters.find(([op, col]) => op === "lte" && col === "old_due_at")[2], "2026-12-07T04:59:59.999Z");
});

await test("migration 080: one AFTER UPDATE OF due_at trigger, only on a real change, guarded, owner-only and append-only, with its rollback", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql");
  assert.match(sql, /CREATE TRIGGER trg_tasks_due_moves\s+AFTER UPDATE OF due_at ON tasks\s+FOR EACH ROW\s+WHEN \(OLD\.due_at IS DISTINCT FROM NEW\.due_at\)/);
  assert.doesNotMatch(sql, /AFTER INSERT|BEFORE INSERT|INSERT OR UPDATE/, "never on inserts");
  assert.match(sql, /EXCEPTION WHEN OTHERS THEN\s+(?:IF SQLSTATE = '55P03' THEN\s+PERFORM set_config\('task_due_moves\.lock_failed', 'on', true\);\s+END IF;\s+)?RAISE WARNING/, "a failed insert never fails the update");
  assert.match(sql, /SECURITY DEFINER\s+SET search_path = public, pg_temp/);
  assert.match(sql, /FOR SELECT USING \(\(SELECT auth\.uid\(\)\) = user_id\)/);
  assert.match(sql, /FOR INSERT WITH CHECK \(false\)/);
  assert.match(sql, /FOR UPDATE USING \(false\) WITH CHECK \(false\)/);
  assert.match(sql, /FOR DELETE USING \(false\)/);
  assert.match(sql, /GRANT SELECT ON task_due_moves TO authenticated, service_role;/);
  assert.match(sql, /ON task_due_moves\(task_id, moved_at\)/);
  assert.match(sql, /ON task_due_moves\(user_id, moved_at\)/);
  const down = read("supabase/rollbacks/080_task_due_moves.down.sql");
  for (const drop of ["DROP TRIGGER IF EXISTS trg_tasks_due_moves ON tasks;", "DROP FUNCTION IF EXISTS task_due_moves_record();", "DROP TABLE IF EXISTS task_due_moves;"]) assert.ok(down.includes(drop), drop);
});

// ── 8. Fix round 2: one Moved line per week moved out of (Brent 12/7, "Yes, once per week") ──

const WEEK48 = "2026-11-23";
const WEEK50 = "2026-12-07";
const WEEK51 = "2026-12-14";
async function linesFor(tables, weekStart, scope = "all") {
  const result = await need(historyQueries, "week-history-queries").queryWeekHistory(fakeClient(tables).client, USER, weekStart, scope);
  assert.deepEqual(result.failed, []);
  return result.moved.map((m) => [m.task.title, m.from_date, m.to_date]);
}

await test("fr2 chain (Opus repro): Fri 27 Nov → Mon 30 Nov → Mon 7 Dec: Week 48 and Week 49 each show one line, both 'to 7 Dec'; Week 50 none", async () => {
  const lib = need(history, "week-history");
  const records = [rec(301, "2026-11-27", "2026-11-30", at("2026-11-27", "09:00"), "due_move"), rec(301, "2026-11-30", "2026-12-07", at("2026-11-30", "09:00"), "due_move")];
  const now = new Map([[id(301), endOf("2026-12-07")]]);
  const pick = (week) => lib.movedInWeek(records, now, week).map((p) => [p.from_date, p.to_date, lib.movedToText(p.to_date)]);
  assert.deepEqual(pick(WEEK48), [["2026-11-27", "2026-12-07", "to Mon 7 Dec"]]);
  assert.deepEqual(pick(WEEK49), [["2026-11-30", "2026-12-07", "to Mon 7 Dec"]], "Week 49's Monday: it was due there and moved off it");
  assert.deepEqual(pick(WEEK50), [], "due on Mon 7 Dec now: not moved out of Week 50");
  // The same through the week-history read (080 log rows).
  const tables = { ...MOVES, tasks: [rawTask(301, "Rolled forward", "2026-12-07")], task_due_moves: [mv(301, 301, "2026-11-27", "2026-11-30", at("2026-11-27", "09:00")), mv(302, 301, "2026-11-30", "2026-12-07", at("2026-11-30", "09:00"))], task_date_cascades: [] };
  assert.deepEqual(await linesFor(tables, WEEK48), [["Rolled forward", "2026-11-27", "2026-12-07"]]);
  assert.deepEqual(await linesFor(tables, WEEK49), [["Rolled forward", "2026-11-30", "2026-12-07"]]);
  assert.deepEqual(await linesFor(tables, WEEK50), []);
});

await test("fr2 three-week roll: Wed 25 Nov → Wed 2 Dec → Fri 4 Dec → Wed 9 Dec → Thu 17 Dec: one line in each of Weeks 48, 49, 50 (Week 49's on Wed, not Fri), all 'to Thu 17 Dec'", async () => {
  const hops = [["2026-11-25", "2026-12-02", "2026-11-24"], ["2026-12-02", "2026-12-04", "2026-12-01"], ["2026-12-04", "2026-12-09", "2026-12-03"], ["2026-12-09", "2026-12-17", "2026-12-08"]];
  const tables = {
    ...MOVES,
    tasks: [rawTask(310, "Rolled three weeks", "2026-12-17")],
    task_due_moves: hops.map(([from, to, when], index) => mv(310 + index, 310, from, to, at(when, "10:00"))),
    task_date_cascades: [],
  };
  assert.deepEqual(await linesFor(tables, WEEK48), [["Rolled three weeks", "2026-11-25", "2026-12-17"]]);
  assert.deepEqual(await linesFor(tables, WEEK49), [["Rolled three weeks", "2026-12-02", "2026-12-17"]], "two hops in Week 49 = one line, on the day it first left");
  assert.deepEqual(await linesFor(tables, WEEK50), [["Rolled three weeks", "2026-12-09", "2026-12-17"]]);
  assert.deepEqual(await linesFor(tables, WEEK51), [], "due in Week 51 now");
  // Mixed sources: an older (pre-080) cascade record for the first hop, the move log for the rest.
  const mixed = { ...tables, task_due_moves: tables.task_due_moves.slice(1), task_date_cascades: [{ id: "c310", user_id: USER, root_task_id: id(310), root_old_due_at: endOf("2026-11-25"), root_new_due_at: endOf("2026-12-02"), created_at: at("2026-11-24", "10:00") }] };
  assert.deepEqual(await linesFor(mixed, WEEK48), [["Rolled three weeks", "2026-11-25", "2026-12-17"]]);
  assert.deepEqual(await linesFor(mixed, WEEK49), [["Rolled three weeks", "2026-12-02", "2026-12-17"]]);
});

await test("fr2 moved back in the same week = not drawn there (Mon → Wed → Fri → Mon; and one that came in from Week 48 and was put back on Mon), still drawn in the week it left", async () => {
  const lib = need(history, "week-history");
  const loop = [rec(320, "2026-11-30", "2026-12-02", at("2026-11-29"), "due_move"), rec(320, "2026-12-02", "2026-12-04", at("2026-12-01"), "due_move"), rec(320, "2026-12-04", "2026-11-30", at("2026-12-03"), "due_move")];
  assert.deepEqual(lib.movedInWeek(loop, new Map([[id(320), endOf("2026-11-30")]]), WEEK49), [], "due Mon again: no line on Mon, Wed or Fri");
  const cameIn = [rec(321, "2026-11-27", "2026-11-30", at("2026-11-26"), "due_move"), rec(321, "2026-11-30", "2026-12-02", at("2026-11-30"), "due_move"), rec(321, "2026-12-02", "2026-11-30", at("2026-12-01"), "due_move")];
  const now = new Map([[id(321), endOf("2026-11-30")]]);
  assert.deepEqual(lib.movedInWeek(cameIn, now, WEEK49), [], "Week 49: back on Mon 30 Nov");
  assert.deepEqual(lib.movedInWeek(cameIn, now, WEEK48).map((p) => [p.from_date, p.to_date]), [["2026-11-27", "2026-11-30"]], "Week 48: it did leave Fri 27 Nov");
  // Two records at the same instant (pre-fix 080 stamped both moves of one transaction alike): the earlier old due wins the tie, as before.
  const tie = [rec(322, "2026-12-02", "2026-11-30", at("2026-12-01"), "due_move"), rec(322, "2026-11-30", "2026-12-02", at("2026-12-01"), "due_move")];
  assert.equal(lib.movedInWeek(tie, new Map([[id(322), endOf("2026-12-04")]]), WEEK49)[0]?.from_date, "2026-11-30");
});

await test("fr2 two moves in one transaction: records apart only in microseconds (as PostgREST sends clock_timestamp) keep their order; Wed → Mon → Wed is not drawn, Wed → Mon → Fri is on Wed", () => {
  const lib = need(history, "week-history");
  assert.equal(lib.recordTimeMicros("2026-12-01T17:00:00.123456+00:00") - lib.recordTimeMicros("2026-12-01T17:00:00.123455+00:00"), 1);
  assert.equal(lib.recordTimeMicros("2026-12-01T17:00:00.1+00:00"), Date.parse("2026-12-01T17:00:00.100Z") * 1000);
  assert.equal(lib.recordTimeMicros("2026-12-01T17:00:00Z"), Date.parse("2026-12-01T17:00:00Z") * 1000);
  const t1 = "2026-12-01T17:00:00.123401+00:00";
  const t2 = "2026-12-01T17:00:00.123987+00:00"; // same millisecond
  const back = [{ task_id: id(330), old_due_at: endOf("2026-11-30"), new_due_at: endOf("2026-12-02"), at: t2, source: "due_move" }, { task_id: id(330), old_due_at: endOf("2026-12-02"), new_due_at: endOf("2026-11-30"), at: t1, source: "due_move" }];
  assert.deepEqual(lib.movedInWeek(back, new Map([[id(330), endOf("2026-12-02")]]), WEEK49), [], "Wed → Mon → Wed in one transaction: back on Wed");
  const on = [{ ...back[0], new_due_at: endOf("2026-12-04") }, back[1]];
  assert.deepEqual(lib.movedInWeek(on, new Map([[id(330), endOf("2026-12-04")]]), WEEK49).map((p) => [p.from_date, p.to_date]), [["2026-12-02", "2026-12-04"]]);
});

await test("fr2 migration 080: moved_at defaults to clock_timestamp() (also on a log an earlier draft made); the trigger function sets its own lock_timeout, guard kept", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql");
  assert.match(sql, /moved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp\(\),/);
  assert.doesNotMatch(sql, /DEFAULT now\(\)/);
  assert.match(sql, /ALTER TABLE task_due_moves ALTER COLUMN moved_at SET DEFAULT clock_timestamp\(\);/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION task_due_moves_record\(\)\s+RETURNS trigger\s+LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = public, pg_temp\s+SET lock_timeout = '\w+'\s+AS \$\$/);
  assert.match(sql, /EXCEPTION WHEN OTHERS THEN\s+(?:IF SQLSTATE = '55P03' THEN\s+PERFORM set_config\('task_due_moves\.lock_failed', 'on', true\);\s+END IF;\s+)?RAISE WARNING 'task_due_moves: due-date move of task % not recorded \(SQLSTATE %\)'/);
});

// ── 9. Fix round 3 (Codex first review of f6e59ae: F1 P1, F2 P2, F3 P2) ──

await test("fr3 F1 migration 080: the log write never waits: ROW EXCLUSIVE NOWAIT on the log first, lock_timeout 50ms for any other lock, all inside the guard", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql");
  assert.match(sql, /SECURITY DEFINER\s+SET search_path = public, pg_temp\s+SET lock_timeout = '50ms'\s+AS \$\$/, "50 ms, far under any statement_timeout (a cancel can't be caught)");
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION task_due_moves_record()"), sql.indexOf("COMMENT ON FUNCTION task_due_moves_record()"));
  const guard = fn.slice(fn.lastIndexOf("  BEGIN\n"));
  assert.match(guard, /^  BEGIN\n(?:\s*--[^\n]*\n)*\s*LOCK TABLE task_due_moves IN ROW EXCLUSIVE MODE NOWAIT;/, "the NOWAIT lock is the guard's first statement");
  assert.ok(guard.indexOf("NOWAIT") < guard.indexOf("UPDATE task_due_moves") && guard.indexOf("UPDATE task_due_moves") < guard.indexOf("INSERT INTO task_due_moves"), "before any write to the log");
  assert.match(guard, /EXCEPTION WHEN OTHERS THEN\s+(?:IF SQLSTATE = '55P03' THEN\s+PERFORM set_config\('task_due_moves\.lock_failed', 'on', true\);\s+END IF;\s+)?RAISE WARNING 'task_due_moves: due-date move of task % not recorded \(SQLSTATE %\)', NEW\.id, SQLSTATE;\s+END;\s+RETURN NULL;/);
  assert.doesNotMatch(fn, /lock_timeout = '1s'/);
});

await test("fr3 F3 migration 080: one row per task per transaction (xact_id): a later move in the same transaction carries the row on; back to where it began deletes it", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql");
  assert.match(sql, /xact_id BIGINT NOT NULL DEFAULT \(pg_current_xact_id\(\)::text::bigint\)\n\);/, "the column, in CREATE TABLE");
  assert.match(sql, /ALTER TABLE task_due_moves ADD COLUMN IF NOT EXISTS xact_id BIGINT NOT NULL DEFAULT \(pg_current_xact_id\(\)::text::bigint\);/, "and on a log an earlier draft made");
  assert.match(sql, /UPDATE task_due_moves SET new_due_at = NEW\.due_at\s+WHERE task_id = NEW\.id AND xact_id = v_xact\s+RETURNING id, old_due_at INTO v_row, v_first_old;/);
  assert.match(sql, /IF v_row IS NULL THEN\s+INSERT INTO task_due_moves \(user_id, task_id, old_due_at, new_due_at, source, xact_id\)\s+VALUES \(NEW\.user_id, NEW\.id, OLD\.due_at, NEW\.due_at, v_source, v_xact\);\s+ELSIF v_first_old IS NOT DISTINCT FROM NEW\.due_at THEN\s+DELETE FROM task_due_moves WHERE id = v_row;\s+END IF;/);
  const types = read("src/types/supabase.generated.ts");
  const block = types.slice(types.indexOf("      task_due_moves: {"), types.indexOf("        Relationships:", types.indexOf("      task_due_moves: {")));
  assert.equal((block.match(/xact_id\??: number/g) || []).length, 3, "Row, Insert, Update");
});

await test("fr3 F3 (Codex case): Mon 30 Nov → Fri 27 Nov → Thu 3 Dec in ONE transaction is one log row (Mon 30 Nov → Thu 3 Dec): one Moved line on Mon 30 Nov 'to Thu 3 Dec', nothing in Week 48", async () => {
  // The row 080 now writes for that transaction (the DB suite proves the trigger writes exactly this).
  const tables = { ...MOVES, tasks: [rawTask(401, "Back then forward", "2026-12-03")], task_due_moves: [mv(401, 401, "2026-11-30", "2026-12-03", "2026-12-01T17:00:00.123401+00:00")], task_date_cascades: [] };
  assert.deepEqual(await linesFor(tables, WEEK49), [["Back then forward", "2026-11-30", "2026-12-03"]]);
  assert.deepEqual(await linesFor(tables, WEEK48), [], "Fri 27 Nov was its date only inside that one save");
  // Made as two separate saves, it really was due Fri 27 Nov in between, so Week 48 shows it too (once per week, Brent 12/7).
  const lib = need(history, "week-history");
  const two = [rec(402, "2026-11-30", "2026-11-27", at("2026-12-01", "09:00"), "due_move"), rec(402, "2026-11-27", "2026-12-03", at("2026-12-01", "10:00"), "due_move")];
  const now = new Map([[id(402), endOf("2026-12-03")]]);
  assert.deepEqual(lib.movedInWeek(two, now, WEEK49).map((p) => [p.from_date, p.to_date]), [["2026-11-30", "2026-12-03"]]);
  assert.deepEqual(lib.movedInWeek(two, now, WEEK48).map((p) => [p.from_date, p.to_date]), [["2026-11-27", "2026-12-03"]]);
});

// F2: every candidate is read before placement; the limit applies after finish-week placement and the scope.
const doneN = (n, title, due, extra = {}) => rawTask(n, title, due, { status: "Done", ...extra });
async function doneRows(tables, weekStart, scope = "all", limit) {
  const q = need(await load("src/lib/today/queries.ts"), "queries");
  const { start, end } = bounds(weekStart);
  return q.queryWeekDoneTasks(fakeClient(tables).client, USER, start, end, scope, ...(limit === undefined ? [] : [limit]));
}

await test("fr3 F2 (Codex repro): 200 Done tasks due Mon 30 Nov but finished in Week 48, then one due Fri 4 Dec with no Done row: Week 49 shows the Friday task (was [])", async () => {
  const tasks = [];
  const rows = [];
  for (let n = 0; n < 200; n += 1) {
    tasks.push(doneN(1000 + n, `Finished early ${n}`, "2026-11-30"));
    rows.push(tr(1000 + n, "Done", at("2026-11-27", "10:00"), "Planned"));
  }
  tasks.push(doneN(1300, "Due Fri, no Done row", "2026-12-04"));
  const tables = { tasks, task_status_transitions: rows };
  assert.deepEqual((await doneRows(tables, WEEK49)).map((t) => t.title), ["Due Fri, no Done row"]);
  const w48 = await doneRows(tables, WEEK48);
  assert.equal(w48.length, 200, "the 200 are Week 48 lines (finished there)");
  assert.ok(w48.every((t) => t.title.startsWith("Finished early")));
});

await test("fr3 F2: a caller's limit applies after placement (limit 1: the fallback line, not the task finished elsewhere) and after the scope (Work past 1000 Personal tasks)", async () => {
  const small = { tasks: [doneN(1401, "Due Mon, finished Week 48", "2026-11-30"), doneN(1402, "Due Fri, no row", "2026-12-04")], task_status_transitions: [tr(1401, "Done", at("2026-11-26"), "Planned")] };
  assert.deepEqual((await doneRows(small, WEEK49, "all", 1)).map((t) => t.title), ["Due Fri, no row"]);
  const tasks = [];
  for (let n = 0; n < 1000; n += 1) tasks.push(doneN(2000 + n, `Home ${n}`, "2026-11-30", { tags: ["personal"] }));
  tasks.push(doneN(3500, "Work task Fri", "2026-12-04"));
  const big = { tasks, task_status_transitions: [] };
  assert.deepEqual((await doneRows(big, WEEK49, "work")).map((t) => t.title), ["Work task Fri"], "was [] behind the 1000 Personal tasks");
  const personal = await doneRows(big, WEEK49, "personal");
  assert.equal(personal.length, 200, "Personal: the default limit of 200, after the scope");
  assert.equal(personal[0].title, "Home 0");
  const all = await doneRows(big, WEEK49, "all", 1001);
  assert.equal(all.length, 1001);
  assert.equal(all[1000].title, "Work task Fri", "in board order: due time, then id");
});

await test("fr3 F2 sweep: the Missed read takes its limit after the scope too (Work past 1000 Personal Missed tasks); order is due time, then id", async () => {
  const q = need(await load("src/lib/today/queries.ts"), "queries");
  const tasks = [];
  for (let n = 0; n < 1000; n += 1) tasks.push(rawTask(4000 + n, `Home missed ${n}`, "2026-12-01", { status: "Missed", tags: ["personal"] }));
  tasks.push(rawTask(5500, "Work missed Thu", "2026-12-03", { status: "Missed" }));
  tasks.push(rawTask(3999, "Work missed Wed", "2026-12-02", { status: "Missed" }));
  const { start, end } = bounds(WEEK49);
  const client = fakeClient({ tasks }).client;
  assert.deepEqual((await q.queryWeekMissedTasks(client, USER, start, end, "work")).map((t) => t.title), ["Work missed Wed", "Work missed Thu"]);
  const all = await q.queryWeekMissedTasks(client, USER, start, end, "all");
  assert.equal(all.length, 200);
  assert.equal(all[0].title, "Home missed 0");
});

/** A fake whose requests resolve in rounds: every request made before the event loop turns is one round (what can run in parallel). */
function roundsClient(tables) {
  const fake = fakeClient(tables);
  let round = 0;
  let pending = [];
  const flush = () => {
    round += 1;
    const batch = pending;
    pending = [];
    for (const run of batch) run(round);
  };
  return {
    calls: fake.calls,
    rounds: () => round,
    client: {
      from(table) {
        const builder = fake.client.from(table);
        const call = fake.calls[fake.calls.length - 1];
        const original = builder.then;
        builder.then = (resolve, reject) => {
          if (pending.length === 0) setImmediate(flush);
          pending.push((n) => {
            call.round = n;
            original.call(builder, resolve, reject);
          });
        };
        return builder;
      },
    },
  };
}

await test("fr3 F2 round trips: the done read is two rounds of parallel reads (each paged to its empty page): 4 in a row for a normal week, was 6", async () => {
  const q = need(await load("src/lib/today/queries.ts"), "queries");
  const fake = roundsClient(FIN);
  const { start, end } = bounds(WEEK49);
  const rows = await q.queryWeekDoneTasks(fake.client, USER, start, end, "all");
  assert.equal(rows.length, 6);
  assert.ok(fake.rounds() <= 4, `sequential rounds: ${fake.rounds()}`);
  const round = (table, pred) => fake.calls.filter((c) => c.table === table && pred(c)).map((c) => c.round);
  const dueRounds = round("tasks", (c) => c.filters.some(([op, col]) => op === "gte" && col === "due_at"));
  const finishedRounds = round("task_status_transitions", (c) => c.filters.some(([op, col]) => op === "gte" && col === "transitioned_at"));
  assert.equal(dueRounds[0], 1, "the due-in-week read starts in round 1");
  assert.equal(finishedRounds[0], 1, "with the week's Done rows, in parallel");
});

await test("fr3 F2: a normal week's done lines are unchanged (FIN: same tasks, same order as before this round)", async () => {
  const { rows } = await doneOf(WEEK49);
  assert.deepEqual(rows.map((t) => t.title), [
    "Reopened and re-done",
    "Due Week 48, finished Tue 1 Dec",
    "Done before the log (no row)",
    "Due Wed, finished Mon",
    "Re-done with no row",
    "No due date, finished Fri",
  ]);
});

// ── 10. Fix round 4 (Brent 12/7, "yes start the fix round": simplify the move log) ──

const fnOf = (sql) => sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION task_due_moves_record()"), sql.indexOf("COMMENT ON FUNCTION task_due_moves_record()"));

await test("fr4 1 migration 080: the log waits on nothing outside its table: no foreign key to auth.users (dropped on an earlier draft's copy too), the task key only; NOWAIT on the log kept", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql");
  assert.doesNotMatch(sql.replace(/^\s*--.*$/gm, ""), /REFERENCES auth\.users/, "no key to auth.users (a held user row was waited on, 50 ms per task)");
  assert.match(sql, /\n  user_id UUID NOT NULL,\n/);
  assert.match(sql, /task_id UUID NOT NULL REFERENCES tasks\(id\) ON DELETE CASCADE,/, "a deleted task still takes its rows");
  assert.match(sql, /ALTER TABLE task_due_moves DROP CONSTRAINT IF EXISTS task_due_moves_user_id_fkey;/);
  const guard = fnOf(sql).slice(fnOf(sql).lastIndexOf("  BEGIN\n"));
  assert.match(guard, /^  BEGIN\n(?:\s*--[^\n]*\n)*\s*LOCK TABLE task_due_moves IN ROW EXCLUSIVE MODE NOWAIT;/, "NOWAIT on the log is still the guard's first statement");
  assert.doesNotMatch(fnOf(sql), /auth\.users/, "and no lock taken on the user's row instead");
});

await test("fr4 1 migration 080: any other lock is given up on once per transaction: after a 55P03 the rest of that transaction's moves are skipped (WARNING, no wait), so a bulk UPDATE waits 50 ms at most in all", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql");
  const fn = fnOf(sql);
  assert.match(fn, /SET lock_timeout = '50ms'/);
  assert.match(fn, /IF current_setting\('task_due_moves\.lock_failed', true\) = 'on' THEN\s+RAISE WARNING 'task_due_moves: due-date move of task % not recorded \(SQLSTATE 55P03\)', NEW\.id;\s+RETURN NULL;\s+END IF;/);
  assert.ok(fn.indexOf("task_due_moves.lock_failed") < fn.indexOf("LOCK TABLE task_due_moves"), "checked before any lock is asked for");
  assert.match(fn, /EXCEPTION WHEN OTHERS THEN\s+IF SQLSTATE = '55P03' THEN\s+PERFORM set_config\('task_due_moves\.lock_failed', 'on', true\);\s+END IF;\s+RAISE WARNING 'task_due_moves: due-date move of task % not recorded \(SQLSTATE %\)', NEW\.id, SQLSTATE;\s+END;\s+RETURN NULL;/, "set transaction-local, only on a lock give-up");
});

await test("fr4 1 docs: 080, CLAUDE.md and AGENTS.md say exactly what is guaranteed (no 'never waits' left; the user row and the log are never waited on; 50 ms per transaction otherwise)", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql").replace(/\n--\s*/g, " ");
  assert.doesNotMatch(sql, /It never waits on a lock either|never raises and never waits/);
  assert.match(sql, /never waits on a lock another session holds on the user's row or on the log/);
  // Ship-kit wording (Codex F4 / Opus P3-1, 12/8): the flag is undone by a
  // ROLLBACK TO a savepoint made before the give-up, so "50 ms per whole
  // transaction" overstated it. Say what holds: each wait is given up after
  // 50 ms, a bulk UPDATE gives up once (not once per task), and each such
  // rolled-back savepoint allows one more give-up.
  const overstated = /at most 50 ms in the whole transaction|50 ms in a whole transaction|50 ms at most in all|at most 50 ms per transaction|waits 50 ms at most/;
  const raw = read("supabase/migrations/080_task_due_moves.sql");
  assert.doesNotMatch(sql, overstated, "080 header and function comments");
  assert.match(sql, /a bulk UPDATE gives up once, never once per task/);
  assert.match(sql, /ROLLBACK TO a savepoint made before the give-up also undoes the flag, so each such rollback allows one more 50 ms wait/);
  const fnComment = raw.match(/COMMENT ON FUNCTION task_due_moves_record\(\) IS\s+'([^']*)'/)[1];
  assert.doesNotMatch(fnComment, overstated, "the function's stored COMMENT");
  assert.match(fnComment, /a ROLLBACK TO a savepoint made before it clears that, allowing one more/);
  for (const doc of ["CLAUDE.md", "AGENTS.md"]) {
    const text = read(doc);
    assert.doesNotMatch(text, /never fails or blocks a task update/, doc);
    assert.match(text, /no foreign key to auth\.users/, doc);
    assert.doesNotMatch(text, overstated, doc);
    assert.match(text, /a bulk UPDATE gives up once, never once per task; a ROLLBACK TO a savepoint made before the give-up clears the flag, so each such rollback allows one more 50 ms wait/, doc);
    assert.match(text, /task_due_moves_install/, doc);
  }
});

await test("fr4 2 migration 080: an install marker (task_due_moves_install, one row, clock_timestamp() after the trigger), kept on re-apply, readable by signed-in users, dropped by the rollback; in the generated types", () => {
  const sql = read("supabase/migrations/080_task_due_moves.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS task_due_moves_install \(\s+id BOOLEAN PRIMARY KEY DEFAULT true CHECK \(id\),\s+installed_at TIMESTAMPTZ NOT NULL\s+\);/);
  assert.match(sql, /INSERT INTO task_due_moves_install \(id, installed_at\) VALUES \(true, clock_timestamp\(\)\)\s+ON CONFLICT \(id\) DO NOTHING;/);
  assert.ok(sql.indexOf("CREATE TRIGGER trg_tasks_due_moves") < sql.indexOf("INSERT INTO task_due_moves_install"), "taken once the trigger is in place");
  assert.match(sql, /ALTER TABLE task_due_moves_install ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /ON task_due_moves_install FOR SELECT TO authenticated, service_role USING \(true\);/);
  assert.match(sql, /REVOKE ALL ON task_due_moves_install FROM PUBLIC, anon, authenticated, service_role;\s+GRANT SELECT ON task_due_moves_install TO authenticated, service_role;/);
  assert.ok(read("supabase/rollbacks/080_task_due_moves.down.sql").includes("DROP TABLE IF EXISTS task_due_moves_install;"));
  const types = read("src/types/supabase.generated.ts");
  const block = types.slice(types.indexOf("      task_due_moves_install: {"), types.indexOf("      task_status_transitions: {"));
  assert.match(block, /Row: \{\s+id: boolean\s+installed_at: string\s+\}/);
});

const INSTALLED = "2026-12-05T17:00:00.000000+00:00"; // 080 applied Sat 5 Dec, noon ET

await test("fr4 2 (pure): recordsBeforeInstall keeps every log row and only the older records made before the install; no install time = everything (before 080)", () => {
  const lib = need(history, "week-history");
  assert.equal(typeof lib.recordsBeforeInstall, "function");
  const before = rec(501, "2026-11-30", "2026-12-02", "2026-12-05T16:59:59.999999+00:00", "cascade_move");
  const atInstall = rec(501, "2026-12-02", "2026-12-04", INSTALLED, "unblock");
  const after = rec(501, "2026-12-02", "2026-12-04", "2026-12-06T12:00:00.000000+00:00", "brief");
  const logged = rec(501, "2026-12-02", "2026-12-04", "2026-12-06T12:00:00.000100+00:00", "due_move");
  const oldLogRow = rec(501, "2026-11-30", "2026-12-02", "2026-12-01T12:00:00.000000+00:00", "due_move"); // can't be (no log yet), but a log row is never dropped
  const junk = { ...rec(501, "2026-11-30", "2026-12-02", "x", "cascade_root"), at: "garbage" };
  const all = [before, atInstall, after, logged, oldLogRow, junk];
  assert.deepEqual(lib.recordsBeforeInstall(all, INSTALLED).map((r) => r.source), ["cascade_move", "due_move", "due_move"]);
  assert.deepEqual(lib.recordsBeforeInstall(all, null), all, "080 not in: every record");
});

// Codex re-check F3: an edit and an unblock in ONE transaction (Mon 7 Dec, 10:00 ET). W was really due
// Wed 2 Dec; the save sets it to Mon 30 Nov, then completes its blocker, and 067 moves it to Mon 7 Dec.
// 080 keeps one row Wed 2 Dec → Mon 7 Dec (clock time, after the start); 067's record says Mon 30 Nov →
// Mon 7 Dec, timed by the transaction's start (now()), so it sorted first and drew Mon 30 Nov.
const TX = "2026-12-07T15:00:00.000000+00:00";
const TX_LOG = "2026-12-07T15:00:00.004321+00:00";
const SAME_SAVE = {
  ...MOVES,
  tasks: [rawTask(510, "Edited then unblocked", "2026-12-07"), rawTask(511, "Edited then cascaded", "2026-12-09"), rawTask(512, "Edited then cascaded (root)", "2026-12-10")],
  task_due_moves: [
    mv(510, 510, "2026-12-02", "2026-12-07", TX_LOG),
    mv(511, 511, "2026-12-04", "2026-12-09", TX_LOG.replace("4321", "5321")),
    mv(512, 512, "2026-12-03", "2026-12-10", TX_LOG.replace("4321", "6321")),
  ],
  task_unblocks: [{ id: "u510", user_id: USER, task_id: id(510), prior_due_at: endOf("2026-11-30"), new_due_at: endOf("2026-12-07"), due_changed: true, unblocked_at: TX }],
  // Edit + cascade in one transaction: the follower set to Tue 1 Dec by hand, then moved on by the
  // cascade (its record: Tue 1 Dec → Wed 9 Dec); the root edited to Tue 1 Dec, then cascaded on.
  task_date_cascade_moves: [{ id: "m511", user_id: USER, task_id: id(511), old_due_at: endOf("2026-12-01"), new_due_at: endOf("2026-12-09"), created_at: TX }],
  // (The cascade stamps its root record with clock_timestamp(), after the edit; its moves with now(), the start.)
  task_date_cascades: [{ id: "c512", user_id: USER, root_task_id: id(512), root_old_due_at: endOf("2026-12-01"), root_new_due_at: endOf("2026-12-10"), created_at: TX_LOG.replace("4321", "9321") }],
  brief_items: [],
  task_due_moves_install: [{ id: true, installed_at: INSTALLED }],
};

await test("fr4 2 (Codex case): an edit and an unblock in one transaction: Week 49 draws one line from Wed 2 Dec (the date before the save), not Mon 30 Nov", async () => {
  const lines = (await linesFor(SAME_SAVE, WEEK49)).filter(([title]) => title === "Edited then unblocked");
  assert.deepEqual(lines, [["Edited then unblocked", "2026-12-02", "2026-12-07"]]);
});

await test("fr4 2: an edit and a cascade in one transaction (a follower, and a root): one line each, from the date before the save (Fri 4 Dec, Thu 3 Dec), never the in-between Tue 1 Dec", async () => {
  const lines = await linesFor(SAME_SAVE, WEEK49);
  assert.deepEqual(lines.filter(([title]) => title.startsWith("Edited then cascaded")), [
    ["Edited then cascaded (root)", "2026-12-03", "2026-12-10"],
    ["Edited then cascaded", "2026-12-04", "2026-12-09"],
  ]);
});

await test("fr4 2: a pre-080 cascade move (no log row) is still drawn from the cascade log; a task moved before AND after 080 is drawn once per week; a save under way as 080 went in is drawn once", async () => {
  const tables = {
    ...MOVES,
    tasks: [rawTask(520, "Cascaded before 080", "2026-12-08"), rawTask(521, "Before and after 080", "2026-12-11"), rawTask(522, "Saved as 080 went in", "2026-12-09"), rawTask(523, "Unblocked before 080", "2026-12-07")],
    task_due_moves: [
      mv(521, 521, "2026-12-02", "2026-12-11", "2026-12-06T15:00:00.000000+00:00"),
      mv(522, 522, "2026-12-03", "2026-12-09", "2026-12-05T17:00:00.300000+00:00"),
    ],
    task_date_cascade_moves: [
      { id: "m520", user_id: USER, task_id: id(520), old_due_at: endOf("2026-12-01"), new_due_at: endOf("2026-12-08"), created_at: "2026-12-01T15:00:00.000000+00:00" },
      { id: "m521", user_id: USER, task_id: id(521), old_due_at: endOf("2026-11-30"), new_due_at: endOf("2026-12-02"), created_at: "2026-11-29T15:00:00.000000+00:00" },
      // Its transaction started just before 080 committed; its move was logged just after (same edge).
      { id: "m522", user_id: USER, task_id: id(522), old_due_at: endOf("2026-12-03"), new_due_at: endOf("2026-12-09"), created_at: "2026-12-05T16:59:59.800000+00:00" },
    ],
    task_date_cascades: [],
    task_unblocks: [{ id: "u523", user_id: USER, task_id: id(523), prior_due_at: endOf("2026-12-04"), new_due_at: endOf("2026-12-07"), due_changed: true, unblocked_at: "2026-12-04T20:00:00.000000+00:00" }],
    brief_items: [],
    task_due_moves_install: [{ id: true, installed_at: INSTALLED }],
  };
  const fake = fakeClient(tables);
  const result = await need(historyQueries, "week-history-queries").queryWeekHistory(fake.client, USER, WEEK49, "all");
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.moved.map((m) => [m.task.title, m.from_date, m.to_date, m.source]), [
    ["Before and after 080", "2026-11-30", "2026-12-11", "cascade_move"],
    ["Cascaded before 080", "2026-12-01", "2026-12-08", "cascade_move"],
    ["Saved as 080 went in", "2026-12-03", "2026-12-09", "due_move"],
    ["Unblocked before 080", "2026-12-04", "2026-12-07", "unblock"],
  ]);
  assert.equal(new Set(result.moved.map((m) => m.task_id)).size, result.moved.length, "no task twice");
  assert.ok(fake.calls.some((c) => c.table === "task_due_moves_install"), "the install time is read");
});

await test("fr4 2: with no install marker (080 not applied, or a log made by an earlier draft) every older record still counts, as before", async () => {
  const { task_due_moves_install, ...noMarker } = SAME_SAVE;
  assert.ok(task_due_moves_install);
  const lines = (await linesFor({ ...noMarker, task_due_moves: [] }, WEEK49)).map(([title, from]) => [title, from]).sort();
  assert.deepEqual(lines, [["Edited then cascaded (root)", "2026-12-01"], ["Edited then cascaded", "2026-12-01"], ["Edited then unblocked", "2026-11-30"]]);
});

// Step 3 (plan days, 081): a plan move is not a due move, so it never draws a faded "Moved" copy.
await test("plan days (081): a plan move never draws a Moved copy: the plan log is its own table, written only on a plan change, and the week history never reads it", async () => {
  const { calls } = await movedOf();
  assert.ok(!calls.some((c) => c.table === "task_plan_moves"), "the Moved read never touches the plan log");
  assert.doesNotMatch(read("src/lib/today/week-history-queries.ts") + read("src/lib/today/week-history.ts"), /task_plan_moves|plan_day/);
  const sql = read("supabase/migrations/081_task_plan_day.sql");
  assert.match(sql, /CREATE TRIGGER trg_tasks_plan_moves\s+AFTER UPDATE ON tasks\s+FOR EACH ROW\s+WHEN \(OLD\.plan_day IS DISTINCT FROM NEW\.plan_day\)/, "the plan log fires on a plan change only");
  assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /INSERT INTO (public\.)?task_due_moves|UPDATE (public\.)?task_due_moves/, "and never writes the due-move log (the source of Moved lines)");
  const real = read("src/components/today-preview/TodayPreview.tsx");
  assert.match(real, /tag: `Moved \$\{movedToText\(item\.to_date\)\}`/, "Moved copies still come only from the week history (due moves)");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
