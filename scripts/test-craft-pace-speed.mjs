// Craft slice 4, Pace speed (Baseline 72d5ac24): GET /api/craft/pace reads each project's work once and side by side, and
// says exactly what it said before. Offline: an in-memory database that answers the services' own queries, counts them and
// can wait before each answer. Made-up projects only (no live ids, no real text).
//
//   npm run test:craft-estimate   (its last file)
//
// The expected replies are in fixtures/craft/pace-speed.snapshot.json, written by this file with the app code of a5f4923
// (before the change): PACE_SPEED_WRITE=1. They only change on purpose. PACE_SPEED_TABLE=1 prints the reads and the time.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const { getCraftPace } = await import("../src/lib/craft/pace-service.ts");
const { getPaceRates, getProjectForecast, getProjectPace } = await import("../src/lib/work-sessions/service.ts");

const USER = "00000000-0000-4000-8000-0000000000aa", OTHER = "00000000-0000-4000-8000-0000000000bb";
const NOW = new Date("2026-12-10T17:00:00Z");
const pid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = (n) => new Date(Date.UTC(2026, 10, 20 + n)).toISOString().slice(0, 10);
const at = (n, minutes = 0) => new Date(Date.UTC(2026, 10, 20 + n, 17, minutes)).toISOString();

// ── Made-up projects ─────────────────────────────────────────────────────────

const TABLES = ["projects", "project_sections", "tasks", "task_checklist_items", "work_sessions", "work_session_items", "craft_projects", "craft_parts",
  "craft_segments", "craft_conversions", "craft_repeat_lines", "craft_sitting_details", "craft_counter_changes"];
const emptyDb = () => ({ ...Object.fromEntries(TABLES.map((table) => [table, []])), partway: [] });
const add = (db, table, row) => db[table].push({ user_id: USER, ...row });

function project(db, n, { name, unit = "stitches", stage = "In Progress", target = "2026-12-24", craft = true }) {
  const id = pid(n);
  add(db, "projects", { id, name, unit_label: unit, target_date: target, pace_settings: null, stage });
  if (craft) add(db, "craft_projects", { project_id: id, active_part_id: `${id}:p1` });
  add(db, "project_sections", { id: `${id}:sec`, project_id: id, name: "Work", planned_start: null, planned_end: null });
  return id;
}
/** A piece of `rows` listed rows on one task, `done` of them ticked, and its sections. */
function piece(db, id, { key = "p1", name = "Body", rows, listed = rows, done, stitches = 40, type = "knit", word = "row", minutes = 600, sample = false, craft = true, sections = [] }) {
  const part = `${id}:${key}`, task = `${id}:t-${key}`;
  add(db, "tasks", { id: task, title: name, project_id: id, status: "In Progress", estimated_minutes: minutes, unit_count: null, work_type: type, is_sample: sample, section_id: `${id}:sec`, source_checklist_item_id: null, is_recurring_template: false });
  if (craft) add(db, "craft_parts", { id: part, project_id: id, name, sort_order: Number(key.slice(1)), row_word: word, total_rows: rows, stitch_count: typeof stitches === "number" ? stitches : null });
  for (let row = 1; row <= listed; row += 1) {
    add(db, "task_checklist_items", { id: `${part}:r${String(row).padStart(4, "0")}`, task_id: task, text: `Row ${row}`, is_done: row <= done, sort_order: row, unit_count: typeof stitches === "function" ? stitches(row) : stitches,
      work_type: null, completed_at: row <= done ? at(Math.floor(row / 6), row % 6) : null, craft_part_id: craft ? part : null, craft_row: craft ? row : null });
  }
  sections.forEach((section, index) => add(db, "craft_segments", { id: `${part}:s${index}`, part_id: part, task_id: task, name: null, row_word: null, kind: "fixed", reached_at: null, estimate_repeats: null, repeat_rows: null, start_stitches: null, ...section }));
  return part;
}
/** Sittings of `each` rows, one a day from `from`, over the rows of a piece that are done. */
function sittings(db, id, part, { count, each, minutes, from = 0 }) {
  for (let k = 0; k < count; k += 1) {
    const session = sitting(db, id, `s${String(k).padStart(2, "0")}`, { date: from + k, minutes: minutes + (k % 3) });
    for (let row = k * each + 1; row <= (k + 1) * each; row += 1) add(db, "work_session_items", { session_id: session, checklist_item_id: `${part}:r${String(row).padStart(4, "0")}`, in_progress: false });
  }
}
function sitting(db, id, key, { date, minutes, ref = null }) {
  const session = `${id}:${key}`;
  add(db, "work_sessions", { id: session, project_id: id, task_id: null, session_date: day(date), started_at: at(date), ended_at: at(date, minutes), created_at: at(date, minutes), minutes, exclude_from_stats: false, extra_units: null, extra_work_type: null, source_ref: ref, note: null });
  return session;
}

