#!/usr/bin/env node
// Database tests for the due-date move log (today-past-weeks fix round 1,
// migration 080: task_due_moves + trg_tasks_due_moves), against a LOCAL
// Supabase stack with every migration applied (scripts/test-stack/up.sh):
//
//   DUE_MOVES_TEST_SUPABASE_URL=$STACK_API_URL DUE_MOVES_TEST_ANON_KEY=$STACK_ANON_KEY \
//   DUE_MOVES_TEST_SERVICE_ROLE_KEY=$STACK_SERVICE_ROLE_KEY \
//   DUE_MOVES_TEST_DB_CONTAINER=$STACK_DB_CONTAINER npm run test:task-due-moves-db
//
// Writes run in psql signed in as a throwaway user (SET ROLE authenticated +
// request.jwt.claims, what PostgREST does), so RLS applies.
//
// Part 1: 080 itself: rollback, apply twice, the table, policies, grants,
//         indexes and trigger; no backfill; rollback and re-apply.
// Part 2: the trigger: a plain edit logs old/new/source; no row when the due
//         date is unchanged (another column, the same value, the same instant
//         spelled differently) and none on INSERT; a bulk UPDATE logs each
//         task; a first date and a cleared date are logged; 067's unblock
//         move is logged as 'database'; a failing insert never breaks the
//         task update (and a bad JWT setting doesn't either).
// Part 3: RLS and rights: owner reads own rows only; nobody writes, updates
//         or deletes through the API roles; a deleted task takes its rows.
// Part 4: the real routes and the Today read: a PATCH (plain move), a bulk
//         due set (cascade:false + cascade_quiet) and a cascade (root + the
//         task it moved, logged once on read though the cascade log also has
//         it) all show as Moved in queryWeekHistory under the user's session.
// Fix round 2 (Brent 12/7, "Yes, once per week"): moved_at is
//         clock_timestamp(), so two moves of one task in one transaction keep
//         their order (and one moved back inside one transaction isn't drawn);
//         the trigger function's lock_timeout 1s turns a lock held on the log
//         into a caught WARNING (55P03) while the task update still saves; a
//         task rolled forward week to week shows one line in each week it
//         left (the Opus repro and a three-week roll, through the real PATCH).
// Fix round 3 (Codex first review): the log write never waits on a lock
//         (ROW EXCLUSIVE NOWAIT on the log, lock_timeout 50ms for any other
//         lock): with the log locked by another session, or the user's row
//         locked, a due UPDATE (one task or several) under statement_timeout
//         1s commits at once with a 55P03 WARNING and no log row; one row per
//         task per transaction (xact_id), so a date held only inside one
//         transaction (Codex: Mon 30 Nov → Fri 27 Nov → Thu 3 Dec) is never
//         drawn as a day the task left.
// Fix round 4 (Brent 12/7, simplify): the log has no foreign key to
//         auth.users, so with the user's row locked FOR UPDATE by another
//         session one UPDATE moving 1, 30 and 60 tasks under statement_timeout
//         1s commits at once AND is logged; the task key never waits (a
//         FOR KEY SHARE holder on the tasks); with the log locked, a bulk of
//         60 commits with a WARNING each; any other lock (a test-only key
//         put back on auth.users) costs one 50 ms wait per transaction, not
//         per task; the install marker (one row, kept on re-apply); from 080's
//         install on the log is the only source: an edit plus an unblock
//         (Codex: Wed 2 Dec, not Mon 30 Nov) or an edit plus a cascade in one
//         transaction draws the date before the save; a move before 080 (a
//         cascade made with 080 rolled back) is still drawn, once.
// Each test reports and the run continues; throwaway users are deleted at the end.
// DUE_MOVES_TEST_BEFORE=1 takes 080 off and skips Part 1, to show the rule
// tests failing on a database without 080 (fail-before-fix); 080 is put back
// at the end of that run.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const url = process.env.DUE_MOVES_TEST_SUPABASE_URL;
const anonKey = process.env.DUE_MOVES_TEST_ANON_KEY;
const serviceKey = process.env.DUE_MOVES_TEST_SERVICE_ROLE_KEY;
const dbContainer = process.env.DUE_MOVES_TEST_DB_CONTAINER;
const BEFORE = process.env.DUE_MOVES_TEST_BEFORE === "1";

if (!url || !anonKey || !serviceKey || !dbContainer) {
  console.error("Set DUE_MOVES_TEST_SUPABASE_URL, DUE_MOVES_TEST_ANON_KEY, DUE_MOVES_TEST_SERVICE_ROLE_KEY and DUE_MOVES_TEST_DB_CONTAINER (local stack only).");
  process.exit(2);
}
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error(`Refusing to run against ${url}: this test creates and deletes users and rolls a migration back. Local stacks only.`);
  process.exit(2);
}

const MIGRATION = readFileSync(new URL("../supabase/migrations/080_task_due_moves.sql", import.meta.url), "utf8");
const ROLLBACK = readFileSync(new URL("../supabase/rollbacks/080_task_due_moves.down.sql", import.meta.url), "utf8");

