#!/usr/bin/env node
// Pure tests for "Pick a date..." on brief cards (Baseline task 57224ad9,
// migration 064): Accept takes any date on/after the brief date; carry items
// Move to a picked day; Undo puts each task's previous due date back (including
// "no due date"); repeats are safe; the ET end-of-day rule holds across the
// Nov 1 DST change.
//
// No database. The service runs against an in-memory stand-in for Supabase whose
// brief_item_transition mirrors 082's SQL (064's compare-and-set on the item's
// state, the saved snapshot and the expect_due_at refusal, plus 082's plan_day,
// plan keys in the snapshot, the expect_plan_day refusal, the expect_task stale-
// move refusal (MC82S), no write for an update without one, and the 'applied'
// snapshot it returns; 081's plan rules are modelled too). The real function
// is checked by test-briefs-pick-date-db.mjs and test-briefs-accept-db.mjs
// against a local stack.
//
// Every test runs even if an earlier one fails, so a run on the old code shows
// each missing behaviour separately.

import assert from "node:assert/strict";

async function load(path) {
  try {
    return await import(path);
  } catch (error) {
    return { __missing: String(error.message).split("\n")[0] };
  }
}

const due = await load("../src/lib/briefs/due.ts");
const validate = await load("../src/lib/briefs/validate.ts");
const service = await load("../src/lib/briefs/service.ts");
const actPatch = await load("../src/lib/briefs/act-patch.ts");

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

// ---------------------------------------------------------------------------
// In-memory stand-in for the parts of Supabase the brief service touches
// ---------------------------------------------------------------------------

const USER = "11111111-1111-4111-8111-111111111111";
const BRIEF_ID = "22222222-2222-4222-8222-222222222222";
const T = (n) => `00000000-0000-4000-8000-00000000000${n}`;

function makeWorld({ briefDate = "2026-10-27" } = {}) {
  const world = {
    brief: { id: BRIEF_ID, user_id: USER, edition: "eod", brief_date: briefDate, code: "EOD-1027", content: {}, covered_meeting_ids: [], created_at: "2026-10-27T20:15:00Z", updated_at: "2026-10-27T20:15:00Z" },
    items: [],
    tasks: new Map(),
    inserted: [],
    rpcCalls: [],
  };
  return world;
}

function addTask(world, n, patch = {}) {
  const task = {
    id: T(n),
    user_id: USER,
    title: `Task ${n}`,
    status: "Backlog",
    due_at: null,
    base_priority: 50,
    priority_score: 50,
    stakeholder_mentions: [],
    ...patch,
  };
  world.tasks.set(task.id, task);
  return task;
}

function addItem(world, n, kind, taskIds, patch = {}) {
  const item = {
    id: `33333333-3333-4333-8333-33333333333${n}`,
    user_id: USER,
    brief_id: BRIEF_ID,
    n,
    item_key: `key-${n}`,
    kind,
    payload: { title: `Item ${n}`, ...(patch.payload ?? {}) },
    task_ids: taskIds,
    source: { meetings: [] },
    state: "open",
    dismissed_reason: null,
    dismissed_note: null,
    choice: null,
    created_task_id: null,
    prior_due: null,
    acted_at: null,
    created_at: "2026-10-27T20:15:00Z",
    updated_at: "2026-10-27T20:15:00Z",
    ...patch,
  };
  item.payload = { title: `Item ${n}`, ...(patch.payload ?? {}) };
  world.items.push(item);
  return item;
}

const isoOf = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());

function transition(world, args) {
  const item = world.items.find((entry) => entry.id === args.p_item_id && entry.user_id === args.p_user_id);
  if (!item) return { ok: false, reason: "not_found" };
  if (item.state !== args.p_expected_state) return { ok: false, reason: "conflict", state: item.state, created_task_id: item.created_task_id, choice: item.choice };

  // Work on copies so a raised error leaves nothing behind (one transaction).
  const staged = new Map();
  let snapshot = [];
  let createdTaskId = null;
  let inserted = false;

  if (args.p_task) {
    createdTaskId = `99999999-9999-4999-8999-99999999999${world.inserted.length + 1}`;
    world.inserted.push({ id: createdTaskId, ...args.p_task });
    inserted = true;
  }

  if (args.p_task_updates) {
    const updated = [];
    for (const update of args.p_task_updates) {
      if (!item.task_ids.includes(update.id)) throw { code: "22023", message: "task is not part of this item" };
      const task = world.tasks.get(update.id);
      // 082 (fix round 2): an update with no write and no expectation (the Undo of a refused task) needs no task.
      const bare = Object.keys(update).every((key) => key === "id" || key === "clear_unblock");
      if (!task && bare) {
        updated.push(update.id);
        continue;
      }
      if (!task) throw { code: "P0002", message: "task no longer exists" };
      const next = { ...(staged.get(update.id) ?? task) };
      const oldDue = isoOf(next.due_at);
      const oldPlan = next.plan_day ?? null;
      if ("expect_due_at" in update && oldDue !== isoOf(update.expect_due_at)) {
        throw { code: "MC064", message: "task has a different due date than the move set; refusing to overwrite it" };
      }
      if ("expect_plan_day" in update && oldPlan !== (update.expect_plan_day ?? null)) {
        throw { code: "MC082", message: "task has a different plan day than the move left; refusing to overwrite it" };
      }
      if ("expect_task" in update) {
        const expect = update.expect_task;
        if (
          oldDue !== isoOf(expect.due_at) ||
          oldPlan !== (expect.plan_day ?? null) ||
          isoOf(next.start_at) !== isoOf(expect.start_at) ||
          (next.status ?? null) !== (expect.status ?? null) ||
          Boolean(next.is_recurring_template) !== Boolean(expect.is_recurring_template)
        ) {
          throw { code: "MC82S", message: "task changed after the move was decided; refusing a stale move" };
        }
      }
      if ("due_at" in update) next.due_at = update.due_at === null ? null : update.due_at;
      if ("plan_day" in update) next.plan_day = update.plan_day ?? null;
      if ("status" in update) next.status = update.status;
      if ("priority_score" in update) next.priority_score = Math.round(update.priority_score);
      planRules(next);
      if (world.afterRules) world.afterRules(next, update);
      if ("due_at" in update || "plan_day" in update) {
        snapshot.push({
          id: update.id,
          due_at: oldDue,
          applied_due_at: "due_at" in update ? isoOf(update.due_at) : oldDue,
          plan_day: oldPlan,
          applied_plan_day: next.plan_day ?? null,
        });
      }
      staged.set(update.id, next);
      updated.push(update.id);
    }
    if (item.task_ids.some((id) => !updated.includes(id))) throw { code: "22023", message: "every task of the item must be updated together" };
  }

  for (const [id, task] of staged) world.tasks.set(id, task);
  item.state = args.p_state;
  if ("acted_at" in args.p_fields) item.acted_at = args.p_fields.acted_at;
  if (args.p_state === "open") item.prior_due = null;
  else if (args.p_state === "deferred" && snapshot.length) item.prior_due = snapshot;
  item.updated_at = new Date().toISOString();
  return {
    ok: true,
    state: args.p_state,
    created_task_id: createdTaskId ?? item.created_task_id,
    task_inserted: inserted,
    ...(args.p_task_updates ? { applied: snapshot } : {}),
  };
}