/** The kinds of project, by number: the first of each kind is the "all projects" set below; more are made for the timing. */
const KINDS = [
  // More sittings than speed uses (8), and more rows than one page of answers (1,000).
  (db, n) => { const id = project(db, n, { name: `Scarf ${n}` }); sittings(db, id, piece(db, id, { name: "Scarf", rows: 1100, done: 70, minutes: 4000 }), { count: 11, each: 6, minutes: 31 }); },
  // Measured, open and part knitted: rows Convert took away, the repeat's line, a pause with no round finished, and three sittings
  // the break ended (taps in it, Add back tapped, no tap).
  (db, n) => {
    const id = project(db, n, { name: `Mittens ${n}`, target: "2026-12-20" });
    const part = piece(db, id, { name: "Left mitten", rows: 60, listed: 20, done: 18, stitches: 48, word: "round", type: "colorwork",
      sections: [{ name: "Cuff", from_row: 1, to_row: 12, row_word: "round" }, { name: "Hand", from_row: 13, to_row: 60, kind: "measured", estimate_repeats: 30, repeat_rows: 1, row_word: "round", start_stitches: 48 }] });
    piece(db, id, { key: "p2", name: "Right mitten", rows: 60, listed: 0, done: 0, stitches: 48, word: "round", type: "colorwork",
      sections: [{ name: "Hand", from_row: 1, to_row: 60, kind: "measured", estimate_repeats: null, repeat_rows: 2, row_word: "round", start_stitches: 48 }] });
    add(db, "craft_conversions", { project_id: id, segment_id: `${part}:s1`, switched_back_at: null, removed_rows: Array.from({ length: 28 }, (_, k) => ({ craft_row: 40 - k, unit_count: 48 - (k % 4), work_type: "colorwork" })) });
    add(db, "craft_repeat_lines", { segment_id: `${id}:p2:s0`, line: 1, stitch_type: "colorwork" });
    sittings(db, id, part, { count: 2, each: 5, minutes: 47 });
    const quiet = sitting(db, id, "quiet", { date: 3, minutes: 9, ref: "client:quiet:1" });
    db.partway.push({ project_id: id, session_id: quiet, item_id: `${part}:r0011` });
    const link = (session, row) => add(db, "work_session_items", { session_id: session, checklist_item_id: `${part}:r${String(row).padStart(4, "0")}`, in_progress: false });
    link(sitting(db, id, "cut1", { date: 4, minutes: 55, ref: "client:cut:1" }), 12);
    link(sitting(db, id, "cut2", { date: 5, minutes: 52, ref: "client:cut:2" }), 13);
    sitting(db, id, "cut3", { date: 6, minutes: 25, ref: "client:cut:3" });
    for (const key of ["cut1", "cut2", "cut3"]) add(db, "craft_sitting_details", { session_id: `${id}:${key}`, ended_by: "break" });
    add(db, "craft_counter_changes", { id: `${id}:c1`, project_id: id, kind: "next", created_at: at(4, 31), details: null, undone_at: null });
    add(db, "craft_counter_changes", { id: `${id}:c2`, project_id: id, kind: "add_back", created_at: at(5, 53), details: { session_id: `${id}:cut2` }, undone_at: null });
  },
  // Finished: it still counts for the others' speeds. Two of its sittings fall on the scarf's days, at the same time.
  (db, n) => { const id = project(db, n, { name: `Hat ${n}`, stage: "Done", target: "2026-12-01" }); sittings(db, id, piece(db, id, { name: "Hat", rows: 45, done: 45, word: "round", stitches: (row) => 90 - row }), { count: 5, each: 9, minutes: 58, from: 7 }); },
  // Counts rows, not stitches; on hold.
  (db, n) => { const id = project(db, n, { name: `Blanket ${n}`, unit: "rows", stage: "On Hold", target: null }); sittings(db, id, piece(db, id, { name: "Blanket", rows: 120, done: 24, stitches: 1, type: "dc" }), { count: 4, each: 6, minutes: 63 }); },
  // Counts rows; no sitting yet, so its speed is the blanket's.
  (db, n) => { const id = project(db, n, { name: `Cowl ${n}`, unit: "rows", target: "2027-01-15" }); piece(db, id, { name: "Cowl", rows: 80, done: 0, stitches: 1, type: "dc" }); },
  // No sitting yet, stitches: its speed is the scarf's, the hat's and the mittens'.
  (db, n) => { const id = project(db, n, { name: `Socks ${n}`, target: "2026-12-30" }); piece(db, id, { name: "Sock 1", rows: 70, done: 0, stitches: 64, word: "round" }); piece(db, id, { key: "p2", name: "Sock 2", rows: 70, done: 0, stitches: 64, word: "round", type: "colorwork" }); },
];
/** `count` craft projects of the kinds in turn, stored in no order, and beside them: one with no unit, a test piece that isn't craft, another person's. */
function made(count) {
  const db = emptyDb();
  const order = Array.from({ length: count }, (_, index) => index).sort((a, b) => ((a * 5 + 3) % 7) - ((b * 5 + 3) % 7) || b - a);
  for (const index of order) KINDS[index % KINDS.length](db, index + 1);
  return db;
}
function everyKind() {
  const db = made(KINDS.length);
  const plain = project(db, 91, { name: "Shawl, no unit", unit: null });
  piece(db, plain, { name: "Shawl", rows: 30, done: 3, stitches: null });
  const swatch = project(db, 92, { name: "Swatches", craft: false, target: null });
  sittings(db, swatch, piece(db, swatch, { name: "Swatch", rows: 40, done: 24, craft: false }), { count: 3, each: 8, minutes: 40, from: 2 });
  const start = Object.fromEntries(TABLES.map((table) => [table, db[table].length]));
  const theirs = project(db, 93, { name: "Someone else's" });
  sittings(db, theirs, piece(db, theirs, { name: "Vest", rows: 40, done: 24 }), { count: 3, each: 8, minutes: 400, from: 2 });
  for (const table of TABLES) for (const row of db[table].slice(start[table])) row.user_id = OTHER;
  return db;
}

