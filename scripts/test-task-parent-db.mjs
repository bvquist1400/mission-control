#!/usr/bin/env node
// Child tasks from the API (MCP task edits slice 2, Baseline task 2997fcb1; migration 077) on a
// disposable LOCAL Supabase stack (scripts/test-stack/up.sh):
//
//   PARENT_TEST_SUPABASE_URL=$STACK_API_URL PARENT_TEST_ANON_KEY=$STACK_ANON_KEY \
//   PARENT_TEST_SERVICE_ROLE_KEY=$STACK_SERVICE_ROLE_KEY PARENT_TEST_DB_CONTAINER=$STACK_DB_CONTAINER \
//   npm run test:task-parent-db
//
// Part 1: 077 itself, signed in as the user (RLS on): same user / other user / self / loop / depth /
//         null clear / same parent / move / recurring templates / closed parent / check only; rights
//         (anon and PUBLIC can't run it); direct writes still refused by 066's guard; two opposite moves
//         at once (one is a loop); Break into tasks unchanged (break, its steps' rules, Undo); rollback
//         and re-apply twice with no row rewritten.
// Part 2: the real routes: POST /api/tasks with parent_task_id (owner inherit, the atomic refusals),
//         PATCH /api/tasks/{id} (set, move, clear, with other fields, preview, FamCal key), and what the
//         app shows for a child with no checklist row behind it (get_task, Today, Portfolio).
// 077 is (re-)applied at the start and left applied. Throwaway users are deleted at the end. Fake data only.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const url = process.env.PARENT_TEST_SUPABASE_URL;
const anonKey = process.env.PARENT_TEST_ANON_KEY;
const serviceKey = process.env.PARENT_TEST_SERVICE_ROLE_KEY;
const container = process.env.PARENT_TEST_DB_CONTAINER;
if (!url || !anonKey || !serviceKey || container !== "supabase_db_mc-pace" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error("Set PARENT_TEST_SUPABASE_URL, PARENT_TEST_ANON_KEY, PARENT_TEST_SERVICE_ROLE_KEY and PARENT_TEST_DB_CONTAINER=supabase_db_mc-pace (disposable local stack only).");
  process.exit(2);
}

// Read softly: on a tree without 077 (the fail-before run) the suite still runs and shows what fails.
const readOrNull = (relative) => {
  try {
    return readFileSync(new URL(relative, import.meta.url), "utf8");
  } catch {
    return null;
  }
};
const MIGRATION = readOrNull("../supabase/migrations/077_set_task_parent.sql");
const ROLLBACK = readOrNull("../supabase/rollbacks/077_set_task_parent.down.sql");
const psql = (sql) =>
  execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], {
    input: sql,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
function psqlFails(sql) {
  try {
    psql(sql);
  } catch (error) {
    return String(error.stderr ?? error.message);
  }
  throw new Error(`expected an error from: ${sql}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A second psql session that keeps its transaction open (for the two-session schedule). */
function connection(label) {
  const child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"]);
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  return {
    send: (sql) => child.stdin.write(sql + "\n"),
    output: () => output,
    async wait(marker) {
      for (let i = 0; i < 400; i += 1) {
        if (output.includes(marker) || output.includes("ERROR:")) return;
        await sleep(25);
      }
      throw new Error(`${label}: missing ${marker}: ${output}`);
    },
    async end() { child.stdin.end(); await closed; },
  };
}
async function someoneWaitsOnALock() {
  for (let i = 0; i < 200; i += 1) {
    if (Number(psql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type IN ('Lock', 'Advisory') OR wait_event = 'advisory';")) > 0) return true;
    await sleep(25);
  }
  return false;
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
    console.error(`FAIL - ${name}\n    ${String(error?.stack ?? error).split("\n").slice(0, 6).join("\n    ")}`);
  }
}

const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const users = [];
async function makeUser(prefix) {
  const password = randomUUID();
  const email = `${prefix}-${randomUUID().slice(0, 8)}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  const client = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email, password });
  if (login.error) throw login.error;
  return { id: data.user.id, client };
}
async function waitForFunction(present) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const { error } = await admin.rpc("set_task_parent", { p_user_id: randomUUID(), p_task_id: randomUUID(), p_parent_task_id: null });
    const missing = error?.code === "PGRST202";
    if (present ? !missing : missing) return;
    await sleep(250);
  }
  throw new Error(`schema cache never ${present ? "saw" : "dropped"} set_task_parent`);
}

process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anonKey;
process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
process.env.DEPLOYMENT_ROLE = "main";
delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;

const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const tasksRoute = await import("../src/app/api/tasks/route.ts");
const taskRoute = await import("../src/app/api/tasks/[id]/route.ts");
const breakRoute = await import("../src/app/api/tasks/[id]/break/route.ts");
const queries = await import("../src/lib/today/queries.ts");
const bit = await import("../src/lib/break-into-tasks.ts");
const portfolioQueries = await import("../src/lib/portfolio-queries.ts");
const { getDateOnlyInTimeZone, addDateOnlyDays } = await import("../src/lib/date-only.ts");
const { buildRecurringDueAt } = await import("../src/lib/recurrence.ts");