// 081's rules trigger, as far as these tests reach it: a Parked task or a pattern holds no plan, a
// multi-day task holds none, and a plan is never after the due ET day (it is pulled along).
function planRules(task) {
  if (!task.plan_day) return;
  const etDay = (value) => (value ? new Date(value).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) : null);
  const due = etDay(task.due_at);
  const start = etDay(task.start_at);
  if (task.status === "Parked" || task.is_recurring_template || (start && due && start < due)) task.plan_day = null;
  else if (due && due < task.plan_day) task.plan_day = due;
}

function query(world, table) {
  const filters = [];
  // "brief_items.user_id" style filters apply to embedded rows (PostgREST), not the parent.
  const nestedFilters = [];
  let selected = null;
  const builder = {
    select(columns) {
      selected = columns;
      return builder;
    },
    eq(column, value) {
      if (column.includes(".")) {
        const [, field] = column.split(".");
        nestedFilters.push((row) => row[field] === value);
        return builder;
      }
      filters.push((row) => row[column] === value);
      return builder;
    },
    in(column, values) {
      filters.push((row) => values.includes(row[column]));
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
    async maybeSingle() {
      const rows = rowsFor();
      return { data: rows[0] ?? null, error: null };
    },
    then(resolve, reject) {
      return Promise.resolve({ data: rowsFor(), error: null }).then(resolve, reject);
    },
  };
  function rowsFor() {
    const source =
      table === "briefs" ? [world.brief] : table === "brief_items" ? world.items : table === "tasks" ? [...world.tasks.values()] : [];
    const rows = source.filter((row) => filters.every((filter) => filter(row))).map((row) => ({ ...row }));
    // getBrief embeds the items in the brief read: brief_items(...), ordered by n.
    if (table === "briefs" && typeof selected === "string" && selected.includes("brief_items(")) {
      for (const row of rows) {
        row.brief_items = world.items
          .filter((item) => item.brief_id === row.id && nestedFilters.every((filter) => filter(item)))
          .sort((a, b) => a.n - b.n)
          .map((item) => ({ ...item }));
      }
    }
    return rows;
  }
  void selected;
  return builder;
}

function fakeSupabase(world) {
  return {
    from: (table) => query(world, table),
    async rpc(name, args) {
      assert.equal(name, "brief_item_transition");
      world.rpcCalls.push(args);
      // A write by someone else between the service's read and the locked write (one shot).
      if (world.beforeRpc) {
        const hook = world.beforeRpc;
        world.beforeRpc = null;
        hook(world, args);
      }
      try {
        return { data: transition(world, args), error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
  };
}

function actions(list) {
  need(validate, "parseBriefActions");
  const parsed = validate.parseBriefActions(list);
  assert.equal(parsed.ok, true, parsed.errors?.join("; "));
  return parsed.value;
}

async function act(world, list, now = new Date("2026-10-27T20:30:00Z")) {
  need(service, "actOnBriefItems");
  return service.actOnBriefItems(fakeSupabase(world), USER, "EOD-1027", actions(list), { now });
}

async function rejects(promise, status, pattern) {
  try {
    await promise;
  } catch (error) {
    assert.equal(error.status, status, error.message);
    if (pattern) assert.match(error.message, pattern);
    return error;
  }
  assert.fail("expected a rejection");
}

// ---------------------------------------------------------------------------
// Pure date rules
// ---------------------------------------------------------------------------

const NOW_1027 = new Date("2026-10-27T20:30:00Z"); // Tue 10/27 4:30 PM EDT

await test("pickedDateProblem: real dates from today (ET) up to 2 years ahead pass; past, impossible, loose and far-future dates are refused", () => {
  need(due, "pickedDateProblem");
  assert.equal(due.pickedDateProblem("2026-10-27", NOW_1027), null, "today is allowed");
  assert.equal(due.pickedDateProblem("2026-11-04", NOW_1027), null);
  assert.equal(due.pickedDateProblem("2028-10-26", NOW_1027), null, "just inside 2 years");
  assert.match(due.pickedDateProblem("2026-10-26", NOW_1027), /before today \(2026-10-27\)/);
  assert.match(due.pickedDateProblem("9999-12-31", NOW_1027), /too far ahead.*2028-10-26/);
  assert.match(due.pickedDateProblem("2028-10-27", NOW_1027), /too far ahead/);
  for (const bad of ["2026-02-30", "2026-13-01", "2026-9-30", " 2026-11-04", "2026-11-04T10:00:00Z", "11/4", "", null, undefined, 20261104]) {
    assert.ok(due.pickedDateProblem(bad, NOW_1027), `${JSON.stringify(bad)} should be refused`);
  }
});

await test("pickedDateProblem: 'today' is the ET day, never UTC (9 PM ET on 10/27 is already 10/28 in UTC)", () => {
  need(due, "pickedDateProblem");
  const lateEvening = new Date("2026-10-28T01:30:00Z"); // Tue 10/27 9:30 PM EDT
  assert.equal(due.pickedDateProblem("2026-10-27", lateEvening), null);
  assert.match(due.pickedDateProblem("2026-10-26", lateEvening), /before today \(2026-10-27\)/);
});

await test("resolvePickedDueAt: the end of the picked ET day, either side of the Nov 1 2026 DST change", () => {
  need(due, "resolvePickedDueAt");
  assert.equal(due.resolvePickedDueAt("2026-10-30", NOW_1027), "2026-10-31T03:59:59.999Z"); // EDT -4
  assert.equal(due.resolvePickedDueAt("2026-10-31", NOW_1027), "2026-11-01T03:59:59.999Z"); // EDT, the night before the change
  assert.equal(due.resolvePickedDueAt("2026-11-01", NOW_1027), "2026-11-02T04:59:59.999Z"); // the changeover Sunday ends in EST -5
  assert.equal(due.resolvePickedDueAt("2026-11-04", NOW_1027), "2026-11-05T04:59:59.999Z"); // EST
  assert.throws(() => due.resolvePickedDueAt("2026-10-26", NOW_1027), /before today/);
  assert.throws(() => due.resolvePickedDueAt("9999-12-31", NOW_1027), /too far ahead/);
});

await test("a picked date resolves exactly like the same day written as an Accept choice", () => {
  need(due, "resolvePickedDueAt", "resolveAcceptDueAt");
  for (const date of ["2026-10-27", "2026-10-31", "2026-11-01", "2026-11-09"]) {
    assert.equal(due.resolvePickedDueAt(date, NOW_1027), due.resolveAcceptDueAt(date, "2026-10-27", NOW_1027));
  }
});

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

await test("move needs a real date; date belongs to move only", () => {
  need(validate, "parseBriefActions");
  const ok = validate.parseBriefActions([{ n: 3, action: "move", date: "2026-11-04" }]);
  assert.equal(ok.ok, true, ok.errors?.join("; "));
  assert.equal(ok.value[0].date, "2026-11-04");
  assert.equal(validate.parseBriefActions([{ n: 3, action: "move" }]).ok, false);
  for (const bad of ["2026-02-30", "11/4", "tomorrow", "", null, 20261104]) {
    const parsed = validate.parseBriefActions([{ n: 3, action: "move", date: bad }]);
    assert.equal(parsed.ok, false, JSON.stringify(bad));
    assert.match(parsed.errors.join(" "), /date must be a real date written YYYY-MM-DD/);
  }
  const stray = validate.parseBriefActions([{ n: 3, action: "tomorrow", date: "2026-11-04" }]);
  assert.equal(stray.ok, false);
  assert.match(stray.errors.join(" "), /date only applies to move/);
  assert.equal(validate.parseBriefActions([{ n: 3, action: "undo" }]).ok, true);
});

await test("accept still takes a notes date, a preset or any other YYYY-MM-DD at parse time", () => {
  need(validate, "parseBriefActions");
  for (const value of ["today", "none", "2026-10-12", "2027-03-01"]) {
    assert.equal(validate.parseBriefActions([{ n: 1, action: "accept", due: value }]).ok, true, value);
  }
  assert.equal(validate.parseBriefActions([{ n: 1, action: "accept", due: "2026-02-30" }]).ok, false);
});

// ---------------------------------------------------------------------------
// Accept with a picked date
// ---------------------------------------------------------------------------

function proposalWorld(extra = {}) {
  const world = makeWorld();
  addItem(world, 1, "proposed_task", [], {
    payload: { title: "Send updated workbook", suggested_due: "2026-10-29", ...extra },
    source: { meetings: [{ id: "m1", title: "Study team sync", start: null, url: null, lines: ["Send updated workbook"] }] },
  });
  return world;
}

await test("accept with a date that is not the notes' date creates the task due the end of that ET day", async () => {
  const world = proposalWorld();
  const { results } = await act(world, [{ n: 1, action: "accept", due: "2026-11-03" }]);
  assert.equal(results[0].ok, true, JSON.stringify(results[0]));
  assert.equal(world.inserted.length, 1);
  assert.equal(world.inserted[0].due_at, "2026-11-04T04:59:59.999Z"); // EST: after the Nov 1 change
  assert.equal(results[0].due_at, "2026-11-04T04:59:59.999Z");
});

await test("accept on a date across the DST change: Fri 10/30 ends in EDT, Mon 11/2 in EST", async () => {
  const world = proposalWorld();
  addItem(world, 2, "proposed_task", [], { payload: { title: "Second" }, source: { meetings: [{ id: "m1", title: "x", start: null, url: null, lines: ["Second"] }] } });
  await act(world, [{ n: 1, action: "accept", due: "2026-10-30" }, { n: 2, action: "accept", due: "2026-11-02" }]);
  assert.deepEqual(world.inserted.map((task) => task.due_at), ["2026-10-31T03:59:59.999Z", "2026-11-03T04:59:59.999Z"]);
});

await test("accept: today is allowed; a past date is refused with a clear message and nothing is created", async () => {
  const world = proposalWorld();
  const { results } = await act(world, [{ n: 1, action: "accept", due: "2026-10-27" }]);
  assert.equal(results[0].ok, true);
  const refused = proposalWorld();
  const error = await rejects(act(refused, [{ n: 1, action: "accept", due: "2026-10-26" }]), 400, /#1: 2026-10-26 is before today \(2026-10-27\)/);
  assert.ok(error);
  assert.equal(refused.inserted.length, 0);
  assert.equal(refused.rpcCalls.length, 0);
});

await test("accept: one bad date refuses the whole call (validate everything before acting)", async () => {
  const world = proposalWorld();
  addItem(world, 2, "proposed_task", [], { payload: { title: "Second" } });
  await rejects(act(world, [{ n: 1, action: "accept", due: "2026-11-03" }, { n: 2, action: "accept", due: "2026-10-01" }]), 400, /#2/);
  assert.equal(world.inserted.length, 0);
});

await test("accept still takes the notes' date and the presets", async () => {
  const world = proposalWorld();
  addItem(world, 2, "proposed_task", [], { payload: { title: "Second" } });
  const { results } = await act(world, [{ n: 1, action: "accept", due: "2026-10-29" }, { n: 2, action: "accept", due: "none" }]);
  assert.ok(results.every((result) => result.ok), JSON.stringify(results));
  assert.equal(world.inserted[0].due_at, "2026-10-30T03:59:59.999Z");
  assert.equal(world.inserted[1].due_at, null);
});

// ---------------------------------------------------------------------------
// Move: single carry-over and carry group
// ---------------------------------------------------------------------------

function carryWorld() {
  const world = makeWorld();
  addTask(world, 1, { due_at: "2026-10-27T03:59:59.999Z" }); // was due Mon 10/26, still open
  addTask(world, 2, { due_at: null }); // no due date at all
  addTask(world, 3, { due_at: "2026-10-28T03:59:59.999Z" });
  addTask(world, 4, { due_at: "2026-10-29T03:59:59.999Z" });
  addItem(world, 1, "carry_over", [T(1)]);
  addItem(world, 2, "carry_over", [T(2)]);
  addItem(world, 3, "carry_group", [T(3), T(4)]);
  addItem(world, 4, "carry_over", [T(1)], { item_key: "other" });
  return world;
}

const dueOf = (world, n) => world.tasks.get(T(n)).due_at;
const itemOf = (world, n) => world.items.find((entry) => entry.n === n);

await test("move a single carry-over: the task is due the end of the picked ET day and the item is deferred", async () => {
  const world = carryWorld();
  const { results, counts } = await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  assert.deepEqual({ ok: results[0].ok, state: results[0].state, due_at: results[0].due_at }, { ok: true, state: "deferred", due_at: "2026-11-05T04:59:59.999Z" });
  assert.equal(dueOf(world, 1), "2026-11-05T04:59:59.999Z");
  assert.equal(itemOf(world, 1).state, "deferred");
  assert.ok(counts.open < 4);
});

await test("move across the DST change: Sat 10/31 and Sun 11/1 end at the right UTC instant", async () => {
  // Task 1 is due Mon 10/26, so both days are after its due day: the due date moves (D1).
  const world = carryWorld();
  await act(world, [{ n: 1, action: "move", date: "2026-10-31" }, { n: 4, action: "move", date: "2026-11-01" }]);
  assert.equal(world.rpcCalls[0].p_task_updates[0].due_at, "2026-11-01T03:59:59.999Z");
  assert.equal(world.rpcCalls[1].p_task_updates[0].due_at, "2026-11-02T04:59:59.999Z");
  assert.equal(dueOf(world, 1), "2026-11-02T04:59:59.999Z");
});

await test("move a carry group: every task goes to the one picked date, in one write", async () => {
  const world = carryWorld();
  const { results } = await act(world, [{ n: 3, action: "move", date: "2026-11-09" }]);
  assert.equal(results[0].ok, true);
  assert.equal(dueOf(world, 3), "2026-11-10T04:59:59.999Z");
  assert.equal(dueOf(world, 4), "2026-11-10T04:59:59.999Z");
  assert.equal(itemOf(world, 3).state, "deferred");
  assert.equal(world.rpcCalls.length, 1, "one transaction");
  assert.equal(world.rpcCalls[0].p_task_updates.length, 2);
});

await test("a due move writes due_at, priority and plan_day: null, the same shape Tomorrow writes; a plan move writes plan_day only (D1)", async () => {
  const world = carryWorld();
  // #1: due Mon 10/26, so 11/4 is after its due day (due move). #4 is the same task, so Tomorrow moves its due date too.
  await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  itemOf(world, 4).task_ids = [T(3)]; // due Tue 10/27: Tomorrow (Wed 10/28) is after it
  await act(world, [{ n: 4, action: "tomorrow" }]);
  // #2: no due date, so Tomorrow moves the plan.
  await act(world, [{ n: 2, action: "tomorrow" }]);
  const [moveCall, tomorrowCall, planCall] = world.rpcCalls;
  // Fix round 1: every Tomorrow / Move update also carries expect_task, the fields the choice read (082, MC82S).
  assert.deepEqual(Object.keys(moveCall.p_task_updates[0]).sort(), ["due_at", "expect_task", "id", "plan_day", "priority_score"]);
  assert.equal(moveCall.p_task_updates[0].plan_day, null);
  assert.deepEqual(Object.keys(tomorrowCall.p_task_updates[0]).sort(), Object.keys(moveCall.p_task_updates[0]).sort());
  assert.deepEqual(planCall.p_task_updates[0], {
    id: T(2),
    plan_day: "2026-10-28",
    expect_task: { due_at: null, plan_day: null, start_at: null, status: "Backlog", is_recurring_template: false },
  });
  assert.equal(world.tasks.get(T(1)).status, "Backlog");
});

await test("move: a past date is refused with a clear message, nothing changes, the whole call stops", async () => {
  const world = carryWorld();
  await rejects(act(world, [{ n: 1, action: "move", date: "2026-10-26" }]), 400, /#1: 2026-10-26 is before today/);
  await rejects(act(world, [{ n: 2, action: "tomorrow" }, { n: 1, action: "move", date: "2026-01-01" }]), 400);
  assert.equal(world.rpcCalls.length, 0);
  assert.equal(itemOf(world, 1).state, "open");
  assert.equal(dueOf(world, 2), null);
});

await test("move applies to carry items only (a proposal or a choice refuses it)", async () => {
  const world = proposalWorld();
  await rejects(act(world, [{ n: 1, action: "move", date: "2026-11-04" }]), 400, /proposed_task; "move" doesn't apply/);
});

await test("move to today (the brief's own date here) is allowed", async () => {
  const world = carryWorld();
  const { results } = await act(world, [{ n: 1, action: "move", date: "2026-10-27" }]);
  assert.equal(results[0].ok, true);
  assert.equal(dueOf(world, 1), "2026-10-28T03:59:59.999Z");
});

await test("repeating the same move is a safe no-op; a different day is refused until Undo", async () => {
  const world = carryWorld();
  await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  const calls = world.rpcCalls.length;
  const again = await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  assert.deepEqual({ ok: again.results[0].ok, already: again.results[0].already }, { ok: true, already: true });
  assert.equal(world.rpcCalls.length, calls, "no second write");
  assert.equal(dueOf(world, 1), "2026-11-05T04:59:59.999Z");
  await rejects(act(world, [{ n: 1, action: "move", date: "2026-11-05" }]), 400, /already moved to 2026-11-04; undo it first/);
  assert.equal(dueOf(world, 1), "2026-11-05T04:59:59.999Z");
});

await test("P2-1: Tomorrow on an item already moved to another day is refused (never 'already' while the old date stays); Undo then Tomorrow works", async () => {
  const world = carryWorld();
  addTask(world, 6, { due_at: "2026-10-25T03:59:59.999Z" }); // due Sat 10/24, the reviewer's repro
  addItem(world, 6, "carry_over", [T(6)], { item_key: "repro" });
  const original = dueOf(world, 6);
  await act(world, [{ n: 6, action: "move", date: "2026-11-09" }]);
  assert.equal(dueOf(world, 6), "2026-11-10T04:59:59.999Z");
  const calls = world.rpcCalls.length;
  await rejects(act(world, [{ n: 6, action: "tomorrow" }]), 400, /#6 is already moved to 2026-11-09; undo it first/);
  assert.equal(world.rpcCalls.length, calls, "nothing written");
  assert.equal(dueOf(world, 6), "2026-11-10T04:59:59.999Z", "the task stays where it was moved");
  assert.equal(itemOf(world, 6).prior_due[0].due_at, original, "the snapshot still holds the pre-brief date");
  await act(world, [{ n: 6, action: "undo" }]);
  assert.equal(dueOf(world, 6), original);
  const { results } = await act(world, [{ n: 6, action: "tomorrow" }]);
  assert.deepEqual({ ok: results[0].ok, already: results[0].already }, { ok: true, already: undefined });
  assert.equal(dueOf(world, 6), "2026-10-29T03:59:59.999Z"); // Wed 10/28 ET
});

await test("P2-1: Tomorrow is a safe repeat after Tomorrow, and after a Move to the very day Tomorrow means", async () => {
  const world = carryWorld();
  await act(world, [{ n: 1, action: "tomorrow" }, { n: 2, action: "move", date: "2026-10-28" }]);
  const calls = world.rpcCalls.length;
  const again = await act(world, [{ n: 1, action: "tomorrow" }, { n: 2, action: "tomorrow" }]);
  for (const result of again.results) assert.deepEqual({ ok: result.ok, already: result.already }, { ok: true, already: true });
  assert.equal(world.rpcCalls.length, calls, "no second write");
});

await test("P2-1: Tomorrow on an item deferred before snapshots existed stays an 'already' (nothing says where it went)", async () => {
  const world = carryWorld();
  itemOf(world, 1).state = "deferred";
  const { results } = await act(world, [{ n: 1, action: "tomorrow" }]);
  assert.deepEqual({ ok: results[0].ok, already: results[0].already }, { ok: true, already: true });
});

await test("P2-1: a group moved to a day is also not 'already' for All tomorrow", async () => {
  const world = carryWorld();
  await act(world, [{ n: 3, action: "move", date: "2026-11-09" }]);
  await rejects(act(world, [{ n: 3, action: "tomorrow" }]), 400, /#3 is already moved to 2026-11-09; undo it first/);
  assert.equal(dueOf(world, 3), "2026-11-10T04:59:59.999Z");
  assert.equal(dueOf(world, 4), "2026-11-10T04:59:59.999Z");
});

await test("LOW-1: a date more than 2 years ahead is a plain 400 before the database (Accept and Move), nothing changes", async () => {
  const world = carryWorld();
  const calls = world.rpcCalls.length;
  await rejects(act(world, [{ n: 1, action: "move", date: "9999-12-31" }]), 400, /#1: 9999-12-31 is too far ahead; pick a day on or before 2028-10-26/);
  assert.equal(world.rpcCalls.length, calls);
  assert.equal(itemOf(world, 1).state, "open");
  const proposal = proposalWorld();
  await rejects(act(proposal, [{ n: 1, action: "accept", due: "9999-12-31" }]), 400, /#1: 9999-12-31 is too far ahead/);
  assert.equal(proposal.inserted.length, 0);
  assert.equal(proposal.rpcCalls.length, 0);
  const edge = await act(world, [{ n: 1, action: "move", date: "2028-10-26" }]);
  assert.equal(edge.results[0].ok, true, "the last allowed day still works");
});

await test("LOW-2: the earliest allowed day is today (ET), not the brief's date: an old brief's own date is refused for Move and Accept", async () => {
  const old = makeWorld({ briefDate: "2026-10-20" });
  old.brief.code = "EOD-1020";
  addTask(old, 1, { due_at: "2026-10-20T03:59:59.999Z" });
  addItem(old, 1, "carry_over", [T(1)]);
  addItem(old, 2, "proposed_task", [], { payload: { title: "Old proposal" }, source: { meetings: [{ id: "m1", title: "x", start: null, url: null, lines: ["Old proposal"] }] } });
  const run = (list) => service.actOnBriefItems(fakeSupabase(old), USER, "EOD-1020", actions(list), { now: NOW_1027 });
  await rejects(run([{ n: 1, action: "move", date: "2026-10-20" }]), 400, /#1: 2026-10-20 is before today \(2026-10-27\)/);
  await rejects(run([{ n: 1, action: "move", date: "2026-10-26" }]), 400, /before today/);
  await rejects(run([{ n: 2, action: "accept", due: "2026-10-21" }]), 400, /#2: 2026-10-21 is before today \(2026-10-27\)/);
  assert.equal(old.rpcCalls.length, 0);
  assert.equal((await run([{ n: 1, action: "move", date: "2026-10-27" }])).results[0].ok, true, "today works");
  assert.equal(dueOf(old, 1), "2026-10-28T03:59:59.999Z");
});

await test("LOW-2: Tomorrow keeps its meaning (the next weekday after the brief's date, or today when that has passed)", async () => {
  const world = carryWorld();
  await act(world, [{ n: 1, action: "tomorrow" }]);
  assert.equal(dueOf(world, 1), "2026-10-29T03:59:59.999Z");
});

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

await test("Undo restores the exact previous due date and reopens the card", async () => {
  const world = carryWorld();
  const before = dueOf(world, 1);
  await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  const { results } = await act(world, [{ n: 1, action: "undo" }]);
  assert.deepEqual({ ok: results[0].ok, state: results[0].state }, { ok: true, state: "open" });
  assert.equal(dueOf(world, 1), before);
  assert.equal(itemOf(world, 1).state, "open");
  assert.equal(itemOf(world, 1).prior_due, null, "the snapshot is cleared once reopened");
});

await test("a task with no due date gets its plan moved (the due date stays none); Undo clears the plan again (D1)", async () => {
  const world = carryWorld();
  await act(world, [{ n: 2, action: "move", date: "2026-11-04" }]);
  assert.equal(dueOf(world, 2), null);
  assert.equal(world.tasks.get(T(2)).plan_day, "2026-11-04");
  await act(world, [{ n: 2, action: "undo" }]);
  assert.equal(dueOf(world, 2), null);
  assert.equal(world.tasks.get(T(2)).plan_day, null);
  assert.equal(itemOf(world, 2).state, "open");
});

await test("Undo works after Tomorrow too (Tomorrow now saves what it replaced)", async () => {
  const world = carryWorld();
  const before = dueOf(world, 1);
  await act(world, [{ n: 1, action: "tomorrow" }]);
  assert.notEqual(dueOf(world, 1), before);
  await act(world, [{ n: 1, action: "undo" }]);
  assert.equal(dueOf(world, 1), before);
});

await test("Undo on a carry group puts every task back, one with no date included", async () => {
  const world = carryWorld();
  addTask(world, 5, { due_at: null });
  const group = addItem(world, 5, "carry_group", [T(3), T(5)], { item_key: "g2" });
  await act(world, [{ n: 5, action: "move", date: "2026-11-09" }]);
  assert.equal(dueOf(world, 3), "2026-11-10T04:59:59.999Z", "due 10/27: its due date moves");
  assert.equal(dueOf(world, 5), null, "no due date: its plan moves instead");
  assert.equal(world.tasks.get(T(5)).plan_day, "2026-11-09");
  await act(world, [{ n: 5, action: "undo" }]);
  assert.equal(dueOf(world, 3), "2026-10-28T03:59:59.999Z");
  assert.equal(dueOf(world, 5), null);
  assert.equal(world.tasks.get(T(5)).plan_day, null);
  assert.equal(group.state, "open");
});

await test("Undo, then Move to another day, then Undo again: still back at the original date", async () => {
  const world = carryWorld();
  const original = dueOf(world, 1);
  await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  await act(world, [{ n: 1, action: "undo" }]);
  await act(world, [{ n: 1, action: "move", date: "2026-11-09" }]);
  assert.equal(dueOf(world, 1), "2026-11-10T04:59:59.999Z");
  await act(world, [{ n: 1, action: "undo" }]);
  assert.equal(dueOf(world, 1), original);
});

await test("Undo twice: the second is refused (the card is already open), nothing changes", async () => {
  const world = carryWorld();
  await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  await act(world, [{ n: 1, action: "undo" }]);
  const calls = world.rpcCalls.length;
  await rejects(act(world, [{ n: 1, action: "undo" }]), 400, /#1 is open; "undo" isn't possible from there/);
  assert.equal(world.rpcCalls.length, calls);
});

await test("Undo is refused, and changes nothing, when a task's date was edited after the move", async () => {
  const world = carryWorld();
  await act(world, [{ n: 3, action: "move", date: "2026-11-09" }]);
  world.tasks.get(T(4)).due_at = "2026-11-20T04:59:59.999Z"; // edited by hand afterwards
  const { results } = await act(world, [{ n: 3, action: "undo" }]);
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /#3 can't be undone: a task's due date was changed after the move/);
  assert.equal(results[0].undo_blocked, true, "tells the page to stop offering Undo");
  assert.equal(itemOf(world, 3).state, "deferred");
  assert.equal(dueOf(world, 3), "2026-11-10T04:59:59.999Z", "the unedited task is not half-restored");
  assert.equal(dueOf(world, 4), "2026-11-20T04:59:59.999Z");
});

await test("Undo on an item deferred before snapshots existed is refused with a plain message", async () => {
  const world = carryWorld();
  itemOf(world, 1).state = "deferred"; // as 055-064 left it: no prior_due
  await rejects(act(world, [{ n: 1, action: "undo" }]), 400, /#1 can't be undone: it was moved before earlier due dates were saved/);
});

await test("a parked or done carry item has no Undo (as today)", async () => {
  const world = carryWorld();
  await act(world, [{ n: 1, action: "park" }, { n: 2, action: "done" }]);
  await rejects(act(world, [{ n: 1, action: "undo" }]), 400, /#1 is parked; "undo" isn't possible from there/);
  await rejects(act(world, [{ n: 2, action: "undo" }]), 400, /#2 is done; "undo" isn't possible from there/);
});

await test("a different item on the same task is untouched by Move/Undo of another (task writes stay inside the item)", async () => {
  const world = carryWorld();
  await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  assert.equal(itemOf(world, 4).state, "open");
});

await test("Undo recomputes priority for the restored date (the due-date boost goes away or comes back)", async () => {
  const world = carryWorld();
  world.tasks.get(T(1)).due_at = "2026-10-27T03:59:59.999Z"; // overdue
  const before = world.tasks.get(T(1)).priority_score;
  await act(world, [{ n: 1, action: "move", date: "2026-12-30" }]);
  const moved = world.tasks.get(T(1)).priority_score;
  await act(world, [{ n: 1, action: "undo" }]);
  const restored = world.tasks.get(T(1)).priority_score;
  assert.ok(moved <= restored, `moving it far out should not raise priority (${moved} vs ${restored})`);
  assert.equal(typeof before, "number");
});

await test("LOW-3: a refused Undo that will keep failing hides the Undo link; a conflict or a failed request does not", async () => {
  need(actPatch, "patchForRefusedAction");
  const world = carryWorld();
  await act(world, [{ n: 3, action: "move", date: "2026-11-09" }]);
  world.tasks.get(T(4)).due_at = "2026-11-20T04:59:59.999Z"; // edited by hand afterwards
  const { results } = await act(world, [{ n: 3, action: "undo" }]);
  assert.deepEqual(actPatch.patchForRefusedAction("undo", results[0]), { can_undo: false });
  assert.equal(actPatch.patchForRefusedAction("undo", { ok: false, conflict: true }), null);
  assert.equal(actPatch.patchForRefusedAction("undo", { ok: false }), null, "a bare failure (network, 500) keeps the link");
  assert.equal(actPatch.patchForRefusedAction("undo", undefined), null);
  assert.equal(actPatch.patchForRefusedAction("move", { ok: false, undo_blocked: true }), null, "only Undo");
  assert.equal(actPatch.patchForRefusedAction("undo", { ok: true }), null);
});

// ---------------------------------------------------------------------------
// What the page and the API are shown
// ---------------------------------------------------------------------------

await test("the brief view says whether Undo is possible and never exposes the saved snapshot", async () => {
  const world = carryWorld();
  await act(world, [{ n: 1, action: "move", date: "2026-11-04" }]);
  itemOf(world, 2).state = "deferred"; // legacy: deferred before snapshots
  need(service, "getBrief");
  const view = await service.getBrief(fakeSupabase(world), USER, "EOD-1027", { appUrl: "http://localhost:3000" });
  const byN = new Map(view.items.map((item) => [item.n, item]));
  assert.equal(byN.get(1).can_undo, true);
  assert.equal(byN.get(2).can_undo, false);
  assert.equal(byN.get(3).can_undo, false);
  for (const item of view.items) assert.equal("prior_due" in item, false, `#${item.n} leaks prior_due`);
});

// ---------------------------------------------------------------------------
// Fix round 1 (Codex P2-1, Brent 12/18 "Use you recommendations"): a task that
// can't hold a plan (multi-day, Parked, a repeating pattern) is REFUSED when the
// picked day is on or before its due day or it has no due date; after its due
// day its due date moves like any task. Never a deadline pulled earlier or
// invented. Service level, every record kind, through the stand-in.
// ---------------------------------------------------------------------------

const END_1027 = "2026-10-28T03:59:59.999Z"; // end of Tue 10/27 EDT (the brief's day)
const END_1028 = "2026-10-29T03:59:59.999Z"; // end of Wed 10/28 (Tomorrow from the 10/27 brief)
const END_1030 = "2026-10-31T03:59:59.999Z"; // end of Fri 10/30
const END_1106 = "2026-11-07T04:59:59.999Z"; // end of Fri 11/6 EST

const KINDS = {
  "multi-day": { start_at: "2026-10-20T13:00:00.000Z" },
  Parked: { status: "Parked" },
  "repeating pattern": { is_recurring_template: true },
};

function kindWorld(patch) {
  const world = makeWorld();
  addTask(world, 1, { priority_score: 61, ...patch });
  addItem(world, 1, "carry_over", [T(1)]);
  return world;
}

for (const [label, patch] of Object.entries(KINDS)) {
  await test(`P2-1 ${label}: Tomorrow and Move on or before its due day are refused with the message; nothing is written (no RPC), the row stays open`, async () => {
    for (const request of [{ n: 1, action: "tomorrow" }, { n: 1, action: "move", date: "2026-10-30" }, { n: 1, action: "move", date: "2026-10-28" }]) {
      const world = kindWorld({ due_at: END_1030, ...patch });
      const before = { ...world.tasks.get(T(1)) };
      const { results } = await act(world, [request]);
      assert.equal(results[0].ok, false, JSON.stringify(results[0]));
      assert.equal(results[0].error, "#1: This task can't be planned. Change its due date in the task.");
      assert.deepEqual(results[0].refused_task_ids, [T(1)]);
      assert.equal(results[0].conflict, undefined, "a refusal, not a conflict");
      assert.deepEqual(world.tasks.get(T(1)), before, "due date, plan and priority untouched: the deadline is never pulled earlier");
      assert.equal(world.rpcCalls.length, 0);
      assert.equal(itemOf(world, 1).state, "open");
    }
  });

  // A task with no due date can't be multi-day (that needs a start before the due day), so only Parked and patterns here.
  if (label !== "multi-day") await test(`P2-1 ${label}: with no due date, Tomorrow and Move are refused (a deadline is never invented)`, async () => {
    for (const request of [{ n: 1, action: "tomorrow" }, { n: 1, action: "move", date: "2026-11-04" }]) {
      const world = kindWorld({ due_at: null, ...patch });
      const { results } = await act(world, [request]);
      assert.equal(results[0].ok, false);
      assert.match(results[0].error, /This task can't be planned\. Change its due date in the task\./);
      assert.equal(world.tasks.get(T(1)).due_at, null, "still no due date");
      assert.equal(world.tasks.get(T(1)).plan_day ?? null, null);
      assert.equal(itemOf(world, 1).state, "open");
    }
  });

  await test(`P2-1 ${label}: a day after its due day moves its due date (D1), plan cleared, as for any task; Undo puts it back`, async () => {
    const world = kindWorld({ due_at: END_1027, ...patch, start_at: patch.start_at ? "2026-10-20T13:00:00.000Z" : null });
    const before = { ...world.tasks.get(T(1)) };
    const { results } = await act(world, [{ n: 1, action: "tomorrow" }]);
    assert.equal(results[0].ok, true, JSON.stringify(results[0]));
    assert.equal(results[0].due_at, END_1028);
    assert.equal(results[0].plan_day, undefined);
    assert.deepEqual(results[0].deferral, { day: "2026-10-28", planned_task_ids: [], due_moved_task_ids: [T(1)], unmoved_task_ids: [] });
    assert.equal(dueOf(world, 1), END_1028);
    assert.equal(world.tasks.get(T(1)).plan_day, null);
    await act(world, [{ n: 1, action: "undo" }]);
    assert.equal(dueOf(world, 1), before.due_at);
  });
}

await test("P2-1: a start on the due day is not multi-day, so that task's plan moves as usual", async () => {
  const world = kindWorld({ due_at: END_1030, start_at: "2026-10-30T13:00:00.000Z" });
  const { results } = await act(world, [{ n: 1, action: "tomorrow" }]);
  assert.equal(results[0].ok, true);
  assert.equal(world.tasks.get(T(1)).plan_day, "2026-10-28");
  assert.equal(dueOf(world, 1), END_1030);
});

function mixedWorld() {
  const world = makeWorld();
  addTask(world, 1, { due_at: END_1030 }); // plan move
  addTask(world, 2, { due_at: null, status: "Parked" }); // refused (undated, can't hold a plan)
  addTask(world, 3, { due_at: END_1027, is_recurring_template: true }); // due move (Tomorrow is after its due day)
  addTask(world, 4, { due_at: END_1106, start_at: "2026-10-20T13:00:00.000Z" }); // refused (multi-day, due later)
  addItem(world, 1, "carry_group", [T(1), T(2), T(3), T(4)]);
  return world;
}

await test("P2-1 mixed carry_group: each task follows its own rule; the refused ones are left exactly as they were and reported (ok, refused_task_ids, warning, deferral.unmoved_task_ids)", async () => {
  const world = mixedWorld();
  const before2 = { ...world.tasks.get(T(2)) };
  const before4 = { ...world.tasks.get(T(4)) };
  const { results } = await act(world, [{ n: 1, action: "tomorrow" }]);
  const entry = results[0];
  assert.equal(entry.ok, true, JSON.stringify(entry));
  assert.equal(entry.state, "deferred");
  assert.deepEqual(entry.deferral, { day: "2026-10-28", planned_task_ids: [T(1)], due_moved_task_ids: [T(3)], unmoved_task_ids: [T(2), T(4)] });
  assert.deepEqual(entry.refused_task_ids, [T(2), T(4)]);
  assert.equal(entry.warning, "#1: 2 tasks weren't moved. They can't be planned. Change their due dates in the tasks.");
  assert.equal(entry.plan_day, "2026-10-28");
  assert.equal(entry.due_at, END_1028);
  assert.equal(world.tasks.get(T(1)).plan_day, "2026-10-28");
  assert.equal(dueOf(world, 1), END_1030);
  assert.equal(dueOf(world, 3), END_1028);
  assert.deepEqual(world.tasks.get(T(2)), before2, "refused: untouched");
  assert.deepEqual(world.tasks.get(T(4)), before4, "refused: its later deadline is not pulled earlier");
  // The refused tasks go to the database with no write, only the check.
  const sent = world.rpcCalls.at(-1).p_task_updates;
  assert.deepEqual(Object.keys(sent.find((u) => u.id === T(2))).sort(), ["expect_task", "id"]);
  assert.deepEqual(itemOf(world, 1).prior_due.map((e) => e.id), [T(1), T(3)], "only the tasks it wrote are in the snapshot");
});

await test("P2-1 mixed carry_group: a reload says the same (the refused tasks count as not moved) and Undo puts back only the tasks that moved, even after a refused task was edited as the message asks", async () => {
  const world = mixedWorld();
  const before1 = { ...world.tasks.get(T(1)) };
  const before3 = { ...world.tasks.get(T(3)) };
  await act(world, [{ n: 1, action: "tomorrow" }]);
  const view = await service.getBrief(fakeSupabase(world), USER, "EOD-1027", { appUrl: "http://localhost:3000" });
  const item = view.items.find((row) => row.n === 1);
  assert.equal(item.can_undo, true);
  assert.deepEqual(item.deferral, { day: "2026-10-28", planned_task_ids: [T(1)], due_moved_task_ids: [T(3)], unmoved_task_ids: [T(2), T(4)] });
  world.tasks.get(T(2)).due_at = END_1106; // Brent changes its due date in the task, as the message says
  const { results } = await act(world, [{ n: 1, action: "undo" }]);
  assert.equal(results[0].ok, true, JSON.stringify(results[0]));
  assert.equal(world.tasks.get(T(1)).plan_day ?? null, before1.plan_day ?? null);
  assert.equal(dueOf(world, 1), before1.due_at);
  assert.equal(dueOf(world, 3), before3.due_at);
  assert.equal(dueOf(world, 2), END_1106, "Undo never touches a task the move left alone");
  assert.equal(itemOf(world, 1).state, "open");
  const undoSent = world.rpcCalls.at(-1).p_task_updates.find((u) => u.id === T(2));
  assert.deepEqual(undoSent, { id: T(2) });
});

await test("fix round 2 (Fable P3): Undo of a partly refused group still works after a refused (never moved) task was deleted; only the moved tasks are read", async () => {
  const world = mixedWorld();
  const before1 = { ...world.tasks.get(T(1)) };
  const before3 = { ...world.tasks.get(T(3)) };
  const moved = await act(world, [{ n: 1, action: "tomorrow" }]);
  assert.equal(moved.results[0].ok, true, JSON.stringify(moved.results[0]));
  world.tasks.delete(T(2)); // a refused task, deleted after the move
  const { results } = await act(world, [{ n: 1, action: "undo" }]);
  assert.equal(results[0].ok, true, JSON.stringify(results[0]));
  assert.equal(results[0].undo_blocked, undefined);
  assert.equal(world.tasks.get(T(1)).plan_day ?? null, before1.plan_day ?? null);
  assert.equal(dueOf(world, 3), before3.due_at);
  assert.equal(itemOf(world, 1).state, "open");
  assert.deepEqual(world.rpcCalls.at(-1).p_task_updates.find((u) => u.id === T(2)), { id: T(2) });
});

await test("P2-1: a carry_group whose every task can't be planned is refused whole; nothing changes", async () => {
  const world = makeWorld();
  addTask(world, 1, { due_at: null, status: "Parked" });
  addTask(world, 2, { due_at: END_1106, is_recurring_template: true });
  addItem(world, 1, "carry_group", [T(1), T(2)]);
  const { results } = await act(world, [{ n: 1, action: "move", date: "2026-10-30" }]);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].error, "#1: None of these tasks can be planned. Change their due dates in the tasks.");
  assert.deepEqual(results[0].refused_task_ids, [T(1), T(2)]);
  assert.equal(world.rpcCalls.length, 0);
  assert.equal(dueOf(world, 2), END_1106);
  assert.equal(itemOf(world, 1).state, "open");
});

// ---------------------------------------------------------------------------
// Fix round 1 (Codex P2-2): the plan-or-due choice is checked under the task
// lock. Every Tomorrow / Move update carries expect_task (the fields the choice
// read); a task changed between the read and the locked write refuses the whole
// call, nothing changed, as a conflict. The result reports what was applied.
// ---------------------------------------------------------------------------

await test("P2-2: every Tomorrow / Move update carries expect_task with the five fields the choice read", async () => {
  const world = mixedWorld();
  await act(world, [{ n: 1, action: "tomorrow" }]);
  for (const update of world.rpcCalls.at(-1).p_task_updates) {
    assert.deepEqual(Object.keys(update.expect_task).sort(), ["due_at", "is_recurring_template", "plan_day", "start_at", "status"]);
  }
  const t4 = world.rpcCalls.at(-1).p_task_updates.find((u) => u.id === T(4)).expect_task;
  assert.deepEqual(t4, { due_at: END_1106, plan_day: null, start_at: "2026-10-20T13:00:00.000Z", status: "Backlog", is_recurring_template: false });
});

await test("P2-2 interleaving 1: the deadline moved LATER before the lock (a due move chosen, now a plan would be right): refused as a conflict, nothing changed; a retry then moves the plan and keeps the new deadline", async () => {
  const world = kindWorld({ due_at: END_1027 });
  world.beforeRpc = (w) => {
    w.tasks.get(T(1)).due_at = END_1106; // the task panel sets Fri 11/6 and commits first
  };
  const { results } = await act(world, [{ n: 1, action: "move", date: "2026-10-30" }]);
  assert.equal(results[0].ok, false, JSON.stringify(results[0]));
  assert.equal(results[0].conflict, true);
  assert.match(results[0].error, /#1 wasn't moved: a task changed while this was saving, so nothing was applied/);
  assert.equal(dueOf(world, 1), END_1106, "the newer deadline is not overwritten with Fri 10/30");
  assert.equal(world.tasks.get(T(1)).plan_day ?? null, null);
  assert.equal(itemOf(world, 1).state, "open");
  assert.equal(itemOf(world, 1).prior_due, null);
  const retry = await act(world, [{ n: 1, action: "move", date: "2026-10-30" }]);
  assert.equal(retry.results[0].ok, true);
  assert.equal(world.tasks.get(T(1)).plan_day, "2026-10-30");
  assert.equal(dueOf(world, 1), END_1106);
});

await test("P2-2 interleaving 2: the deadline moved EARLIER before the lock (a plan chosen, 081 would clamp it): refused, nothing changed, no clamp, no 'planned for' a day the task isn't on", async () => {
  const world = kindWorld({ due_at: END_1106 });
  world.beforeRpc = (w) => {
    w.tasks.get(T(1)).due_at = END_1028; // now due Wed 10/28; a Fri 10/30 plan would be clamped to Wed
  };
  const { results } = await act(world, [{ n: 1, action: "move", date: "2026-10-30" }]);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].conflict, true);
  assert.equal(results[0].plan_day, undefined);
  assert.equal(world.tasks.get(T(1)).plan_day ?? null, null, "no plan, clamped or otherwise");
  assert.equal(dueOf(world, 1), END_1028);
  assert.equal(itemOf(world, 1).state, "open");
});

await test("P2-2 mixed group: one task changing before the lock (it was Parked meanwhile) refuses the whole group; no other task moves", async () => {
  const world = makeWorld();
  addTask(world, 1, { due_at: null });
  addTask(world, 2, { due_at: END_1027 });
  addItem(world, 1, "carry_group", [T(1), T(2)]);
  world.beforeRpc = (w) => {
    w.tasks.get(T(1)).status = "Parked";
  };
  const { results } = await act(world, [{ n: 1, action: "tomorrow" }]);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].conflict, true);
  assert.equal(dueOf(world, 2), END_1027, "the due-today task is not moved on its own");
  assert.equal(world.tasks.get(T(1)).plan_day ?? null, null);
  assert.equal(itemOf(world, 1).state, "open");
});

await test("P2-2: the result and the row report what the database applied (its snapshot), not the choice made before the write", async () => {
  const world = kindWorld({ due_at: END_1106 });
  // A database rule the app doesn't model leaves a different plan than the one sent.
  world.afterRules = (task, update) => {
    if (update.plan_day === "2026-10-30") task.plan_day = "2026-10-29";
  };
  const { results } = await act(world, [{ n: 1, action: "move", date: "2026-10-30" }]);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].plan_day, "2026-10-29", "the plan actually saved");
  assert.deepEqual(results[0].deferral, { day: "2026-10-29", planned_task_ids: [T(1)], due_moved_task_ids: [], unmoved_task_ids: [] });
  const view = await service.getBrief(fakeSupabase(world), USER, "EOD-1027", { appUrl: "http://localhost:3000" });
  assert.deepEqual(view.items.find((row) => row.n === 1).deferral, results[0].deferral, "a reload says the same");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
