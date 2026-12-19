#!/usr/bin/env node
// Database tests for plan days (baseline-redesign-v2 step 3, migration 081:
// tasks.plan_day, trg_tasks_plan_day_rules, task_plan_moves +
// trg_tasks_plan_moves), against a LOCAL Supabase stack with every migration
// applied (scripts/test-stack/up.sh):
//
//   PLAN_DAY_TEST_SUPABASE_URL=$STACK_API_URL PLAN_DAY_TEST_ANON_KEY=$STACK_ANON_KEY \
//   PLAN_DAY_TEST_SERVICE_ROLE_KEY=$STACK_SERVICE_ROLE_KEY \
//   PLAN_DAY_TEST_DB_CONTAINER=$STACK_DB_CONTAINER npm run test:task-plan-day-db
//
// Writes run in psql signed in as a throwaway user (SET ROLE authenticated +
// request.jwt.claims, what PostgREST does), so RLS applies; the route tests
// call the real PATCH / create / undo handlers on the real database.
//
// Part 1: 081 itself: rollback leaves the schema exactly as before 081 (a
//         catalog signature), apply twice (re-runnable), the column (DATE, no
//         default, no backfill), the index, the log's policies / grants /
//         indexes, both triggers and functions; rollback and re-apply.
// Part 2: the rules: a due date moved earlier than the plan pulls it along (and
//         a later one leaves it); a start that makes the task multi-day clears
//         it; Park clears it; a repeating pattern holds none; INSERT obeys the
//         same rules and never logs.
// Part 3: the log: one row per change (old / new / source / reason), none for
//         a due-only change, one row per task per transaction (and none for a
//         plan put back inside one), source from the API's header (user /
//         agent) else the JWT role, 'database' from 067's unblock revert; a
//         failing log never breaks the task update; RLS (owner SELECT only, no
//         writes through the API roles); a deleted task takes its rows.
// Part 4: a plan write is not a date write: due_change_id, priority_score,
//         status, unblocked_at, the due-move log (080) and every other task
//         are untouched.
// Part 5: the real routes: a plan-only PATCH on a task with five waiting tasks
//         (session: source user; MCP key: source agent); a due moved earlier
//         through the PATCH clamps it; Backlog / Park clear it and their Undo
//         PATCH puts it back; a cascade Undo moving a task back earlier clamps
//         its plan; the API refuses a plan after the due day, in the past and
//         on a multi-day task; create with a plan; the planned-tasks read for
//         the Today preview (past plans included, Done / Parked excluded).
// Brief (082, step 3 part 3): Park from a brief card clears the plan (source
//         user); a pre-082 brief Undo moving the due date back before a later
//         plan pulls the plan along (due_earlier).
// Each test reports and the run continues; throwaway users are deleted at the end.
// PLAN_DAY_TEST_BEFORE=1 takes 081 off and skips Part 1, to show the rule tests
// failing on a database without 081 (fail-before-fix); 081 is put back at the
// end of that run.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const url = process.env.PLAN_DAY_TEST_SUPABASE_URL;
const anonKey = process.env.PLAN_DAY_TEST_ANON_KEY;
const serviceKey = process.env.PLAN_DAY_TEST_SERVICE_ROLE_KEY;
const dbContainer = process.env.PLAN_DAY_TEST_DB_CONTAINER;
const BEFORE = process.env.PLAN_DAY_TEST_BEFORE === "1";

if (!url || !anonKey || !serviceKey || !dbContainer) {
  console.error("Set PLAN_DAY_TEST_SUPABASE_URL, PLAN_DAY_TEST_ANON_KEY, PLAN_DAY_TEST_SERVICE_ROLE_KEY and PLAN_DAY_TEST_DB_CONTAINER (local stack only).");
  process.exit(2);
}
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error(`Refusing to run against ${url}: this test creates and deletes users and rolls a migration back. Local stacks only.`);
  process.exit(2);
}

process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;

const MIGRATION = readFileSync(new URL("../supabase/migrations/081_task_plan_day.sql", import.meta.url), "utf8");
const ROLLBACK = readFileSync(new URL("../supabase/rollbacks/081_task_plan_day.down.sql", import.meta.url), "utf8");

