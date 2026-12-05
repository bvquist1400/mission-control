#!/usr/bin/env node
// Database tests for auto-block on dependency (Baseline 766ac120, migration 079),
// against a LOCAL Supabase stack with every migration applied
// (scripts/test-stack/up.sh, then 079 if the stack predates it):
//
//   AUTOBLOCK_TEST_SUPABASE_URL=$STACK_API_URL AUTOBLOCK_TEST_ANON_KEY=$STACK_ANON_KEY \
//   AUTOBLOCK_TEST_SERVICE_ROLE_KEY=$STACK_SERVICE_ROLE_KEY \
//   AUTOBLOCK_TEST_DB_CONTAINER=$STACK_DB_CONTAINER npm run test:task-auto-block-db
//
// Writes run in psql signed in as a throwaway user (SET ROLE authenticated +
// request.jwt.claims, what PostgREST does), so RLS applies.
//
// Part 1: 079 itself: table, policies, grants, trigger order after 067's; no
//         backfill; rollback (067's waiter back, byte for byte) and re-apply
//         twice; a busy table stops it at its 10s lock timeout.
// Part 2: block: Backlog / Planned / In Progress -> Blocked/Waiting, reason
//         prerequisite, the note, priority as src/lib/priority.ts, one history
//         row, one comment with no titles, the follow-up stamp; a typed note is
//         kept; Done / Parked / Missed waiting tasks, Done targets, Brent's own
//         Waiting, recurring tasks and commitment links change nothing.
// Part 3: restore: last item Done (067's pill and due rule, the real prior
//         status), last link removed (no pill, no due change), target deleted;
//         several items ("Title + n more" follows); Brent's hand edits win
//         (status, note, reason); re-block after a hand edit; reopen within 7
//         days blocks again; FamCal-safe words.
// Part 4: Break into tasks' chained steps; RLS and direct calls; the real routes
//         (add / remove reply task_state, create with blocked_by_task_id) and
//         the MCP tools (add_task_dependency, remove_task_dependency,
//         create_task blocked_by_task_id) through /api/mcp.
// Fix round 1: the reopen re-block sets reason prerequisite (P2-1); the note
//         follows a reopened item (P3-1); a task closed while blocked loses
//         079's note and reason (P3-2); the Waiting read's auto_waiting_on (P2-2).
// Fix round 2: no 079 path writes a closed task (the reopen note refresh, and a
//         general sweep of every path); a leftover reason on a status Brent
//         changed goes back on restore.
// Part 5: two sessions: a removal and a Done at once (both orders: no deadlock,
//         the task ends restored once); a link add while another blocker's Done
//         is in flight.
// Each test reports and the run continues; throwaway users are deleted at the end.
// AUTOBLOCK_TEST_BEFORE=1 skips Part 1 (which applies 079 itself), to show the
// rule tests failing on a database without 079 (fail-before-fix).

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { recalculateTaskPriority } from "../src/lib/priority.ts";

const url = process.env.AUTOBLOCK_TEST_SUPABASE_URL;
const anonKey = process.env.AUTOBLOCK_TEST_ANON_KEY;
const serviceKey = process.env.AUTOBLOCK_TEST_SERVICE_ROLE_KEY;
const dbContainer = process.env.AUTOBLOCK_TEST_DB_CONTAINER;

if (!url || !anonKey || !serviceKey || !dbContainer) {
  console.error("Set AUTOBLOCK_TEST_SUPABASE_URL, AUTOBLOCK_TEST_ANON_KEY, AUTOBLOCK_TEST_SERVICE_ROLE_KEY and AUTOBLOCK_TEST_DB_CONTAINER (local stack only).");
  process.exit(2);
}
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error(`Refusing to run against ${url}: this test creates and deletes users and rolls a migration back. Local stacks only.`);
  process.exit(2);
}

const MIGRATION = readFileSync(new URL("../supabase/migrations/079_task_auto_block.sql", import.meta.url), "utf8");
const ROLLBACK = readFileSync(new URL("../supabase/rollbacks/079_task_auto_block.down.sql", import.meta.url), "utf8");
const M067 = readFileSync(new URL("../supabase/migrations/067_task_unblocks.sql", import.meta.url), "utf8");