const TZ = "America/New_York";
const today = getDateOnlyInTimeZone(TZ, new Date());
const day = (offset) => addDateOnlyDays(today, offset);
const endOf = (date) => buildRecurringDueAt(date, TZ);

const params = (id) => ({ params: Promise.resolve({ id }) });
const reply = async (response) => ({ status: response.status, body: await response.json() });
function routeRequest(method, path, body, who, authSource = "session") {
  const request = new NextRequest(`http://localhost${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return writeInternalAuthContext(request, { supabase: who.client, user: { id: who.id }, userId: who.id, authSource });
}
const createTask = async (who, body) => reply(await tasksRoute.POST(routeRequest("POST", "/api/tasks", body, who)));
const patchTask = async (who, id, body, authSource) => reply(await taskRoute.PATCH(routeRequest("PATCH", `/api/tasks/${id}`, body, who, authSource), params(id)));
const getTask = async (who, id) => reply(await taskRoute.GET(routeRequest("GET", `/api/tasks/${id}`, undefined, who), params(id)));
const breakTask = async (who, id, body) => reply(await breakRoute.POST(routeRequest("POST", `/api/tasks/${id}/break`, body, who), params(id)));

async function insertTask(who, fields = {}) {
  const { data, error } = await who.client
    .from("tasks")
    .insert({ user_id: who.id, title: `Task ${randomUUID().slice(0, 6)}`, status: "Planned", ...fields })
    .select()
    .single();
  if (error) throw new Error(`insert task: ${error.message}`);
  return data;
}
const parentOf = (id) => psql(`SELECT coalesce(parent_task_id::text, '') FROM tasks WHERE id = '${id}';`) || null;
const setParent = (who, taskId, parentId, checkOnly) =>
  who.client.rpc("set_task_parent", { p_user_id: who.id, p_task_id: taskId, p_parent_task_id: parentId, ...(checkOnly === undefined ? {} : { p_check_only: checkOnly }) });
async function setOk(who, taskId, parentId) {
  const { data, error } = await setParent(who, taskId, parentId);
  assert.equal(error, null, JSON.stringify(error));
  assert.equal(data.ok, true, JSON.stringify(data));
  return data;
}
async function refused(who, taskId, parentId, reason) {
  const before = parentOf(taskId);
  const { data, error } = await setParent(who, taskId, parentId);
  assert.equal(error, null, JSON.stringify(error));
  assert.deepEqual({ ok: data.ok, reason: data.reason }, { ok: false, reason }, JSON.stringify(data));
  assert.equal(parentOf(taskId), before, "nothing written");
}
/** A chain of n tasks, each the child of the one before (the first has no parent). */
async function chain(who, n) {
  const ids = [];
  for (let i = 0; i < n; i += 1) {
    const task = await insertTask(who, { title: `Chain ${i + 1}` });
    if (i > 0) await setOk(who, task.id, ids[i - 1]);
    ids.push(task.id);
  }
  return ids;
}
const userHash = (id) => psql(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.id), '')) FROM tasks t WHERE t.user_id = '${id}';`);

// 077 applied (again) so the run starts from it however the stack was left.
if (MIGRATION) {
  psql(MIGRATION);
  await waitForFunction(true);
} else {
  console.log("# 077 is not in this tree: running without it");
}

const A = await makeUser("parent-a");
const B = await makeUser("parent-b");

try {
  // ── Part 1: 077 ──────────────────────────────────────────────────────────

  await test("rights: set_task_parent is SECURITY INVOKER with lock_timeout 5s; authenticated + service_role may run it, anon and PUBLIC may not", async () => {
    const fn = "set_task_parent(uuid,uuid,uuid,boolean,text)";
    assert.equal(psql(`SELECT has_function_privilege('anon', '${fn}', 'EXECUTE');`), "f");
    assert.equal(psql(`SELECT has_function_privilege('authenticated', '${fn}', 'EXECUTE');`), "t");
    assert.equal(psql(`SELECT has_function_privilege('service_role', '${fn}', 'EXECUTE');`), "t");
    assert.equal(psql(`SELECT count(*) FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = '${fn}'::regprocedure AND a.grantee = 0;`), "0", "no PUBLIC grant");
    assert.equal(psql(`SELECT prosecdef FROM pg_proc WHERE oid = '${fn}'::regprocedure;`), "f");
    assert.match(psql(`SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE oid = '${fn}'::regprocedure;`), /lock_timeout=5s/);
    const anon = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await anon.rpc("set_task_parent", { p_user_id: A.id, p_task_id: randomUUID(), p_parent_task_id: null });
    assert.ok(error, "anon is refused");
    assert.match(`${error.code} ${error.message}`, /42501|permission denied/i);
  });

  await test("same user: a task goes under a parent; the same parent again changes nothing; null clears (once)", async () => {
    const parent = await insertTask(A, { title: "Parent" });
    const child = await insertTask(A, { title: "Child" });
    const set = await setOk(A, child.id, parent.id);
    assert.deepEqual({ changed: set.changed, parent: set.parent_task_id, previous: set.previous_parent_task_id }, { changed: true, parent: parent.id, previous: null });
    assert.equal(parentOf(child.id), parent.id);
    const again = await setOk(A, child.id, parent.id);
    assert.equal(again.changed, false);
    const cleared = await setOk(A, child.id, null);
    assert.deepEqual({ changed: cleared.changed, previous: cleared.previous_parent_task_id }, { changed: true, previous: parent.id });
    assert.equal(parentOf(child.id), null);
    assert.equal((await setOk(A, child.id, null)).changed, false);
    assert.equal(psql(`SELECT count(*) FROM task_dependencies WHERE task_id IN ('${parent.id}', '${child.id}') OR depends_on_task_id IN ('${parent.id}', '${child.id}');`), "0", "no waits-on links");
  });

  await test("move: a child moves to another parent", async () => {
    const p1 = await insertTask(A);
    const p2 = await insertTask(A);
    const child = await insertTask(A);
    await setOk(A, child.id, p1.id);
    const moved = await setOk(A, child.id, p2.id);
    assert.equal(moved.previous_parent_task_id, p1.id);
    assert.equal(parentOf(child.id), p2.id);
  });

  await test("other user: another user's task as parent is parent_not_found; another user's task as the child is not_found; another user's id is 42501", async () => {
    const mine = await insertTask(A);
    const theirs = await insertTask(B);
    await refused(A, mine.id, theirs.id, "parent_not_found");
    await refused(A, theirs.id, mine.id, "not_found");
    await refused(A, mine.id, randomUUID(), "parent_not_found");
    const { error } = await A.client.rpc("set_task_parent", { p_user_id: B.id, p_task_id: theirs.id, p_parent_task_id: null });
    assert.equal(error?.code, "42501");
    // Under service_role (the API key path) the user id scopes every read: still refused.
    const viaService = await admin.rpc("set_task_parent", { p_user_id: A.id, p_task_id: mine.id, p_parent_task_id: theirs.id });
    assert.equal(viaService.data?.reason, "parent_not_found");
    assert.equal(parentOf(mine.id), null);
  });

  await test("self: a task can't be its own parent", async () => {
    const task = await insertTask(A);
    await refused(A, task.id, task.id, "self");
  });

  await test("loop: a parent under its own child or grandchild is refused", async () => {
    const [top, mid, low] = await chain(A, 3);
    await refused(A, top, mid, "loop");
    await refused(A, top, low, "loop");
    await refused(A, mid, low, "loop");
    // A sideways move is fine.
    const other = await insertTask(A);
    await setOk(A, other.id, low);
  });

  await test("depth: a chain may hold 10 tasks, not 11 (a leaf or a whole subtree)", async () => {
    const ids = await chain(A, 10);
    const leaf = await insertTask(A);
    await refused(A, leaf.id, ids[9], "too_deep");
    await setOk(A, leaf.id, ids[8]); // 9 + 1 = 10
    const sub = await chain(A, 2); // a parent with one child: height 2
    await refused(A, sub[0], ids[8], "too_deep"); // 9 + 2 = 11
    await setOk(A, sub[0], ids[7]); // 8 + 2 = 10
    const { data } = await setParent(A, leaf.id, ids[9]);
    assert.equal(data.max_chain, 10);
  });

  await test("recurring templates can't be a parent or a child", async () => {
    const template = await insertTask(A, { is_recurring_template: true, recurrence: { frequency: "weekly", next_due: day(3), enabled: true } });
    const task = await insertTask(A);
    await refused(A, task.id, template.id, "recurring_template");
    await refused(A, template.id, task.id, "recurring_template");
  });

  await test("closed parent: an open task can't go under a Done / Missed / Parked parent; a Done task can", async () => {
    for (const status of ["Done", "Missed", "Parked"]) {
      const parent = await insertTask(A, { status });
      const open = await insertTask(A, { status: "In Progress" });
      await refused(A, open.id, parent.id, "parent_closed");
    }
    const doneParent = await insertTask(A, { status: "Done" });
    const doneChild = await insertTask(A, { status: "Done" });
    await setOk(A, doneChild.id, doneParent.id);
  });

  await test("check only: every check runs and nothing is written", async () => {
    const parent = await insertTask(A);
    const child = await insertTask(A);
    const { data } = await setParent(A, child.id, parent.id, true);
    assert.deepEqual({ ok: data.ok, changed: data.changed, check_only: data.check_only }, { ok: true, changed: false, check_only: true });
    assert.equal(parentOf(child.id), null);
    const loop = await setParent(A, parent.id, parent.id, true);
    assert.equal(loop.data.reason, "self");
  });

  await test("066's guard still refuses every other write: a direct insert with a parent, a direct UPDATE to a new parent, the setting naming another pair", async () => {
    const parent = await insertTask(A);
    const other = await insertTask(A);
    const insert = await A.client.from("tasks").insert({ user_id: A.id, title: "Direct", parent_task_id: parent.id }).select().single();
    assert.match(insert.error?.message ?? "", /steps are made only by Break into tasks/);
    const child = await insertTask(A);
    const update = await A.client.from("tasks").update({ parent_task_id: parent.id }).eq("id", child.id).select();
    assert.match(update.error?.message ?? "", /can only be cleared, not changed/);
    // The setting can't be set through the API (set_config isn't exposed).
    const config = await A.client.rpc("set_config", { setting_name: "mission_control.set_task_parent", new_value: `${child.id}>${parent.id}`, is_local: true });
    assert.ok(config.error, "set_config is not callable");
    // Even with the setting, only the exact task > parent pair passes.
    const wrongPair = psqlFails(`BEGIN; SELECT set_config('mission_control.set_task_parent', '${child.id}>${other.id}', true); UPDATE tasks SET parent_task_id = '${parent.id}' WHERE id = '${child.id}'; COMMIT;`);
    assert.match(wrongPair, /can only be cleared, not changed/);
    assert.equal(parentOf(child.id), null);
    // A direct clear is still allowed (066).
    await setOk(A, child.id, parent.id);
    const clear = await A.client.from("tasks").update({ parent_task_id: null }).eq("id", child.id).select();
    assert.equal(clear.error, null);
    assert.equal(parentOf(child.id), null);
  });

  await test("two opposite moves at once: the second waits on the first's lock and is then refused as a loop", async () => {
    const x = await insertTask(A);
    const y = await insertTask(A);
    const s1 = connection("s1");
    const s2 = connection("s2");
    try {
      s1.send(`BEGIN; SELECT (set_task_parent('${A.id}', '${x.id}', '${y.id}'))->>'ok' AS one; SELECT 'S1-HELD';`);
      await s1.wait("S1-HELD");
      s2.send(`SELECT 'S2-' || ((set_task_parent('${A.id}', '${y.id}', '${x.id}'))->>'reason') AS two;`);
      assert.ok(await someoneWaitsOnALock(), "the second move waits");
      assert.doesNotMatch(s2.output(), /S2-/);
      s1.send("COMMIT; SELECT 'S1-DONE';");
      await s1.wait("S1-DONE");
      await s2.wait("S2-");
      assert.match(s2.output(), /S2-loop/);
    } finally {
      await s1.end();
      await s2.end();
    }
    assert.equal(parentOf(x.id), y.id);
    assert.equal(parentOf(y.id), null);
  });

  // Break into tasks, unchanged.
  const project = (await A.client.from("projects").insert({ user_id: A.id, name: `Break ${randomUUID().slice(0, 6)}`, tags: [] }).select().single()).data;
  async function umbrellaWithRows(texts) {
    const umbrella = await insertTask(A, { title: "Umbrella", status: "In Progress", owner: "brent", project_id: project.id, due_at: endOf(day(5)) });
    const rows = [];
    for (const [i, text] of texts.entries()) {
      rows.push((await A.client.from("task_checklist_items").insert({ user_id: A.id, task_id: umbrella.id, text, is_done: false, sort_order: i }).select().single()).data);
    }
    return { umbrella, rows };
  }
  const breakBody = (rows, name) => ({
    destination: { kind: "new_section", name },
    steps: rows.map((r) => ({ checklist_item_id: r.id, due_date: day(2), owner: "brent", waits_on_previous: false })),
  });

  let broken = null;
  await test("Break into tasks still works: steps linked to the umbrella and their rows, then Undo takes them back", async () => {
    const first = await umbrellaWithRows(["Step one", "Step two"]);
    const made = await breakTask(A, first.umbrella.id, breakBody(first.rows, `Steps ${randomUUID().slice(0, 4)}`));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.task_ids.length, 2);
    for (const [i, id] of made.body.task_ids.entries()) {
      assert.equal(psql(`SELECT parent_task_id || '|' || source_checklist_item_id FROM tasks WHERE id = '${id}';`), `${first.umbrella.id}|${first.rows[i].id}`);
    }
    const undo = await breakTask(A, first.umbrella.id, { action: "undo", break_id: made.body.break_id });
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.equal(psql(`SELECT count(*) FROM tasks WHERE id = ANY(ARRAY['${made.body.task_ids.join("','")}']::uuid[]);`), "0");
    // And again, kept for the next tests.
    const second = await umbrellaWithRows(["Step A", "Step B"]);
    const again = await breakTask(A, second.umbrella.id, breakBody(second.rows, `Steps ${randomUUID().slice(0, 4)}`));
    assert.equal(again.status, 201, JSON.stringify(again.body));
    broken = { ...second, made: again.body };
  });

  await test("a Break into tasks step only moves back under its own umbrella; it can be cleared; Undo then refuses (changed)", async () => {
    const [stepA, stepB] = broken.made.task_ids;
    const elsewhere = await insertTask(A);
    await refused(A, stepA, elsewhere.id, "break_step");
    await setOk(A, stepA, null);
    assert.equal(psql(`SELECT source_checklist_item_id FROM tasks WHERE id = '${stepA}';`), broken.rows[0].id, "the source row id stays (pace counts the pair once)");
    await refused(A, stepA, elsewhere.id, "break_step");
    await setOk(A, stepA, broken.umbrella.id);
    // A child under a step: allowed, and Undo then refuses rather than delete it.
    const grandchild = await insertTask(A);
    await setOk(A, grandchild.id, stepB);
    const undo = await breakTask(A, broken.umbrella.id, { action: "undo", break_id: broken.made.break_id });
    assert.equal(undo.status, 409, JSON.stringify(undo.body));
    assert.equal(undo.body.reason, "changed");
    assert.equal(psql(`SELECT count(*) FROM tasks WHERE id IN ('${stepA}', '${stepB}', '${grandchild.id}');`), "3");
  });

  await test("a task that already has children (from set_task_parent) can't be broken (066's already_broken)", async () => {
    const { umbrella, rows } = await umbrellaWithRows(["Row one"]);
    const child = await insertTask(A);
    await setOk(A, child.id, umbrella.id);
    const made = await breakTask(A, umbrella.id, breakBody(rows, `Steps ${randomUUID().slice(0, 4)}`));
    assert.equal(made.status, 409, JSON.stringify(made.body));
    assert.equal(made.body.reason, "already_broken");
  });

  await test("rollback and re-apply (twice): set_task_parent goes and comes back, 066's guard is restored byte for byte, no row is rewritten", async () => {
    const parent = await insertTask(A);
    const child = await insertTask(A);
    await setOk(A, child.id, parent.id);
    const before = userHash(A.id);
    const guard066 = (() => {
      const text = readFileSync(new URL("../supabase/migrations/066_break_task_into_tasks.sql", import.meta.url), "utf8");
      const start = text.indexOf("AS $$", text.indexOf("CREATE OR REPLACE FUNCTION tasks_guard_parent_task()")) + 5;
      return text.slice(start, text.indexOf("$$;", start));
    })();
    for (let round = 0; round < 2; round += 1) {
      psql(ROLLBACK);
      assert.equal(psql("SELECT count(*) FROM pg_proc WHERE proname = 'set_task_parent';"), "0");
      assert.equal(psql("SELECT prosrc FROM pg_proc WHERE proname = 'tasks_guard_parent_task';"), guard066.trim(), "066's guard body, byte for byte");
      assert.equal(userHash(A.id), before, "rollback rewrites no row");
      assert.equal(parentOf(child.id), parent.id, "a parent set through 077 stays");
      const other = await insertTask(A);
      const update = await A.client.from("tasks").update({ parent_task_id: other.id }).eq("id", child.id).select();
      assert.match(update.error?.message ?? "", /can only be cleared, not changed/);
      psql(MIGRATION);
      psql(MIGRATION); // idempotent
      assert.equal(psql("SELECT count(*) FROM pg_proc WHERE proname = 'set_task_parent';"), "1");
      assert.equal(psql(`SELECT has_function_privilege('anon', 'set_task_parent(uuid,uuid,uuid,boolean,text)', 'EXECUTE');`), "f");
      psql(`DELETE FROM tasks WHERE id = '${other.id}';`);
      assert.equal(userHash(A.id), before, "re-apply rewrites no row");
    }
    await waitForFunction(true);
    await setOk(A, child.id, null);
  });

  // ── Part 2: the routes ───────────────────────────────────────────────────

  const titleCount = (title) => psql(`SELECT count(*) FROM tasks WHERE user_id = '${A.id}' AND title = '${title.replace(/'/g, "''")}';`);

  await test("POST /api/tasks with parent_task_id: the child is made under the parent and takes the parent's owner", async () => {
    const parent = await insertTask(A, { owner: "brent" });
    const made = await createTask(A, { title: "Child inherits", parent_task_id: parent.id });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.parent_task_id, parent.id);
    assert.equal(made.body.owner, "brent");
    assert.equal(psql(`SELECT parent_task_id || '|' || owner FROM tasks WHERE id = '${made.body.id}';`), `${parent.id}|brent`);
    assert.equal(psql(`SELECT count(*) FROM task_dependencies WHERE task_id = '${parent.id}' OR task_id = '${made.body.id}';`), "0", "the parent doesn't wait on it");
  });

  await test("POST: an owner given wins over the parent's; no parent keeps the default agent; an agent parent gives agent", async () => {
    const brentParent = await insertTask(A, { owner: "brent" });
    const agentParent = await insertTask(A, { owner: "agent" });
    const explicit = await createTask(A, { title: "Explicit owner", parent_task_id: brentParent.id, owner: "agent" });
    assert.equal(explicit.body.owner, "agent");
    const plain = await createTask(A, { title: "No parent" });
    assert.equal(plain.body.owner, "agent");
    assert.equal(plain.body.parent_task_id, null);
    const fromAgent = await createTask(A, { title: "Agent parent", parent_task_id: agentParent.id });
    assert.equal(fromAgent.body.owner, "agent");
    const explicitBrent = await createTask(A, { title: "Brent under agent", parent_task_id: agentParent.id, owner: "brent" });
    assert.equal(explicitBrent.body.owner, "brent");
    const nullParent = await createTask(A, { title: "Null parent", parent_task_id: null });
    assert.equal(nullParent.status, 201);
    assert.equal(nullParent.body.parent_task_id, null);
  });

  await test("POST refusals create nothing: another user's parent, a missing one, a closed one, a template, a bad id", async () => {
    const theirs = await insertTask(B);
    const closed = await insertTask(A, { status: "Done" });
    const template = await insertTask(A, { is_recurring_template: true, recurrence: { frequency: "weekly", next_due: day(3), enabled: true } });
    const cases = [
      [{ parent_task_id: theirs.id }, 400, "parent_not_found"],
      [{ parent_task_id: randomUUID() }, 400, "parent_not_found"],
      [{ parent_task_id: closed.id }, 409, "parent_closed"],
      [{ parent_task_id: template.id }, 400, "recurring_template"],
      [{ parent_task_id: "not-a-uuid" }, 400, undefined],
      [{ parent_task_id: 42 }, 400, undefined],
    ];
    for (const [extra, status, reason] of cases) {
      const title = `Refused ${randomUUID().slice(0, 6)}`;
      const made = await createTask(A, { title, ...extra });
      assert.equal(made.status, status, `${JSON.stringify(extra)}: ${JSON.stringify(made.body)}`);
      if (reason) assert.equal(made.body.reason, reason);
      assert.equal(titleCount(title), "0", `${JSON.stringify(extra)} left a task behind`);
    }
    // A Done child under a Done parent is fine.
    const doneChild = await createTask(A, { title: "Done child", status: "Done", parent_task_id: closed.id });
    assert.equal(doneChild.status, 201);
  });

  await test("POST atomic: a parent refused by 077 after the insert (chain too deep) removes the new task, with its comment and checklist", async () => {
    const ids = await chain(A, 10);
    const title = `Too deep ${randomUUID().slice(0, 6)}`;
    const made = await createTask(A, { title, parent_task_id: ids[9], initial_comment: "hello", initial_checklist: ["one"] });
    assert.equal(made.status, 400, JSON.stringify(made.body));
    assert.equal(made.body.reason, "too_deep");
    assert.match(made.body.error, /not created; nothing was saved/);
    assert.equal(titleCount(title), "0");
    assert.equal(psql(`SELECT count(*) FROM task_comments WHERE user_id = '${A.id}' AND content = 'hello';`), "0");
    // One level up fits.
    const fits = await createTask(A, { title: `Fits ${randomUUID().slice(0, 6)}`, parent_task_id: ids[8] });
    assert.equal(fits.status, 201, JSON.stringify(fits.body));
  });

  await test("PATCH parent_task_id alone: set, move, clear; refusals answer with plain words and save nothing", async () => {
    const p1 = await insertTask(A, { owner: "brent" });
    const p2 = await insertTask(A);
    const child = await insertTask(A, { owner: "agent" });
    let r = await patchTask(A, child.id, { parent_task_id: p1.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.parent_task_id, p1.id);
    assert.equal(r.body.owner, "agent", "changing the parent never changes the owner");
    r = await patchTask(A, child.id, { parent_task_id: p2.id });
    assert.equal(r.body.parent_task_id, p2.id);
    r = await patchTask(A, child.id, { parent_task_id: null });
    assert.equal(r.status, 200);
    assert.equal(r.body.parent_task_id, null);
    r = await patchTask(A, child.id, { parent_task_id: "" });
    assert.equal(r.status, 200, "empty text clears too");
    r = await patchTask(A, child.id, { parent_task_id: child.id });
    assert.deepEqual([r.status, r.body.reason], [400, "self"]);
    assert.match(r.body.error, /own parent/);
    await setOk(A, p1.id, child.id);
    r = await patchTask(A, child.id, { parent_task_id: p1.id });
    assert.deepEqual([r.status, r.body.reason], [400, "loop"]);
    r = await patchTask(A, child.id, { parent_task_id: (await insertTask(B)).id });
    assert.deepEqual([r.status, r.body.reason], [400, "parent_not_found"]);
    r = await patchTask(A, randomUUID(), { parent_task_id: p2.id });
    assert.equal(r.status, 404);
    r = await patchTask(A, child.id, { parent_task_id: "nope" });
    assert.equal(r.status, 400);
  });

  await test("PATCH parent_task_id with other fields: a refused parent saves nothing; an allowed one saves both", async () => {
    const parent = await insertTask(A);
    const child = await insertTask(A, { title: "Before" });
    await setOk(A, parent.id, child.id); // parent is now child's child
    let r = await patchTask(A, child.id, { title: "After", parent_task_id: parent.id });
    assert.deepEqual([r.status, r.body.reason], [400, "loop"], JSON.stringify(r.body));
    assert.equal(psql(`SELECT title FROM tasks WHERE id = '${child.id}';`), "Before");
    const other = await insertTask(A);
    r = await patchTask(A, child.id, { title: "After", parent_task_id: other.id, status: "In Progress" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.title, "After");
    assert.equal(r.body.parent_task_id, other.id);
    assert.equal(psql(`SELECT title || '|' || parent_task_id || '|' || status FROM tasks WHERE id = '${child.id}';`), `After|${other.id}|In Progress`);
  });

  await test("PATCH with cascade \"preview\" saves neither the date nor the parent", async () => {
    const parent = await insertTask(A);
    const child = await insertTask(A, { due_at: endOf(day(2)) });
    const r = await patchTask(A, child.id, { due_at: endOf(day(4)), cascade: "preview", parent_task_id: parent.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.preview, true);
    assert.equal(parentOf(child.id), null);
  });

  await test("the FamCal key can't send parent_task_id (its allowlist refuses it)", async () => {
    const parent = await insertTask(A, { tags: ["personal"] });
    const child = await insertTask(A, { tags: ["personal"] });
    const r = await patchTask(A, child.id, { parent_task_id: parent.id }, "famcal_api_key");
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, /parent_task_id/);
    assert.equal(parentOf(child.id), null);
  });

  // ── Fix round 1 (Fable 73d69a3f, Codex Astra) ─────────────────────────────

  await test("FR1 P2 repro A: an open task with {status: Done, parent: <Done parent>} is judged on Done: both save", async () => {
    const parent = await insertTask(A, { status: "Done" });
    const child = await insertTask(A, { status: "Planned" });
    const r = await patchTask(A, child.id, { status: "Done", parent_task_id: parent.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(psql(`SELECT status || '|' || coalesce(parent_task_id::text, '') FROM tasks WHERE id = '${child.id}';`), `Done|${parent.id}`);
  });

  await test("FR1 P2 repro B: a Done task with {status: Planned, title, parent: <Done parent>} is refused and nothing saves", async () => {
    const parent = await insertTask(A, { status: "Done" });
    const child = await insertTask(A, { status: "Done", title: "Unchanged" });
    const before = psql(`SELECT t::text FROM tasks t WHERE id = '${child.id}';`);
    const r = await patchTask(A, child.id, { status: "Planned", title: "Changed", parent_task_id: parent.id });
    assert.deepEqual([r.status, r.body.reason], [409, "parent_closed"], JSON.stringify(r.body));
    assert.doesNotMatch(r.body.error, /other changes were saved/);
    assert.equal(psql(`SELECT t::text FROM tasks t WHERE id = '${child.id}';`), before, "the row is byte for byte as it was");
    // Also with status alone + parent, and reopening to In Progress.
    const r2 = await patchTask(A, child.id, { status: "In Progress", parent_task_id: parent.id });
    assert.deepEqual([r2.status, r2.body.reason], [409, "parent_closed"]);
    assert.equal(psql(`SELECT t::text FROM tasks t WHERE id = '${child.id}';`), before);
  });

  await test("FR1 P2: set_task_parent's check judges p_status when given (and refuses an unknown status)", async () => {
    const parent = await insertTask(A, { status: "Parked" });
    const child = await insertTask(A, { status: "In Progress" });
    const asDone = await A.client.rpc("set_task_parent", { p_user_id: A.id, p_task_id: child.id, p_parent_task_id: parent.id, p_check_only: true, p_status: "Done" });
    assert.equal(asDone.data?.ok, true, JSON.stringify(asDone));
    const asCurrent = await A.client.rpc("set_task_parent", { p_user_id: A.id, p_task_id: child.id, p_parent_task_id: parent.id, p_check_only: true });
    assert.equal(asCurrent.data?.reason, "parent_closed");
    const bogus = await A.client.rpc("set_task_parent", { p_user_id: A.id, p_task_id: child.id, p_parent_task_id: parent.id, p_check_only: true, p_status: "Finished" });
    assert.equal(bogus.error?.code, "22023", JSON.stringify(bogus));
    // A real write never takes p_status (the status it judges is the row's own).
    const write = await A.client.rpc("set_task_parent", { p_user_id: A.id, p_task_id: child.id, p_parent_task_id: parent.id, p_check_only: false, p_status: "Done" });
    assert.equal(write.error?.code, "22023", JSON.stringify(write));
    assert.equal(parentOf(child.id), null);
  });

  await test("FR1 201 children (first 200 Done, last open): get_task counts all 201, says so, never all done; Today and Portfolio agree", async () => {
    const parent = await insertTask(A, { title: "Many children", status: "In Progress", project_id: project.id, due_at: endOf(day(1)) });
    const base = Date.parse("2026-01-01T00:00:00Z");
    const rows = Array.from({ length: 201 }, (_, i) => ({
      user_id: A.id, title: `Child ${i + 1}`, status: i < 200 ? "Done" : "Planned", project_id: project.id,
      created_at: new Date(base + i * 1000).toISOString(),
    }));
    const { data: made, error } = await A.client.from("tasks").insert(rows).select("id");
    assert.equal(error, null, JSON.stringify(error));
    // Link them the way the API does (one set_task_parent each), in one SQL pass for speed.
    psql(made.map((t) => `SELECT set_task_parent('${A.id}', '${t.id}', '${parent.id}');`).join("\n"));
    assert.equal(psql(`SELECT count(*) FROM tasks WHERE parent_task_id = '${parent.id}';`), "201");

    const got = await getTask(A, parent.id);
    assert.equal(got.status, 200);
    assert.deepEqual(
      { done: got.body.steps_progress.done, total: got.body.steps_progress.total, all_done: got.body.steps_progress.all_done, text: got.body.steps_progress.text },
      { done: 200, total: 201, all_done: false, text: "200/201 tasks done" }
    );
    assert.equal(got.body.step_tasks.length, 200, "the list is bounded");
    assert.equal(got.body.steps_progress.shown, 200);
    assert.match(got.body.steps_progress.list_note, /^Showing the first 200 of 201 child tasks/);

    const weekEnd = new Date(Date.parse(endOf(day(10))));
    const onBoard = (await queries.queryWeeklyBoardTasks(A.client, A.id, weekEnd, 1000)).find((t) => t.id === parent.id);
    assert.equal(onBoard.step_tasks.length, 201, "Today's embed sees every child");
    const input = await portfolioQueries.loadPortfolioInput(A.client, A.id, { getForecast: async () => { throw new Error("no pace"); } });
    assert.deepEqual(input.checklist[parent.id], { done: 200, total: 201 });

    // A few children: no note, everything listed.
    const small = await insertTask(A);
    const kid = await insertTask(A);
    await setOk(A, kid.id, small.id);
    const few = await getTask(A, small.id);
    assert.equal(few.body.steps_progress.total, 1);
    assert.equal(few.body.steps_progress.shown, 1);
    assert.equal(few.body.steps_progress.list_note, null);
  });

  await test("FR1 LOW-2 owner inherit: only when neither owner nor owner_label is sent; owner_label alone means an agent", async () => {
    const brentParent = await insertTask(A, { owner: "brent" });
    const agentParent = await insertTask(A, { owner: "agent", owner_label: "PM" });
    const cases = [
      [brentParent, {}, "brent", null],
      [brentParent, { owner_label: "Codex" }, "agent", "Codex"],
      [brentParent, { owner_label: null }, "brent", null],
      [brentParent, { owner_label: "" }, "brent", null],
      [brentParent, { owner: "brent", owner_label: "Codex" }, "brent", "Codex"],
      [agentParent, {}, "agent", null],
      [agentParent, { owner_label: "Codex" }, "agent", "Codex"],
      [agentParent, { owner: "brent" }, "brent", null],
    ];
    for (const [parent, extra, owner, label] of cases) {
      const made = await createTask(A, { title: `Owner case ${randomUUID().slice(0, 6)}`, parent_task_id: parent.id, ...extra });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.deepEqual([made.body.owner, made.body.owner_label], [owner, label], `${parent === brentParent ? "brent" : "agent"} parent + ${JSON.stringify(extra)}`);
    }
  });

  await test("display: a child with no checklist row behind it counts once in get_task, Today and the Portfolio", async () => {
    const parent = await insertTask(A, { title: "Display parent", status: "In Progress", project_id: project.id, due_at: endOf(day(1)) });
    // The parent's own checklist (2 rows, 1 ticked): with children, progress counts the children instead (066's rule).
    await A.client.from("task_checklist_items").insert([
      { user_id: A.id, task_id: parent.id, text: "Row 1", is_done: true, sort_order: 0 },
      { user_id: A.id, task_id: parent.id, text: "Row 2", is_done: false, sort_order: 1 },
    ]);
    const c1 = await createTask(A, { title: "Display child 1", parent_task_id: parent.id, project_id: project.id, due_at: endOf(day(1)) });
    const c2 = await createTask(A, { title: "Display child 2", parent_task_id: parent.id, project_id: project.id, status: "Done" });
    assert.equal(c1.status, 201);
    assert.equal(c2.status, 201);

    const got = await getTask(A, parent.id);
    assert.deepEqual(got.body.step_tasks.map((s) => s.id).sort(), [c1.body.id, c2.body.id].sort());
    assert.deepEqual(got.body.steps_progress, { done: 1, total: 2, all_done: false, text: "1/2 tasks done", shown: 2, list_note: null });
    const child = await getTask(A, c1.body.id);
    assert.deepEqual(child.body.part_of, { id: parent.id, title: "Display parent", status: "In Progress" });
    assert.equal(child.body.source_checklist_item_id, null);
    assert.deepEqual(child.body.step_tasks, []);

    const weekEnd = new Date(Date.parse(endOf(day(10))));
    const board = await queries.queryWeeklyBoardTasks(A.client, A.id, weekEnd, 500);
    const onBoard = board.find((t) => t.id === parent.id);
    assert.equal(onBoard.step_tasks.length, 2);
    const progress = bit.progressRowsFor(onBoard);
    assert.equal(progress.source, "tasks");
    assert.deepEqual(progress.rows.map((r) => r.is_done).sort(), [false, true]);
    assert.equal(board.filter((t) => t.id === c1.body.id).length, 1, "the child is on the board once, as its own card");

    const input = await portfolioQueries.loadPortfolioInput(A.client, A.id, { getForecast: async () => { throw new Error("no pace"); } });
    assert.deepEqual(input.checklist[parent.id], { done: 1, total: 2 });
    assert.equal(input.tasks.filter((t) => t.parent_task_id === parent.id).length, 2);
  });
} finally {
  for (const id of users) {
    psql(`DELETE FROM tasks WHERE user_id = '${id}'; DELETE FROM project_sections WHERE user_id = '${id}'; DELETE FROM projects WHERE user_id = '${id}';`);
    await admin.auth.admin.deleteUser(id);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