function psql(sql) {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
  ).trim();
}
function psqlWithStderr(sql) {
  const result = spawnSync("docker", ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], { input: sql, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return { out: result.stdout.trim(), err: result.stderr };
}
function psqlFails(sql) {
  try {
    psql(sql);
  } catch (error) {
    return String(error.stderr ?? error.message);
  }
  throw new Error(`expected an error from: ${sql.slice(0, 200)}`);
}
const json = (sql) => JSON.parse(psql(sql) || "null");
const claims = (userId) => `'{"sub":"${userId}","role":"authenticated"}'`;
const asUser = (userId, sql, headers = null) =>
  psql(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', ${claims(userId)}, true) IS NOT NULL;${headers ? ` SELECT set_config('request.headers', ${q(JSON.stringify(headers))}, true) IS NOT NULL;` : ""} ${sql}; COMMIT;`)
    .split("\n")
    .slice(headers ? 2 : 1)
    .join("\n")
    .trim();
const asUserFails = (userId, sql) =>
  psqlFails(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', ${claims(userId)}, true) IS NOT NULL; ${sql}; COMMIT;`);
const q = (value) => (value === null || value === undefined ? "NULL" : `'${String(value).replace(/'/g, "''")}'`);

const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const users = [];
const logins = new Map();
async function makeUser(prefix) {
  const password = randomUUID();
  const { data, error } = await admin.auth.admin.createUser({ email: `${prefix}-${randomUUID().slice(0, 8)}@example.test`, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  logins.set(data.user.id, { email: data.user.email, password });
  return data.user.id;
}
async function userClient(id) {
  const client = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword(logins.get(id));
  if (error) throw error;
  return client;
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n  ${String(error?.stack ?? error).split("\n").slice(0, 10).join("\n  ")}`);
  }
}

// Days relative to the real ET today (the API refuses a plan in the past).
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const D = (days) => {
  const d = new Date(`${TODAY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
// End of an ET day (17:00 ET is safely inside it in EST and EDT).
const at = (date, hour = 17) => {
  for (const offset of ["-05:00", "-04:00"]) {
    const iso = new Date(`${date}T${String(hour).padStart(2, "0")}:00:00${offset}`).toISOString();
    const et = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
    const parts = Object.fromEntries(et.map((p) => [p.type, p.value]));
    if (`${parts.year}-${parts.month}-${parts.day}` === date && Number(parts.hour) === hour) return iso;
  }
  throw new Error(`no ET instant for ${date}`);
};

function makeTask(userId, fields = {}) {
  const row = { title: `Task ${randomUUID().slice(0, 6)}`, status: "Planned", base_priority: 50, priority_score: 50, ...fields };
  const columns = ["user_id", ...Object.keys(row)];
  const values = [q(userId), ...Object.values(row).map((value) => (Array.isArray(value) ? `ARRAY[${value.map(q).join(",")}]::TEXT[]` : typeof value === "boolean" ? String(value) : q(value)))];
  return asUser(userId, `INSERT INTO tasks (${columns.join(", ")}) VALUES (${values.join(", ")}) RETURNING id`);
}
const planOf = (taskId) => psql(`SELECT COALESCE(plan_day::text, 'null') FROM tasks WHERE id = ${q(taskId)};`);
const planMoves = (taskId) =>
  json(`SELECT COALESCE(json_agg(json_build_array(old_plan_day, new_plan_day, source, reason) ORDER BY moved_at, id), '[]') FROM task_plan_moves WHERE task_id = ${q(taskId)};`);
const dueMoves = (taskId) => Number(psql(`SELECT count(*) FROM task_due_moves WHERE task_id = ${q(taskId)};`));
const hasColumn = () => psql(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'tasks' AND column_name = 'plan_day';`) === "1";

// Every public table, column, index, trigger, function and policy: equal signatures = the same schema.
const SIGNATURE_SQL = `SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (
  SELECT 'col:' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || COALESCE(column_default, '') AS x FROM information_schema.columns WHERE table_schema = 'public'
  UNION ALL SELECT 'trg:' || tgrelid::regclass::text || '.' || tgname || ':' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text NOT LIKE '%.%'
  UNION ALL SELECT 'idx:' || indexname || ':' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'fn:' || p.oid::regprocedure::text || ':' || md5(p.prosrc) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
  UNION ALL SELECT 'pol:' || tablename || '.' || policyname || ':' || cmd FROM pg_policies WHERE schemaname = 'public'
  UNION ALL SELECT 'rel:' || c.relname || ':' || c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
) s;`;

const userA = await makeUser("plan-a");
const userB = await makeUser("plan-b");

try {
  if (BEFORE) {
    psql(ROLLBACK);
    console.log("# PLAN_DAY_TEST_BEFORE=1: 081 taken off; Part 1 skipped (fail-before run).");
  } else {
    // ── Part 1: 081 itself ──────────────────────────────────────────────────
    await test("081: rollback leaves the schema exactly as before 081 (signature), apply twice is re-runnable, and down → up → down gives the same pre-081 schema again", () => {
      try {
        psql(ROLLBACK);
        assert.equal(hasColumn(), false);
        const before = psql(SIGNATURE_SQL);
        psql(MIGRATION);
        psql(MIGRATION);
        assert.equal(hasColumn(), true);
        const applied = psql(SIGNATURE_SQL);
        assert.notEqual(applied, before);
        psql(ROLLBACK);
        psql(ROLLBACK);
        assert.equal(psql(SIGNATURE_SQL), before, "the rollback (run twice) restores the pre-081 schema");
        psql(MIGRATION);
        assert.equal(psql(SIGNATURE_SQL), applied, "re-applied: the same 081 schema");
      } finally {
        // Whatever failed above, the rest of the suite runs with 081 on.
        if (!hasColumn()) psql(MIGRATION);
      }
    });

    await test("081: tasks.plan_day is a nullable DATE with no default and no backfill; the partial index (user_id, plan_day) WHERE plan_day IS NOT NULL", () => {
      assert.equal(psql(`SELECT data_type || ',' || is_nullable || ',' || COALESCE(column_default, '-') FROM information_schema.columns WHERE table_name = 'tasks' AND column_name = 'plan_day';`), "date,YES,-");
      assert.equal(psql(`SELECT count(*) FROM tasks WHERE plan_day IS NOT NULL;`), "0", "no backfill: every task sits on its due day");
      assert.match(psql(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_tasks_user_plan_day';`), /ON public\.tasks USING btree \(user_id, plan_day\) WHERE \(plan_day IS NOT NULL\)/);
    });

    await test("081: the plan log: RLS on, 4 policies (owner SELECT; no INSERT / UPDATE / DELETE), SELECT-only grants, no anon, its indexes, FK to tasks ON DELETE CASCADE and none to auth.users", () => {
      assert.equal(psql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.task_plan_moves'::regclass;`), "t");
      assert.deepEqual(
        psql(`SELECT string_agg(cmd || ':' || COALESCE(qual, '') || '|' || COALESCE(with_check, ''), ';' ORDER BY cmd) FROM pg_policies WHERE tablename = 'task_plan_moves';`).split(";"),
        ["DELETE:false|", "INSERT:|false", "SELECT:(( SELECT auth.uid() AS uid) = user_id)|", "UPDATE:false|false"]
      );
      for (const role of ["authenticated", "service_role"]) {
        assert.equal(psql(`SELECT has_table_privilege('${role}', 'public.task_plan_moves', 'SELECT');`), "t", `${role} SELECT`);
        for (const right of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
          assert.equal(psql(`SELECT has_table_privilege('${role}', 'public.task_plan_moves', '${right}');`), "f", `${role} ${right}`);
        }
      }
      assert.equal(psql(`SELECT has_table_privilege('anon', 'public.task_plan_moves', 'SELECT');`), "f");
      assert.deepEqual(
        psql(`SELECT string_agg(indexname, ',' ORDER BY indexname) FROM pg_indexes WHERE tablename = 'task_plan_moves';`).split(","),
        ["idx_task_plan_moves_task_moved", "idx_task_plan_moves_user_moved", "task_plan_moves_pkey"]
      );
      assert.deepEqual(
        psql(`SELECT string_agg(confrelid::regclass::text || ':' || confdeltype::text, ',') FROM pg_constraint WHERE conrelid = 'public.task_plan_moves'::regclass AND contype = 'f';`).split(","),
        ["tasks:c"]
      );
      assert.equal(psql(`SELECT column_default FROM information_schema.columns WHERE table_name = 'task_plan_moves' AND column_name = 'moved_at';`), "clock_timestamp()");
    });

    await test("081: the triggers and functions: BEFORE rules on due_at/start_at/plan_day/status/is_recurring_template only while a plan is set; AFTER log on any UPDATE that changes the plan (so BEFORE-trigger clamps are logged); SECURITY DEFINER, fixed search_path, lock_timeout 50ms, no EXECUTE for the API roles", () => {
      assert.match(
        psql(`SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'trg_tasks_plan_day_rules';`),
        /BEFORE INSERT OR UPDATE OF due_at, start_at, plan_day, status, is_recurring_template ON public\.tasks FOR EACH ROW WHEN \(\(new\.plan_day IS NOT NULL\)\) EXECUTE FUNCTION tasks_plan_day_rules\(\)/
      );
      assert.match(
        psql(`SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'trg_tasks_plan_moves';`),
        /AFTER UPDATE ON public\.tasks FOR EACH ROW WHEN \(\(old\.plan_day IS DISTINCT FROM new\.plan_day\)\) EXECUTE FUNCTION task_plan_moves_record\(\)/
      );
      assert.equal(psql(`SELECT prosecdef FROM pg_proc WHERE proname = 'task_plan_moves_record';`), "t");
      assert.equal(psql(`SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE proname = 'task_plan_moves_record';`), "search_path=public, pg_temp,lock_timeout=50ms");
      assert.equal(psql(`SELECT prosecdef FROM pg_proc WHERE proname = 'tasks_plan_day_rules';`), "f");
      for (const fn of ["task_plan_moves_record()", "tasks_plan_day_rules()"]) {
        assert.equal(psql(`SELECT has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE');`), "f", fn);
      }
      // 080's due-move trigger still fires only on due_at.
      assert.match(psql(`SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'trg_tasks_due_moves';`), /AFTER UPDATE OF due_at ON public\.tasks/);
    });
  }

  // ── Part 2: the rules ────────────────────────────────────────────────────
  await test("Q4: a due date moved to a day BEFORE the plan pulls the plan to that day (logged 'due_earlier'); a due date moved later leaves it; the due day itself is fine", () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(5))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET due_at = ${q(at(D(9)))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), D(5), "a later due date leaves the plan");
    asUser(userA, `UPDATE tasks SET due_at = ${q(at(D(5)))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), D(5), "due on the plan day: plan unchanged");
    asUser(userA, `UPDATE tasks SET due_at = ${q(at(D(3)))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), D(3), "pulled along to the new due day");
    assert.deepEqual(planMoves(t), [[null, D(5), "authenticated", "plan"], [D(5), D(3), "authenticated", "due_earlier"]]);
  });

  await test("Q4 (ET days): a due at 23:30 ET on the plan day is the same day (no clamp); clearing the due date leaves the plan (Q5)", () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(4))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET due_at = ${q(at(D(4), 23))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), D(4));
    asUser(userA, `UPDATE tasks SET due_at = NULL WHERE id = ${q(t)}`);
    assert.equal(planOf(t), D(4), "a plan with no due date stays (placed by plan)");
  });

  await test("Q7: a start date that makes the task multi-day clears the plan (logged 'multi_day'); a start on the due day (one-day task) keeps it", () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(5))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET start_at = ${q(at(D(6), 9))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), D(5), "start on the due day: still a one-day task");
    asUser(userA, `UPDATE tasks SET start_at = ${q(at(D(2), 9))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), "null");
    assert.deepEqual(planMoves(t).at(-1), [D(5), null, "authenticated", "multi_day"]);
    // And a plan can't be put on a multi-day task by SQL either.
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), "null");
  });

  await test("Q16: Park clears the plan on every path (a plain status UPDATE; logged 'parked'); Undo (status back + plan) puts it back; Backlog with no date (the app's PATCH) logs 'backlog'", () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET status = 'Parked' WHERE id = ${q(t)}`);
    assert.equal(planOf(t), "null");
    assert.deepEqual(planMoves(t).at(-1), [D(2), null, "authenticated", "parked"]);
    asUser(userA, `UPDATE tasks SET status = 'Planned', plan_day = ${q(D(2))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), D(2), "Undo puts it back");
    asUser(userA, `UPDATE tasks SET status = 'Backlog', due_at = NULL, plan_day = NULL WHERE id = ${q(t)}`);
    assert.deepEqual(planMoves(t).at(-1), [D(2), null, "authenticated", "backlog"]);
    // A parked task can't hold a plan.
    asUser(userA, `UPDATE tasks SET status = 'Parked' WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(1))} WHERE id = ${q(t)}`);
    assert.equal(planOf(t), "null");
  });

  await test("Q6: a repeating pattern holds no plan (made into a pattern: cleared, logged 'repeat_pattern'); a plan can't be set on one", () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}`);
    psql(`UPDATE tasks SET is_recurring_template = true WHERE id = ${q(t)};`);
    assert.equal(planOf(t), "null");
    assert.deepEqual(planMoves(t).at(-1), [D(2), null, "sql", "repeat_pattern"]);
    psql(`UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)};`);
    assert.equal(planOf(t), "null");
  });

  await test("INSERT obeys the rules (a plan after the due day is pulled to it; multi-day or Parked = none) and never logs", () => {
    const a = makeTask(userA, { due_at: at(D(3)), plan_day: D(5) });
    assert.equal(planOf(a), D(3));
    const b = makeTask(userA, { start_at: at(D(1), 9), due_at: at(D(4)), plan_day: D(2) });
    assert.equal(planOf(b), "null");
    const c = makeTask(userA, { status: "Parked", plan_day: D(2) });
    assert.equal(planOf(c), "null");
    const d = makeTask(userA, { plan_day: D(2) });
    assert.equal(planOf(d), D(2), "no due date: the plan stands (Q5)");
    for (const t of [a, b, c, d]) assert.deepEqual(planMoves(t), [], "no row on INSERT");
  });

  // ── Part 3: the log ──────────────────────────────────────────────────────
  await test("log: one row per plan change (set, move, clear) with old/new/source/reason; none for a due-only change, the same value, or another column", () => {
    const t = makeTask(userA, { due_at: at(D(8)) });
    asUser(userA, `UPDATE tasks SET due_at = ${q(at(D(9)))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET title = 'Renamed' WHERE id = ${q(t)}`);
    assert.deepEqual(planMoves(t), [], "due-only and title-only changes write no plan row");
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET plan_day = NULL WHERE id = ${q(t)}`);
    assert.deepEqual(planMoves(t), [
      [null, D(2), "authenticated", "plan"],
      [D(2), D(3), "authenticated", "plan"],
      [D(3), null, "authenticated", "plan"],
    ]);
  });

  await test("log source: the API's x-baseline-plan-source header says user or agent; anything else falls back to the JWT role; plain SQL is 'sql'", () => {
    const t = makeTask(userA, { due_at: at(D(8)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(1))} WHERE id = ${q(t)}`, { "x-baseline-plan-source": "agent" });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}`, { "x-baseline-plan-source": "user" });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)}`, { "x-baseline-plan-source": "admin; drop table" });
    psql(`UPDATE tasks SET plan_day = ${q(D(4))} WHERE id = ${q(t)};`);
    assert.deepEqual(planMoves(t).map((row) => row[2]), ["agent", "user", "authenticated", "sql"]);
  });

  await test("log: one row per task per transaction (A → B → C in one transaction = A → C); a plan put back inside one transaction = no row; a bulk UPDATE logs each task once", () => {
    const t = makeTask(userA, { due_at: at(D(8)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(1))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}; UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)}`);
    assert.deepEqual(planMoves(t).at(-1), [D(1), D(3), "authenticated", "plan"]);
    const count = planMoves(t).length;
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(4))} WHERE id = ${q(t)}; UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)}`);
    assert.equal(planMoves(t).length, count, "back where it began: no row");
    const many = [1, 2, 3].map(() => makeTask(userA, { due_at: at(D(8)) }));
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(5))} WHERE id IN (${many.map(q).join(",")})`);
    for (const id of many) assert.deepEqual(planMoves(id), [[null, D(5), "authenticated", "plan"]]);
  });

  await test("log: a failing log write never breaks the task update (the plan still saves, a WARNING, no row); with the log locked by another session the update commits at once (NOWAIT)", () => {
    const t = makeTask(userA, { due_at: at(D(8)) });
    // Make every insert into the log fail for this one statement (a CHECK that rejects everything).
    const { err } = psqlWithStderr(`BEGIN;
      ALTER TABLE task_plan_moves ADD CONSTRAINT plan_moves_test_reject CHECK (false) NOT VALID;
      UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)};
      ALTER TABLE task_plan_moves DROP CONSTRAINT plan_moves_test_reject;
      COMMIT;`);
    assert.match(err, /task_plan_moves: plan change of task .* not recorded \(SQLSTATE 23514\)/);
    assert.equal(planOf(t), D(2));
    assert.deepEqual(planMoves(t), []);
    // Lock the log in another session and hold it; the plan update must not wait.
    const holder = spawnSync("docker", ["exec", "-d", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-c", "BEGIN; LOCK TABLE task_plan_moves IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(4); COMMIT;"], { encoding: "utf8" });
    assert.equal(holder.status, 0);
    spawnSync("sleep", ["0.7"]);
    const started = Date.now();
    const result = psqlWithStderr(`SET statement_timeout = '1s'; UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)};`);
    assert.ok(Date.now() - started < 3000, "did not wait for the lock");
    assert.match(result.err, /SQLSTATE 55P03/);
    assert.equal(planOf(t), D(3));
    spawnSync("sleep", ["3.5"]);
  });

  await test("RLS: the owner reads their own rows only; nobody inserts, updates or deletes through the API roles; a deleted task takes its rows", async () => {
    const t = makeTask(userA, { due_at: at(D(8)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}`);
    assert.equal(asUser(userA, `SELECT count(*) FROM task_plan_moves WHERE task_id = ${q(t)}`), "1");
    assert.equal(asUser(userB, `SELECT count(*) FROM task_plan_moves WHERE task_id = ${q(t)}`), "0", "another user sees nothing");
    const clientA = await userClient(userA);
    const { data: own } = await clientA.from("task_plan_moves").select("new_plan_day").eq("task_id", t);
    assert.deepEqual(own, [{ new_plan_day: D(2) }]);
    const clientB = await userClient(userB);
    const { data: other } = await clientB.from("task_plan_moves").select("id").eq("task_id", t);
    assert.deepEqual(other, []);
    const ins = await clientA.from("task_plan_moves").insert({ user_id: userA, task_id: t, new_plan_day: D(1) });
    assert.ok(ins.error, "no insert");
    const upd = await clientA.from("task_plan_moves").update({ new_plan_day: D(1) }).eq("task_id", t).select("id");
    assert.ok(upd.error || (upd.data ?? []).length === 0, "no update");
    const del = await clientA.from("task_plan_moves").delete().eq("task_id", t).select("id");
    assert.ok(del.error || (del.data ?? []).length === 0, "no delete");
    assert.equal(psql(`SELECT count(*) FROM task_plan_moves WHERE task_id = ${q(t)};`), "1");
    const svc = await admin.from("task_plan_moves").insert({ user_id: userA, task_id: t, new_plan_day: D(1) });
    assert.ok(svc.error, "service_role can't write it either");
    asUserFails(userA, `INSERT INTO task_plan_moves (user_id, task_id, new_plan_day) VALUES (${q(userA)}, ${q(t)}, ${q(D(1))})`);
    psql(`DELETE FROM tasks WHERE id = ${q(t)};`);
    assert.equal(psql(`SELECT count(*) FROM task_plan_moves WHERE task_id = ${q(t)};`), "0");
  });

  await test("067: an unblock revert that puts a due date back earlier than the plan pulls the plan along, logged 'database' / 'due_earlier'; the revert still works after a plan-only edit (due_change_id unchanged)", () => {
    const blocker = makeTask(userA, { title: "Blocker", due_at: at(D(8)) });
    const waiter = makeTask(userA, { title: "Waiter", status: "Blocked/Waiting", due_at: at(D(-3)) });
    asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(waiter)}, ${q(blocker)})`);
    asUser(userA, `UPDATE tasks SET status = 'Done' WHERE id = ${q(blocker)}`);
    const landed = psql(`SELECT (due_at AT TIME ZONE 'America/New_York')::date FROM tasks WHERE id = ${q(waiter)};`);
    assert.ok(landed >= TODAY, `the unblock moved the past due date to ${landed}`);
    const token = psql(`SELECT due_change_id FROM tasks WHERE id = ${q(waiter)};`);
    asUser(userA, `UPDATE tasks SET plan_day = ${q(landed)} WHERE id = ${q(waiter)}`);
    assert.equal(psql(`SELECT due_change_id FROM tasks WHERE id = ${q(waiter)};`), token, "a plan-only write keeps the change token");
    asUser(userA, `UPDATE tasks SET status = 'Planned' WHERE id = ${q(blocker)}`);
    assert.equal(psql(`SELECT (due_at AT TIME ZONE 'America/New_York')::date FROM tasks WHERE id = ${q(waiter)};`), D(-3), "the revert put the due date back");
    assert.equal(planOf(waiter), D(-3), "the plan came back with it");
    assert.deepEqual(planMoves(waiter).at(-1), [landed, D(-3), "database", "due_earlier"]);
  });

  // ── Part 4: a plan write is not a date write ─────────────────────────────
  await test("a plan-only UPDATE keeps due_at, due_change_id, priority_score, status and the Now-unblocked pill; writes no due-move row and touches no other task", () => {
    const t = makeTask(userA, { due_at: at(D(6)), priority_score: 63 });
    const other = makeTask(userA, { due_at: at(D(7)) });
    psql(`UPDATE tasks SET unblocked_at = now() WHERE id = ${q(t)};`);
    const before = json(`SELECT row_to_json(x) FROM (SELECT due_at, due_change_id, priority_score, status, unblocked_at FROM tasks WHERE id = ${q(t)}) x;`);
    const otherBefore = json(`SELECT row_to_json(x) FROM (SELECT * FROM tasks WHERE id = ${q(other)}) x;`);
    const dueRows = dueMoves(t);
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)}`);
    assert.deepEqual(json(`SELECT row_to_json(x) FROM (SELECT due_at, due_change_id, priority_score, status, unblocked_at FROM tasks WHERE id = ${q(t)}) x;`), before);
    assert.equal(dueMoves(t), dueRows, "no task_due_moves row");
    assert.deepEqual(json(`SELECT row_to_json(x) FROM (SELECT * FROM tasks WHERE id = ${q(other)}) x;`), otherBefore);
  });

  // ── Part 5: the real routes ──────────────────────────────────────────────
  const { NextRequest } = await import("next/server.js");
  const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
  const taskRoute = await import("../src/app/api/tasks/[id]/route.ts");
  const tasksRoute = await import("../src/app/api/tasks/route.ts");
  const dateCascadeRoute = await import("../src/app/api/tasks/[id]/date-cascade/route.ts");
  const planMovesRoute = await import("../src/app/api/tasks/[id]/plan-moves/route.ts");
  const { queryPlannedBoardTasks } = await import("../src/lib/today/queries.ts");
  const clientA = await userClient(userA);
  const params = (id) => ({ params: Promise.resolve({ id }) });
  const req = (method, path, body, authSource, supabase) =>
    writeInternalAuthContext(
      new NextRequest(`http://localhost${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
      { supabase, user: { id: userA }, userId: userA, authSource }
    );
  const patch = async (id, body, authSource = "session") => {
    const supabase = authSource === "session" ? clientA : admin;
    const response = await taskRoute.PATCH(req("PATCH", `/api/tasks/${id}`, body, authSource, supabase), params(id));
    return { status: response.status, body: await response.json() };
  };

  await test("route: a plan-only PATCH on a task with five waiting tasks moves nothing else: its due_at / due_change_id / priority / status, the five waiting tasks, no cascade, no comment, no due-move row; logged 'user' (session) and 'agent' (MCP key)", async () => {
    const root = makeTask(userA, { title: "Root", due_at: at(D(6)), priority_score: 58 });
    const waiters = [1, 2, 3, 4, 5].map((n) => makeTask(userA, { title: `Waits ${n}`, status: "Blocked/Waiting", due_at: at(D(6 + n)) }));
    for (const w of waiters) asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(w)}, ${q(root)})`);
    const snap = () => json(`SELECT json_agg(row_to_json(x) ORDER BY x.id) FROM (SELECT id, due_at, due_change_id, priority_score, status, updated_at, plan_day FROM tasks WHERE id IN (${waiters.map(q).join(",")})) x;`);
    const rootSnap = () => json(`SELECT row_to_json(x) FROM (SELECT due_at, due_change_id, priority_score, status FROM tasks WHERE id = ${q(root)}) x;`);
    const waitersBefore = snap();
    const rootBefore = rootSnap();
    const comments = () => psql(`SELECT count(*) FROM task_comments WHERE task_id IN (${[root, ...waiters].map(q).join(",")});`);
    const commentsBefore = comments();
    const cascadesBefore = psql(`SELECT count(*) FROM task_date_cascades WHERE root_task_id = ${q(root)};`);
    const first = await patch(root, { plan_day: D(2) }, "session");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.plan_day, D(2));
    assert.equal("cascade" in first.body, false);
    const second = await patch(root, { plan_day: D(4) }, "legacy_api_key");
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(rootSnap(), rootBefore);
    assert.deepEqual(snap(), waitersBefore, "the five waiting tasks are untouched");
    assert.equal(comments(), commentsBefore);
    assert.equal(psql(`SELECT count(*) FROM task_date_cascades WHERE root_task_id = ${q(root)};`), cascadesBefore);
    assert.equal(dueMoves(root), 0);
    assert.deepEqual(planMoves(root), [[null, D(2), "user", "plan"], [D(2), D(4), "agent", "plan"]]);
    // The panel's history read (owner only).
    const history = await planMovesRoute.GET(req("GET", `/api/tasks/${root}/plan-moves`, undefined, "session", clientA), params(root));
    const body = await history.json();
    assert.deepEqual(body.moves.map((m) => [m.old_plan_day, m.new_plan_day, m.source]), [[null, D(2), "user"], [D(2), D(4), "agent"]]);
  });

  await test("route: the API refuses a plan after the due day, in the past and on a multi-day task (400, nothing saved); clearing is fine", async () => {
    const t = makeTask(userA, { due_at: at(D(4)) });
    for (const day of [D(5), D(-1)]) {
      const result = await patch(t, { plan_day: day });
      assert.equal(result.status, 400, day);
    }
    const multi = makeTask(userA, { start_at: at(D(1), 9), due_at: at(D(4)) });
    assert.equal((await patch(multi, { plan_day: D(2) })).status, 400);
    assert.equal(planOf(t), "null");
    assert.equal((await patch(t, { plan_day: D(4) })).status, 200);
    assert.equal((await patch(t, { plan_day: null })).status, 200);
    assert.equal(planOf(t), "null");
  });

  await test("route: a due date moved earlier than the plan through the PATCH (the Move due date path) pulls the plan along; a later one leaves it", async () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(t, { plan_day: D(5) })).status, 200);
    const later = await patch(t, { due_at: at(D(8)) });
    assert.equal(later.status, 200, JSON.stringify(later.body));
    assert.equal(planOf(t), D(5));
    const earlier = await patch(t, { due_at: at(D(3)) });
    assert.equal(earlier.status, 200, JSON.stringify(earlier.body));
    assert.equal(earlier.body.plan_day, D(3), "the reply carries the clamped plan");
    assert.deepEqual(planMoves(t).at(-1), [D(5), D(3), "user", "due_earlier"]);
  });

  await test("route: a start date making the task multi-day through the PATCH clears its plan", async () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(t, { plan_day: D(5) })).status, 200);
    const result = await patch(t, { start_at: at(D(2), 9) });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.plan_day, null);
  });

  await test("route (Q16): Backlog (no date) and Park clear the plan with the board's PATCH bodies; their Undo PATCH bodies put it back", async () => {
    const { moveUpdates, moveUndoUpdates, moveToChoices } = await import("../src/lib/today/today-board.ts");
    const t = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(t, { plan_day: D(3) })).status, 200);
    const read = () => json(`SELECT row_to_json(x) FROM (SELECT id, status, due_at, plan_day, start_at, tags FROM tasks WHERE id = ${q(t)}) x;`);
    for (const kind of ["backlog", "park"]) {
      const row = read();
      const choice = moveToChoices(row, TODAY, TODAY).find((c) => c.kind === kind);
      const forward = await patch(t, moveUpdates(choice).updates);
      assert.equal(forward.status, 200, `${kind}: ${JSON.stringify(forward.body)}`);
      assert.equal(planOf(t), "null", kind);
      const undo = await patch(t, moveUndoUpdates(row, choice));
      assert.equal(undo.status, 200, `${kind} undo: ${JSON.stringify(undo.body)}`);
      assert.equal(planOf(t), D(3), `${kind}: Undo restores the plan`);
    }
    assert.deepEqual(planMoves(t).map((r) => r[3]), ["plan", "backlog", "plan", "parked", "plan"]);
  });

  await test("route: a cascade Undo that moves a waiting task back earlier than its new plan pulls the plan along (the plan edit didn't block the Undo)", async () => {
    const root = makeTask(userA, { title: "Cascade root", due_at: at(D(3)) });
    const follower = makeTask(userA, { title: "Cascade follower", due_at: at(D(4)) });
    asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(follower)}, ${q(root)})`);
    const moved = await patch(root, { due_at: at(D(10)) }, "legacy_api_key");
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.ok(moved.body.cascade?.cascade_id, "the follower moved later");
    const followerDue = psql(`SELECT (due_at AT TIME ZONE 'America/New_York')::date FROM tasks WHERE id = ${q(follower)};`);
    assert.ok(followerDue > D(4));
    assert.equal((await patch(follower, { plan_day: followerDue })).status, 200);
    const response = await dateCascadeRoute.POST(req("POST", `/api/tasks/${root}/date-cascade`, { action: "undo", cascade_id: moved.body.cascade.cascade_id }, "legacy_api_key", admin), params(root));
    const undo = await response.json();
    assert.equal(response.status, 200, JSON.stringify(undo));
    assert.equal(psql(`SELECT (due_at AT TIME ZONE 'America/New_York')::date FROM tasks WHERE id = ${q(follower)};`), D(4), "the Undo put the follower back");
    assert.equal(planOf(follower), D(4), "its plan came back to the due day");
    // Fix round 1 (D5): the Undo's SQL function is called with the plan-source header too, so a machine key is the agent.
    assert.deepEqual(planMoves(follower).at(-1), [followerDue, D(4), "agent", "due_earlier"]);
  });

  // ── Fix round 1 (reviews of 073bff0) ────────────────────────────────────
  const parkRoute = await import("../src/app/api/tasks/park/[id]/route.ts");
  const recurRoute = await import("../src/app/api/tasks/[id]/recur/route.ts");
  const undoDue = async (id, cascade, authSource = "session") => {
    const supabase = authSource === "session" ? clientA : admin;
    const body = { action: "undo", cascade_id: cascade.cascade_id ?? null, from_due_at: cascade.root_old_due_at, to_due_at: cascade.root_new_due_at, change_id: cascade.change_id ?? null };
    const response = await dateCascadeRoute.POST(req("POST", `/api/tasks/${id}/date-cascade`, body, authSource, supabase), params(id));
    return { status: response.status, body: await response.json() };
  };
  const dueDayOf = (taskId) => psql(`SELECT COALESCE((due_at AT TIME ZONE 'America/New_York')::date::text, 'null') FROM tasks WHERE id = ${q(taskId)};`);

  for (const [who, authSource, label] of [["a session (the preview's Move due date)", "session", "user"], ["the machine key (MCP update_task + undo_date_cascade)", "legacy_api_key", "agent"]]) {
    await test(`fix r1 D1 (rule 5, Q4), ${who}: a due date moved before the plan says the plan moved too (cascade.plan_moved), and the same due-change Undo puts the due date AND the plan back; the plan's return is a logged plan move ('${label}'), moves no other task, writes no comment`, async () => {
      const t = makeTask(userA, { title: "Pulled plan", due_at: at(D(6)) });
      const waiter = makeTask(userA, { title: "Waits on the pulled plan", status: "Blocked/Waiting", due_at: at(D(8)) });
      asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(waiter)}, ${q(t)})`);
      assert.equal((await patch(t, { plan_day: D(5) }, authSource)).status, 200);
      const waiterRow = () => json(`SELECT row_to_json(x) FROM (SELECT due_at, due_change_id, priority_score, status, plan_day FROM tasks WHERE id = ${q(waiter)}) x;`);
      const comments = () => psql(`SELECT count(*) FROM task_comments WHERE task_id IN (${q(t)}, ${q(waiter)});`);
      const earlier = await patch(t, { due_at: at(D(3)) }, authSource);
      assert.equal(earlier.status, 200, JSON.stringify(earlier.body));
      assert.equal(planOf(t), D(3), "the plan was pulled to the new due day");
      assert.deepEqual(earlier.body.cascade?.plan_moved, { from: D(5), to: D(3) }, "the reply says the plan moved too (the message reads it)");
      const waiterBefore = waiterRow();
      const commentsBefore = comments();
      const dueRowsBefore = dueMoves(t);
      const undo = await undoDue(t, earlier.body.cascade, authSource);
      assert.equal(undo.status, 200, JSON.stringify(undo.body));
      assert.equal(undo.body.root.restored, true);
      assert.equal(dueDayOf(t), D(6), "the due date is back");
      assert.equal(planOf(t), D(5), "and the plan is back");
      assert.deepEqual(undo.body.plan, { restored: true, plan_day: D(5), restore_plan_day: D(5) });
      assert.match(undo.body.message, /plan is back on/i, "the Undo's words say so");
      assert.deepEqual(planMoves(t).slice(-2), [[D(5), D(3), label, "due_earlier"], [D(3), D(5), label, "plan"]], "pulled, then put back: both logged");
      assert.deepEqual(waiterRow(), waiterBefore, "the task waiting on it didn't move");
      assert.equal(comments(), commentsBefore, "no comment");
      assert.equal(dueMoves(t), dueRowsBefore + 1, "one due move (the due date's own return), none for the plan");
    });
  }

  await test("fix r1 D1: the due-change Undo leaves the plan alone when this change didn't pull it: re-planned since, or an earlier change pulled it and a later change is being undone", async () => {
    const replanned = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(replanned, { plan_day: D(5) })).status, 200);
    const pulled = await patch(replanned, { due_at: at(D(3)) });
    assert.equal(planOf(replanned), D(3));
    assert.equal((await patch(replanned, { plan_day: D(2) })).status, 200, "re-planned by hand after the pull");
    const undo = await undoDue(replanned, pulled.body.cascade);
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.equal(dueDayOf(replanned), D(6), "the due date is back");
    assert.equal(planOf(replanned), D(2), "the hand-made plan stays");
    assert.equal(undo.body.plan, null);

    const older = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(older, { plan_day: D(5) })).status, 200);
    assert.equal((await patch(older, { due_at: at(D(3)) })).status, 200, "change 1 pulls the plan to D+3");
    assert.equal((await patch(older, { due_at: at(D(9)) })).status, 200, "change 2: later, the plan stays");
    const third = await patch(older, { due_at: at(D(4)) });
    assert.equal(third.status, 200, "change 3: earlier, but not before the plan");
    assert.equal(third.body.cascade?.plan_moved ?? null, null, "change 3 moved no plan");
    const undoThird = await undoDue(older, third.body.cascade);
    assert.equal(undoThird.status, 200, JSON.stringify(undoThird.body));
    assert.equal(dueDayOf(older), D(9), "change 3 undone");
    assert.equal(planOf(older), D(3), "the plan change 1 made stays: this Undo didn't pull it");
    assert.equal(undoThird.body.plan, null);
  });

  await test("fix r1 D4 (Q16): the agent's PATCH to the Backlog with no date clears the plan like the board's (logged agent / backlog); an undated Backlog task can be planned again afterwards and keeps it through other edits", async () => {
    const t = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(t, { plan_day: D(3) }, "legacy_api_key")).status, 200);
    const backlog = await patch(t, { status: "Backlog", due_at: null }, "legacy_api_key");
    assert.equal(backlog.status, 200, JSON.stringify(backlog.body));
    assert.equal(planOf(t), "null", "Backlog with no date holds no plan");
    assert.deepEqual(planMoves(t).at(-1), [D(3), null, "agent", "backlog"]);
    assert.equal((await patch(t, { plan_day: D(2) }, "legacy_api_key")).status, 200, "planned again on purpose");
    assert.equal(planOf(t), D(2));
    assert.equal((await patch(t, { title: "Renamed backlog task" }, "legacy_api_key")).status, 200);
    assert.equal(planOf(t), D(2), "another edit keeps it");
    const undated = makeTask(userA, { plan_day: D(1) });
    assert.equal((await patch(undated, { status: "Backlog" }, "legacy_api_key")).status, 200);
    assert.equal(planOf(undated), "null", "an undated task moved to the Backlog: cleared too");
    const dated = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(dated, { plan_day: D(3) })).status, 200);
    assert.equal((await patch(dated, { status: "Backlog" })).status, 200);
    assert.equal(planOf(dated), D(3), "Backlog that keeps its due date keeps its plan (Q16 is Backlog with no date)");
  });

  await test("fix r1 D5 / D6: Park by the park route and a repeat made by the recur route label the plan log by who asked ('agent' for the machine key, 'user' for a session); a repeat is logged 'repeat_pattern', not 'parked'", async () => {
    const park = async (id, authSource) => {
      const response = await parkRoute.POST(req("POST", `/api/tasks/park/${id}`, undefined, authSource, authSource === "session" ? clientA : admin), params(id));
      return response.status;
    };
    for (const [authSource, label] of [["legacy_api_key", "agent"], ["session", "user"]]) {
      const t = makeTask(userA, { due_at: at(D(6)) });
      assert.equal((await patch(t, { plan_day: D(2) })).status, 200);
      assert.equal(await park(t, authSource), 200);
      assert.deepEqual(planMoves(t).at(-1), [D(2), null, label, "parked"], `park (${authSource})`);
    }
    for (const [authSource, label] of [["session", "user"], ["legacy_api_key", "agent"]]) {
      const t = makeTask(userA, { due_at: at(D(6)) });
      assert.equal((await patch(t, { plan_day: D(2) })).status, 200);
      const response = await recurRoute.POST(req("POST", `/api/tasks/${t}/recur`, { frequency: "weekly" }, authSource, authSource === "session" ? clientA : admin), params(t));
      assert.equal(response.status, 200, JSON.stringify(await response.json()));
      assert.equal(psql(`SELECT is_recurring_template FROM tasks WHERE id = ${q(t)};`), "t");
      assert.equal(planOf(t), "null");
      assert.deepEqual(planMoves(t).at(-1), [D(2), null, label, "repeat_pattern"], `recur (${authSource})`);
    }
    const both = makeTask(userA, { due_at: at(D(6)) });
    asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(both)}`);
    asUser(userA, `UPDATE tasks SET status = 'Parked', is_recurring_template = true WHERE id = ${q(both)}`);
    assert.deepEqual(planMoves(both).at(-1), [D(2), null, "authenticated", "repeat_pattern"], "made a pattern and parked in one write: the pattern is why");
  });

  // ── Fix round 2 (re-checks of f5e240a) ──────────────────────────────────
  for (const [who, authSource, label] of [["a session (the panel / preview)", "session", "user"], ["the machine key (MCP undo_date_cascade)", "legacy_api_key", "agent"]]) {
    await test(`fix r2 P2-A (Q4 + Q5), ${who}: a planned task with NO due date gets a due date before its plan; the due-change Undo puts the due date back to none AND the plan back, logged '${label}' / 'plan', and never says the plan was changed`, async () => {
      const t = makeTask(userA, { title: "Undated, planned" });
      assert.equal((await patch(t, { plan_day: D(5) }, authSource)).status, 200);
      const earlier = await patch(t, { due_at: at(D(3)) }, authSource);
      assert.equal(earlier.status, 200, JSON.stringify(earlier.body));
      assert.equal(planOf(t), D(3), "pulled to the new due day");
      assert.deepEqual(earlier.body.cascade?.plan_moved, { from: D(5), to: D(3) });
      assert.equal(earlier.body.cascade?.root_old_due_at ?? null, null, "it had no due date before");
      const undo = await undoDue(t, earlier.body.cascade, authSource);
      assert.equal(undo.status, 200, JSON.stringify(undo.body));
      assert.equal(undo.body.root.restored, true);
      assert.equal(dueDayOf(t), "null", "no due date again");
      assert.equal(planOf(t), D(5), "and the plan is back");
      assert.deepEqual(undo.body.plan, { restored: true, plan_day: D(5), restore_plan_day: D(5) });
      assert.doesNotMatch(undo.body.message, /changed since/i, "no false 'changed since'");
      assert.match(undo.body.message, /plan is back on/i);
      assert.deepEqual(planMoves(t).slice(-2), [[D(5), D(3), label, "due_earlier"], [D(3), D(5), label, "plan"]]);
    });
  }

  await test("fix r2 P2-B (Q16): Park an undated, planned Backlog task and Undo it (the board's / Tasks' Undo body): the plan comes back and is logged; a real move to the undated Backlog still clears it, and a plan set in that same PATCH is kept", async () => {
    const { moveUpdates, moveUndoUpdates, moveToChoices } = await import("../src/lib/today/today-board.ts");
    for (const authSource of ["session", "legacy_api_key"]) {
      const t = makeTask(userA, { status: "Backlog" });
      assert.equal((await patch(t, { plan_day: D(4) }, authSource)).status, 200, "an undated Backlog task can hold a plan (Q5, Q15)");
      const row = json(`SELECT row_to_json(x) FROM (SELECT id, status, due_at, plan_day, start_at, tags FROM tasks WHERE id = ${q(t)}) x;`);
      const choice = moveToChoices(row, TODAY, TODAY).find((c) => c.kind === "park");
      assert.equal((await patch(t, moveUpdates(choice).updates, authSource)).status, 200);
      assert.equal(planOf(t), "null", "Park clears it");
      const undo = await patch(t, moveUndoUpdates(row, choice), authSource);
      assert.equal(undo.status, 200, JSON.stringify(undo.body));
      assert.equal(psql(`SELECT status FROM tasks WHERE id = ${q(t)};`), "Backlog");
      assert.equal(planOf(t), D(4), `Park's Undo puts the plan back (${authSource})`);
      assert.equal(undo.body.plan_day, D(4), "the saved row the PATCH returns says so too");
      assert.deepEqual(planMoves(t).at(-1), [null, D(4), authSource === "session" ? "user" : "agent", "plan"], "the return is logged");
    }
    const moved = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(moved, { plan_day: D(3) }, "legacy_api_key")).status, 200);
    assert.equal((await patch(moved, { status: "Backlog", due_at: null }, "legacy_api_key")).status, 200);
    assert.equal(planOf(moved), "null", "a real move to the undated Backlog still clears it (Q16)");
    const explicit = makeTask(userA, { due_at: at(D(6)) });
    assert.equal((await patch(explicit, { plan_day: D(3) })).status, 200);
    assert.equal((await patch(explicit, { status: "Backlog", due_at: null, plan_day: D(2) })).status, 200);
    assert.equal(planOf(explicit), D(2), "a plan given in the same PATCH is the caller's choice and is kept, never dropped silently");
  });

  await test("fix r2 P2-3: the plan restore checks that the plan is still the one the clamp wrote: two re-plans landing between the due-date Undo and the restore (Wed → Tue → Wed) are never overwritten", async () => {
    const t = makeTask(userA, { title: "Raced plan", due_at: at(D(6)) });
    assert.equal((await patch(t, { plan_day: D(5) })).status, 200);
    const earlier = await patch(t, { due_at: at(D(3)) });
    assert.equal(planOf(t), D(3));
    // Runs the two re-plans the moment the due-date Undo's SQL function has returned (before the restore).
    const racing = new Proxy(clientA, {
      get(target, prop) {
        if (prop !== "rpc") { const value = Reflect.get(target, prop); return typeof value === "function" ? value.bind(target) : value; }
        return (name, args, options) => {
          const builder = target.rpc(name, args, options);
          if (name !== "undo_task_date_cascade") return builder;
          const then = builder.then.bind(builder);
          builder.then = (resolve, reject) => then((value) => {
            asUser(userA, `UPDATE tasks SET plan_day = ${q(D(2))} WHERE id = ${q(t)}`);
            asUser(userA, `UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(t)}`);
            return value;
          }).then(resolve, reject);
          return builder;
        };
      },
    });
    const body = { action: "undo", cascade_id: earlier.body.cascade.cascade_id ?? null, from_due_at: earlier.body.cascade.root_old_due_at, to_due_at: earlier.body.cascade.root_new_due_at, change_id: earlier.body.cascade.change_id ?? null };
    const response = await dateCascadeRoute.POST(req("POST", `/api/tasks/${t}/date-cascade`, body, "session", racing), params(t));
    const undo = await response.json();
    assert.equal(response.status, 200, JSON.stringify(undo));
    assert.equal(dueDayOf(t), D(6), "the due date is back");
    assert.equal(planOf(t), D(3), "the newer hand-made plan (back on the same day) stays");
    assert.equal(undo.plan?.restored, false, "the reply says the plan was not put back");
    assert.equal(undo.plan?.plan_day, D(3));
    assert.deepEqual(planMoves(t).at(-1), [D(2), D(3), "authenticated", "plan"], "the newest row is the second re-plan (plain SQL as the owner): no restore row after it");
    // The restore function: SECURITY INVOKER (RLS applies), callable by the app's roles, not by anon.
    const fn = "public.restore_pulled_plan(uuid, uuid, uuid, date, date, timestamptz)";
    assert.equal(psql(`SELECT prosecdef FROM pg_proc WHERE proname = 'restore_pulled_plan';`), "f");
    assert.equal(psql(`SELECT has_function_privilege('anon', '${fn}', 'EXECUTE');`), "f");
    assert.equal(psql(`SELECT has_function_privilege('authenticated', '${fn}', 'EXECUTE');`), "t");
    // Another user's task: nothing found, nothing written.
    const other = makeTask(userB, { due_at: at(D(6)), plan_day: D(2) });
    const moveId = psql(`SELECT id FROM task_plan_moves WHERE task_id = ${q(t)} ORDER BY moved_at DESC LIMIT 1;`);
    assert.match(asUser(userA, `SELECT restore_pulled_plan(${q(userB)}, ${q(other)}, ${q(moveId)}, ${q(D(2))}, ${q(D(1))}, ${q(at(D(6)))})::text`), /"not_found"/);
    assert.equal(planOf(other), D(2));
  });

  // ── Fix round 3 (re-checks of 3bac5e0) ──────────────────────────────────
  for (const [who, authSource, label] of [["a session (the panel / preview)", "session", "user"], ["the machine key (MCP undo_date_cascade)", "legacy_api_key", "agent"]]) {
    await test(`fix r3 (P2-A, Backlog; Q4 + Q5), ${who}: an undated BACKLOG task planned D+5 gets due D+3 (plan pulled); the due-date Undo puts the due date back to none and the plan back on D+5, logged '${label}' / 'plan' (no 'backlog' clear), never 'changed since'`, async () => {
      const t = makeTask(userA, { title: "Undated Backlog, planned", status: "Backlog" });
      assert.equal((await patch(t, { plan_day: D(5) }, authSource)).status, 200);
      const earlier = await patch(t, { due_at: at(D(3)) }, authSource);
      assert.equal(earlier.status, 200, JSON.stringify(earlier.body));
      assert.equal(psql(`SELECT status FROM tasks WHERE id = ${q(t)};`), "Backlog", "still in the Backlog");
      assert.deepEqual(earlier.body.cascade?.plan_moved, { from: D(5), to: D(3) });
      const undo = await undoDue(t, earlier.body.cascade, authSource);
      assert.equal(undo.status, 200, JSON.stringify(undo.body));
      assert.equal(dueDayOf(t), "null", "no due date again");
      assert.equal(planOf(t), D(5), "and the plan is back");
      assert.deepEqual(undo.body.plan, { restored: true, plan_day: D(5), restore_plan_day: D(5) });
      assert.doesNotMatch(undo.body.message, /changed since/i);
      assert.deepEqual(planMoves(t).map((r) => r[3]), ["plan", "due_earlier", "plan"], "no 'backlog' clear in between");
      assert.deepEqual(planMoves(t).at(-1), [D(3), D(5), label, "plan"]);
    });

    await test(`fix r3 (Backlog, no pull), ${who}: an undated BACKLOG task planned D+2 gets a LATER due date D+6 (nothing pulled); the due-date Undo puts the due date back to none and the plan stays D+2, with no log row`, async () => {
      const t = makeTask(userA, { title: "Undated Backlog, later due", status: "Backlog" });
      assert.equal((await patch(t, { plan_day: D(2) }, authSource)).status, 200);
      const later = await patch(t, { due_at: at(D(6)) }, authSource);
      assert.equal(later.status, 200, JSON.stringify(later.body));
      assert.equal(later.body.cascade?.plan_moved ?? null, null);
      const rows = planMoves(t).length;
      const undo = await undoDue(t, later.body.cascade, authSource);
      assert.equal(undo.status, 200, JSON.stringify(undo.body));
      assert.equal(dueDayOf(t), "null");
      assert.equal(planOf(t), D(2), "the plan stays");
      assert.equal(undo.body.plan, null);
      assert.doesNotMatch(undo.body.message, /changed since/i);
      assert.equal(planMoves(t).length, rows, "no plan move at all");
    });
  }

  await test("fix r3 guard (Q16 unchanged): real actions still clear the plan: clearing the date of a task already in the Backlog (PATCH and plain SQL), a move to the undated Backlog, and Park; the Undo marker only skips the clear for a date cleared on a task already in the Backlog", async () => {
    for (const authSource of ["session", "legacy_api_key"]) {
      const dated = makeTask(userA, { status: "Backlog", due_at: at(D(6)) });
      assert.equal((await patch(dated, { plan_day: D(3) }, authSource)).status, 200);
      assert.equal((await patch(dated, { due_at: null }, authSource)).status, 200);
      assert.equal(planOf(dated), "null", `a real date clear on a Backlog task clears its plan (${authSource})`);
      assert.deepEqual(planMoves(dated).at(-1).slice(2), [authSource === "session" ? "user" : "agent", "backlog"]);
      const moved = makeTask(userA, { due_at: at(D(6)) });
      assert.equal((await patch(moved, { plan_day: D(3) }, authSource)).status, 200);
      assert.equal((await patch(moved, { status: "Backlog", due_at: null }, authSource)).status, 200);
      assert.equal(planOf(moved), "null", `a move to the undated Backlog clears it (${authSource})`);
      const parked = makeTask(userA, { due_at: at(D(6)) });
      assert.equal((await patch(parked, { plan_day: D(3) }, authSource)).status, 200);
      assert.equal((await patch(parked, { status: "Parked" }, authSource)).status, 200);
      assert.equal(planOf(parked), "null", `Park clears it (${authSource})`);
    }
    const sqlClear = makeTask(userA, { status: "Backlog", due_at: at(D(6)), plan_day: D(3) });
    asUser(userA, `UPDATE tasks SET due_at = NULL WHERE id = ${q(sqlClear)}`);
    assert.equal(planOf(sqlClear), "null", "plain SQL without the marker clears it");
    // The marker never keeps a plan on a status move into the Backlog (only the date-clear half).
    const marked = makeTask(userA, { due_at: at(D(6)), plan_day: D(3) });
    asUser(userA, `UPDATE tasks SET status = 'Backlog', due_at = NULL WHERE id = ${q(marked)}`, { "x-baseline-due-undo": "1" });
    assert.equal(planOf(marked), "null", "a move into the Backlog clears it even with the marker");
  });

  await test("route: create with a plan (session) saves it; a plan after the due day is a 400", async () => {
    const make = async (body) => {
      const response = await tasksRoute.POST(req("POST", "/api/tasks", body, "session", clientA));
      return { status: response.status, body: await response.json() };
    };
    const ok = await make({ title: "Planned on create", due_at: at(D(5)), plan_day: D(2) });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(planOf(ok.body.id), D(2));
    assert.equal((await make({ title: "x", due_at: at(D(1)), plan_day: D(2) })).status, 400);
  });

  await test("route: view=weekly_board&plans=1 (the preview's other weeks) adds the tasks planned in that week; without plans=1 and for a week already over the reply is the board's alone (the FamCal key can't ask for views at all)", async () => {
    const dow = new Date(`${D(0)}T12:00:00Z`).getUTCDay();
    const nextMon = D(((8 - dow) % 7) || 7);
    const addTo = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const nextSun = addTo(nextMon, 6);
    makeTask(userA, { title: "WB undated planned next week", plan_day: addTo(nextMon, 1) });
    makeTask(userA, { title: "WB due later planned next week", due_at: at(addTo(nextMon, 20)), plan_day: addTo(nextMon, 2) });
    makeTask(userA, { title: "WB due next week", due_at: at(addTo(nextMon, 3)) });
    const get = async (query, authSource = "session") => {
      const response = await tasksRoute.GET(req("GET", `/api/tasks?view=weekly_board&${query}`, undefined, authSource, authSource === "session" ? clientA : admin));
      const body = await response.json();
      return { status: response.status, titles: Array.isArray(body) ? body.map((r) => r.title).filter((t) => t.startsWith("WB ")).sort() : body };
    };
    const week = `week_start_date=${nextMon}&week_end_date=${nextSun}&limit=300&scope=all`;
    assert.deepEqual((await get(`${week}&plans=1`)).titles, ["WB due later planned next week", "WB due next week", "WB undated planned next week"]);
    assert.deepEqual((await get(week)).titles, ["WB due next week"], "without plans=1: the board's reply, as before");
    assert.equal((await get(`week_start_date=${nextMon}&plans=1`)).status, 400, "plans=1 needs the week's end");
    const lastMon = addTo(nextMon, -14);
    const passed = makeTask(userA, { title: "WB passed plan" });
    psql(`UPDATE tasks SET plan_day = ${q(addTo(lastMon, 2))} WHERE id = ${q(passed)};`);
    const past = await get(`week_start_date=${lastMon}&week_end_date=${addTo(lastMon, 6)}&limit=300&scope=all&plans=1`);
    assert.deepEqual(past.titles, [], "a week already over gets no planned tasks (a passed plan rolls forward to today, not into that week)");
  });

  await test("Today preview read: queryPlannedBoardTasks lists open tasks planned up to the week's end (passed plans and undated ones too), never Done / Parked / Missed or another user's; with from, only that range", async () => {
    const u = await makeUser("plan-read");
    const past = makeTask(u, { title: "Past plan", due_at: at(D(9)) });
    psql(`UPDATE tasks SET plan_day = ${q(D(-2))} WHERE id = ${q(past)};`);
    makeTask(u, { title: "Undated plan", plan_day: D(1) });
    const later = makeTask(u, { title: "Later plan", due_at: at(D(30)), plan_day: D(20) });
    const done = makeTask(u, { title: "Done plan", due_at: at(D(9)), plan_day: D(1) });
    psql(`UPDATE tasks SET status = 'Done' WHERE id = ${q(done)};`);
    makeTask(userB, { title: "Someone else", plan_day: D(1) });
    const client = await userClient(u);
    const rows = await queryPlannedBoardTasks(client, u, { from: null, to: D(6) }, 200, "all");
    assert.deepEqual(rows.map((r) => r.title).sort(), ["Past plan", "Undated plan"]);
    const ranged = await queryPlannedBoardTasks(client, u, { from: D(14), to: D(21) }, 200, "all");
    assert.deepEqual(ranged.map((r) => r.title), ["Later plan"]);
    assert.ok(Array.isArray(rows[0].checklist_rows));
    void later;
  });
  // Step 3 part 3 (082): the brief's own writes go through 081's rules like every other write.
  await test("Brief (082): Park from a brief card clears the plan (reason parked, source user); a pre-082 brief Undo that puts the due date back before a plan set later pulls the plan along (due_earlier, source user)", async () => {
    const { saveBrief, getBrief, actOnBriefItems } = await import("../src/lib/briefs/service.ts");
    const { parseSaveBriefInput, parseBriefActions } = await import("../src/lib/briefs/validate.ts");
    const u = await makeUser("plan-brief");
    const parkTask = makeTask(u, { title: "Brief park", due_at: at(D(5)), plan_day: D(2) });
    const undoTask = makeTask(u, { title: "Brief undo", due_at: at(D(4)) });
    const parsed = parseSaveBriefInput(
      { edition: "eod", date: TODAY, covered_meeting_ids: [], items: [{ kind: "carry_over", title: "Park me", task_ids: [parkTask] }, { kind: "carry_over", title: "Undo me", task_ids: [undoTask] }] },
      new Date()
    );
    assert.equal(parsed.ok, true, parsed.errors?.join("\n"));
    const saved = await saveBrief(admin, u, parsed.value, { appUrl: "http://localhost:3000", notifier: { send: async () => {} } });
    const acts = (list) => {
      const result = parseBriefActions(list);
      assert.equal(result.ok, true, result.errors?.join("\n"));
      return result.value;
    };
    const parked = await actOnBriefItems(admin, u, saved.code, acts([{ n: 1, action: "park" }]), { authSource: "session" });
    assert.equal(parked.results[0].ok, true, JSON.stringify(parked.results[0]));
    assert.equal(planOf(parkTask), "null");
    assert.deepEqual(planMoves(parkTask), [[D(2), null, "user", "parked"]]);

    // An item deferred before 082: its snapshot has no plan keys (due date only). The task was moved from D(1) to D(4),
    // then planned for D(3) by hand; Undo puts D(1) back, so 081 pulls the plan to D(1).
    const view = await getBrief(admin, u, saved.code, { appUrl: "http://localhost:3000" });
    psql(`UPDATE brief_items SET state = 'deferred', prior_due = ${q(JSON.stringify([{ id: undoTask, due_at: at(D(1)), applied_due_at: at(D(4)) }]))}::jsonb WHERE brief_id = ${q(view.brief.id)} AND n = 2;`);
    psql(`UPDATE tasks SET plan_day = ${q(D(3))} WHERE id = ${q(undoTask)};`);
    const undone = await actOnBriefItems(admin, u, saved.code, acts([{ n: 2, action: "undo" }]), { authSource: "session" });
    assert.equal(undone.results[0].ok, true, JSON.stringify(undone.results[0]));
    assert.equal(psql(`SELECT due_at = ${q(at(D(1)))}::timestamptz FROM tasks WHERE id = ${q(undoTask)};`), "t");
    assert.equal(planOf(undoTask), D(1));
    assert.deepEqual(planMoves(undoTask).at(-1), [D(3), D(1), "user", "due_earlier"]);
  });
  await test("Brief route (082, D3): Tomorrow through PATCH /api/briefs/:code is logged 'user' from the page (session) and 'agent' from the AI assistant's key (act_on_brief_items lands here); due date untouched", async () => {
    const briefsRoute = await import("../src/app/api/briefs/[code]/route.ts");
    const { saveBrief } = await import("../src/lib/briefs/service.ts");
    const { parseSaveBriefInput } = await import("../src/lib/briefs/validate.ts");
    const { resolveTomorrowDate } = await import("../src/lib/briefs/due.ts");
    const pageTask = makeTask(userA, { title: "Brief route page", due_at: at(D(9)) });
    const keyTask = makeTask(userA, { title: "Brief route key", due_at: at(D(9)) });
    const parsed = parseSaveBriefInput(
      { edition: "eod", date: TODAY, covered_meeting_ids: [], items: [{ kind: "carry_over", title: "Page", task_ids: [pageTask] }, { kind: "carry_over", title: "Key", task_ids: [keyTask] }] },
      new Date()
    );
    assert.equal(parsed.ok, true, parsed.errors?.join("\n"));
    const saved = await saveBrief(admin, userA, parsed.value, { appUrl: "http://localhost:3000", notifier: { send: async () => {} } });
    const tomorrow = resolveTomorrowDate(TODAY, new Date());
    const dueBefore = psql(`SELECT due_at::text || '|' || coalesce(due_change_id::text, '') FROM tasks WHERE id = ${q(pageTask)};`);
    const call = async (n, authSource) => {
      const supabase = authSource === "session" ? clientA : admin;
      const response = await briefsRoute.PATCH(req("PATCH", `/api/briefs/${saved.code}`, { actions: [{ n, action: "tomorrow" }] }, authSource, supabase), { params: Promise.resolve({ code: saved.code }) });
      return { status: response.status, body: await response.json() };
    };
    const page = await call(1, "session");
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.results[0].plan_day, tomorrow);
    const key = await call(2, "legacy_api_key");
    assert.equal(key.status, 200, JSON.stringify(key.body));
    assert.deepEqual(planMoves(pageTask), [[null, tomorrow, "user", "plan"]]);
    assert.deepEqual(planMoves(keyTask), [[null, tomorrow, "agent", "plan"]]);
    assert.equal(psql(`SELECT due_at::text || '|' || coalesce(due_change_id::text, '') FROM tasks WHERE id = ${q(pageTask)};`), dueBefore);
    assert.equal(dueMoves(pageTask), 0);
  });
} finally {
  if (BEFORE) {
    psql(MIGRATION);
    console.log("# 081 put back.");
  }
  for (const id of users) {
    psql(`DELETE FROM tasks WHERE user_id = ${q(id)};`);
    await admin.auth.admin.deleteUser(id);
  }
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(`Failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