function psql(sql) {
  return execFileSync(
    "docker",
    ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"],
    { input: sql, encoding: "utf8" }
  ).trim();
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

class Session {
  constructor() {
    this.proc = spawn("docker", ["exec", "-i", dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=0"]);
    this.out = "";
    this.err = "";
    this.n = 0;
    this.waiters = [];
    this.proc.stdout.setEncoding("utf8").on("data", (chunk) => {
      this.out += chunk;
      this.flush();
    });
    this.proc.stderr.setEncoding("utf8").on("data", (chunk) => {
      this.err += chunk;
    });
  }
  flush() {
    for (const waiter of [...this.waiters]) {
      const at = this.out.indexOf(waiter.marker);
      if (at === -1) continue;
      const text = this.out.slice(0, at).trim();
      this.out = this.out.slice(at + waiter.marker.length).replace(/^\n/, "");
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      setTimeout(() => {
        const err = this.err;
        this.err = "";
        waiter.resolve({ out: text, err });
      }, 60);
    }
  }
  run(sql, ms = 30_000) {
    this.n += 1;
    const marker = `__AUTOBLOCK_DONE_${this.n}__`;
    const done = new Promise((resolve) => {
      const waiter = { marker, resolve };
      this.waiters.push(waiter);
      setTimeout(() => {
        if (!this.waiters.includes(waiter)) return;
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        resolve({ out: "", err: `session still blocked after ${ms} ms` });
      }, ms).unref();
    });
    this.proc.stdin.write(`${sql}\n\\echo ${marker}\n`);
    return done;
  }
  async signIn(userId) {
    const r = await this.run(`SET ROLE authenticated; SELECT set_config('request.jwt.claims', ${claims(userId)}, false) IS NOT NULL;`);
    assert.equal(r.err, "", r.err);
    return this;
  }
  close() {
    this.proc.stdin.end("\\q\n");
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function untilWaiting(like, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const waiting = psql(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '${like.replace(/'/g, "''")}' AND pid <> pg_backend_pid();`);
    if (Number(waiting) > 0) return;
    await sleep(50);
  }
  throw new Error(`nothing waited on a lock for ${like} within ${ms} ms`);
}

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

// ── Fixtures ──────────────────────────────────────────────────────────────

const q = (value) => (value === null || value === undefined ? "NULL" : `'${String(value).replace(/'/g, "''")}'`);
function makeTask(userId, fields = {}) {
  const row = { title: `Task ${randomUUID().slice(0, 6)}`, status: "Planned", base_priority: 50, priority_score: 50, ...fields };
  const columns = ["user_id", ...Object.keys(row)];
  const values = [q(userId), ...Object.values(row).map((value) => (Array.isArray(value) ? `ARRAY[${value.map(q).join(",")}]::TEXT[]` : q(value)))];
  return asUser(userId, `INSERT INTO tasks (${columns.join(", ")}) VALUES (${values.join(", ")}) RETURNING id`);
}
function link(userId, taskId, dependsOn, kind = "task") {
  const column = kind === "task" ? "depends_on_task_id" : "depends_on_commitment_id";
  return asUser(userId, `INSERT INTO task_dependencies (user_id, task_id, ${column}) VALUES (${q(userId)}, ${q(taskId)}, ${q(dependsOn)}) RETURNING id`);
}
function unlink(userId, linkId) {
  asUser(userId, `UPDATE task_dependencies SET is_resolved = true, resolved_at = now() WHERE id = ${q(linkId)}`);
}
function setStatus(userId, taskId, status, table = "tasks") {
  asUser(userId, `UPDATE ${table} SET status = ${q(status)} WHERE id = ${q(taskId)}`);
}
function edit(userId, taskId, set) {
  asUser(userId, `UPDATE tasks SET ${set} WHERE id = ${q(taskId)}`);
}
function task(taskId) {
  return json(`SELECT row_to_json(t) FROM (SELECT id, title, status::TEXT AS status, blocked_reason::TEXT AS blocked_reason, waiting_on, follow_up_at, due_at, priority_score, base_priority, unblocked_at, tags, stakeholder_mentions FROM tasks WHERE id = ${q(taskId)}) t;`);
}
function blocks(taskId) {
  return json(`SELECT COALESCE(json_agg(b ORDER BY b.created_at, b.blocked_at, b.closed_at NULLS LAST), '[]') FROM task_auto_blocks b WHERE b.task_id = ${q(taskId)};`);
}
const openBlock = (taskId) => blocks(taskId).find((b) => b.closed_at === null) ?? null;
function systemComments(taskId) {
  return json(`SELECT COALESCE(json_agg(c.content ORDER BY c.created_at, c.id), '[]') FROM task_comments c WHERE c.task_id = ${q(taskId)} AND c.source = 'system';`);
}
function transitions(taskId) {
  return json(`SELECT COALESCE(json_agg(json_build_array(from_status, to_status) ORDER BY transitioned_at, created_at), '[]') FROM task_status_transitions WHERE task_id = ${q(taskId)};`);
}
const P = ["personal"];
const stakeholder = (userId) => asUser(userId, `INSERT INTO stakeholders (user_id, name) VALUES (${q(userId)}, 'Pat') RETURNING id`);
const commitment = (userId, title = "Send the deck") =>
  asUser(userId, `INSERT INTO commitments (user_id, stakeholder_id, title) VALUES (${q(userId)}, ${q(stakeholder(userId))}, ${q(title)}) RETURNING id`);
/** The score src/lib/priority.ts gives the task's row with these fields. */
async function appScore(row, overrides) {
  return recalculateTaskPriority({ ...row, ...overrides }, []);
}
const NO_TITLE = (comments, titles) => {
  for (const comment of comments) for (const title of titles) assert.ok(!comment.includes(title), `comment names "${title}": ${comment}`);
};

const userA = await makeUser("ab-a");
const userB = await makeUser("ab-b");

try {
  // ── Part 1: 079 itself ──────────────────────────────────────────────────
  const part1 = process.env.AUTOBLOCK_TEST_BEFORE === "1" ? async () => {} : test;

  await part1("079: table, RLS (owner SELECT; writes only under the writer settings), grants, one-open index, trigger after 067's", () => {
    // Fix round 1 (P3-3): a fresh stack's up.sh grants ALL after the migrations ran, so 079's own grants show only after a re-apply.
    psql(MIGRATION);
    assert.equal(psql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.task_auto_blocks'::regclass;`), "t");
    assert.equal(psql(`SELECT string_agg(cmd, ',' ORDER BY cmd) FROM pg_policies WHERE tablename = 'task_auto_blocks';`), "INSERT,SELECT,UPDATE");
    assert.equal(psql(`SELECT has_table_privilege('anon', 'public.task_auto_blocks', 'SELECT');`), "f");
    assert.equal(psql(`SELECT has_table_privilege('authenticated', 'public.task_auto_blocks', 'DELETE');`), "f");
    assert.equal(psql(`SELECT has_table_privilege('authenticated', 'public.task_auto_blocks', 'TRUNCATE');`), "f");
    assert.equal(psql(`SELECT indexdef LIKE '%UNIQUE%WHERE (closed_at IS NULL)%' FROM pg_indexes WHERE indexname = 'idx_task_auto_blocks_one_open';`), "t");
    for (const fn of ["task_auto_block_apply(uuid,uuid,boolean,timestamptz)", "task_auto_block_settle(uuid,uuid,timestamptz)", "task_auto_block_text(uuid,uuid)", "task_auto_block_refresh_note(uuid,uuid)"]) {
      assert.equal(psql(`SELECT has_function_privilege('anon', '${fn}', 'EXECUTE');`), "f", fn);
      assert.equal(psql(`SELECT prosecdef FROM pg_proc WHERE oid = '${fn}'::regprocedure;`), "f", `${fn} SECURITY INVOKER`);
    }
    // AFTER ROW triggers on one event fire in name order: 067's pill clear first, then 079.
    const order = psql(`SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'public.task_dependencies'::regclass AND NOT tgisinternal AND tgname LIKE 'trg_task_dependencies_%' AND (tgtype & 2) = 0;`);
    assert.equal(order, "trg_task_dependencies_unblock_reblock,trg_task_dependencies_wait_sync");
  });

  await part1("079: no backfill (a link saved before 079 changes nothing when it is applied); rollback puts back 067's waiter byte for byte; re-apply twice", () => {
    const before = psql(`SELECT md5(prosrc) FROM pg_proc WHERE proname = 'task_unblock_process_waiter';`);
    psql(ROLLBACK);
    assert.equal(psql(`SELECT to_regclass('public.task_auto_blocks') IS NULL;`), "t");
    assert.equal(psql(`SELECT count(*) FROM pg_proc WHERE proname LIKE 'task_auto_block%';`), "0");
    // 067's own text of the waiter: take it from the 067 file.
    const start = M067.indexOf("CREATE OR REPLACE FUNCTION task_unblock_process_waiter(");
    const bodyStart = M067.indexOf("AS $$", start) + 5;
    const body067 = M067.slice(bodyStart, M067.indexOf("$$;", bodyStart));
    assert.equal(psql(`SELECT md5(prosrc) = md5(${q(body067)}) FROM pg_proc WHERE proname = 'task_unblock_process_waiter';`), "t", "067's body exactly");
    const waiting = makeTask(userA, { tags: P });
    const blocker = makeTask(userA, { tags: P });
    link(userA, waiting, blocker);
    assert.equal(task(waiting).status, "Planned", "no 079: nothing blocks");
    psql(MIGRATION);
    psql(MIGRATION);
    assert.equal(task(waiting).status, "Planned", "applying 079 changes no existing task");
    assert.deepEqual(blocks(waiting), []);
    assert.equal(psql(`SELECT md5(prosrc) FROM pg_proc WHERE proname = 'task_unblock_process_waiter';`), before, "079's waiter back");
    psql(ROLLBACK);
    psql(ROLLBACK);
    psql(MIGRATION);
  });

  await part1("079: a busy tasks table stops 079 and its rollback at the 10s lock timeout (55P03), nothing changed, then they run", async () => {
    const holder = new Session();
    try {
      await holder.run(`BEGIN; LOCK TABLE tasks IN ACCESS SHARE MODE; LOCK TABLE task_dependencies IN ACCESS EXCLUSIVE MODE;`);
      const started = Date.now();
      const err = psqlFails(MIGRATION);
      assert.match(err, /lock timeout|55P03/);
      assert.ok(Date.now() - started < 20_000);
      await holder.run(`ROLLBACK;`);
      psql(MIGRATION);
    } finally {
      holder.close();
    }
  });

  // ── Part 2: block ───────────────────────────────────────────────────────

  for (const prior of ["Backlog", "Planned", "In Progress"]) {
    await test(`block: ${prior} -> Blocked/Waiting, reason prerequisite, note = the title, priority as the app, one history row, one comment with no titles, follow-up stamped, one open record`, async () => {
      const blocker = makeTask(userA, { title: `Pour the slab ${prior}`, tags: P });
      const waiting = makeTask(userA, { title: `Frame walls ${prior}`, status: prior, tags: P });
      const before = task(waiting);
      link(userA, waiting, blocker);
      const after = task(waiting);
      assert.equal(after.status, "Blocked/Waiting");
      assert.equal(after.blocked_reason, "prerequisite");
      assert.equal(after.waiting_on, `Pour the slab ${prior}`);
      assert.ok(after.follow_up_at, "049's follow-up stamp");
      assert.equal(after.priority_score, await appScore(before, { status: "Blocked/Waiting" }));
      assert.deepEqual(transitions(waiting).slice(-1), [[prior, "Blocked/Waiting"]]);
      const comments = systemComments(waiting);
      assert.equal(comments.length, 1);
      assert.match(comments[0], new RegExp(`^Moved to Waiting: it now waits on another task\\. It goes back to ${prior} when`));
      NO_TITLE(comments, [`Pour the slab ${prior}`]);
      const rec = openBlock(waiting);
      assert.equal(rec.prior_status, prior);
      assert.equal(rec.prior_blocked_reason, null);
      assert.equal(rec.filled_waiting_on, `Pour the slab ${prior}`);
      assert.equal(rec.prior_follow_up_at, null);
      assert.ok(rec.block_follow_up_at);
    });
  }

  await test("block: a waiting_on Brent typed is never overwritten (status and reason change, the note stays; the record keeps it)", () => {
    const blocker = makeTask(userA, { title: "Get permit", tags: P });
    const waiting = makeTask(userA, { tags: P, waiting_on: "Joe to call back" });
    link(userA, waiting, blocker);
    const t = task(waiting);
    assert.deepEqual([t.status, t.blocked_reason, t.waiting_on], ["Blocked/Waiting", "prerequisite", "Joe to call back"]);
    const rec = openBlock(waiting);
    assert.equal(rec.filled_waiting_on, null);
    assert.equal(rec.prior_waiting_on, "Joe to call back");
    // A whitespace-only note counts as empty.
    const w2 = makeTask(userA, { tags: P, waiting_on: "   " });
    link(userA, w2, blocker);
    assert.equal(task(w2).waiting_on, "Get permit");
  });

  await test("block: no change for Done / Parked / Missed waiting tasks, a Done target, Brent's own Waiting, recurring template and instance, a commitment link", () => {
    const open = makeTask(userA, { tags: P });
    for (const status of ["Done", "Parked", "Missed"]) {
      const w = makeTask(userA, { status, tags: P });
      link(userA, w, open);
      assert.equal(task(w).status, status, status);
      assert.deepEqual(blocks(w), []);
    }
    const done = makeTask(userA, { status: "Done", tags: P });
    const w1 = makeTask(userA, { tags: P });
    link(userA, w1, done);
    assert.deepEqual([task(w1).status, task(w1).waiting_on], ["Planned", null], "Done target");
    const own = makeTask(userA, { status: "Blocked/Waiting", blocked_reason: "approval", waiting_on: "Legal", tags: P });
    link(userA, own, open);
    assert.deepEqual([task(own).status, task(own).blocked_reason, task(own).waiting_on], ["Blocked/Waiting", "approval", "Legal"], "Brent's hold");
    assert.deepEqual(blocks(own), []);
    const template = makeTask(userA, { tags: P, is_recurring_template: true });
    link(userA, template, open);
    assert.equal(task(template).status, "Planned", "template");
    const instance = makeTask(userA, { tags: P, recurring_template_id: template });
    link(userA, instance, open);
    assert.equal(task(instance).status, "Planned", "instance");
    const w2 = makeTask(userA, { tags: P });
    link(userA, w2, commitment(userA), "commitment");
    assert.deepEqual([task(w2).status, task(w2).waiting_on], ["Planned", null], "commitment link");
    assert.deepEqual(blocks(w2), []);
  });

  // ── Part 3: restore ─────────────────────────────────────────────────────

  for (const prior of ["Backlog", "Planned", "In Progress"]) {
    await test(`restore (Done): the last item Done puts ${prior} back with 067's pill, the note cleared, reason and follow-up back, one comment, the record closed 'done'`, async () => {
      const blocker = makeTask(userA, { title: `Order tiles ${prior}`, tags: P });
      const waiting = makeTask(userA, { status: prior, tags: P, due_at: "2099-01-01T12:00:00Z" });
      link(userA, waiting, blocker);
      setStatus(userA, blocker, "Done");
      const t = task(waiting);
      assert.deepEqual([t.status, t.blocked_reason, t.waiting_on, t.follow_up_at], [prior, null, null, null]);
      assert.ok(t.unblocked_at, "067's pill");
      assert.equal(t.due_at, "2099-01-01T12:00:00+00:00", "a later date is kept (067)");
      assert.equal(t.priority_score, await appScore(t, {}));
      const comments = systemComments(waiting);
      assert.equal(comments.length, 2);
      assert.equal(comments[1], `Now unblocked: everything it waited on is done. Moved from Waiting back to ${prior}. Reopening what it waited on within 7 days puts this back.`);
      const [rec] = blocks(waiting);
      assert.deepEqual([rec.closed_reason, rec.restored_status, rec.cleared_waiting_on], ["done", true, true]);
      const unblock = json(`SELECT row_to_json(u) FROM task_unblocks u WHERE u.task_id = ${q(waiting)};`);
      assert.equal(rec.unblock_id, unblock.id);
      assert.deepEqual([unblock.prior_status, unblock.new_status, unblock.status_changed], ["Blocked/Waiting", prior, true]);
      assert.deepEqual(transitions(waiting).slice(-2), [[prior, "Blocked/Waiting"], ["Blocked/Waiting", prior]]);
    });
  }

  await test("restore (removed): removing the last link puts the status back, clears the note, no pill and no due change, one comment, record 'removed'", () => {
    const blocker = makeTask(userA, { title: "Pick paint", tags: P });
    const waiting = makeTask(userA, { status: "In Progress", tags: P });
    const linkId = link(userA, waiting, blocker);
    unlink(userA, linkId);
    const t = task(waiting);
    assert.deepEqual([t.status, t.blocked_reason, t.waiting_on, t.unblocked_at, t.due_at, t.follow_up_at], ["In Progress", null, null, null, null, null]);
    assert.equal(systemComments(waiting).at(-1), "Nothing it waits on is open any more, so it is back to In Progress.");
    assert.deepEqual(blocks(waiting).map((b) => [b.closed_reason, b.restored_status]), [["removed", true]]);
    // A typed note kept at block time stays after the restore.
    const w2 = makeTask(userA, { tags: P, waiting_on: "Notes from Sam" });
    const l2 = link(userA, w2, blocker);
    unlink(userA, l2);
    assert.deepEqual([task(w2).status, task(w2).waiting_on], ["Planned", "Notes from Sam"]);
  });

  await test("restore (deleted): deleting the task it waited on restores it; deleting the waiting task takes its record with it", () => {
    const blocker = makeTask(userA, { tags: P });
    const waiting = makeTask(userA, { tags: P });
    link(userA, waiting, blocker);
    asUser(userA, `DELETE FROM tasks WHERE id = ${q(blocker)}`);
    assert.deepEqual([task(waiting).status, task(waiting).waiting_on], ["Planned", null]);
    const b2 = makeTask(userA, { tags: P });
    const w2 = makeTask(userA, { tags: P });
    link(userA, w2, b2);
    asUser(userA, `DELETE FROM tasks WHERE id = ${q(w2)}`);
    assert.equal(psql(`SELECT count(*) FROM task_auto_blocks WHERE task_id = ${q(w2)};`), "0");
    assert.equal(task(b2).status, "Planned");
  });

  await test("several: 'Title + n more' (oldest link first), follows each Done and removal, restores only when the last goes", () => {
    const a = makeTask(userA, { title: "Alpha", tags: P });
    const b = makeTask(userA, { title: "Bravo", tags: P });
    const c = makeTask(userA, { title: "Charlie", tags: P });
    const waiting = makeTask(userA, { status: "In Progress", tags: P });
    link(userA, waiting, a);
    link(userA, waiting, b);
    const lc = link(userA, waiting, c);
    assert.equal(task(waiting).waiting_on, "Alpha + 2 more");
    setStatus(userA, a, "Done");
    assert.deepEqual([task(waiting).status, task(waiting).waiting_on, task(waiting).unblocked_at], ["Blocked/Waiting", "Bravo + 1 more", null]);
    unlink(userA, lc);
    assert.deepEqual([task(waiting).status, task(waiting).waiting_on], ["Blocked/Waiting", "Bravo"]);
    assert.equal(blocks(waiting).length, 1, "one block the whole time");
    setStatus(userA, b, "Done");
    assert.deepEqual([task(waiting).status, task(waiting).waiting_on], ["In Progress", null]);
    assert.ok(task(waiting).unblocked_at);
    // A commitment counts as open too, and adding one refreshes 079's note.
    const d = makeTask(userA, { title: "Delta", tags: P });
    const w2 = makeTask(userA, { tags: [] });
    link(userA, w2, d);
    const cm = commitment(userA, "Signed quote");
    link(userA, w2, cm, "commitment");
    assert.equal(task(w2).waiting_on, "Delta + 1 more");
    setStatus(userA, d, "Done");
    assert.deepEqual([task(w2).status, task(w2).waiting_on], ["Blocked/Waiting", "Signed quote"]);
    setStatus(userA, cm, "Done", "commitments");
    assert.deepEqual([task(w2).status, task(w2).waiting_on], ["Planned", null]);
  });

  await test("hand edits win: a status Brent changed stays (only 079's note clears); his retyped note keeps it Waiting with the pill; his own reason keeps it", () => {
    const blocker = makeTask(userA, { title: "Hand edit blocker", tags: P });
    // status changed by hand
    const s = makeTask(userA, { tags: P });
    link(userA, s, blocker);
    setStatus(userA, s, "In Progress");
    // note retyped
    const n = makeTask(userA, { status: "In Progress", tags: P });
    link(userA, n, blocker);
    edit(userA, n, `waiting_on = 'Waiting on Joe too'`);
    // reason changed
    const r = makeTask(userA, { tags: P });
    link(userA, r, blocker);
    edit(userA, r, `blocked_reason = 'approval'`);
    // note emptied by hand: nothing else holds it, so the status still goes back
    const e = makeTask(userA, { status: "Backlog", tags: P });
    link(userA, e, blocker);
    edit(userA, e, `waiting_on = NULL`);
    setStatus(userA, blocker, "Done");
    assert.deepEqual([task(s).status, task(s).waiting_on], ["In Progress", null], "status kept, note cleared");
    assert.deepEqual([task(n).status, task(n).waiting_on, task(n).blocked_reason], ["Blocked/Waiting", "Waiting on Joe too", "prerequisite"]);
    assert.ok(task(n).unblocked_at, "pill, stays Waiting (067's rule)");
    assert.match(systemComments(n).at(-1), /Still marked Waiting, since it also waits on something else\./);
    assert.deepEqual([task(r).status, task(r).blocked_reason, task(r).waiting_on], ["Blocked/Waiting", "approval", null]);
    assert.match(systemComments(r).at(-1), /The Waiting on note it filled in was cleared\./);
    assert.deepEqual([task(e).status, task(e).waiting_on], ["Backlog", null]);
    // The same rules on the removal path.
    const b2 = makeTask(userA, { tags: P });
    const n2 = makeTask(userA, { tags: P });
    const l2 = link(userA, n2, b2);
    edit(userA, n2, `waiting_on = 'Sam'`);
    unlink(userA, l2);
    assert.deepEqual([task(n2).status, task(n2).waiting_on], ["Blocked/Waiting", "Sam"]);
    const s2 = makeTask(userA, { tags: P });
    const l3 = link(userA, s2, b2);
    setStatus(userA, s2, "Backlog");
    unlink(userA, l3);
    assert.deepEqual([task(s2).status, task(s2).waiting_on], ["Backlog", null]);
    assert.equal(systemComments(s2).at(-1), "Nothing it waits on is open any more, so the Waiting on note was cleared.");
  });

  await test("hand edit then a new link: blocked again from the status Brent set (the old record superseded); a closed task's record closes when it is reopened", () => {
    const b1 = makeTask(userA, { title: "First", tags: P });
    const b2 = makeTask(userA, { title: "Second", tags: P });
    const w = makeTask(userA, { status: "Backlog", tags: P });
    link(userA, w, b1);
    setStatus(userA, w, "In Progress");
    link(userA, w, b2);
    assert.deepEqual([task(w).status, task(w).waiting_on], ["Blocked/Waiting", "First + 1 more"], "079's own old note replaced");
    assert.deepEqual(blocks(w).map((b) => [b.prior_status, b.closed_reason]), [["Backlog", "superseded"], ["In Progress", null]]);
    setStatus(userA, b1, "Done");
    setStatus(userA, b2, "Done");
    assert.equal(task(w).status, "In Progress");
    const w2 = makeTask(userA, { tags: P });
    const b3 = makeTask(userA, { tags: P });
    link(userA, w2, b3);
    setStatus(userA, w2, "Parked");
    setStatus(userA, b3, "Done");
    assert.equal(task(w2).status, "Parked");
    assert.equal(blocks(w2)[0].closed_reason, null, "FR1: nothing written while closed; the record waits for a reopen");
    setStatus(userA, w2, "Planned");
    assert.equal(blocks(w2)[0].closed_reason, "closed");
  });

  await test("reopen within 7 days: back to Waiting with the note, reason and a new open record; Done again restores again", () => {
    const blocker = makeTask(userA, { title: "Inspection", tags: P });
    const w = makeTask(userA, { status: "In Progress", tags: P });
    link(userA, w, blocker);
    setStatus(userA, blocker, "Done");
    assert.equal(task(w).status, "In Progress");
    setStatus(userA, blocker, "Planned");
    const t = task(w);
    assert.deepEqual([t.status, t.blocked_reason, t.waiting_on, t.unblocked_at], ["Blocked/Waiting", "prerequisite", "Inspection", null]);
    const rec = openBlock(w);
    assert.equal(rec.prior_status, "In Progress");
    setStatus(userA, blocker, "Done");
    assert.deepEqual([task(w).status, task(w).waiting_on], ["In Progress", null]);
    assert.equal(psql(`SELECT count(*) FROM task_auto_blocks WHERE task_id = ${q(w)} AND closed_at IS NULL;`), "0");
  });

  // ── Fix round 1 (Opus review of ae97512): one test per probe ───────────

  await test("FR1 P2-1 (probe P4): a leftover reason from an earlier hold: block, Done, reopen re-blocks with reason prerequisite, the second Done restores again", () => {
    const blocker = makeTask(userA, { title: "Leftover blocker", tags: P });
    const w = makeTask(userA, { status: "In Progress", blocked_reason: "approval", tags: P });
    link(userA, w, blocker);
    assert.deepEqual([task(w).status, task(w).blocked_reason], ["Blocked/Waiting", "prerequisite"]);
    setStatus(userA, blocker, "Done");
    assert.deepEqual([task(w).status, task(w).blocked_reason, task(w).waiting_on], ["In Progress", "approval", null], "the reason from before comes back with the status");
    setStatus(userA, blocker, "In Progress");
    assert.deepEqual([task(w).status, task(w).blocked_reason, task(w).waiting_on], ["Blocked/Waiting", "prerequisite", "Leftover blocker"], "079 blocks it, so the reason is 079's");
    assert.equal(openBlock(w).prior_blocked_reason, "approval");
    setStatus(userA, blocker, "Done");
    assert.deepEqual([task(w).status, task(w).blocked_reason, task(w).waiting_on], ["In Progress", "approval", null], "the second Done restores again (was: stuck Waiting)");
  });

  await test("FR1 P3-1 (probe P3): an item it waited on is reopened while another is still open: 079's note names both again", () => {
    const a = makeTask(userA, { title: "Reopen A", tags: P });
    const b = makeTask(userA, { title: "Reopen B", tags: P });
    const w = makeTask(userA, { tags: P });
    link(userA, w, a);
    link(userA, w, b);
    setStatus(userA, a, "Done");
    assert.equal(task(w).waiting_on, "Reopen B");
    setStatus(userA, a, "In Progress");
    assert.equal(task(w).waiting_on, "Reopen A + 1 more");
    assert.equal(task(w).status, "Blocked/Waiting");
    // A note Brent typed is never refreshed.
    edit(userA, w, `waiting_on = 'Sam first'`);
    setStatus(userA, a, "Done");
    setStatus(userA, a, "Planned");
    assert.equal(task(w).waiting_on, "Sam first");
  });

  await test("FR1 P3-2 (probe P5): parked while blocked, then the link removed (or the item Done): no write while Parked (067's rule); un-parked, 079's note and reason are gone in that same write", () => {
    for (const how of ["removed", "done"]) {
      const blocker = makeTask(userA, { title: `Park ${how}`, tags: P });
      const w = makeTask(userA, { tags: P });
      const linkId = link(userA, w, blocker);
      setStatus(userA, w, "Parked");
      const comments = systemComments(w).length;
      const parkedAt = psql(`SELECT updated_at FROM tasks WHERE id = ${q(w)};`);
      if (how === "removed") unlink(userA, linkId);
      else setStatus(userA, blocker, "Done");
      assert.equal(psql(`SELECT updated_at FROM tasks WHERE id = ${q(w)};`), parkedAt, `${how}: no write on a closed task`);
      assert.equal(task(w).status, "Parked");
      setStatus(userA, w, "Planned");
      assert.deepEqual([task(w).status, task(w).waiting_on, task(w).blocked_reason], ["Planned", null, null], `${how}: un-parked, nothing stale`);
      assert.equal(systemComments(w).length, comments, `${how}: no comment`);
      assert.deepEqual(blocks(w).map((b) => [b.closed_reason, b.cleared_waiting_on]), [["closed", true]], how);
    }
    // Un-parked while it still waits on something open: the block stays (its record too), the status is his.
    const open = makeTask(userA, { title: "Still open", tags: P });
    const w3 = makeTask(userA, { tags: P });
    link(userA, w3, open);
    setStatus(userA, w3, "Parked");
    setStatus(userA, w3, "Planned");
    assert.deepEqual([task(w3).status, task(w3).waiting_on], ["Planned", "Still open"]);
    assert.ok(openBlock(w3));
    setStatus(userA, open, "Done");
    assert.deepEqual([task(w3).status, task(w3).waiting_on], ["Planned", null], "the next Done clears 079's note");
    // A note Brent typed on the parked task stays; a Done task left alone is never written.
    const b2 = makeTask(userA, { tags: P });
    const w2 = makeTask(userA, { tags: P });
    const l2 = link(userA, w2, b2);
    setStatus(userA, w2, "Parked");
    edit(userA, w2, `waiting_on = 'After the holidays'`);
    unlink(userA, l2);
    setStatus(userA, w2, "Backlog");
    assert.equal(task(w2).waiting_on, "After the holidays");
  });

  // ── Fix round 2 (Opus re-check e81bfaa8) ──────────────────────────────

  const stamp = (id) => json(`SELECT row_to_json(x) FROM (SELECT updated_at, waiting_on, blocked_reason::TEXT AS blocked_reason, status::TEXT AS status, (SELECT count(*) FROM task_comments c WHERE c.task_id = t.id) AS comments, (SELECT count(*) FROM task_status_transitions h WHERE h.task_id = t.id) AS history FROM tasks t WHERE t.id = ${q(id)}) x;`);

  await test("FR2 P2 (re-check R1): W waits on A and B, B Done, W Parked / Done, B reopened: no write to W (waiting_on, updated_at, comments, history unchanged); after un-parking the note follows again", () => {
    for (const closed of ["Parked", "Done"]) {
      const a = makeTask(userA, { title: `R1 A ${closed}`, tags: P });
      const b = makeTask(userA, { title: `R1 B ${closed}`, tags: P });
      const w = makeTask(userA, { tags: P });
      link(userA, w, a);
      link(userA, w, b);
      setStatus(userA, b, "Done");
      assert.equal(task(w).waiting_on, `R1 A ${closed}`);
      setStatus(userA, w, closed);
      const before = stamp(w);
      setStatus(userA, b, "In Progress");
      assert.deepEqual(stamp(w), before, `${closed}: nothing on the closed task changed`);
      if (closed === "Parked") {
        setStatus(userA, w, "Planned");
        assert.equal(task(w).waiting_on, `R1 A ${closed}`, "un-parked while still waiting: the note stays 079's (its record is open)");
        setStatus(userA, w, "Blocked/Waiting");
        setStatus(userA, a, "Done");
        assert.equal(task(w).waiting_on, `R1 B ${closed}`, "the note follows again once the task is open");
      }
    }
  });

  await test("FR2 general: no 079 path changes a closed task (Done / Parked / Missed with an open block record): link added (task, commitment), link removed, re-pointed, target Done, target reopened, target deleted", () => {
    for (const closed of ["Done", "Parked", "Missed"]) {
      const a = makeTask(userA, { title: `Gen A ${closed}`, tags: P });
      const b = makeTask(userA, { title: `Gen B ${closed}`, tags: P });
      const c = makeTask(userA, { title: `Gen C ${closed}`, tags: P });
      const w = makeTask(userA, { tags: P });
      const la = link(userA, w, a);
      const lb = link(userA, w, b);
      // Missed is only set by the recurring generator; stand in with a direct write as postgres.
      if (closed === "Missed") psql(`UPDATE tasks SET status = 'Missed' WHERE id = ${q(w)};`);
      else setStatus(userA, w, closed);
      assert.ok(openBlock(w), `${closed}: the record stays open while closed`);
      const before = stamp(w);
      const steps = [
        ["link a task", () => link(userA, w, c)],
        ["link a commitment", () => link(userA, w, commitment(userA, `Gen promise ${closed}`), "commitment")],
        ["target Done", () => setStatus(userA, a, "Done")],
        ["target reopened", () => setStatus(userA, a, "Planned")],
        ["re-point a link", () => psql(`UPDATE task_dependencies SET depends_on_task_id = ${q(makeTask(userA, { tags: P }))} WHERE id = ${q(la)};`)],
        ["link removed", () => unlink(userA, lb)],
        ["target deleted", () => asUser(userA, `DELETE FROM tasks WHERE id = ${q(c)}`)],
        ["last target Done", () => asUser(userA, `UPDATE tasks SET status = 'Done' WHERE id IN (SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ${q(w)} AND NOT is_resolved AND depends_on_task_id IS NOT NULL)`)],
      ];
      for (const [name, step] of steps) {
        step();
        assert.deepEqual(stamp(w), before, `${closed}, ${name}: the closed task is unchanged`);
      }
    }
  });

  await test("FR2 P3: moved out of Waiting by hand while blocked, then the last item Done (or the link removed): the leftover reason 'prerequisite' goes back to the one before the block", () => {
    for (const how of ["done", "removed"]) {
      const blocker = makeTask(userA, { tags: P });
      const w = makeTask(userA, { status: "In Progress", blocked_reason: "approval", tags: P });
      const linkId = link(userA, w, blocker);
      setStatus(userA, w, "Planned");
      assert.equal(task(w).blocked_reason, "prerequisite");
      if (how === "done") setStatus(userA, blocker, "Done");
      else unlink(userA, linkId);
      assert.deepEqual([task(w).status, task(w).blocked_reason, task(w).waiting_on], ["Planned", "approval", null], how);
    }
    // A reason Brent set by hand since the block is his and stays.
    const b2 = makeTask(userA, { tags: P });
    const w2 = makeTask(userA, { tags: P });
    link(userA, w2, b2);
    edit(userA, w2, `status = 'In Progress', blocked_reason = 'decision'`);
    setStatus(userA, b2, "Done");
    assert.deepEqual([task(w2).status, task(w2).blocked_reason], ["In Progress", "decision"]);
  });

  await test("FR1 P2-2: Today's Waiting read carries 079's own note (auto_waiting_on), null when 079 kept Brent's typed note, so the rail lists his wait", async () => {
    const { queryWaitingSummary } = await import("../src/lib/today/queries.ts");
    const { isWaitingOnTask } = await import("../src/lib/today/today-board.ts");
    const client = await userClient(userA);
    const blocker = makeTask(userA, { title: "Pour the slab FR1", tags: P });
    const ours = makeTask(userA, { title: "Frame walls FR1", tags: P });
    const typed = makeTask(userA, { title: "Sign lease FR1", tags: P, waiting_on: "Joe to sign off" });
    link(userA, ours, blocker);
    link(userA, typed, blocker);
    const rows = await queryWaitingSummary(client, userA, 1000, "all");
    const byId = new Map(rows.map((row) => [row.id, row]));
    assert.equal(byId.get(ours).auto_waiting_on, "Pour the slab FR1");
    assert.equal(byId.get(typed).auto_waiting_on, null);
    assert.equal(isWaitingOnTask(byId.get(ours)), true, "folded");
    assert.equal(isWaitingOnTask(byId.get(typed)), false, "listed with the waits on people");
  });

  await test("FamCal-safe note: a famcal_eligible task waiting on a work task or a commitment says 'Another task' / 'A commitment'; on a personal task, its title", () => {
    const work = makeTask(userA, { title: "Secret work thing", tags: ["work"] });
    const personal = makeTask(userA, { title: "Buy paint", tags: P });
    const w1 = makeTask(userA, { tags: P });
    link(userA, w1, work);
    assert.equal(task(w1).waiting_on, "Another task");
    const w2 = makeTask(userA, { tags: P });
    link(userA, w2, personal);
    assert.equal(task(w2).waiting_on, "Buy paint");
    const w3 = makeTask(userA, { tags: P });
    link(userA, w3, personal);
    link(userA, w3, commitment(userA, "Private promise"), "commitment");
    assert.equal(task(w3).waiting_on, "Buy paint + 1 more");
    setStatus(userA, personal, "Done");
    assert.equal(task(w3).waiting_on, "A commitment");
    const workWaiting = makeTask(userA, { tags: ["work"] });
    link(userA, workWaiting, work);
    assert.equal(task(workWaiting).waiting_on, "Secret work thing", "a work task sees the title");
  });

  // ── Part 4: Break into tasks, RLS, routes, MCP ──────────────────────────

  process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anonKey;
  process.env.SUPABASE_SERVICE_ROLE_KEY = serviceKey;
  process.env.MISSION_CONTROL_API_KEY = `autoblock-test-${randomUUID()}`;
  process.env.MISSION_CONTROL_USER_ID = userA;
  process.env.DEPLOYMENT_ROLE = "main";
  delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
  const { NextRequest } = await import("next/server.js");
  const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
  const breakRoute = await import("../src/app/api/tasks/[id]/break/route.ts");
  const tasksRoute = await import("../src/app/api/tasks/route.ts");
  const linksRoute = await import("../src/app/api/tasks/[id]/dependencies/route.ts");
  const removeRoute = await import("../src/app/api/tasks/[id]/dependencies/[dep_id]/route.ts");
  const clientA = await userClient(userA);
  const clientB = await userClient(userB);
  const params = (p) => ({ params: Promise.resolve(p) });
  const reply = async (response) => ({ status: response.status, body: await response.json() });
  function routeRequest(method, path, body, supabase = clientA, userId = userA) {
    const request = new NextRequest(`http://localhost${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return writeInternalAuthContext(request, { supabase, user: { id: userId }, userId, authSource: "session" });
  }

  await test("Break into tasks: 'each step waits on the one before' blocks steps 2..n on the step before (no titles in comments), step 1 Done restores step 2; Undo still works", async () => {
    const umbrella = makeTask(userA, { title: "Kitchen", status: "In Progress", tags: P });
    const rows = ["Demo", "Plumbing", "Cabinets"].map((text, i) =>
      asUser(userA, `INSERT INTO task_checklist_items (user_id, task_id, text, sort_order) VALUES (${q(userA)}, ${q(umbrella)}, ${q(text)}, ${i}) RETURNING id`)
    );
    const body = { destination: { kind: "new_project", name: "Kitchen steps" }, steps: rows.map((id) => ({ checklist_item_id: id, due_date: null, owner: "brent", waits_on_previous: true })) };
    const made = await reply(await breakRoute.POST(routeRequest("POST", `/api/tasks/${umbrella}/break`, body), params({ id: umbrella })));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const [s1, s2, s3] = made.body.task_ids;
    assert.equal(task(s1).status, "In Progress");
    assert.deepEqual([task(s2).status, task(s2).waiting_on, task(s2).blocked_reason], ["Blocked/Waiting", "Demo", "prerequisite"]);
    assert.deepEqual([task(s3).status, task(s3).waiting_on], ["Blocked/Waiting", "Plumbing"]);
    assert.equal(openBlock(s2).prior_status, "Planned");
    // Undo right after the break: the fingerprint covers 079's rows, written before it was taken.
    const undo = await reply(await breakRoute.POST(routeRequest("POST", `/api/tasks/${umbrella}/break`, { action: "undo", break_id: made.body.break_id }), params({ id: umbrella })));
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.equal(psql(`SELECT count(*) FROM tasks WHERE id = ANY(ARRAY[${made.body.task_ids.map(q).join(",")}]::uuid[]);`), "0");
    // Break again, then finish step 1.
    const again = await reply(await breakRoute.POST(routeRequest("POST", `/api/tasks/${umbrella}/break`, { ...body, destination: { kind: "new_project", name: "Kitchen steps 2" } }), params({ id: umbrella })));
    assert.equal(again.status, 201, JSON.stringify(again.body));
    const [t1, t2, t3] = again.body.task_ids;
    NO_TITLE(systemComments(t2).filter((c) => c.startsWith("Moved to Waiting")), ["Demo"]);
    setStatus(userA, t1, "Done");
    assert.deepEqual([task(t2).status, task(t2).waiting_on], ["Planned", null]);
    assert.equal(task(t3).status, "Blocked/Waiting");
  });

  await test("RLS: records are the owner's to read only; no direct insert/update; another user sees none; the helpers refuse a direct call (42501)", async () => {
    const blocker = makeTask(userA, { tags: P });
    const w = makeTask(userA, { tags: P });
    link(userA, w, blocker);
    const own = await clientA.from("task_auto_blocks").select("id").eq("task_id", w);
    assert.equal(own.data.length, 1);
    const other = await clientB.from("task_auto_blocks").select("id").eq("task_id", w);
    assert.deepEqual(other.data, []);
    const forged = await clientA.from("task_auto_blocks").insert({ user_id: userA, task_id: w, blocked_at: new Date().toISOString(), prior_status: "Planned" });
    assert.equal(forged.error?.code, "42501");
    const changed = await clientA.from("task_auto_blocks").update({ prior_status: "Backlog" }).eq("task_id", w).select("id");
    assert.deepEqual(changed.data, []);
    assert.match(asUserFails(userA, `SELECT task_auto_block_apply(${q(userA)}, ${q(w)}, true, now())`), /only the auto-block trigger/);
    assert.match(asUserFails(userA, `SELECT task_auto_block_settle(${q(userA)}, ${q(w)}, now())`), /only the auto-block trigger/);
    // Another user's link attempt on A's task is refused by 003's policy before any trigger.
    asUserFails(userB, `INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(w)}, ${q(blocker)})`);
  });

  await test("routes: POST /dependencies replies task_state (Blocked/Waiting + note); DELETE replies task_state (back); POST /api/tasks blocked_by_task_id replies the task as saved, creation row first", async () => {
    const blocker = makeTask(userA, { title: "Route blocker", tags: P });
    const w = makeTask(userA, { status: "In Progress", tags: P });
    const added = await reply(await linksRoute.POST(routeRequest("POST", `/api/tasks/${w}/dependencies`, { type: "task", depends_on_task_id: blocker }), params({ id: w })));
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.task_state.status, "Blocked/Waiting");
    assert.equal(added.body.task_state.waiting_on, "Route blocker");
    assert.equal(added.body.task_state.blocked_reason, "prerequisite");
    const removed = await reply(await removeRoute.DELETE(routeRequest("DELETE", `/api/tasks/${w}/dependencies/${added.body.id}`), params({ id: w, dep_id: added.body.id })));
    assert.equal(removed.status, 200);
    assert.deepEqual([removed.body.success, removed.body.task_state.status, removed.body.task_state.waiting_on], [true, "In Progress", null]);
    const created = await reply(await tasksRoute.POST(routeRequest("POST", `/api/tasks`, { title: "Created waiting", tags: P, blocked_by_task_id: blocker })));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual([created.body.status, created.body.waiting_on, created.body.blocked_reason], ["Blocked/Waiting", "Route blocker", "prerequisite"]);
    await sleep(500); // the creation row is queued (fire and forget)
    // A new task with no date starts Backlog (the create route's default); 079 remembers that.
    assert.equal(openBlock(created.body.id).prior_status, "Backlog");
    assert.deepEqual(transitions(created.body.id), [[null, "Backlog"], ["Backlog", "Blocked/Waiting"]]);
  });

  // MCP: the tools fetch the API; route those calls to the handlers (machine key = service role, user A).
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const target = new URL(typeof input === "string" ? input : input.url);
    if (!["mission-control-orpin-chi.vercel.app", "localhost"].includes(target.hostname) || !target.pathname.startsWith("/api/")) return realFetch(input, init);
    const request = new NextRequest(`http://localhost${target.pathname}${target.search}`, { method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (target.pathname === "/api/tasks") return request.method === "POST" ? tasksRoute.POST(request) : tasksRoute.GET(request);
    const linkMatch = /^\/api\/tasks\/([^/]+)\/dependencies$/.exec(target.pathname);
    if (linkMatch) return linksRoute[request.method](request, params({ id: linkMatch[1] }));
    const removeMatch = /^\/api\/tasks\/([^/]+)\/dependencies\/([^/]+)$/.exec(target.pathname);
    if (removeMatch) return removeRoute.DELETE(request, params({ id: removeMatch[1], dep_id: removeMatch[2] }));
    throw new Error(`test fetch: unrouted ${request.method} ${target.pathname}`);
  };
  const { POST: mcpPost } = await import("../src/app/api/mcp/route.ts");
  let rpcId = 0;
  async function callTool(name, args) {
    rpcId += 1;
    const response = await mcpPost(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-mission-control-key": process.env.MISSION_CONTROL_API_KEY, "mcp-session-id": "stateless", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method: "tools/call", params: { name, arguments: args } }),
    }));
    const text = await response.text();
    const payload = text.startsWith("event:") || text.startsWith("data:") ? text.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim() ?? "" : text;
    const result = JSON.parse(payload).result;
    const data = JSON.parse(result.content?.[0]?.text ?? "{}");
    return { isError: Boolean(result.isError), data: data?.data ?? data };
  }

  await test("MCP: add_task_dependency blocks (task_state in the reply), remove_task_dependency restores, create_task blocked_by_task_id starts Blocked/Waiting", async () => {
    const blocker = makeTask(userA, { title: "MCP blocker", tags: P });
    const w = makeTask(userA, { status: "Backlog", tags: P });
    const added = await callTool("add_task_dependency", { task_id: w, depends_on_task_id: blocker });
    assert.equal(added.isError, false, JSON.stringify(added));
    assert.equal(added.data.task_state.status, "Blocked/Waiting");
    assert.deepEqual([task(w).status, task(w).waiting_on], ["Blocked/Waiting", "MCP blocker"]);
    const removed = await callTool("remove_task_dependency", { task_id: w, dependency_id: added.data.id });
    assert.equal(removed.isError, false, JSON.stringify(removed));
    assert.deepEqual([task(w).status, task(w).waiting_on], ["Backlog", null]);
    const created = await callTool("create_task", { title: "MCP created", tags: P, blocked_by_task_id: blocker });
    assert.equal(created.isError, false, JSON.stringify(created));
    assert.deepEqual([created.data.status, created.data.waiting_on], ["Blocked/Waiting", "MCP blocker"]);
    // And through the same tools, finishing the blocker (SQL path here) restores it.
    setStatus(userA, blocker, "Done");
    assert.deepEqual([task(created.data.id).status, task(created.data.id).waiting_on], ["Backlog", null], "back to the create default");
  });
  globalThis.fetch = realFetch;

  // ── Part 5: two sessions ────────────────────────────────────────────────

  for (const order of ["removal first", "Done first"]) {
    await test(`two sessions: removing one link and finishing the other at once (${order}): no deadlock, restored once`, async () => {
      const a = makeTask(userA, { title: "Race A", tags: P });
      const b = makeTask(userA, { title: "Race B", tags: P });
      const w = makeTask(userA, { status: "In Progress", tags: P });
      const la = link(userA, w, a);
      link(userA, w, b);
      const s1 = await new Session().signIn(userA);
      const s2 = await new Session().signIn(userA);
      try {
        const removal = `UPDATE task_dependencies SET is_resolved = true, resolved_at = now() WHERE id = ${q(la)};`;
        const done = `UPDATE tasks SET status = 'Done' WHERE id = ${q(b)};`;
        const [first, second] = order === "removal first" ? [removal, done] : [done, removal];
        assert.equal((await s1.run(`BEGIN; ${first}`)).err, "");
        const pending = s2.run(`BEGIN; ${second} COMMIT;`);
        await untilWaiting(order === "removal first" ? "%UPDATE tasks SET status%" : "%UPDATE task_dependencies%");
        assert.equal((await s1.run(`COMMIT;`)).err, "");
        const r = await pending;
        assert.equal(r.err, "", r.err);
        const t = task(w);
        assert.deepEqual([t.status, t.waiting_on], ["In Progress", null]);
        assert.equal(psql(`SELECT count(*) FROM task_auto_blocks WHERE task_id = ${q(w)} AND closed_at IS NULL;`), "0");
        assert.equal(transitions(w).filter(([from, to]) => from === "Blocked/Waiting" && to === "In Progress").length, 1, "restored once");
      } finally {
        s1.close();
        s2.close();
      }
    });
  }

  await test("two sessions: a link added while another blocker's Done is in flight waits for it, then blocks (the Done's restore is not lost or doubled)", async () => {
    const a = makeTask(userA, { title: "Flight A", tags: P });
    const c = makeTask(userA, { title: "Flight C", tags: P });
    const w = makeTask(userA, { status: "Planned", tags: P });
    link(userA, w, a);
    const s1 = await new Session().signIn(userA);
    const s2 = await new Session().signIn(userA);
    try {
      assert.equal((await s1.run(`BEGIN; UPDATE tasks SET status = 'Done' WHERE id = ${q(a)};`)).err, "");
      const pending = s2.run(`BEGIN; INSERT INTO task_dependencies (user_id, task_id, depends_on_task_id) VALUES (${q(userA)}, ${q(w)}, ${q(c)}); COMMIT;`);
      await untilWaiting("%INSERT INTO task_dependencies%");
      assert.equal((await s1.run(`COMMIT;`)).err, "");
      const r = await pending;
      assert.equal(r.err, "", r.err);
      const t = task(w);
      assert.deepEqual([t.status, t.waiting_on, t.unblocked_at], ["Blocked/Waiting", "Flight C", null]);
      assert.equal(openBlock(w).prior_status, "Planned");
    } finally {
      s1.close();
      s2.close();
    }
  });

  await test("invariant: at most one open record per task (a closed task's record stays open until it is reopened: FR1)", () => {
    const owners = users.map(q).join(", ");
    assert.equal(psql(`SELECT count(*) FROM (SELECT task_id FROM task_auto_blocks WHERE user_id IN (${owners}) AND closed_at IS NULL GROUP BY task_id HAVING count(*) > 1) x;`), "0");
  });
} finally {
  for (const id of users) {
    psql(`DELETE FROM task_dependencies WHERE user_id = '${id}'; DELETE FROM tasks WHERE user_id = '${id}'; DELETE FROM commitments WHERE user_id = '${id}'; DELETE FROM stakeholders WHERE user_id = '${id}'; DELETE FROM projects WHERE user_id = '${id}';`);
    await admin.auth.admin.deleteUser(id).catch(() => null);
  }
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(`Failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
process.exit(0);