// ── The in-memory database: the services' own queries, a page of 1,000 at most ───────────────────────────────────────

function clientOf(db, { wait = () => 0, fails = () => false } = {}) {
  const stats = { reads: 0, open: 0, most: 0, log: [] };
  function query(table, rows) {
    const filters = [], orders = [];
    let columns = "*", from = 0, to = 999, one = false;
    const asked = {};
    const run = async () => {
      stats.reads += 1; stats.open += 1; stats.most = Math.max(stats.most, stats.open);
      stats.log.push({ table, ...asked, from });
      const nth = stats.reads;
      try {
        const ms = wait(nth, table);
        if (ms > 0) await new Promise((done) => setTimeout(done, ms)); else await null;
        if (fails(table, asked)) return { data: null, error: { code: "57014", message: "made-up failure" } };
        let found = rows.filter((row) => filters.every((keep) => keep(row)));
        if (orders.length) found = [...found].sort((a, b) => orders.reduce((sign, [column, up]) => sign || (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (up ? 1 : -1), 0));
        const names = columns === "*" ? null : columns.split(",").map((name) => name.trim());
        const data = found.slice(from, Math.min(to, from + 999) + 1).map((row) => {
          for (const name of names ?? []) assert(name in row, `${table}.${name} is not in the made-up data`);
          return structuredClone(names ? Object.fromEntries(names.map((name) => [name, row[name]])) : row);
        });
        return one ? { data: data[0] ?? null, error: null } : { data, error: null };
      } finally { stats.open -= 1; }
    };
    const has = (column, test) => { filters.push((row) => { assert(column in row, `${table}.${column} is not in the made-up data`); return test(row[column]); }); return builder; };
    const builder = {
      select: (names) => { columns = names; return builder; },
      eq: (column, value) => { asked[column] = value; return has(column, (own) => own === value); },
      neq: (column, value) => has(column, (own) => own !== value),
      is: (column, value) => has(column, (own) => own === value),
      in: (column, values) => { asked[column] = values; return has(column, (own) => values.includes(own)); },
      gte: (column, value) => has(column, (own) => own >= value),
      order: (column, { ascending = true } = {}) => { orders.push([column, ascending]); return builder; },
      range: (a, b) => { from = a; to = b; return builder; },
      maybeSingle: () => { one = true; return builder; },
      then: (ok, bad) => run().then(ok, bad),
    };
    return builder;
  }
  return {
    stats,
    from: (table) => { assert(db[table], `no table ${table}`); return query(table, db[table]); },
    rpc: (name, args) => { assert.equal(name, "craft_partway_rounds"); return query(name, db.partway.filter((row) => row.project_id === args.p_project_id).map(({ session_id, item_id }) => ({ session_id, item_id }))); },
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

const file = new URL("./fixtures/craft/pace-speed.snapshot.json", import.meta.url);
const writing = process.env.PACE_SPEED_WRITE === "1";
const saved = writing || !existsSync(file) ? {} : JSON.parse(readFileSync(file, "utf8"));
/** The reply as the route sends it (its JSON text), against the text saved before the change (long ones: its hash). */
function same(key, reply, { hash = false } = {}) {
  const json = JSON.stringify(reply), text = hash ? `${json.length} ${createHash("sha256").update(json).digest("hex")}` : json;
  if (writing) saved[key] ??= text;
  assert(saved[key], `no saved reply "${key}"`);
  if (!hash && text !== saved[key]) assert.deepEqual(JSON.parse(text), JSON.parse(saved[key]));
  assert(text === saved[key], `${key}: ${hash ? "not what it was" : "the same facts in another order"}`);
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  const errors = [], error = console.error;
  console.error = (...words) => errors.push(words.join(" "));
  try { await fn(errors); passed += 1; console.log(`ok - ${name}`); }
  catch (failure) { failures.push(name); console.log(`not ok - ${name}\n    ${String(failure?.message ?? failure).split("\n").slice(0, 12).join("\n    ")}`); }
  finally { console.error = error; }
}
const loose = [];
process.on("unhandledRejection", (reason) => loose.push(reason));

const CRAFTS = [...KINDS.map((_, index) => pid(index + 1)), pid(91)];
const all = (options, db = everyKind()) => getCraftPace(clientOf(db, options), USER, null, NOW);
/** The project a read is for: by its own id, or by the ids of its tasks, pieces, sections or sittings (they start with it). */
const readsOf = (id) => (asked) => Object.values(asked).flat().some((value) => String(value).startsWith(id));

await test("the reply for all projects is what it was, byte for byte", async (errors) => {
  const reply = await all();
  assert.equal(reply.projects.length, CRAFTS.length);
  assert(reply.projects.every((entry) => entry.estimate && !entry.error), "every made-up project has an estimate");
  assert(reply.shared, "the reply carries the shared time");
  same("all", reply);
  assert.deepEqual(errors, []);
});

await test("the made-up data reaches each rule: rows to come, a sitting the break ended, a pause, other projects' speeds", async () => {
  const client = clientOf(everyKind());
  const mittens = (await getCraftPace(client, USER, pid(2), NOW)).projects[0].estimate;
  assert.equal(mittens.until_measures.length, 2);
  for (const table of ["craft_partway_rounds", "craft_sitting_details", "craft_counter_changes", "craft_conversions", "craft_repeat_lines"]) assert(client.stats.log.some((read) => read.table === table), table);
  assert(client.stats.log.some((read) => read.table === "task_checklist_items" && read.from === 1000), "a second page of rows is read");
  const pace = await getProjectPace(clientOf(everyKind()), USER, pid(2), { now: NOW });
  assert(JSON.stringify(pace).includes("wait"), "the wait after the last tap is known");
  const socks = await getProjectForecast(clientOf(everyKind()), USER, pid(6), { now: NOW });
  assert(JSON.stringify(socks.forecast).includes("other_projects"), "the socks use the other projects' speeds");
});

for (const id of CRAFTS) {
  await test(`the reply for one project alone is what it was: ${id.slice(-2)}`, async () => same(`one ${id.slice(-2)}`, await getCraftPace(clientOf(everyKind()), USER, id, NOW)));
}

await test("outside craft, the forecast, the pace section and the pace rates are what they were", async () => {
  for (const id of [...CRAFTS.slice(0, 6), pid(92)]) {
    same(`forecast ${id.slice(-2)}`, await getProjectForecast(clientOf(everyKind()), USER, id, { now: NOW }));
    same(`pace ${id.slice(-2)}`, await getProjectPace(clientOf(everyKind()), USER, id, { now: NOW }));
  }
  for (const unit of ["stitches", "rows"]) same(`rates ${unit}`, await getPaceRates(clientOf(everyKind()), USER, { unit_label: unit }));
  await assert.rejects(getProjectPace(clientOf(everyKind()), USER, pid(91), { now: NOW }), (error) => error.status === 400 && /doesn't count units/.test(error.message));
  await assert.rejects(getProjectForecast(clientOf(everyKind()), USER, pid(77), { now: NOW }), (error) => error.status === 404 && error.message === "Project not found");
});

await test("answers that come back in any order change nothing", async () => {
  for (const seed of [3, 7, 11]) same("all", await all({ wait: (nth) => (nth * seed * 7919) % 13 }));
});

await test("a failed read of one project's own page leaves every other one as it was", async (errors) => {
  const own = readsOf(pid(2));
  for (const table of ["craft_parts", "craft_segments", "craft_conversions", "project_sections"]) {
    const reply = await all({ fails: (read, asked) => read === table && own(asked) });
    assert.deepEqual(reply.projects.map((entry) => entry.error), CRAFTS.map((id) => (id === pid(2) ? "unavailable" : null)), table);
    same("own read fails", reply, { hash: true });
  }
  assert.equal(errors.length, 4);
  assert(errors.every((line) => line === "Craft estimate failed for one project: 57014"), errors[0]);
});

await test("a failed read of its tasks, rows or sittings also fails the projects that use its speed, as before", async (errors) => {
  const own = readsOf(pid(2));
  for (const table of ["tasks", "task_checklist_items", "work_sessions", "work_session_items", "craft_sitting_details", "craft_counter_changes", "craft_partway_rounds"]) {
    const reply = await all({ fails: (read, asked) => read === table && (read === "craft_partway_rounds" || own(asked)) });
    // Stitches: 1, 2, 3 and 6. Rows (4, 5) and the one with no unit (91) don't use its speed.
    assert.deepEqual(reply.projects.map((entry) => entry.error), ["unavailable", "unavailable", "unavailable", null, null, "unavailable", null], table);
    same("shared read fails", reply, { hash: true });
  }
  assert.equal(errors.length, 7 * 4);
  // Alone, the failed one says so, and one with another unit is as it was.
  const fails = (read, asked) => read === "tasks" && own(asked);
  assert.equal((await getCraftPace(clientOf(everyKind(), { fails }), USER, pid(2), NOW)).projects[0].error, "unavailable");
  same("one 05", await getCraftPace(clientOf(everyKind(), { fails }), USER, pid(5), NOW));
  await assert.rejects(getProjectForecast(clientOf(everyKind(), { fails }), USER, pid(1), { now: NOW }), (error) => error.code === "57014");
});

await test("a failed read of the craft projects or their stages still fails the whole reply", async () => {
  await assert.rejects(all({ fails: (read) => read === "craft_projects" }), (error) => error.code === "57014");
  await assert.rejects(all({ fails: (read, asked) => read === "projects" && Array.isArray(asked.id) }), (error) => error.code === "57014");
});

await test("nothing a failed read leaves behind is unhandled (it would stop the server)", async () => {
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(loose, []);
});

await test("each project's tasks and sittings are read once a request, however many projects use its speed", async () => {
  const client = clientOf(everyKind());
  await getCraftPace(client, USER, null, NOW);
  for (const table of ["tasks", "work_sessions"]) {
    const read = client.stats.log.filter((entry) => entry.table === table).map((entry) => entry.project_id).sort();
    assert.deepEqual(read, [...new Set(read)], table);
    assert.equal(read.length, CRAFTS.length + 1, `${table}: the seven craft projects and the swatches`);
  }
});

await test("nothing is kept for the next request: a change saved between two is seen", async () => {
  const db = everyKind(), client = clientOf(db);
  const before = await getCraftPace(client, USER, null, NOW), reads = client.stats.reads;
  assert.equal(JSON.stringify(await getCraftPace(client, USER, null, NOW)), JSON.stringify(before));
  assert.equal(client.stats.reads, reads * 2);
  for (const session of db.work_sessions) if (session.project_id === pid(1)) session.minutes *= 3;
  const after = await getCraftPace(client, USER, null, NOW);
  assert.notEqual(JSON.stringify(after.projects[5]), JSON.stringify(before.projects[5]), "the socks use the scarf's new speed");
});

const table = [];
await test("the reads grow with the projects, not with their square, and only a few run at a time", async () => {
  for (const count of [3, 6, 12]) {
    const client = clientOf(made(count), { wait: process.env.PACE_SPEED_TABLE === "1" ? () => 40 : () => 0 });
    const from = performance.now();
    const reply = await getCraftPace(client, USER, null, NOW);
    table.push({ projects: count, reads: client.stats.reads, ms: Math.round(performance.now() - from), most: client.stats.most });
    same(`made ${count}`, reply, { hash: true });
  }
  const solo = clientOf(made(12), { wait: process.env.PACE_SPEED_TABLE === "1" ? () => 40 : () => 0 });
  const from = performance.now();
  await getCraftPace(solo, USER, pid(1), NOW);
  table.push({ projects: "1 of 12", reads: solo.stats.reads, ms: Math.round(performance.now() - from), most: solo.stats.most });
  const [three, six, twelve] = table;
  assert(twelve.reads / 12 <= 1.1 * (three.reads / 3) && six.reads < 6 * 20, `reads: ${table.map((row) => row.reads).join(", ")}`);
  assert(twelve.most <= 32, `${twelve.most} reads at a time`);
});

if (process.env.PACE_SPEED_TABLE === "1") console.table(table);
if (writing) { writeFileSync(file, `${JSON.stringify(saved, null, 1)}\n`); console.log(`wrote ${Object.keys(saved).length} replies`); }
console.log(`\nCraft pace speed: ${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log(failures.map((name) => `  - ${name}`).join("\n")); process.exit(1); }
