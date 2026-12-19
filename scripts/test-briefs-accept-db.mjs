#!/usr/bin/env node
// Database tests for Accept scheduling (task 98683030, migration 058), run
// against a LOCAL Supabase stack with every migration applied:
//
//   BRIEFS_TEST_SUPABASE_URL=http://127.0.0.1:62321 \
//   BRIEFS_TEST_ANON_KEY=... BRIEFS_TEST_SERVICE_ROLE_KEY=... \
//   BRIEFS_TEST_DB_CONTAINER=supabase_db_<project_id> \
//   npm run test:briefs-accept-db
//
// Accept creates the task owned by Brent with the chosen due date (default
// Tomorrow, "none" = no date); a repeat Accept never changes the task; the
// function refuses a bad due_at without claiming the item. Step 3 part 3
// (082): a brief Tomorrow / Move moves the plan or the due date per task (D1),
// Undo puts back exactly what changed (MC064 / MC082 refusals), items saved
// before 082 still undo, and the plan log says 'user' (page) or 'agent' (MCP).
// The last test rolls 058 back and re-applies it (psql through `docker exec`),
// then leaves the stack on 082 (the current brief_item_transition).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const url = process.env.BRIEFS_TEST_SUPABASE_URL;
const anonKey = process.env.BRIEFS_TEST_ANON_KEY;
const serviceKey = process.env.BRIEFS_TEST_SERVICE_ROLE_KEY;
const dbContainer = process.env.BRIEFS_TEST_DB_CONTAINER;

if (!url || !anonKey || !serviceKey || !dbContainer) {
  console.error("Set BRIEFS_TEST_SUPABASE_URL, BRIEFS_TEST_ANON_KEY, BRIEFS_TEST_SERVICE_ROLE_KEY and BRIEFS_TEST_DB_CONTAINER (local stack only).");
  process.exit(2);
}
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error(`Refusing to run against ${url}: this test creates and deletes users and replaces a function. Local stacks only.`);
  process.exit(2);
}
if (!/^supabase_db_[A-Za-z0-9_-]+$/.test(dbContainer)) {
  console.error(`Refusing BRIEFS_TEST_DB_CONTAINER=${dbContainer}: expected a local supabase_db_<project> container.`);
  process.exit(2);
}

delete process.env.BASELINE_TELEGRAM_BOT_TOKEN;
delete process.env.BASELINE_TELEGRAM_CHAT_ID;

const { saveBrief, getBrief, actOnBriefItems, BriefServiceError } = await import("../src/lib/briefs/service.ts");
const { parseSaveBriefInput, parseBriefActions } = await import("../src/lib/briefs/validate.ts");
const { resolveTomorrowDueAt } = await import("../src/lib/briefs/keys.ts");
const due = await import("../src/lib/briefs/due.ts").catch(() => ({}));

const MIGRATION_055 = readFileSync(new URL("../supabase/migrations/055_add_briefs.sql", import.meta.url), "utf8");
const MIGRATION_058_URL = new URL("../supabase/migrations/058_brief_accept_owner_due.sql", import.meta.url);
const MIGRATION_064_URL = new URL("../supabase/migrations/064_brief_item_prior_due.sql", import.meta.url);
const MIGRATION_082_URL = new URL("../supabase/migrations/082_brief_plan_day.sql", import.meta.url);
const ROLLBACK_058_URL = new URL("../supabase/rollbacks/058_brief_accept_owner_due.down.sql", import.meta.url);
const read = (fileUrl) => readFileSync(fileUrl, "utf8");

function psql(sql) {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"],
    { input: sql, encoding: "utf8" }
  ).trim();
}

const APP_URL = "http://localhost:3000";
const quiet = { send: async () => {} };
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

async function rejects(promise, status, pattern) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BriefServiceError, `expected BriefServiceError, got ${error?.message ?? error}`);
    assert.equal(error.status, status, error.message);
    if (pattern) assert.match(error.message, pattern);
    return error;
  }
  assert.fail("expected a rejection");
}

async function makeUser(label) {
  const email = `briefs-accept-${label}-${randomUUID().slice(0, 8)}@example.test`;
  const password = randomUUID();
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const client = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  return { id: data.user.id, client };
}

function actions(list) {
  const result = parseBriefActions(list);
  assert.equal(result.ok, true, result.errors?.join("\n"));
  return result.value;
}

const MEETING = { id: "7c1e0f9a-accept-sched", title: "DEP workgroup", start: "2026-09-29T14:00:00Z", url: "https://notes.granola.ai/d/7c1e0f9a" };
let lineNo = 0;
function proposal(title, extra = {}) {
  lineNo += 1;
  return { kind: "proposed_task", title, source: { meetings: [{ ...MEETING, lines: [`${title} (Brent) #${lineNo}`] }] }, ...extra };
}

async function saveItems(userId, date, items, edition = "eod") {
  const parsed = parseSaveBriefInput({ edition, date, covered_meeting_ids: [MEETING.id], items }, new Date(`${date}T20:15:00Z`));
  assert.equal(parsed.ok, true, parsed.errors?.join("\n"));
  return saveBrief(admin, userId, parsed.value, { appUrl: APP_URL, notifier: quiet });
}

const TASK_COLUMNS = "id, owner, owner_label, status_line, due_at, status, title, base_priority, priority_score, external_source_system, external_source_id, updated_at";

async function taskOf(userId, code, n) {
  const view = await getBrief(admin, userId, code, { appUrl: APP_URL });
  const item = view.items.find((entry) => entry.n === n);
  if (!item.created_task_id) return { item, task: null };
  const { data, error } = await admin.from("tasks").select(TASK_COLUMNS).eq("id", item.created_task_id).single();
  if (error) throw error;
  return { item, task: data };
}

const iso = (value) => (value === null ? null : new Date(value).toISOString());