function psqlFull(sql) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
  );
  return out.trim();
}
const psql = (sql) => psqlFull(sql);
/** Runs SQL and returns what psql printed on stderr (warnings), failing on an error. */
function psqlWithStderr(sql) {
  const result = spawnSync("docker", ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], { input: sql, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stderr;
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
const asUser = (userId, sql) =>
  psql(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', ${claims(userId)}, true) IS NOT NULL; ${sql}; COMMIT;`)
    .split("\n")
    .slice(1)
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

// End of an ET day (EST in this week: UTC-5), like the board's dueAtForBoardDay.
const endOf = (date) => new Date(`${date}T23:59:59.999-05:00`).toISOString();
const WEEK = "2026-11-30"; // Week 49

function makeTask(userId, fields = {}) {
  const row = { title: `Task ${randomUUID().slice(0, 6)}`, status: "Planned", base_priority: 50, priority_score: 50, ...fields };
  const columns = ["user_id", ...Object.keys(row)];
  const values = [q(userId), ...Object.values(row).map((value) => (Array.isArray(value) ? `ARRAY[${value.map(q).join(",")}]::TEXT[]` : q(value)))];
  return asUser(userId, `INSERT INTO tasks (${columns.join(", ")}) VALUES (${values.join(", ")}) RETURNING id`);
}
const moves = (taskId) =>
  json(
    `SELECT COALESCE(json_agg(json_build_array(to_char(old_due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), to_char(new_due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), source) ORDER BY moved_at, id), '[]') FROM task_due_moves WHERE task_id = ${q(taskId)};`
  );
const hasTable = () => psql(`SELECT to_regclass('public.task_due_moves') IS NOT NULL;`) === "t";

try {
  if (BEFORE) {
    psql(ROLLBACK);
    console.log("# DUE_MOVES_TEST_BEFORE=1: 080 taken off; Part 1 skipped (fail-before run).");
  } else {
    // ── Part 1: 080 itself ──────────────────────────────────────────────────

    await test("080: rollback, then apply twice (re-runnable); table, 4 policies, SELECT-only grants, 3 indexes, the trigger", () => {
      psql(ROLLBACK);
      assert.equal(hasTable(), false);
      psql(MIGRATION);
      psql(MIGRATION);
      assert.equal(hasTable(), true);
      assert.equal(psql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.task_due_moves'::regclass;`), "t");
      assert.deepEqual(
        psql(`SELECT string_agg(cmd || ':' || COALESCE(qual, '') || '|' || COALESCE(with_check, ''), ';' ORDER BY cmd) FROM pg_policies WHERE tablename = 'task_due_moves';`).split(";"),
        ["DELETE:false|", "INSERT:|false", "SELECT:(( SELECT auth.uid() AS uid) = user_id)|", "UPDATE:false|false"]
      );
      for (const role of ["authenticated", "service_role"]) {
        assert.equal(psql(`SELECT has_table_privilege('${role}', 'public.task_due_moves', 'SELECT');`), "t", `${role} SELECT`);
        for (const right of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
          assert.equal(psql(`SELECT has_table_privilege('${role}', 'public.task_due_moves', '${right}');`), "f", `${role} ${right}`);
        }
      }
      assert.equal(psql(`SELECT has_table_privilege('anon', 'public.task_due_moves', 'SELECT');`), "f");
      assert.equal(psql(`SELECT has_function_privilege('authenticated', 'public.task_due_moves_record()', 'EXECUTE');`), "f");
      assert.deepEqual(
        psql(`SELECT string_agg(indexname, ',' ORDER BY indexname) FROM pg_indexes WHERE tablename = 'task_due_moves';`).split(","),
        ["idx_task_due_moves_task_moved", "idx_task_due_moves_user_moved", "idx_task_due_moves_user_old_due", "task_due_moves_pkey"]
      );
      const trig = psql(`SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'trg_tasks_due_moves';`);
      assert.match(trig, /AFTER UPDATE OF due_at ON public\.tasks FOR EACH ROW WHEN \(\(old\.due_at IS DISTINCT FROM new\.due_at\)\) EXECUTE FUNCTION task_due_moves_record\(\)/);
      assert.equal(psql(`SELECT prosecdef FROM pg_proc WHERE proname = 'task_due_moves_record';`), "t");
      assert.equal(psql(`SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE proname = 'task_due_moves_record';`), "search_path=public, pg_temp,lock_timeout=50ms", "fr3: lock_timeout 50ms on the trigger function");
      assert.equal(psql(`SELECT data_type || ',' || is_nullable || ',' || column_default FROM information_schema.columns WHERE table_name = 'task_due_moves' AND column_name = 'xact_id';`), "bigint,NO,((pg_current_xact_id())::text)::bigint", "fr3: the transaction of each row");
      assert.equal(psql(`SELECT column_default FROM information_schema.columns WHERE table_name = 'task_due_moves' AND column_name = 'moved_at';`), "clock_timestamp()", "fr2: moved_at is the moment of the change");
    });

    await test("080: no backfill (an empty log after apply, though tasks with due dates exist); rollback drops all three; re-apply works", () => {
      assert.equal(psql(`SELECT count(*) FROM task_due_moves;`), "0");
      psql(ROLLBACK);
      psql(ROLLBACK);
      assert.equal(hasTable(), false);
      assert.equal(psql(`SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_tasks_due_moves';`), "0");
      assert.equal(psql(`SELECT count(*) FROM pg_proc WHERE proname = 'task_due_moves_record';`), "0");
      psql(MIGRATION);
      assert.equal(hasTable(), true);
    });
  }

  if (!BEFORE) {
    await test("fr4 080: no foreign key to auth.users (an earlier draft's key is dropped on re-apply); the task key stays; the install marker is one row, kept on re-apply, new after a rollback, read-only to the API roles", () => {
      const fkeys = () => psql(`SELECT COALESCE(string_agg(conname || '>' || confrelid::regclass::text, ',' ORDER BY conname), '') FROM pg_constraint WHERE conrelid = 'public.task_due_moves'::regclass AND contype = 'f';`);
      psql(ROLLBACK);
      psql(MIGRATION);
      assert.equal(fkeys(), "task_due_moves_task_id_fkey>tasks", "only the task key");
      const first = psql(`SELECT installed_at FROM task_due_moves_install;`);
      assert.equal(psql(`SELECT count(*) FROM task_due_moves_install;`), "1");
      // A log made by an earlier draft of 080 had the key to auth.users: re-applying drops it, and keeps the install time.
      psql(`ALTER TABLE task_due_moves ADD CONSTRAINT task_due_moves_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;`);
      psql(MIGRATION);
      assert.equal(fkeys(), "task_due_moves_task_id_fkey>tasks");
      assert.equal(psql(`SELECT installed_at FROM task_due_moves_install;`), first, "re-apply keeps the first install time");
      assert.equal(psql(`SELECT count(*) FROM task_due_moves_install;`), "1");
      assert.equal(psql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.task_due_moves_install'::regclass;`), "t");
      for (const role of ["authenticated", "service_role"]) {
        assert.equal(psql(`SELECT has_table_privilege('${role}', 'public.task_due_moves_install', 'SELECT');`), "t", `${role} SELECT`);
        for (const right of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) assert.equal(psql(`SELECT has_table_privilege('${role}', 'public.task_due_moves_install', '${right}');`), "f", `${role} ${right}`);
      }
      assert.equal(psql(`SELECT has_table_privilege('anon', 'public.task_due_moves_install', 'SELECT');`), "f");
      psql(ROLLBACK);
      assert.equal(psql(`SELECT to_regclass('public.task_due_moves_install') IS NULL;`), "t", "the rollback drops the marker");
      psql(MIGRATION);
      assert.ok(psql(`SELECT installed_at > ${q(first)}::timestamptz FROM task_due_moves_install;`) === "t", "re-applied after a rollback: a new install time");
    });
  }

  const userA = await makeUser("duemoves-a");
  const userB = await makeUser("duemoves-b");

  // ── Part 2: the trigger ─────────────────────────────────────────────────

  await test("plain edit: one row, old and new due, source 'authenticated' (a signed-in session)", () => {
    const t = makeTask(userA, { due_at: endOf("2026-11-30") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-03"))} WHERE id = ${q(t)}`);
    assert.deepEqual(moves(t), [[endOf("2026-11-30"), endOf("2026-12-03"), "authenticated"]]);
    assert.equal(psql(`SELECT user_id FROM task_due_moves WHERE task_id = ${q(t)};`), userA);
  });

  await test("no row when the due date is unchanged (another column, the same value, the same instant written another way) and none on INSERT", () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-01") });
    assert.deepEqual(moves(t), [], "creating a task is not a move");
    asUser(userA, `UPDATE tasks SET title = 'Renamed', status = 'In Progress' WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET due_at = due_at WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET due_at = '2026-12-01 23:59:59.999-05' WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-01"))}, title = 'Again' WHERE id = ${q(t)}`);
    assert.deepEqual(moves(t), []);
  });

  await test("bulk: one UPDATE that moves three tasks logs three rows; a task in it whose date didn't change logs none", () => {
    const a = makeTask(userA, { due_at: endOf("2026-12-01") });
    const b = makeTask(userA, { due_at: endOf("2026-12-01") });
    const c = makeTask(userA, { due_at: endOf("2026-12-02") });
    const same = makeTask(userA, { due_at: endOf("2026-12-08") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-08"))} WHERE id IN (${[a, b, c, same].map(q).join(", ")})`);
    assert.deepEqual(moves(a), [[endOf("2026-12-01"), endOf("2026-12-08"), "authenticated"]]);
    assert.deepEqual(moves(b), [[endOf("2026-12-01"), endOf("2026-12-08"), "authenticated"]]);
    assert.deepEqual(moves(c), [[endOf("2026-12-02"), endOf("2026-12-08"), "authenticated"]]);
    assert.deepEqual(moves(same), []);
  });

  await test("a first date (null → date) and a cleared date (date → null) are logged; a direct SQL edit says 'sql'", () => {
    const t = makeTask(userA, {});
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-02"))} WHERE id = ${q(t)}`);
    asUser(userA, `UPDATE tasks SET due_at = NULL WHERE id = ${q(t)}`);
    psql(`UPDATE tasks SET due_at = ${q(endOf("2026-12-04"))} WHERE id = ${q(t)};`);
    assert.deepEqual(moves(t), [
      [null, endOf("2026-12-02"), "authenticated"],
      [endOf("2026-12-02"), null, "authenticated"],
      [null, endOf("2026-12-04"), "sql"],
    ]);
  });

  await test("067's unblock move (a past due moved when the blocker is Done) is logged, source 'database'", () => {
    const blocker = makeTask(userA, { title: "Blocker" });
    const waiter = makeTask(userA, { title: "Waiter", status: "Planned", due_at: endOf("2026-11-02") });
    asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(waiter)}, ${q(blocker)})`);
    asUser(userA, `UPDATE tasks SET status = 'Done' WHERE id = ${q(blocker)}`);
    const rows = moves(waiter);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0][0], endOf("2026-11-02"));
    assert.equal(rows[0][2], "database");
    assert.equal(psql(`SELECT due_changed FROM task_unblocks WHERE task_id = ${q(waiter)};`), "t", "the unblock record also has it (deduped on read)");
  });

  await test("the trigger never breaks a task update: with every insert into the log failing, the move saves and no row is written", () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-01") });
    psql(`ALTER TABLE task_due_moves ADD CONSTRAINT due_moves_test_refuse_all CHECK (false) NOT VALID;`);
    try {
      const out = asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-05"))} WHERE id = ${q(t)} RETURNING due_at = ${q(endOf("2026-12-05"))}`);
      assert.equal(out, "t", "the update returned");
      // Several rows in one statement, and a later statement in the same transaction, still run.
      const u = makeTask(userA, { due_at: endOf("2026-12-01") });
      asUser(userA, `UPDATE tasks SET due_at = due_at + interval '1 day' WHERE id IN (${q(t)}, ${q(u)}); UPDATE tasks SET title = 'after' WHERE id = ${q(u)}`);
      assert.equal(psql(`SELECT title FROM tasks WHERE id = ${q(u)};`), "after");
    } finally {
      psql(`ALTER TABLE task_due_moves DROP CONSTRAINT due_moves_test_refuse_all;`);
    }
    assert.equal(json(`SELECT to_json(due_at) FROM tasks WHERE id = ${q(t)};`).slice(0, 10), "2026-12-07", "both moves saved (Sat 5 Dec end-of-day + 1 day, in UTC)");
    assert.deepEqual(moves(t), [], "no row while the log refused");
    // The warning names the task and the SQLSTATE only.
    const warn = psqlWithStderr(`SET client_min_messages = warning; UPDATE tasks SET due_at = due_at WHERE false; ALTER TABLE task_due_moves ADD CONSTRAINT due_moves_test_refuse_all CHECK (false) NOT VALID; UPDATE tasks SET due_at = ${q(endOf("2026-12-09"))} WHERE id = ${q(t)}; ALTER TABLE task_due_moves DROP CONSTRAINT due_moves_test_refuse_all;`);
    assert.match(warn, /task_due_moves: due-date move of task [0-9a-f-]{36} not recorded \(SQLSTATE 23514\)/);
    assert.equal(psql(`SELECT count(*) FROM pg_constraint WHERE conname = 'due_moves_test_refuse_all';`), "0");
  });

  await test("a broken JWT setting doesn't break the update either (source falls back to 'sql', the row is still written)", () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-01") });
    psql(`BEGIN; SELECT set_config('request.jwt.claims', 'not json', true); UPDATE tasks SET due_at = ${q(endOf("2026-12-02"))} WHERE id = ${q(t)}; COMMIT;`);
    assert.deepEqual(moves(t), [[endOf("2026-12-01"), endOf("2026-12-02"), "sql"]]);
  });

  await test("fr3 F3: one row per task per transaction: two moves = one row (old = the date before the transaction, new = the last); back to the start = no row; separate transactions = a row each, in clock order", () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-02") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-30"))} WHERE id = ${q(t)}; SELECT pg_sleep(0.01); UPDATE tasks SET due_at = ${q(endOf("2026-12-04"))} WHERE id = ${q(t)}`);
    assert.deepEqual(moves(t), [[endOf("2026-12-02"), endOf("2026-12-04"), "authenticated"]], "Wed → Mon → Fri in one transaction: one row Wed → Fri");
    const back = makeTask(userA, { due_at: endOf("2026-12-02") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-30"))} WHERE id = ${q(back)}; UPDATE tasks SET due_at = ${q(endOf("2026-12-02"))} WHERE id = ${q(back)}`);
    assert.deepEqual(moves(back), [], "Wed → Mon → Wed in one transaction: no move");
    const again = makeTask(userA, { due_at: endOf("2026-12-02") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-30"))} WHERE id = ${q(again)}; UPDATE tasks SET due_at = ${q(endOf("2026-12-02"))} WHERE id = ${q(again)}; UPDATE tasks SET due_at = ${q(endOf("2026-12-04"))} WHERE id = ${q(again)}`);
    assert.deepEqual(moves(again), [[endOf("2026-12-02"), endOf("2026-12-04"), "authenticated"]], "back to the start, then on: one row from the start");
    const apart = makeTask(userA, { due_at: endOf("2026-12-02") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-30"))} WHERE id = ${q(apart)}`);
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-04"))} WHERE id = ${q(apart)}`);
    const rows = json(`SELECT json_agg(json_build_array(to_char(old_due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), moved_at, xact_id) ORDER BY moved_at) FROM task_due_moves WHERE task_id = ${q(apart)};`);
    assert.equal(rows.length, 2, "two saves = two rows");
    assert.ok(Date.parse(rows[0][1]) < Date.parse(rows[1][1]) && rows[0][2] !== rows[1][2], `distinct times and transactions: ${JSON.stringify(rows)}`);
    assert.deepEqual(rows.map((row) => row[0]), ["2026-12-03", "2026-12-01"], "Wed (UTC 3 Dec 04:59) first, then Mon (UTC 1 Dec 04:59)");
  });

  await test("fr3 F3 (Codex case): Mon 30 Nov → Fri 27 Nov → Thu 3 Dec in one transaction logs ONE row, Mon 30 Nov → Thu 3 Dec", () => {
    const t = makeTask(userA, { due_at: endOf("2026-11-30") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-27"))} WHERE id = ${q(t)}; UPDATE tasks SET due_at = ${q(endOf("2026-12-03"))} WHERE id = ${q(t)}`);
    assert.deepEqual(moves(t), [[endOf("2026-11-30"), endOf("2026-12-03"), "authenticated"]]);
  });

  /** Runs `holdSql` in another session (its last statement must carry `marker`), waits until it runs, calls fn, then waits for it to end. */
  async function whileHeld(holdSql, marker, fn) {
    const holder = spawn("docker", ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-q", "-t", "-A"], { stdio: ["pipe", "ignore", "ignore"] });
    const ended = new Promise((resolve) => holder.on("exit", resolve));
    holder.stdin.end(holdSql);
    try {
      let running = false;
      for (let i = 0; i < 50 && !running; i += 1) {
        running = psql(`SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%${marker}%' AND pid <> pg_backend_pid();`) === "1";
        if (!running) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(running, `the other session holds the lock (${marker})`);
      return await fn();
    } finally {
      await ended;
    }
  }
  /** A due UPDATE as the user under statement_timeout 1s, COMMITted; returns psql's stderr and how long it took. */
  function moveUnderTimeout(userId, sql) {
    const started = Date.now();
    const warn = psqlWithStderr(`SET client_min_messages = warning; BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', ${claims(userId)}, true) IS NOT NULL; SET LOCAL statement_timeout = '1s'; ${sql}; COMMIT;`);
    return { warn, took: Date.now() - started };
  }
  const dueOf = (id) => json(`SELECT to_json(due_at) FROM tasks WHERE id = ${q(id)};`);
  const WARN_55P03 = /task_due_moves: due-date move of task [0-9a-f-]{36} not recorded \(SQLSTATE 55P03\)/g;

  await test("fr3 F1 (Codex P1): another session holds ACCESS EXCLUSIVE on the log; a due UPDATE with statement_timeout 1s COMMITs at once: new due saved, WARNING 55P03, no log row", async () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-01") });
    const { warn, took } = await whileHeld("BEGIN; LOCK TABLE task_due_moves IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(5) /* fr3-hold-log-1 */; COMMIT;\n", "fr3-hold-log-1", () =>
      moveUnderTimeout(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-09"))} WHERE id = ${q(t)}`)
    );
    assert.equal((warn.match(WARN_55P03) || []).length, 1, warn);
    assert.ok(took < 500, `did not wait for the lock: ${took} ms`);
    assert.equal(dueOf(t), endOf("2026-12-09").replace("Z", "+00:00"), "committed: the task has the new due date");
    assert.deepEqual(moves(t), [], "no log row for that move");
  });

  await test("fr3 F1: a bulk due UPDATE (three tasks, one statement) under the same held lock and statement_timeout 1s commits every row, one WARNING each, no log rows", async () => {
    const ids = [makeTask(userA, { due_at: endOf("2026-12-01") }), makeTask(userA, { due_at: endOf("2026-12-02") }), makeTask(userA, { due_at: endOf("2026-12-03") })];
    const { warn, took } = await whileHeld("BEGIN; LOCK TABLE task_due_moves IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(5) /* fr3-hold-log-2 */; COMMIT;\n", "fr3-hold-log-2", () =>
      moveUnderTimeout(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-14"))} WHERE id IN (${ids.map(q).join(", ")})`)
    );
    assert.equal((warn.match(WARN_55P03) || []).length, 3, warn);
    assert.ok(took < 500, `did not wait for the lock: ${took} ms`);
    for (const id of ids) {
      assert.equal(dueOf(id), endOf("2026-12-14").replace("Z", "+00:00"));
      assert.deepEqual(moves(id), []);
    }
  });

  /** `n` tasks of `userId` due `due`, made in one statement. */
  const makeTasks = (userId, n, due) =>
    asUser(userId, `INSERT INTO tasks (user_id, title, status, base_priority, priority_score, due_at) SELECT ${q(userId)}, 'Lock test ' || g, 'Planned', 50, 50, ${q(due)} FROM generate_series(1, ${n}) g RETURNING id`).split("\n").filter(Boolean);
  const inList = (ids) => ids.map(q).join(", ");
  const savedCount = (ids, due) => Number(psql(`SELECT count(*) FROM tasks WHERE id IN (${inList(ids)}) AND due_at = ${q(due)};`));
  const loggedCount = (ids) => Number(psql(`SELECT count(*) FROM task_due_moves WHERE task_id IN (${inList(ids)});`));

  await test("fr4 1 (Codex/Opus P1): the user's row locked FOR UPDATE by another session: one UPDATE moving 1, 30 and 60 tasks under statement_timeout 1s commits at once, every due saved AND logged, no WARNING (the log no longer points at auth.users)", async () => {
    const one = makeTasks(userA, 1, endOf("2026-12-01"));
    const thirty = makeTasks(userA, 30, endOf("2026-12-01"));
    const sixty = makeTasks(userA, 60, endOf("2026-12-02"));
    const runs = await whileHeld(`BEGIN; SELECT 1 FROM auth.users WHERE id = ${q(userA)} FOR UPDATE; SELECT pg_sleep(6) /* fr4-hold-user */; COMMIT;\n`, "fr4-hold-user", () =>
      [[one, "2026-12-10"], [thirty, "2026-12-11"], [sixty, "2026-12-14"]].map(([ids, to]) => ({ ids, to, ...moveUnderTimeout(userA, `UPDATE tasks SET due_at = ${q(endOf(to))} WHERE id IN (${inList(ids)})`) }))
    );
    for (const { ids, to, warn, took } of runs) {
      console.log(`  # user row held: ${ids.length} task(s) committed in ${took} ms`);
      assert.equal((warn.match(WARN_55P03) || []).length, 0, warn);
      assert.ok(took < 500, `${ids.length} tasks: did not wait on the user's row: ${took} ms`);
      assert.equal(savedCount(ids, endOf(to)), ids.length, `${ids.length} tasks: every new due saved`);
      assert.equal(loggedCount(ids), ids.length, `${ids.length} tasks: every move logged`);
    }
  });

  await test("fr4 1: the task key can't wait: another session holding FOR KEY SHARE on the 30 tasks (it doesn't block the UPDATE) never holds up the log's task check; committed and logged under statement_timeout 1s", async () => {
    const ids = makeTasks(userA, 30, endOf("2026-12-01"));
    const { warn, took } = await whileHeld(`BEGIN; SELECT 1 FROM tasks WHERE id IN (${inList(ids)}) FOR KEY SHARE; SELECT pg_sleep(4) /* fr4-hold-task-key */; COMMIT;\n`, "fr4-hold-task-key", () =>
      moveUnderTimeout(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-15"))} WHERE id IN (${inList(ids)})`)
    );
    console.log(`  # task key share held: 30 tasks committed in ${took} ms`);
    assert.equal((warn.match(WARN_55P03) || []).length, 0, warn);
    assert.ok(took < 500, `${took} ms`);
    assert.equal(savedCount(ids, endOf("2026-12-15")), 30);
    assert.equal(loggedCount(ids), 30);
  });

  await test("fr4 1: the log locked ACCESS EXCLUSIVE by another session: one UPDATE moving 60 tasks under statement_timeout 1s commits at once, every due saved, a WARNING each, no log rows", async () => {
    const ids = makeTasks(userA, 60, endOf("2026-12-03"));
    const { warn, took } = await whileHeld("BEGIN; LOCK TABLE task_due_moves IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(4) /* fr4-hold-log */; COMMIT;\n", "fr4-hold-log", () =>
      moveUnderTimeout(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-16"))} WHERE id IN (${inList(ids)})`)
    );
    console.log(`  # log locked: 60 tasks committed in ${took} ms`);
    assert.equal((warn.match(WARN_55P03) || []).length, 60, warn.slice(0, 400));
    assert.ok(took < 500, `${took} ms`);
    assert.equal(savedCount(ids, endOf("2026-12-16")), 60);
    assert.equal(loggedCount(ids), 0);
  });

  await test("fr4 1: any other lock the write meets (a test-only key put back on auth.users, the user's row held) costs ONE 50 ms wait per transaction, not per task: 60 tasks commit under statement_timeout 1s, a WARNING each, no rows; the flag ends with the transaction", async () => {
    const ids = makeTasks(userA, 60, endOf("2026-12-04"));
    psql(`ALTER TABLE task_due_moves ADD CONSTRAINT due_moves_test_user_fk FOREIGN KEY (user_id) REFERENCES auth.users(id) NOT VALID;`);
    let run;
    try {
      run = await whileHeld(`BEGIN; SELECT 1 FROM auth.users WHERE id = ${q(userA)} FOR UPDATE; SELECT pg_sleep(4) /* fr4-hold-other */; COMMIT;\n`, "fr4-hold-other", () => {
        const started = Date.now();
        const result = spawnSync("docker", ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"], {
          input: `SET client_min_messages = warning; BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', ${claims(userA)}, true) IS NOT NULL; SET LOCAL statement_timeout = '1s'; UPDATE tasks SET due_at = ${q(endOf("2026-12-17"))} WHERE id IN (${inList(ids)}); COMMIT; SELECT 'flag after commit: ' || COALESCE(NULLIF(current_setting('task_due_moves.lock_failed', true), ''), 'unset');`,
          encoding: "utf8",
        });
        return { status: result.status, out: result.stdout, warn: result.stderr, took: Date.now() - started };
      });
    } finally {
      psql(`ALTER TABLE task_due_moves DROP CONSTRAINT IF EXISTS due_moves_test_user_fk;`);
    }
    console.log(`  # other lock (test key): 60 tasks, exit ${run.status}, ${run.took} ms`);
    assert.equal(run.status, 0, run.warn.slice(-600));
    assert.ok(run.took < 600, `one 50 ms wait in all: ${run.took} ms`);
    assert.equal((run.warn.match(WARN_55P03) || []).length, 60, run.warn.slice(0, 400));
    assert.match(run.out, /flag after commit: unset/, "transaction-local: the next transaction tries again");
    assert.equal(savedCount(ids, endOf("2026-12-17")), 60);
    assert.equal(loggedCount(ids), 0);
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-18"))} WHERE id = ${q(ids[0])}`);
    assert.equal(loggedCount([ids[0]]), 1, "logged again once the lock is gone");
  });

  await test("fr2 held-lock probe: with task_due_moves locked by another session, a due UPDATE still saves within ~1s, WARNING 55P03, no row", async () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-01") });
    const holder = spawn("docker", ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-q", "-t", "-A"], { stdio: ["pipe", "ignore", "ignore"] });
    const held = new Promise((resolve) => holder.on("exit", resolve));
    holder.stdin.end("BEGIN; LOCK TABLE task_due_moves IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(8); COMMIT;\n");
    try {
      let locked = false;
      for (let i = 0; i < 50 && !locked; i += 1) {
        locked = psql(`SELECT count(*) FROM pg_locks WHERE relation = 'public.task_due_moves'::regclass AND mode = 'AccessExclusiveLock' AND granted;`) === "1";
        if (!locked) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(locked, "the other session holds the lock");
      const started = Date.now();
      const warn = psqlWithStderr(`SET statement_timeout = '6s'; SET client_min_messages = warning; UPDATE tasks SET due_at = ${q(endOf("2026-12-09"))} WHERE id = ${q(t)};`);
      const took = Date.now() - started;
      assert.match(warn, /task_due_moves: due-date move of task [0-9a-f-]{36} not recorded \(SQLSTATE 55P03\)/);
      assert.ok(took < 4000, `gave up on the lock after ~1s, took ${took} ms`);
      assert.equal(json(`SELECT to_json(due_at) FROM tasks WHERE id = ${q(t)};`), endOf("2026-12-09").replace("Z", "+00:00"), "the task update saved");
      // A title-only update never touches the log.
      asUser(userA, `UPDATE tasks SET title = 'Locked log, renamed' WHERE id = ${q(t)}`);
    } finally {
      await held;
    }
    assert.deepEqual(moves(t), [], "the move made while the log was locked is not recorded (the agreed trade-off)");
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-10"))} WHERE id = ${q(t)}`);
    assert.equal(moves(t).length, 1, "the log records again once the lock is gone");
  });

  // ── Part 3: RLS and rights ──────────────────────────────────────────────

  await test("RLS: the owner reads their own rows; another user reads none; the API roles can't insert, update or delete", async () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-01") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-02"))} WHERE id = ${q(t)}`);
    assert.equal(asUser(userA, `SELECT count(*) FROM task_due_moves WHERE task_id = ${q(t)}`), "1");
    assert.equal(asUser(userB, `SELECT count(*) FROM task_due_moves WHERE task_id = ${q(t)}`), "0");
    assert.match(asUserFails(userA, `INSERT INTO task_due_moves (user_id, task_id, old_due_at, new_due_at) VALUES (${q(userA)}, ${q(t)}, now(), now())`), /permission denied|row-level security/);
    assert.match(asUserFails(userA, `UPDATE task_due_moves SET source = 'x' WHERE task_id = ${q(t)}`), /permission denied/);
    assert.match(asUserFails(userA, `DELETE FROM task_due_moves WHERE task_id = ${q(t)}`), /permission denied/);
    const clientA = await userClient(userA);
    const { data, error } = await clientA.from("task_due_moves").select("task_id, source").eq("user_id", userA).eq("task_id", t);
    assert.equal(error, null);
    assert.deepEqual(data, [{ task_id: t, source: "authenticated" }], "readable through PostgREST");
    const clientB = await userClient(userB);
    assert.deepEqual((await clientB.from("task_due_moves").select("id").eq("task_id", t)).data, []);
    const ins = await admin.from("task_due_moves").insert({ user_id: userA, task_id: t });
    assert.ok(ins.error, "the service role can't write it either");
    assert.equal(asUser(userA, `SELECT count(*) FROM task_due_moves WHERE task_id = ${q(t)}`), "1");
  });

  await test("fr4: the install marker is readable by a signed-in user (SQL and PostgREST) and by nobody's write", async () => {
    assert.equal(asUser(userA, `SELECT count(*) FROM task_due_moves_install`), "1");
    assert.match(asUserFails(userA, `INSERT INTO task_due_moves_install (id, installed_at) VALUES (true, now()) ON CONFLICT DO NOTHING`), /permission denied/);
    const clientA = await userClient(userA);
    const { data, error } = await clientA.from("task_due_moves_install").select("installed_at").limit(1);
    assert.equal(error, null);
    assert.equal(data.length, 1);
    assert.ok(Number.isFinite(Date.parse(data[0].installed_at)));
  });

  await test("a deleted task takes its rows with it (the owner can still delete the task)", () => {
    const t = makeTask(userA, { due_at: endOf("2026-12-01") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-12-02"))} WHERE id = ${q(t)}`);
    assert.equal(moves(t).length, 1);
    asUser(userA, `DELETE FROM tasks WHERE id = ${q(t)}`);
    assert.equal(psql(`SELECT count(*) FROM task_due_moves WHERE task_id = ${q(t)};`), "0");
  });

  // ── Part 4: the real routes and the Today read ──────────────────────────

  process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anonKey;
  process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
  process.env.MISSION_CONTROL_API_KEY = `duemoves-test-${randomUUID()}`;
  process.env.MISSION_CONTROL_USER_ID = userA;
  process.env.DEPLOYMENT_ROLE = "main";
  delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
  const { NextRequest } = await import("next/server.js");
  const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
  const taskRoute = await import("../src/app/api/tasks/[id]/route.ts");
  const { queryWeekHistory } = await import("../src/lib/today/week-history-queries.ts");
  const clientA = await userClient(userA);
  const params = (p) => ({ params: Promise.resolve(p) });
  async function patch(id, body) {
    const request = new NextRequest(`http://localhost/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const response = await taskRoute.PATCH(writeInternalAuthContext(request, { supabase: clientA, user: { id: userA }, userId: userA, authSource: "session" }), params({ id }));
    return { status: response.status, body: await response.json() };
  }
  const movedLines = async (week = WEEK, scope = "all") => {
    const history = await queryWeekHistory(clientA, userA, week, scope);
    assert.deepEqual(history.failed, []);
    return history.moved.map((m) => [m.task.title, m.from_date, m.to_date, m.source]);
  };

  await test("route: a plain PATCH of due_at (no linked tasks: the cascade logs nothing) is logged and shows as Moved on the day it left", async () => {
    const t = makeTask(userA, { title: "Plain route move", due_at: endOf("2026-12-01") });
    const r = await patch(t, { due_at: endOf("2026-12-10") });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.cascade?.status, "nothing_to_move", "no cascade record for this move");
    assert.equal(psql(`SELECT count(*) FROM task_date_cascades WHERE root_task_id = ${q(t)};`), "0");
    assert.deepEqual(moves(t), [[endOf("2026-12-01"), endOf("2026-12-10"), "authenticated"]]);
    assert.deepEqual((await movedLines()).filter(([title]) => title === "Plain route move"), [["Plain route move", "2026-12-01", "2026-12-10", "due_move"]]);
  });

  await test("plan days (081): a plan-only PATCH writes no due-move row and draws no Moved line; a due moved earlier than the plan writes exactly one due-move row (the plan's own move goes to task_plan_moves)", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const day = (n) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const t = makeTask(userA, { title: "Planned, not moved", due_at: endOf(day(8)) });
    const r = await patch(t, { plan_day: day(3) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(moves(t), [], "no due-move row for a plan move");
    const r2 = await patch(t, { due_at: endOf(day(2)) });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    assert.equal(moves(t).length, 1, "one due move");
    assert.equal(psql(`SELECT plan_day FROM tasks WHERE id = ${q(t)};`), day(2));
    assert.equal(psql(`SELECT count(*) FROM task_plan_moves WHERE task_id = ${q(t)};`), "2");
  });

  await test("route: a bulk due set (cascade:false + cascade_quiet, one PATCH per task) shows every task as Moved", async () => {
    const ids = ["Bulk one", "Bulk two", "Bulk three"].map((title) => makeTask(userA, { title, due_at: endOf("2026-12-02") }));
    for (const id of ids) {
      const r = await patch(id, { due_at: endOf("2026-12-14"), cascade: false, cascade_quiet: true });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    assert.deepEqual(
      (await movedLines()).filter(([title]) => title.startsWith("Bulk")),
      [["Bulk one", "2026-12-02", "2026-12-14", "due_move"], ["Bulk two", "2026-12-02", "2026-12-14", "due_move"], ["Bulk three", "2026-12-02", "2026-12-14", "due_move"]]
    );
  });

  await test("route: a cascade (root + the task it moved) is logged by 080 and the cascade log, and drawn once each, from the move log", async () => {
    const root = makeTask(userA, { title: "Cascade root", due_at: endOf("2026-12-03") });
    const dep = makeTask(userA, { title: "Cascade follower", due_at: endOf("2026-12-04") });
    asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(dep)}, ${q(root)})`);
    const r = await patch(root, { due_at: endOf("2026-12-07") });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.cascade?.status, "moved", JSON.stringify(r.body.cascade));
    assert.equal(moves(root).length, 1);
    assert.equal(moves(dep).length, 1);
    assert.equal(psql(`SELECT count(*) FROM task_date_cascade_moves WHERE task_id = ${q(dep)};`), "1", "the cascade log has it too");
    const lines = (await movedLines()).filter(([title]) => title.startsWith("Cascade"));
    assert.equal(lines.length, 2, JSON.stringify(lines));
    assert.deepEqual(lines.map(([title, from, , source]) => [title, from, source]), [["Cascade root", "2026-12-03", "due_move"], ["Cascade follower", "2026-12-04", "due_move"]]);
  });

  await test("route: moved back to the same day = not drawn; a chain of plain moves = once, on its first day, to where it is now", async () => {
    const back = makeTask(userA, { title: "There and back", due_at: endOf("2026-12-01") });
    await patch(back, { due_at: endOf("2026-12-09") });
    await patch(back, { due_at: endOf("2026-12-01") });
    const chain = makeTask(userA, { title: "Chain", due_at: endOf("2026-11-30") });
    await patch(chain, { due_at: endOf("2026-12-01") });
    await patch(chain, { due_at: endOf("2026-12-11") });
    const lines = await movedLines();
    assert.ok(!lines.some(([title]) => title === "There and back"));
    assert.deepEqual(lines.filter(([title]) => title === "Chain"), [["Chain", "2026-11-30", "2026-12-11", "due_move"]]);
  });

  await test("fr2 route (Opus repro): Fri 27 Nov → Mon 30 Nov → Mon 7 Dec by two PATCHes: Week 48 and Week 49 each draw one line, both to 7 Dec; Week 50 none", async () => {
    const t = makeTask(userA, { title: "Rolled forward", due_at: endOf("2026-11-27") });
    assert.equal((await patch(t, { due_at: endOf("2026-11-30") })).status, 200);
    assert.equal((await patch(t, { due_at: endOf("2026-12-07") })).status, 200);
    const pick = async (week) => (await movedLines(week)).filter(([title]) => title === "Rolled forward");
    assert.deepEqual(await pick("2026-11-23"), [["Rolled forward", "2026-11-27", "2026-12-07", "due_move"]]);
    assert.deepEqual(await pick(WEEK), [["Rolled forward", "2026-11-30", "2026-12-07", "due_move"]]);
    assert.deepEqual(await pick("2026-12-07"), []);
  });

  await test("fr2 route: a three-week roll (Wed 25 Nov → Wed 2 Dec → Fri 4 Dec → Wed 9 Dec → Thu 17 Dec) draws one line in each of Weeks 48, 49 (Wed, not Fri) and 50, all to 17 Dec", async () => {
    const t = makeTask(userA, { title: "Three-week roll", due_at: endOf("2026-11-25") });
    for (const date of ["2026-12-02", "2026-12-04", "2026-12-09", "2026-12-17"]) assert.equal((await patch(t, { due_at: endOf(date) })).status, 200);
    const pick = async (week) => (await movedLines(week)).filter(([title]) => title === "Three-week roll").map(([, from, to]) => [from, to]);
    assert.deepEqual(await pick("2026-11-23"), [["2026-11-25", "2026-12-17"]]);
    assert.deepEqual(await pick(WEEK), [["2026-12-02", "2026-12-17"]]);
    assert.deepEqual(await pick("2026-12-07"), [["2026-12-09", "2026-12-17"]]);
    assert.deepEqual(await pick("2026-12-14"), []);
  });

  await test("fr2: two moves in one transaction are drawn by clock order: Wed → Mon → Fri is one line on Wed (not Mon); Wed → Mon → Wed (moved back) is not drawn", async () => {
    const order = makeTask(userA, { title: "One transaction", due_at: endOf("2026-12-02") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-30"))} WHERE id = ${q(order)}; UPDATE tasks SET due_at = ${q(endOf("2026-12-04"))} WHERE id = ${q(order)}`);
    const back = makeTask(userA, { title: "Back in one transaction", due_at: endOf("2026-12-02") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-30"))} WHERE id = ${q(back)}; UPDATE tasks SET due_at = ${q(endOf("2026-12-02"))} WHERE id = ${q(back)}`);
    const lines = await movedLines();
    assert.deepEqual(lines.filter(([title]) => title === "One transaction"), [["One transaction", "2026-12-02", "2026-12-04", "due_move"]]);
    assert.deepEqual(lines.filter(([title]) => title === "Back in one transaction"), [], "due Wed again: no line");
  });

  await test("fr3 F3 route (Codex case): Mon 30 Nov → Fri 27 Nov → Thu 3 Dec in one transaction: one Moved line on Mon 30 Nov 'to Thu 3 Dec'; Week 48 shows nothing", async () => {
    const t = makeTask(userA, { title: "Codex tie case", due_at: endOf("2026-11-30") });
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-27"))} WHERE id = ${q(t)}; UPDATE tasks SET due_at = ${q(endOf("2026-12-03"))} WHERE id = ${q(t)}`);
    const pick = async (week) => (await movedLines(week)).filter(([title]) => title === "Codex tie case");
    assert.deepEqual(await pick(WEEK), [["Codex tie case", "2026-11-30", "2026-12-03", "due_move"]]);
    assert.deepEqual(await pick("2026-11-23"), [], "Fri 27 Nov was its date only inside that transaction");
  });
  // ── Fix round 4: from 080's install on, the log is the only source ─────

  const { etDate } = await import("../src/lib/task-range.ts");
  const dueNow = (id) => json(`SELECT to_json(due_at) FROM tasks WHERE id = ${q(id)};`);

  await test("fr4 2 (Codex case, trigger + read): Wed 2 Dec; one transaction sets it to Mon 30 Nov, then completes its blocker (067/079 move it on): Week 49 draws one line from Wed 2 Dec, not Mon 30 Nov", async () => {
    const blocker = makeTask(userA, { title: "Same-save blocker" });
    const waiter = makeTask(userA, { title: "Edited then unblocked", due_at: endOf("2026-12-02") });
    asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(waiter)}, ${q(blocker)})`);
    asUser(userA, `UPDATE tasks SET due_at = ${q(endOf("2026-11-30"))} WHERE id = ${q(waiter)}; UPDATE tasks SET status = 'Done' WHERE id = ${q(blocker)}`);
    const now = dueNow(waiter);
    assert.notEqual(etDate(now), "2026-11-30", "067/079 moved it on");
    assert.equal(json(`SELECT to_json(prior_due_at) FROM task_unblocks WHERE task_id = ${q(waiter)} AND due_changed;`), endOf("2026-11-30").replace("Z", "+00:00"), "the unblock record names the in-between date (the trap)");
    assert.deepEqual(moves(waiter).map(([from]) => from), [endOf("2026-12-02")], "080: one row, from the date before the save");
    const lines = (await movedLines()).filter(([title]) => title === "Edited then unblocked");
    assert.deepEqual(lines, [["Edited then unblocked", "2026-12-02", etDate(now), "due_move"]]);
  });

  await test("fr4 2 (trigger + read): an edit and a cascade in one transaction: the follower set to Tue 1 Dec by hand, then moved on by the cascade (its record says Tue 1 Dec): one line from Fri 4 Dec; the root edited twice: one line from Thu 3 Dec", async () => {
    const root = makeTask(userA, { title: "Same-save root", due_at: endOf("2026-12-03") });
    const follower = makeTask(userA, { title: "Same-save follower", due_at: endOf("2026-12-04") });
    asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(follower)}, ${q(root)})`);
    const move = JSON.stringify([{ task_id: follower, old_due_at: endOf("2026-12-01"), new_due_at: endOf("2026-12-09"), priority_score: 50, comment: "Moved by the cascade.", comment_redacted: "Moved by the cascade." }]);
    const out = asUser(
      userA,
      `UPDATE tasks SET due_at = ${q(endOf("2026-12-01"))} WHERE id IN (${q(follower)}, ${q(root)}); UPDATE tasks SET due_at = ${q(endOf("2026-12-08"))} WHERE id = ${q(root)}; SELECT apply_task_date_cascade(${q(userA)}, ${q(root)}, ${q(endOf("2026-12-01"))}, ${q(endOf("2026-12-08"))}, 'same_gap', 1, 'all', 'fr4-test', ${q(move)}::jsonb, 'Same-save root', false)->>'status'`
    );
    assert.equal(out, "moved", out);
    assert.equal(psql(`SELECT to_char(old_due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM task_date_cascade_moves WHERE task_id = ${q(follower)};`), "2026-12-02", "the cascade record names the in-between Tue 1 Dec (UTC 2 Dec 04:59)");
    const lines = (await movedLines()).filter(([title]) => title.startsWith("Same-save") && title !== "Same-save blocker");
    assert.deepEqual(lines, [["Same-save root", "2026-12-03", "2026-12-08", "due_move"], ["Same-save follower", "2026-12-04", "2026-12-09", "due_move"]]);
  });

  await test("fr4 2: a cascade made before 080 (080 rolled back, the real PATCH, 080 put back) is still drawn from the cascade log; moved again after 080, each task is drawn once in Week 49", async () => {
    const root = makeTask(userA, { title: "Pre-080 root", due_at: endOf("2026-11-30") });
    const dep = makeTask(userA, { title: "Pre-080 follower", due_at: endOf("2026-12-01") });
    asUser(userA, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(dep)}, ${q(root)})`);
    psql(ROLLBACK);
    try {
      const r = await patch(root, { due_at: endOf("2026-12-02") });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.cascade?.status, "moved", JSON.stringify(r.body.cascade));
    } finally {
      psql(MIGRATION);
    }
    assert.deepEqual(moves(root), [], "no 080 then");
    const pick = async () => (await movedLines()).filter(([title]) => title.startsWith("Pre-080")).map(([title, from, to, source]) => [title, from, to, source]);
    const depDue = etDate(dueNow(dep));
    assert.deepEqual(await pick(), [["Pre-080 root", "2026-11-30", "2026-12-02", "cascade_root"], ["Pre-080 follower", "2026-12-01", depDue, "cascade_move"]]);
    // Moved on after 080: the log has these, the cascade log the earlier ones; still once each, from the first day.
    assert.equal((await patch(root, { due_at: endOf("2026-12-04"), cascade: false, cascade_quiet: true })).status, 200);
    assert.equal((await patch(dep, { due_at: endOf("2026-12-11"), cascade: false, cascade_quiet: true })).status, 200);
    assert.deepEqual(await pick(), [["Pre-080 root", "2026-11-30", "2026-12-04", "cascade_root"], ["Pre-080 follower", "2026-12-01", "2026-12-11", "cascade_move"]]);
  });
} finally {
  for (const id of users) {
    psql(`DELETE FROM task_dependencies WHERE user_id = '${id}'; DELETE FROM tasks WHERE user_id = '${id}';`);
    await admin.auth.admin.deleteUser(id).catch(() => null);
  }
  if (BEFORE) {
    psql(MIGRATION);
    console.log("# 080 put back after the fail-before run.");
  }
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(`Failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
process.exit(0);