const users = [];
try {
  const alice = await makeUser("alice");
  users.push(alice);
  const NOW = new Date("2026-09-29T21:00:00Z"); // Tue 9/29, 5:00 PM EDT

  const saved = await saveItems(alice.id, "2026-09-29", [
    proposal("Default accept item"), // 1
    proposal("Today item"), // 2
    proposal("This week item"), // 3
    proposal("No date item"), // 4
    proposal("Notes date item", { suggested_due: "2026-10-12" }), // 5
    proposal("Wrong date item", { suggested_due: "2026-10-12" }), // 6
    proposal("Undated item"), // 7
    proposal("Repeat item"), // 8
    proposal("Race item"), // 9
    proposal("Page item"), // 10
  ]);
  const code = saved.code;

  await test("Accept with no due: owner brent, due end of tomorrow ET (the carry-over rule), reported back", async () => {
    const result = await actOnBriefItems(admin, alice.id, code, actions([{ n: 1, action: "accept" }]), { now: NOW });
    assert.equal(result.results[0].ok, true, result.results[0].error);
    const expected = resolveTomorrowDueAt("2026-09-29", NOW);
    assert.equal(expected, "2026-10-01T03:59:59.999Z"); // Wed 9/30 23:59:59.999 EDT
    const { task } = await taskOf(alice.id, code, 1);
    assert.equal(task.owner, "brent");
    assert.equal(task.owner_label, null);
    assert.equal(task.status, "Backlog");
    assert.equal(iso(task.due_at), expected);
    assert.equal(result.results[0].due_at, expected);
    assert.equal(result.results[0].owner, "brent");
  });

  await test("today / this_week / none / the notes' date each land where they should", async () => {
    const result = await actOnBriefItems(
      admin,
      alice.id,
      code,
      actions([
        { n: 2, action: "accept", due: "today" },
        { n: 3, action: "accept", due: "this_week" },
        { n: 4, action: "accept", due: "none" },
        { n: 5, action: "accept", due: "2026-10-12" },
      ]),
      { now: NOW }
    );
    assert.ok(result.results.every((entry) => entry.ok), JSON.stringify(result.results));
    const expected = { 2: "2026-09-30T03:59:59.999Z", 3: "2026-10-03T03:59:59.999Z", 4: null, 5: "2026-10-13T03:59:59.999Z" };
    for (const [n, dueAt] of Object.entries(expected)) {
      const { task } = await taskOf(alice.id, code, Number(n));
      assert.equal(task.owner, "brent", `#${n}`);
      assert.equal(iso(task.due_at), dueAt, `#${n}`);
      assert.equal(result.results.find((entry) => entry.n === Number(n)).due_at, dueAt, `#${n} result`);
    }
  });

  await test("the due date is part of the first priority score (real clock: today = +25, none = +0)", async () => {
    const own = await saveItems(alice.id, "2026-09-28", [proposal("Priority today"), proposal("Priority none")]);
    await actOnBriefItems(admin, alice.id, own.code, actions([{ n: 1, action: "accept", due: "today" }, { n: 2, action: "accept", due: "none" }]));
    const { task: today } = await taskOf(alice.id, own.code, 1);
    const { task: none } = await taskOf(alice.id, own.code, 2);
    assert.equal(today.base_priority, 50);
    assert.equal(today.priority_score, 75);
    assert.equal(none.priority_score, 50);
  });

  await test("a date before today (ET) is a 400, and nothing changes (any later date up to 2 years ahead is allowed since 064's pick-a-date)", async () => {
    await rejects(actOnBriefItems(admin, alice.id, code, actions([{ n: 6, action: "accept", due: "2026-09-28" }]), { now: NOW }), 400, /is before today \(2026-09-29\)/);
    // One bad entry blocks the whole batch.
    await rejects(
      actOnBriefItems(admin, alice.id, code, actions([{ n: 7, action: "accept" }, { n: 6, action: "accept", due: "2026-09-01" }]), { now: NOW }),
      400
    );
    for (const n of [6, 7]) {
      const { item, task } = await taskOf(alice.id, code, n);
      assert.equal(item.state, "open", `#${n}`);
      assert.equal(task, null, `#${n}`);
    }
  });

  await test("re-accept is a no-op: a different due never touches the task (row byte-for-byte the same)", async () => {
    await actOnBriefItems(admin, alice.id, code, actions([{ n: 8, action: "accept", due: "today" }]), { now: NOW });
    const { task: before } = await taskOf(alice.id, code, 8);
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const choice of ["none", "this_week", "tomorrow", undefined]) {
      const again = await actOnBriefItems(admin, alice.id, code, actions([{ n: 8, action: "accept", ...(choice ? { due: choice } : {}) }]), { now: NOW });
      assert.equal(again.results[0].ok, true);
      assert.equal(again.results[0].already, true);
      assert.equal(again.results[0].task_id, before.id);
      assert.equal("due_at" in again.results[0], false, "a repeat doesn't claim a due date it didn't set");
    }
    const { task: after } = await taskOf(alice.id, code, 8);
    assert.deepEqual(after, before);
  });

  await test("racing Accepts with different dues: one task, one due date, both callers succeed", async () => {
    const racers = await Promise.all(
      ["today", "none", "this_week", "tomorrow"].map((choice) => actOnBriefItems(admin, alice.id, code, actions([{ n: 9, action: "accept", due: choice }]), { now: NOW }))
    );
    const ids = new Set(racers.map((result) => result.results[0].task_id));
    assert.equal(ids.size, 1);
    assert.ok(racers.every((result) => result.results[0].ok));
    const { count } = await admin.from("tasks").select("id", { count: "exact", head: true }).eq("user_id", alice.id).eq("title", "Race item");
    assert.equal(count, 1);
    const winners = racers.filter((result) => !result.results[0].already);
    assert.equal(winners.length, 1, "exactly one call created it");
    const { task } = await taskOf(alice.id, code, 9);
    assert.equal(iso(task.due_at), winners[0].results[0].due_at);
  });

  await test("the page path (Brent's own client, under RLS) accepts with a due choice too", async () => {
    const result = await actOnBriefItems(alice.client, alice.id, code, actions([{ n: 10, action: "accept", due: "this_week" }]), { now: NOW });
    assert.equal(result.results[0].ok, true, result.results[0].error);
    const { task } = await taskOf(alice.id, code, 10);
    assert.equal(task.owner, "brent");
    assert.equal(iso(task.due_at), "2026-10-03T03:59:59.999Z");
  });

  await test("a proposal on a morning (AM) brief is accepted the same way (nothing branches on edition)", async () => {
    const am = await saveItems(alice.id, "2026-09-30", [proposal("AM proposal")], "am");
    assert.equal(am.code, "AM-0930");
    await actOnBriefItems(admin, alice.id, am.code, actions([{ n: 1, action: "accept" }]), { now: new Date("2026-09-30T12:05:00Z") });
    const { task } = await taskOf(alice.id, am.code, 1);
    assert.equal(task.owner, "brent");
    assert.equal(iso(task.due_at), "2026-10-02T03:59:59.999Z"); // Thu 10/1
  });

  await test("the function refuses a bad due_at with 22023 and leaves the item open with no task", async () => {
    const own = await saveItems(alice.id, "2026-10-05", [proposal("RPC item")]);
    const item = (await getBrief(admin, alice.id, own.code, { appUrl: APP_URL })).items[0];
    const call = (dueAt) =>
      admin.rpc("brief_item_transition", {
        p_user_id: alice.id,
        p_item_id: item.id,
        p_expected_state: "open",
        p_state: "accepted",
        p_fields: {},
        p_task: { title: "RPC item", ...(dueAt === undefined ? {} : { due_at: dueAt }) },
      });
    for (const bad of ["now", "today", "infinity", "-infinity", "epoch", "garbage", "", "2026-02-30T00:00:00Z", "2026-09-30", "2026-09-30T12:00:00", "2026-09-30 12:00:00+00", "2026-09-30T25:00:00Z", 1759276799, true, { at: "x" }, ["2026-09-30T12:00:00Z"]]) {
      const { error } = await call(bad);
      assert.ok(error, `${JSON.stringify(bad)} should be refused`);
      assert.equal(error.code, "22023", `${JSON.stringify(bad)}: ${error.message}`);
    }
    const after = (await getBrief(admin, alice.id, own.code, { appUrl: APP_URL })).items[0];
    assert.equal(after.state, "open");
    assert.equal(after.created_task_id, null);
    const { count } = await admin.from("tasks").select("id", { count: "exact", head: true }).eq("user_id", alice.id).eq("external_source_id", item.item_key);
    assert.equal(count, 0);

    // JSON null means no date; an offset other than Z is honoured.
    const { data, error } = await call(null);
    assert.equal(error, null, error?.message);
    assert.equal(data.ok, true);
    const { data: nullTask } = await admin.from("tasks").select("owner, due_at").eq("id", data.created_task_id).single();
    assert.deepEqual(nullTask, { owner: "brent", due_at: null });

    const other = await saveItems(alice.id, "2026-10-06", [proposal("Offset item")]);
    const otherItem = (await getBrief(admin, alice.id, other.code, { appUrl: APP_URL })).items[0];
    const { data: offset, error: offsetError } = await admin.rpc("brief_item_transition", {
      p_user_id: alice.id, p_item_id: otherItem.id, p_expected_state: "open", p_state: "accepted", p_fields: {},
      p_task: { title: "Offset item", due_at: "2026-10-06T23:59:59.999-04:00" },
    });
    assert.equal(offsetError, null, offsetError?.message);
    const { data: offsetTask } = await admin.from("tasks").select("due_at").eq("id", offset.created_task_id).single();
    assert.equal(iso(offsetTask.due_at), "2026-10-07T03:59:59.999Z");
  });

  // -------------------------------------------------------------------------
  // Step 3 part 3 (migration 082, Brent Q12 + D1 option a, 12/18): a brief Tomorrow /
  // Move moves each task's PLAN when the picked day is on or before its due day (or it
  // has no due date), else its DUE DATE with the plan cleared; never a cascade. Undo
  // puts back exactly what changed and refuses if either changed since (MC064 / MC082);
  // the plan log says 'user' for the page and 'agent' for MCP. These run before the 058
  // test below (which swaps the function out) and report each failure separately.
  // -------------------------------------------------------------------------
  const planFailures = [];
  async function planTest(name, fn) {
    try {
      await fn();
      passed += 1;
      console.log(`ok - ${name}`);
    } catch (error) {
      planFailures.push(name);
      console.log(`not ok - ${name}\n  ${String(error?.stack ?? error).split("\n").slice(0, 8).join("\n  ")}`);
    }
  }
  const FRI = new Date("2026-12-18T22:00:00Z"); // Fri 12/18, 5:00 PM EST
  // End of an ET day as the brief writes it (December / January: EST, UTC-5); past days too (no "before today" check).
  const endOf = (day) => new Date(Date.parse(`${day}T23:59:59.999-05:00`)).toISOString();
  async function planTask(userId, title, patch = {}) {
    const { data, error } = await admin
      .from("tasks")
      .insert({ user_id: userId, title, status: "Planned", task_type: "Task", priority_score: 61, ...patch })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }
  const taskRow = (id) =>
    JSON.parse(psql(`SELECT json_build_object('due_at', due_at, 'plan_day', plan_day, 'due_change_id', due_change_id, 'priority_score', priority_score, 'status', status)::text FROM tasks WHERE id = '${id}';`));
  const dueIso = (id) => {
    const value = taskRow(id).due_at;
    return value === null ? null : new Date(value).toISOString();
  };
  const planOf = (id) => taskRow(id).plan_day;
  const planMoves = (id) =>
    JSON.parse(psql(`SELECT coalesce(json_agg(json_build_array(old_plan_day, new_plan_day, source, reason) ORDER BY moved_at, id), '[]')::text FROM task_plan_moves WHERE task_id = '${id}';`));
  const dueMoveCount = (id) => Number(psql(`SELECT count(*) FROM task_due_moves WHERE task_id = '${id}';`));
  const rawPrior = async (userId, code, n) => {
    const view = await getBrief(admin, userId, code, { appUrl: APP_URL });
    const { data, error } = await admin.from("brief_items").select("state, prior_due").eq("brief_id", view.brief.id).eq("n", n).single();
    if (error) throw error;
    return data;
  };
  const viewItem = async (userId, code, n) => (await getBrief(admin, userId, code, { appUrl: APP_URL })).items.find((entry) => entry.n === n);
  async function waiterOn(userId, blockerId, title) {
    const waiter = await planTask(userId, title, { due_at: endOf("2026-12-23"), status: "Backlog" });
    const { error } = await admin.from("task_dependencies").insert({ user_id: userId, task_id: waiter, depends_on_task_id: blockerId });
    if (error) throw error;
    return waiter;
  }
  const PAGE = { now: FRI, authSource: "session" };
  const MCP = { now: FRI, authSource: "legacy_api_key" };
  const carry = (title, taskIds) => ({ kind: taskIds.length > 1 ? "carry_group" : "carry_over", title, task_ids: taskIds });

  const bob = await makeUser("bob");
  users.push(bob);
  const planDue = await planTask(bob.id, "Due Tue, carried", { due_at: endOf("2026-12-22") }); // #1
  const planDueWaiters = [await waiterOn(bob.id, planDue, "Waits on Tue task A"), await waiterOn(bob.id, planDue, "Waits on Tue task B")];
  const dueToday = await planTask(bob.id, "Due today, carried", { due_at: endOf("2026-12-18"), plan_day: "2026-12-18" }); // #2
  const dueTodayWaiter = await waiterOn(bob.id, dueToday, "Waits on today task");
  const dueLater = await planTask(bob.id, "Due Wed 30", { due_at: endOf("2026-12-30") }); // #3
  const dueSoon = await planTask(bob.id, "Due Tue 22", { due_at: endOf("2026-12-22") }); // #4
  const gUndated = await planTask(bob.id, "Group: no date", { status: "Backlog" });
  const gLater = await planTask(bob.id, "Group: due Wed 23", { due_at: endOf("2026-12-23"), plan_day: "2026-12-19" });
  const gToday = await planTask(bob.id, "Group: due today", { due_at: endOf("2026-12-18") }); // #5 = group
  const refusePlan = await planTask(bob.id, "Plan changed after", { due_at: endOf("2026-12-30") }); // #6
  const refuseDue = await planTask(bob.id, "Due changed after", { due_at: endOf("2026-12-30") }); // #7
  const halfA = await planTask(bob.id, "Half A", { due_at: endOf("2026-12-30") });
  const halfB = await planTask(bob.id, "Half B", { due_at: endOf("2026-12-17") }); // #8 = group
  const legacy = await planTask(bob.id, "Saved before 082", { due_at: endOf("2026-12-21") }); // #9
  const agentTask = await planTask(bob.id, "Agent moves it", { due_at: endOf("2026-12-30") }); // #10
  const repeatTask = await planTask(bob.id, "Tomorrow twice", { due_at: endOf("2026-12-30") }); // #11
  const pageTask = await planTask(bob.id, "Page path", { due_at: endOf("2026-12-30") }); // #12
  const brief = await saveItems(bob.id, "2026-12-18", [
    carry("Tue task", [planDue]),
    carry("Today task", [dueToday]),
    carry("Wed 30 task", [dueLater]),
    carry("Tue 22 task", [dueSoon]),
    carry("Mixed group", [gUndated, gLater, gToday]),
    carry("Refuse on plan", [refusePlan]),
    carry("Refuse on due", [refuseDue]),
    carry("Half group", [halfA, halfB]),
    carry("Legacy", [legacy]),
    carry("Agent", [agentTask]),
    carry("Repeat", [repeatTask]),
    carry("Page", [pageTask]),
  ]);
  const pc = brief.code;
  const tomorrow = (n, options = PAGE) => actOnBriefItems(admin, bob.id, pc, actions([{ n, action: "tomorrow" }]), options);
  const moveTo = (n, date, options = PAGE) => actOnBriefItems(admin, bob.id, pc, actions([{ n, action: "move", date }]), options);
  const undo = (n, options = PAGE) => actOnBriefItems(admin, bob.id, pc, actions([{ n, action: "undo" }]), options);

  const before1 = taskRow(planDue);
  const waitersBefore = planDueWaiters.map(taskRow);
  await planTest("D1: Tomorrow from a Fri brief on a task due Tue moves only the plan to Mon (the next weekday): due_at, due_change_id and priority unchanged, no task_due_moves row, one 'user' plan row, waiting tasks untouched", async () => {
    const result = await tomorrow(1);
    const entry = result.results[0];
    assert.equal(entry.ok, true, JSON.stringify(entry));
    assert.equal(entry.state, "deferred");
    assert.equal(entry.plan_day, "2026-12-21");
    assert.equal(entry.due_at, undefined, "no due date moved");
    assert.deepEqual(entry.deferral, { day: "2026-12-21", planned_task_ids: [planDue], due_moved_task_ids: [], unmoved_task_ids: [] });
    const after = taskRow(planDue);
    assert.equal(after.plan_day, "2026-12-21");
    assert.deepEqual({ ...after, plan_day: null }, { ...before1, plan_day: null }, "due_at, due_change_id, priority and status unchanged");
    assert.equal(dueMoveCount(planDue), 0, "no task_due_moves row");
    assert.deepEqual(planMoves(planDue), [[null, "2026-12-21", "user", "plan"]]);
    assert.deepEqual(planDueWaiters.map(taskRow), waitersBefore, "the waiting tasks are unchanged");
    for (const id of planDueWaiters) assert.equal(dueMoveCount(id), 0);
    const view = await viewItem(bob.id, pc, 1);
    assert.equal(view.can_undo, true);
    assert.deepEqual(view.deferral, { day: "2026-12-21", planned_task_ids: [planDue], due_moved_task_ids: [], unmoved_task_ids: [] });
    assert.equal("prior_due" in view, false);
    const raw = await rawPrior(bob.id, pc, 1);
    assert.deepEqual(raw.prior_due.map((e) => [e.plan_day, e.applied_plan_day, iso(e.due_at), iso(e.applied_due_at)]), [[null, "2026-12-21", endOf("2026-12-22"), endOf("2026-12-22")]]);
  });

  const before2 = taskRow(dueToday);
  const waiterBefore2 = taskRow(dueTodayWaiter);
  await planTest("D1: Tomorrow on a task due today moves its due date to Mon (end of day) and clears its plan in the same write; no cascade, waiting task unchanged", async () => {
    const result = await tomorrow(2);
    const entry = result.results[0];
    assert.equal(entry.ok, true, JSON.stringify(entry));
    assert.equal(entry.due_at, endOf("2026-12-21"));
    assert.equal(entry.plan_day, undefined);
    assert.deepEqual(entry.deferral, { day: "2026-12-21", planned_task_ids: [], due_moved_task_ids: [dueToday], unmoved_task_ids: [] });
    assert.equal(dueIso(dueToday), endOf("2026-12-21"));
    assert.equal(planOf(dueToday), null, "the plan is cleared, so it sits on its new due day");
    assert.notEqual(taskRow(dueToday).due_change_id, before2.due_change_id, "a real due change");
    assert.equal(dueMoveCount(dueToday), 1, "one due move, as before");
    assert.deepEqual(planMoves(dueToday), [["2026-12-18", null, "user", "plan"]]);
    assert.deepEqual(taskRow(dueTodayWaiter), waiterBefore2, "no cascade");
    assert.equal(dueMoveCount(dueTodayWaiter), 0);
  });

  await planTest("D1: Move to a day on or before the due day moves the plan (the due day itself included); Move to a later day moves the due date and clears the plan", async () => {
    const onDue = await moveTo(3, "2026-12-30");
    assert.equal(onDue.results[0].plan_day, "2026-12-30");
    assert.equal(planOf(dueLater), "2026-12-30");
    assert.equal(dueIso(dueLater), endOf("2026-12-30"));
    const later = await moveTo(4, "2026-12-28");
    assert.equal(later.results[0].due_at, endOf("2026-12-28"));
    assert.equal(dueIso(dueSoon), endOf("2026-12-28"));
    assert.equal(planOf(dueSoon), null);
  });

  await planTest("D1: a carry_group with both kinds: each task follows its own rule, in one write", async () => {
    const result = await tomorrow(5);
    const entry = result.results[0];
    assert.equal(entry.ok, true, JSON.stringify(entry));
    assert.deepEqual(entry.deferral, { day: "2026-12-21", planned_task_ids: [gUndated, gLater], due_moved_task_ids: [gToday], unmoved_task_ids: [] });
    assert.equal(planOf(gUndated), "2026-12-21");
    assert.equal(dueIso(gUndated), null, "no due date stays none");
    assert.equal(planOf(gLater), "2026-12-21");
    assert.equal(dueIso(gLater), endOf("2026-12-23"));
    assert.equal(dueIso(gToday), endOf("2026-12-21"));
    assert.equal(planOf(gToday), null);
    assert.equal((await rawPrior(bob.id, pc, 5)).prior_due.length, 3);
  });

  await planTest("Undo puts back exactly what changed: the plan (none) after a plan move with no due write; the due date and the cleared plan after a due move; each task of a mixed group", async () => {
    const changeIdBefore = taskRow(planDue).due_change_id;
    assert.equal((await undo(1)).results[0].ok, true);
    assert.deepEqual(taskRow(planDue), before1, "plan back to none; due_at, due_change_id and priority as they were");
    assert.equal(taskRow(planDue).due_change_id, changeIdBefore);
    assert.equal(dueMoveCount(planDue), 0, "a plan Undo writes no due date");
    assert.deepEqual(planMoves(planDue).at(-1), ["2026-12-21", null, "user", "plan"]);

    assert.equal((await undo(2)).results[0].ok, true);
    assert.equal(dueIso(dueToday), endOf("2026-12-18"));
    assert.equal(planOf(dueToday), "2026-12-18", "the plan the move cleared comes back");
    assert.deepEqual(planMoves(dueToday).at(-1), [null, "2026-12-18", "user", "plan"]);

    assert.equal((await undo(5)).results[0].ok, true);
    assert.deepEqual([planOf(gUndated), dueIso(gUndated)], [null, null]);
    assert.deepEqual([planOf(gLater), dueIso(gLater)], ["2026-12-19", endOf("2026-12-23")], "the earlier plan comes back");
    assert.deepEqual([planOf(gToday), dueIso(gToday)], [null, endOf("2026-12-18")]);
    assert.equal((await rawPrior(bob.id, pc, 5)).prior_due, null, "the snapshot is cleared once reopened");
  });

  await planTest("Undo is refused, and nothing changes, when the plan was changed after the move (MC082) or the due date was (MC064, a plan-only Undo too); a group is never half-restored", async () => {
    await tomorrow(6);
    psql(`UPDATE tasks SET plan_day = '2026-12-23' WHERE id = '${refusePlan}';`);
    const planRefused = (await undo(6)).results[0];
    assert.equal(planRefused.ok, false);
    assert.match(planRefused.error, /can't be undone: a task's plan day was changed after the move/);
    assert.equal(planRefused.undo_blocked, true);
    assert.equal(planOf(refusePlan), "2026-12-23");
    assert.equal((await rawPrior(bob.id, pc, 6)).state, "deferred");

    await tomorrow(7);
    psql(`UPDATE tasks SET due_at = '${endOf("2027-01-08")}' WHERE id = '${refuseDue}';`);
    const dueRefused = (await undo(7)).results[0];
    assert.equal(dueRefused.ok, false);
    assert.match(dueRefused.error, /can't be undone: a task's due date was changed after the move/);
    assert.equal(planOf(refuseDue), "2026-12-21", "the plan is not put back on its own");
    assert.equal(dueIso(refuseDue), endOf("2027-01-08"));

    await tomorrow(8); // halfA: plan Mon; halfB (due Thu 17): due Mon
    psql(`UPDATE tasks SET plan_day = '2026-12-22' WHERE id = '${halfA}';`);
    const half = (await undo(8)).results[0];
    assert.equal(half.ok, false);
    assert.equal(dueIso(halfB), endOf("2026-12-21"), "halfB is not restored on its own");
    assert.equal(planOf(halfA), "2026-12-22");
  });

  await planTest("an item saved before 082 (no plan keys in its snapshot) still undoes its due date", async () => {
    const view = await getBrief(admin, bob.id, pc, { appUrl: APP_URL });
    const before = endOf("2026-12-17");
    psql(`UPDATE tasks SET due_at = '${endOf("2026-12-21")}' WHERE id = '${legacy}';`);
    const { error } = await admin
      .from("brief_items")
      .update({ state: "deferred", prior_due: [{ id: legacy, due_at: before, applied_due_at: endOf("2026-12-21") }] })
      .eq("brief_id", view.brief.id)
      .eq("n", 9);
    assert.equal(error, null, error?.message);
    assert.equal((await viewItem(bob.id, pc, 9)).deferral, null, "no plan keys: the row keeps the old 'Due …' line");
    const result = (await undo(9)).results[0];
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(dueIso(legacy), before);
    assert.equal(planOf(legacy), null);
  });

  await planTest("D3: the same Tomorrow and Undo through act_on_brief_items (the AI assistant's key) are logged as 'agent'", async () => {
    await tomorrow(10, MCP);
    await undo(10, MCP);
    assert.deepEqual(planMoves(agentTask), [[null, "2026-12-21", "agent", "plan"], ["2026-12-21", null, "agent", "plan"]]);
  });

  await planTest("isRepeat: a second Tomorrow, or a Move to the day the plan already went to, is a no-op success (no new plan row); a different day is refused until Undo", async () => {
    await tomorrow(11);
    const rows = planMoves(repeatTask).length;
    assert.equal((await tomorrow(11)).results[0].already, true);
    assert.equal((await moveTo(11, "2026-12-21")).results[0].already, true);
    assert.equal(planMoves(repeatTask).length, rows);
    await rejects(moveTo(11, "2026-12-22"), 400, /already moved to 2026-12-21; undo it first/);
    assert.equal(planOf(repeatTask), "2026-12-21");
  });

  await planTest("the page path (Bob's own client, under RLS) moves the plan, logged as 'user'", async () => {
    const result = await actOnBriefItems(bob.client, bob.id, pc, actions([{ n: 12, action: "tomorrow" }]), PAGE);
    assert.equal(result.results[0].ok, true, JSON.stringify(result.results[0]));
    assert.equal(planOf(pageTask), "2026-12-21");
    assert.deepEqual(planMoves(pageTask), [[null, "2026-12-21", "user", "plan"]]);
  });

  await planTest("no brief click is ever logged as 'sql' or 'database' (the test's own psql edits, on two tasks, are left out)", async () => {
    const sources = psql(`SELECT coalesce(string_agg(DISTINCT source, ','), '') FROM task_plan_moves WHERE user_id = '${bob.id}' AND task_id NOT IN ('${refusePlan}', '${halfA}');`);
    assert.deepEqual(psql(`SELECT string_agg(DISTINCT source, ',') FROM task_plan_moves WHERE task_id IN ('${refusePlan}', '${halfA}');`).split(",").sort(), ["sql", "user"], "the hand edits are 'sql', the brief's own moves 'user'");
    assert.deepEqual(sources.split(",").sort(), ["agent", "user"]);
  });

  // -------------------------------------------------------------------------
  // Fix round 1 (Codex P2-1, Brent 12/18): a task that can't hold a plan (multi-day,
  // Parked, a repeating pattern) is REFUSED on or before its due day or with no due
  // date (nothing written, no log row, the row stays open); after its due day its due
  // date moves like any task. A partly refused group moves the rest and Undo puts back
  // only what moved. (Codex P2-2) The choice is checked under the task lock: a task
  // changed between the read and the write refuses the whole call (MC82S, nothing
  // changed, conflict), and the result reports what the database applied.
  // -------------------------------------------------------------------------
  const carol = await makeUser("carol");
  users.push(carol);
  const fullRow = (id) => psql(`SELECT row_to_json(t)::text FROM tasks t WHERE id = '${id}';`);
  const planMoveCount = (id) => Number(psql(`SELECT count(*) FROM task_plan_moves WHERE task_id = '${id}';`));
  const MULTI = { start_at: "2026-12-14T14:00:00.000Z" };
  const PARKED = { status: "Parked" };
  const PATTERN = { is_recurring_template: true };
  const mdBefore = await planTask(carol.id, "Multi-day due Wed 30", { ...MULTI, due_at: endOf("2026-12-30") }); // #1
  const mdAfter = await planTask(carol.id, "Multi-day due today", { ...MULTI, due_at: endOf("2026-12-18") }); // #2
  const pkBefore = await planTask(carol.id, "Parked due Wed 30", { ...PARKED, due_at: endOf("2026-12-30") }); // #3
  const pkUndated = await planTask(carol.id, "Parked, no date", { ...PARKED }); // #4
  const pkAfter = await planTask(carol.id, "Parked due today", { ...PARKED, due_at: endOf("2026-12-18") }); // #5
  const rtBefore = await planTask(carol.id, "Pattern due Wed 30", { ...PATTERN, due_at: endOf("2026-12-30") }); // #6
  const rtUndated = await planTask(carol.id, "Pattern, no date", { ...PATTERN }); // #7
  const rtAfter = await planTask(carol.id, "Pattern due Thu 17", { ...PATTERN, due_at: endOf("2026-12-17") }); // #8
  const gPlan = await planTask(carol.id, "Group: due Wed 30", { due_at: endOf("2026-12-30") });
  const gRefused = await planTask(carol.id, "Group: parked, no date", { ...PARKED });
  const gDue = await planTask(carol.id, "Group: due today", { due_at: endOf("2026-12-18"), plan_day: "2026-12-18" }); // #9 = group
  const arA = await planTask(carol.id, "All refused A", { ...PARKED });
  const arB = await planTask(carol.id, "All refused B", { ...PATTERN, due_at: endOf("2026-12-30") }); // #10 = group
  const stale1 = await planTask(carol.id, "Stale: deadline later", { due_at: endOf("2026-12-18") }); // #11
  const stale2 = await planTask(carol.id, "Stale: deadline earlier", { due_at: endOf("2026-12-30") }); // #12
  const sgA = await planTask(carol.id, "Stale group: no date", { status: "Backlog" });
  const sgB = await planTask(carol.id, "Stale group: due today", { due_at: endOf("2026-12-18") }); // #13 = group
  const rawA = await planTask(carol.id, "Raw call A", { due_at: endOf("2026-12-22") });
  const rawB = await planTask(carol.id, "Raw call B", { due_at: endOf("2026-12-30") }); // #14 = group
  const delPlan = await planTask(carol.id, "Deleted-refused group: due Wed 30", { due_at: endOf("2026-12-30") });
  const delRefused = await planTask(carol.id, "Deleted-refused group: parked, no date", { ...PARKED }); // #15 = group
  const cBrief = await saveItems(carol.id, "2026-12-18", [
    carry("md before", [mdBefore]),
    carry("md after", [mdAfter]),
    carry("pk before", [pkBefore]),
    carry("pk undated", [pkUndated]),
    carry("pk after", [pkAfter]),
    carry("rt before", [rtBefore]),
    carry("rt undated", [rtUndated]),
    carry("rt after", [rtAfter]),
    carry("partial group", [gPlan, gRefused, gDue]),
    carry("all refused", [arA, arB]),
    carry("stale 1", [stale1]),
    carry("stale 2", [stale2]),
    carry("stale group", [sgA, sgB]),
    carry("raw", [rawA, rawB]),
    carry("deleted refused", [delPlan, delRefused]),
  ]);
  const cc = cBrief.code;
  const cAct = (list, client = admin) => actOnBriefItems(client, carol.id, cc, actions(list), PAGE);
  const cState = async (n) => (await rawPrior(carol.id, cc, n)).state;

  const REFUSED = "This task can't be planned. Change its due date in the task.";
  for (const [label, n, id, requests] of [
    ["multi-day due later", 1, mdBefore, [{ action: "tomorrow" }, { action: "move", date: "2026-12-30" }]],
    ["Parked due later", 3, pkBefore, [{ action: "tomorrow" }, { action: "move", date: "2026-12-30" }]],
    ["Parked with no due date", 4, pkUndated, [{ action: "tomorrow" }, { action: "move", date: "2027-01-04" }]],
    ["repeating pattern due later", 6, rtBefore, [{ action: "tomorrow" }, { action: "move", date: "2026-12-30" }]],
    ["repeating pattern with no due date", 7, rtUndated, [{ action: "tomorrow" }, { action: "move", date: "2027-01-04" }]],
  ]) {
    await planTest(`P2-1 ${label}: Tomorrow and Move on or before its due day (or with none) are refused with the message; the task row is byte-identical, no due or plan log row, the brief row stays open`, async () => {
      const before = fullRow(id);
      for (const request of requests) {
        const entry = (await cAct([{ n, ...request }])).results[0];
        assert.equal(entry.ok, false, JSON.stringify(entry));
        assert.equal(entry.error, `#${n}: ${REFUSED}`);
        assert.deepEqual(entry.refused_task_ids, [id]);
        assert.equal(fullRow(id), before, "nothing written: deadline never pulled earlier or invented");
        assert.equal(dueMoveCount(id), 0);
        assert.equal(planMoveCount(id), 0);
        assert.equal(await cState(n), "open");
      }
    });
  }

  for (const [label, n, id, wasDue] of [
    ["multi-day due today", 2, mdAfter, endOf("2026-12-18")],
    ["Parked due today", 5, pkAfter, endOf("2026-12-18")],
    ["repeating pattern due Thu 17", 8, rtAfter, endOf("2026-12-17")],
  ]) {
    await planTest(`P2-1 ${label}: Tomorrow (Mon 21, after its due day) moves its due date per D1, no plan, no cascade; Undo puts it back`, async () => {
      const statusBefore = taskRow(id).status;
      const entry = (await cAct([{ n, action: "tomorrow" }])).results[0];
      assert.equal(entry.ok, true, JSON.stringify(entry));
      assert.equal(entry.due_at, endOf("2026-12-21"));
      assert.deepEqual(entry.deferral, { day: "2026-12-21", planned_task_ids: [], due_moved_task_ids: [id], unmoved_task_ids: [] });
      assert.equal(dueIso(id), endOf("2026-12-21"));
      assert.equal(planOf(id), null);
      assert.equal(taskRow(id).status, statusBefore);
      assert.equal(dueMoveCount(id), 1);
      assert.equal((await cAct([{ n, action: "undo" }])).results[0].ok, true);
      assert.equal(dueIso(id), wasDue);
    });
  }

  await planTest("P2-1 partly refused group: the plan task moves its plan, the due-today task its due date, the Parked one is left byte-identical; reported as ok with refused_task_ids, a warning and deferral.unmoved_task_ids, on reload too; Undo puts back only the two that moved, even after the refused one was edited", async () => {
    const refusedBefore = fullRow(gRefused);
    const entry = (await cAct([{ n: 9, action: "tomorrow" }])).results[0];
    assert.equal(entry.ok, true, JSON.stringify(entry));
    const expected = { day: "2026-12-21", planned_task_ids: [gPlan], due_moved_task_ids: [gDue], unmoved_task_ids: [gRefused] };
    assert.deepEqual(entry.deferral, expected);
    assert.deepEqual(entry.refused_task_ids, [gRefused]);
    assert.equal(entry.warning, `#9: 1 task wasn't moved. ${REFUSED}`);
    assert.equal(fullRow(gRefused), refusedBefore, "the refused task: no write at all (updated_at too)");
    assert.equal(planMoveCount(gRefused), 0);
    assert.equal(planOf(gPlan), "2026-12-21");
    assert.equal(dueIso(gPlan), endOf("2026-12-30"));
    assert.equal(dueIso(gDue), endOf("2026-12-21"));
    assert.equal(planOf(gDue), null);
    const raw = await rawPrior(carol.id, cc, 9);
    assert.deepEqual(raw.prior_due.map((e) => e.id).sort(), [gPlan, gDue].sort(), "only the tasks it wrote are in the snapshot");
    assert.deepEqual((await viewItem(carol.id, cc, 9)).deferral, expected, "a reload says the same");
    psql(`UPDATE tasks SET due_at = '${endOf("2027-01-08")}' WHERE id = '${gRefused}';`); // as the message asks
    const undone = (await cAct([{ n: 9, action: "undo" }])).results[0];
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.equal(planOf(gPlan), null);
    assert.equal(dueIso(gDue), endOf("2026-12-18"));
    assert.equal(planOf(gDue), "2026-12-18");
    assert.equal(dueIso(gRefused), endOf("2027-01-08"), "Undo never touches the task the move left alone");
  });

  await planTest("P2-1 a group whose every task can't be planned is refused whole, nothing written", async () => {
    const before = [fullRow(arA), fullRow(arB)];
    const entry = (await cAct([{ n: 10, action: "move", date: "2026-12-23" }])).results[0];
    assert.equal(entry.ok, false);
    assert.equal(entry.error, "#10: None of these tasks can be planned. Change their due dates in the tasks.");
    assert.deepEqual([fullRow(arA), fullRow(arB)], before);
    assert.equal(await cState(10), "open");
  });

  // A client that lets another writer commit between the service's read and its locked write.
  function racing(client, hook) {
    let pending = hook;
    return new Proxy(client, {
      get(target, prop) {
        if (prop === "rpc") {
          return (name, args, ...rest) => {
            if (name === "brief_item_transition" && pending) {
              const run = pending;
              pending = null;
              run(args); // psql through docker exec: committed before the RPC is sent
            }
            return target.rpc(name, args, ...rest);
          };
        }
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  await planTest("P2-2 interleaving 1: the deadline is moved LATER (Wed 30) after the brief read it as today and chose a due move to Wed 23: refused whole as a conflict (MC82S), the newer deadline stays, no plan, the row stays open; a retry moves the plan and keeps Wed 30", async () => {
    const client = racing(admin, () => psql(`UPDATE tasks SET due_at = '${endOf("2026-12-30")}' WHERE id = '${stale1}';`));
    const dueMovesBefore = dueMoveCount(stale1);
    const entry = (await cAct([{ n: 11, action: "move", date: "2026-12-23" }], client)).results[0];
    assert.equal(entry.ok, false, JSON.stringify(entry));
    assert.equal(entry.conflict, true);
    assert.match(entry.error, /#11 wasn't moved: a task changed while this was saving, so nothing was applied/);
    assert.equal(dueIso(stale1), endOf("2026-12-30"), "not overwritten with Wed 23");
    assert.equal(planOf(stale1), null);
    assert.equal(dueMoveCount(stale1), dueMovesBefore + 1, "only the other writer's due move, none from the brief");
    assert.equal(planMoveCount(stale1), 0);
    assert.equal(await cState(11), "open");
    const retry = (await cAct([{ n: 11, action: "move", date: "2026-12-23" }])).results[0];
    assert.equal(retry.ok, true, JSON.stringify(retry));
    assert.equal(retry.plan_day, "2026-12-23");
    assert.equal(planOf(stale1), "2026-12-23");
    assert.equal(dueIso(stale1), endOf("2026-12-30"));
  });

  await planTest("P2-2 interleaving 2: the deadline is moved EARLIER (Mon 21) after the brief chose a Wed 23 plan, which 081 would clamp to Mon: refused whole, no plan at all (no clamp), no plan log row, the row stays open", async () => {
    const client = racing(admin, () => psql(`UPDATE tasks SET due_at = '${endOf("2026-12-21")}' WHERE id = '${stale2}';`));
    const entry = (await cAct([{ n: 12, action: "move", date: "2026-12-23" }], client)).results[0];
    assert.equal(entry.ok, false, JSON.stringify(entry));
    assert.equal(entry.conflict, true);
    assert.equal(entry.plan_day, undefined);
    assert.equal(planOf(stale2), null);
    assert.equal(planMoveCount(stale2), 0);
    assert.equal(dueIso(stale2), endOf("2026-12-21"));
    assert.equal(await cState(12), "open");
  });

  await planTest("P2-2 mixed group: one task is Parked after the read; the whole group is refused, the due-today task is not moved on its own", async () => {
    const client = racing(admin, () => psql(`UPDATE tasks SET status = 'Parked' WHERE id = '${sgA}';`));
    const before = fullRow(sgB);
    const entry = (await cAct([{ n: 13, action: "tomorrow" }], client)).results[0];
    assert.equal(entry.ok, false, JSON.stringify(entry));
    assert.equal(entry.conflict, true);
    assert.equal(fullRow(sgB), before);
    assert.equal(planOf(sgA), null);
    assert.equal(await cState(13), "open");
  });

  await planTest("Fix round 2 (Fable P3): Undo of a partly refused group still works when the refused (never moved) task was deleted since: the moved task comes back, the row reopens", async () => {
    const entry = (await cAct([{ n: 15, action: "tomorrow" }])).results[0];
    assert.equal(entry.ok, true, JSON.stringify(entry));
    assert.deepEqual(entry.refused_task_ids, [delRefused]);
    assert.equal(planOf(delPlan), "2026-12-21");
    psql(`DELETE FROM tasks WHERE id = '${delRefused}';`);
    const undone = (await cAct([{ n: 15, action: "undo" }])).results[0];
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.equal(undone.state, "open");
    assert.equal(planOf(delPlan), null, "the moved task's plan is back to none");
    assert.equal(dueIso(delPlan), endOf("2026-12-30"));
    assert.equal(await cState(15), "open");
  });

  await planTest("082 directly: the call returns what it applied (after 081's clamp), a stale expect_task is refused (MC82S) with nothing changed, a malformed one is a 22023, and an update with no write leaves its task alone", async () => {
    const view = await getBrief(admin, carol.id, cc, { appUrl: APP_URL });
    const item14 = view.items.find((entry) => entry.n === 14);
    const call = (updates, state = "deferred") =>
      admin.rpc("brief_item_transition", {
        p_user_id: carol.id,
        p_item_id: item14.id,
        p_expected_state: "open",
        p_state: state,
        p_fields: {},
        p_task: null,
        p_task_updates: updates,
      });
    const expectOf = (id) => {
      const row = JSON.parse(psql(`SELECT json_build_object('due_at', due_at, 'plan_day', plan_day, 'start_at', start_at, 'status', status, 'is_recurring_template', coalesce(is_recurring_template, false))::text FROM tasks WHERE id = '${id}';`));
      return row;
    };
    const beforeA = fullRow(rawA);
    const beforeB = fullRow(rawB);
    const stale = await call([
      { id: rawA, plan_day: "2026-12-21", expect_task: { ...expectOf(rawA), status: "Backlog" } },
      { id: rawB, expect_task: expectOf(rawB) },
    ]);
    assert.equal(stale.error?.code, "MC82S", JSON.stringify(stale.error));
    assert.deepEqual([fullRow(rawA), fullRow(rawB)], [beforeA, beforeB]);
    const malformed = await call([{ id: rawA, plan_day: "2026-12-21", expect_task: { due_at: null } }, { id: rawB }]);
    assert.equal(malformed.error?.code, "22023");
    assert.deepEqual([fullRow(rawA), fullRow(rawB)], [beforeA, beforeB]);
    // A plan after the due day, sent raw (the app never does): 081 clamps it to Tue 22, and 'applied' says Tue 22.
    const { data, error } = await call([{ id: rawA, plan_day: "2026-12-28" }, { id: rawB, expect_task: expectOf(rawB) }]);
    assert.equal(error, null, error?.message);
    assert.equal(data.ok, true);
    assert.deepEqual(data.applied.map((e) => [e.id, e.plan_day, e.applied_plan_day]), [[rawA, null, "2026-12-22"]]);
    assert.equal(planOf(rawA), "2026-12-22", "applied matches the stored plan");
    assert.equal(fullRow(rawB), beforeB, "an update with no write: the task is not written (updated_at too)");
  });

  if (planFailures.length) {
    throw new Error(`${planFailures.length} plan test(s) failed:\n- ${planFailures.join("\n- ")}`);
  }


  await test("058: applies twice, rolls back to 055's exact function, re-applies; existing accepted tasks untouched", async () => {
    const fnDef = () => psql(`SELECT md5(pg_get_functiondef('public.brief_item_transition(uuid,uuid,text,text,jsonb,jsonb,jsonb)'::regprocedure));`);
    const fnMeta = () =>
      psql(`SELECT prosecdef::text || '|' || coalesce(array_to_string(proconfig, ','), '') || '|' ||
              has_function_privilege('anon', p.oid, 'EXECUTE')::text || '|' ||
              has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || '|' ||
              has_function_privilege('service_role', p.oid, 'EXECUTE')::text
            FROM pg_proc p WHERE p.oid = 'public.brief_item_transition(uuid,uuid,text,text,jsonb,jsonb,jsonb)'::regprocedure;`);
    const acceptedTasks = () =>
      psql(`SELECT md5(string_agg(to_jsonb(t)::text, ',' ORDER BY t.id)) FROM tasks t WHERE t.user_id = '${alice.id}' AND t.external_source_system = 'eod_proposal';`);

    // The stack is on 064's function; this test is about 058's, so put 058's body in place first (064's own
    // rollback/re-apply is checked in test-briefs-pick-date-db.mjs). The finally block below puts 064 back.
    psql(read(MIGRATION_058_URL));
    const on058 = fnDef();
    const meta = fnMeta();
    assert.equal(meta, "false|search_path=public|false|true|true", "SECURITY INVOKER, search_path, anon can't execute");
    const tasksBefore = acceptedTasks();

    // 055's function as 055 defines it (lines from CREATE OR REPLACE through the GRANT).
    const start = MIGRATION_055.indexOf("CREATE OR REPLACE FUNCTION brief_item_transition(");
    const end = MIGRATION_055.indexOf("TO authenticated, service_role;", start) + "TO authenticated, service_role;".length;
    psql(MIGRATION_055.slice(start, end));
    const on055 = fnDef();
    assert.notEqual(on055, on058);

    psql(read(MIGRATION_058_URL));
    psql(read(MIGRATION_058_URL));
    assert.equal(fnDef(), on058, "applying 058 twice gives the same function");

    psql(read(ROLLBACK_058_URL));
    assert.equal(fnDef(), on055, "the rollback restores 055's exact function");
    assert.equal(fnMeta(), meta, "same security settings and grants after the rollback");
    assert.equal(acceptedTasks(), tasksBefore, "the rollback touched no task");

    // On the rolled-back function, Accept is the old behaviour again (column defaults).
    const old = await saveItems(alice.id, "2026-10-07", [proposal("Rolled back item")]);
    const oldItem = (await getBrief(admin, alice.id, old.code, { appUrl: APP_URL })).items[0];
    const { data: oldAccept, error: oldError } = await admin.rpc("brief_item_transition", {
      p_user_id: alice.id, p_item_id: oldItem.id, p_expected_state: "open", p_state: "accepted", p_fields: {},
      p_task: { title: "Rolled back item", due_at: "2026-10-08T03:59:59.999Z" },
    });
    assert.equal(oldError, null, oldError?.message);
    const { data: oldTask } = await admin.from("tasks").select("owner, due_at").eq("id", oldAccept.created_task_id).single();
    assert.deepEqual(oldTask, { owner: "agent", due_at: null });
    const tasksWithOld = acceptedTasks();

    psql(read(MIGRATION_058_URL));
    assert.equal(fnDef(), on058, "re-applied");
    assert.equal(fnMeta(), meta);
    assert.equal(acceptedTasks(), tasksWithOld, "re-applying touched no task either (the old-style task stays agent / no date)");
  });
} finally {
  // Leave the stack on 082 (058's function, then 064's, then 082's) whatever happened above.
  try {
    psql(read(MIGRATION_058_URL));
    psql(read(MIGRATION_064_URL));
    psql(read(MIGRATION_082_URL));
  } catch (error) {
    console.error("could not re-apply 058/064/082:", error.message);
  }
  for (const user of users) await admin.auth.admin.deleteUser(user.id).catch(() => null);
}

if (!due.resolveAcceptDueAt) console.log("(note: src/lib/briefs/due.ts is missing: this is the pre-058 code)");
console.log(`\n${passed} passed`);
