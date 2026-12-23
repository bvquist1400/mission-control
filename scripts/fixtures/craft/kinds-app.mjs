// Craft slice 4, Part 1: the app over a disposable LOCAL stack (CRAFT_TEST_*), driven the way the screens drive it: the
// app's own route handlers, signed in as a made-up user (RLS on), and the same request bodies the screen builds with the
// app's own functions (counterModel, frogPlan / frogBody, the adjust-time bodies, the last change's undo).
// Only two things go straight to the database: moving the clock back (the 3-second guard and the break time read real
// time), and the two flags Brent's blanket carries that no screen or route can set (quarters, band checks).
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { LIMITS, assert, limitedFetch, within } from "./kinds-harness.mjs";
import "./kinds-screen.mjs";

export const url = process.env.CRAFT_TEST_SUPABASE_URL, anon = process.env.CRAFT_TEST_ANON_KEY;
const key = process.env.CRAFT_TEST_SERVICE_ROLE_KEY, container = process.env.CRAFT_TEST_DB_CONTAINER;
if (!url || !anon || !key || container !== "supabase_db_mc-pace" || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  console.error("Set CRAFT_TEST_SUPABASE_URL, CRAFT_TEST_ANON_KEY, CRAFT_TEST_SERVICE_ROLE_KEY and CRAFT_TEST_DB_CONTAINER=supabase_db_mc-pace (disposable local stack only).");
  process.exit(2);
}
process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
process.env.MISSION_CONTROL_API_KEY = `craft-kinds-test-${randomUUID()}`;
delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;

export const psql = (sql) => execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A"],
  { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: LIMITS.call, killSignal: "SIGKILL" }).trim();

const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../../../src/lib/supabase/internal-auth.ts");
export const { counterModel } = await import("../../../src/lib/craft/counter-view.ts");
export const { changesBetween, convertChoice, previewFacts, settled } = await import("../../../src/lib/craft/section-edit.ts");
export const Actions = await import("../../../src/lib/craft/actions.ts");
export const Adjust = await import("../../../src/lib/craft/adjust-time.ts");
export const Change = await import("../../../src/lib/craft/last-change.ts");
export const { ravelryProgress } = await import("../../../src/lib/ravelry/progress.ts");
export const { openSectionsOf } = await import("../../../src/lib/craft/measured.ts");

const route = (path) => import(`../../../src/app/api/${path}/route.ts`);
const R = {
  projects: await route("projects"), sections: await route("projects/[id]/sections"), tasks: await route("tasks"),
  checklist: await route("tasks/[id]/checklist"), setup: await route("craft/setup/[projectId]"), view: await route("craft/[projectId]"),
  pace: await route("craft/pace"), session: await route("work-sessions/[id]"),
};
for (const name of ["row", "section", "convert", "switch-back", "reached", "check", "match", "quiet-timer", "timer", "sittings", "frog", "part", "break", "row-gauge", "reset", "add-back"]) R[name] = await route(`craft/[projectId]/${name}`);

// ── People ───────────────────────────────────────────────────────────────────
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: limitedFetch } });
const made = [];
export async function person(tag = "craft-kinds") {
  const password = randomUUID(), email = `${tag}-${randomUUID()}@example.test`;
  const { data, error } = await within("create a test user", LIMITS.call, admin.auth.admin.createUser({ email, password, email_confirm: true }));
  if (error) throw error;
  made.push(data.user.id);
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: limitedFetch } });
  const login = await within("sign in", LIMITS.call, client.auth.signInWithPassword({ email, password }));
  if (login.error) throw login.error;
  return { id: data.user.id, client };
}
// Removed in SQL: on a local stack the admin API can't delete a user who has a set-up craft project ("permission denied
// for table tasks"), and it answers with an error object rather than throwing.
export function dropPeople() {
  const ids = made.splice(0).map((id) => `'${id}'`);
  if (!ids.length) return;
  try { psql(`DELETE FROM auth.users WHERE id IN (${ids.join(",")});`); } catch (e) { console.error(`(test users stay: ${e.message.split("\n")[0]})`); }
}

// ── Requests ─────────────────────────────────────────────────────────────────
/** One request to a route handler, signed in, with a time limit: { status, body }. */
export async function call(handler, who, method, path, params, body) {
  assert.equal(typeof handler, "function", `${method} ${path} exists`);
  const request = new NextRequest(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(request, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: "session" });
  return within(`${method} ${path}`, LIMITS.call, (async () => {
    const response = await handler(request, { params: Promise.resolve(params) });
    return { status: response.status, body: await response.json() };
  })());
}
const good = (reply, what) => { assert.ok(reply.status >= 200 && reply.status < 300, `${what}: ${reply.status} ${JSON.stringify(reply.body).slice(0, 500)}`); return reply.body; };

/**
 * A project made by hand, from nothing: the project, its sections, its tasks and their checklist rows, each through the
 * route the project page calls. No craft screen yet. Returns { who, id, desc, tasks: [ids] }.
 */
export async function typeProject(who, desc) {
  const project = good(await call(R.projects.POST, who, "POST", "/api/projects", {}, { name: desc.name, tags: desc.tags }), "new project");
  const id = (project.project ?? project).id;
  assert.ok(id, `new project id: ${JSON.stringify(project).slice(0, 200)}`);
  const sections = [];
  for (const [i, name] of desc.sections.entries()) {
    const section = good(await call(R.sections.POST, who, "POST", `/api/projects/${id}/sections`, { id }, { name, sort_order: i }), "new section");
    sections.push((section.section ?? section).id);
  }
  const tasks = [];
  for (const t of desc.tasks) {
    const task = good(await call(R.tasks.POST, who, "POST", "/api/tasks", {}, { title: t.title, project_id: id, section_id: sections[t.section] }), "new task");
    const taskId = (task.task ?? task).id;
    tasks.push(taskId);
    const items = t.items.map((item) => (typeof item === "string" ? { text: item } : item));
    good(await call(R.checklist.POST, who, "POST", `/api/tasks/${taskId}/checklist`, { id: taskId }, { items }), `checklist of ${t.title}`);
  }
  return { who, id, desc, tasks, sectionIds: sections };
}

export const setupPreview = (p) => call(R.setup.GET, p.who, "GET", `/api/craft/setup/${p.id}`, { projectId: p.id });
/** The setup screen's own two requests: the preview, then Create with its fingerprint and the planned names. */
export async function setUp(p, craft = p.desc.tags.includes("crochet") ? "crochet" : "knit") {
  const preview = good(await setupPreview(p), "setup preview");
  assert.equal(preview.plan.ok, true, `setup stops: ${preview.plan.stops.join(" / ")}`);
  good(await call(R.setup.POST, p.who, "POST", `/api/craft/setup/${p.id}`, { projectId: p.id }, { fingerprint: preview.fingerprint, craft, names: preview.plan.parts.map((part) => part.name) }), "setup create");
  return preview.plan;
}

/** The counter's data, read again from the server (a reload). */
export async function load(p) { return good(await call(R.view.GET, p.who, "GET", `/api/craft/${p.id}`, { projectId: p.id }), "the craft view"); }
/** POST /api/craft/[id]/<name>: { status, body }. */
export const post = (p, name, body) => call(R[name].POST, p.who, "POST", `/api/craft/${p.id}/${name}`, { projectId: p.id }, body);
export const posted = async (p, name, body) => good(await post(p, name, body), `${name} ${JSON.stringify(body).slice(0, 200)}`);

/** Moves the project's taps and ticks back in time, so the next tap isn't "a second tap within 3 seconds". */
export function age(p, seconds = 10) {
  psql(`SET session_replication_role = replica;
UPDATE craft_counter_changes SET created_at = created_at - interval '${seconds} seconds' WHERE project_id = '${p.id}';
UPDATE task_checklist_items SET completed_at = completed_at - interval '${seconds} seconds' WHERE completed_at IS NOT NULL AND task_id IN (SELECT id FROM tasks WHERE project_id = '${p.id}');`);
}
const tapKey = () => `tap-${randomUUID()}`;

// ── The counter's buttons ────────────────────────────────────────────────────
/** Next round / Next row, as the big button sends it, then the clock moves on. */
export async function next(p, view) {
  const v = view ?? await load(p);
  assert.ok(v.active_part && !v.active_part.finished && v.place, "there is a Next to tap");
  const reply = await posted(p, "row", { part_id: v.active_part.id, mode: "next", client_key: tapKey(), position: v.place });
  assert.equal(reply.result.status, "ok", JSON.stringify(reply.result).slice(0, 300));
  assert.equal(reply.ignored, undefined, `the tap counted (${reply.ignored})`);
  age(p);
  return load(p);
}
export async function nexts(p, n) { let v = await load(p); for (let i = 0; i < n; i++) v = await next(p, v); return v; }
/** − , + and Fix count: the section's count becomes `to`. */
export async function correctTo(p, to, view) {
  const v = view ?? await load(p);
  const reply = await posted(p, "row", { part_id: v.active_part.id, mode: "correct", client_key: tapKey(), position: v.place, to_row: to });
  assert.equal(reply.result.status, "ok", JSON.stringify(reply.result).slice(0, 300));
  age(p);
  return load(p);
}
/** The − button ("minus") or the + button ("plus"), with the target the screen's own model gives it. */
export async function button(p, which) {
  const v = await load(p), target = counterModel(v)[which];
  assert.ok(target !== null && target !== undefined, `the ${which} button is on`);
  return correctTo(p, target, v);
}
/** The Undo the screen offers for the last change (the toast's Undo and Undo last change…). */
export async function undoLast(p) {
  const v = await load(p), change = v.last_change;
  assert.ok(change, "Undo last change… has something to take back");
  assert.equal(change.undo.via, "row", `this undo goes by the row route (${change.undo.via}: ${change.title} · ${change.text})`);
  const body = change.undo.body.mode === "correct" ? { ...change.undo.body, client_key: Change.undoKey(change.id) } : { ...change.undo.body };
  await posted(p, "row", body);
  age(p);
  return load(p);
}
/** Undo rows…: back `back` ticked rows, with the body the sheet sends. */
export async function undoRows(p, back) {
  const v = await load(p), part = v.active_part;
  const choices = Actions.undoChoices(v.row_states, part.total_rows, undefined, v.undo_floor ?? 0, part.current_row);
  const to = [...choices].sort((a, b) => b - a)[back - 1];
  assert.ok(to, `Undo rows… goes ${back} back: offered ${choices.join(", ")}`);
  await posted(p, "row", { part_id: part.id, mode: "undo", expected_row: part.current_row, to_row: to });
  age(p);
  return load(p);
}
/** Ripped back: the last `back` ticked rows pulled out, with the sheet's own plan and body. Returns { view, plan }. */
export async function ripBack(p, back) {
  const v = await load(p), part = v.active_part;
  const choices = Actions.undoChoices(v.row_states, part.total_rows, 40, v.undo_floor ?? 0, part.current_row);
  const from = [...choices].sort((a, b) => b - a)[back - 1];
  assert.ok(from, `Ripped back goes ${back} back: offered ${choices.join(", ")}`);
  const plan = Actions.frogPlan(v.row_states, part.total_rows, part.id, v.rip_sittings, from, part.current_row);
  await posted(p, "frog", Actions.frogBody(part, plan, { note: "", key: Actions.newIdempotencyKey(), exclude: [] }));
  age(p);
  return { view: await load(p), plan };
}
export async function pickPart(p, name) {
  const v = await load(p), part = v.parts.find((entry) => entry.name === name);
  assert.ok(part, `a piece named ${name}: ${v.parts.map((entry) => entry.name).join(", ")}`);
  await posted(p, "part", { part_id: part.id, expected_part_id: v.active_part?.id ?? null });
  return load(p);
}
export const rowGauge = (p, rows_per_inch) => posted(p, "row-gauge", { rows_per_inch });
export async function breakNow(p, view) {
  const v = view ?? await load(p), part = v.active_part;
  const path = `/api/craft/${p.id}/break?part_id=${part.id}&row=${part.current_row}`;
  return good(await call(R.break.GET, p.who, "GET", path, { projectId: p.id }), "the break time").minutes_now;
}

// ── Time ─────────────────────────────────────────────────────────────────────
export const quiet = (p, action, extra = {}) => posted(p, "quiet-timer", { action, client_key: tapKey(), ...extra });
/** The running sitting began `minutes` ago (and, with it, everything already tapped in it). */
export function beganAgo(p, minutes) {
  psql(`SET session_replication_role = replica; UPDATE craft_timers SET sitting_started_at = now() - interval '${minutes} minutes', running_since = now() - interval '${minutes} minutes' WHERE user_id = '${p.who.id}';`);
}
/** The running sitting and everything in it, `minutes` further back (a break after the last tap). */
export function left(p, minutes) {
  psql(`SET session_replication_role = replica;
UPDATE craft_timers SET sitting_started_at = sitting_started_at - interval '${minutes} minutes', running_since = running_since - interval '${minutes} minutes' WHERE user_id = '${p.who.id}';
UPDATE task_checklist_items SET completed_at = completed_at - interval '${minutes} minutes' WHERE completed_at IS NOT NULL AND task_id IN (SELECT id FROM tasks WHERE project_id = '${p.id}');`);
}
/** One knitted sitting of `minutes`: the timer started, `taps` rounds, the timer stopped. Returns the view after. */
export async function sit(p, taps, minutes) {
  const v = await load(p);
  await quiet(p, "start", { part_id: v.active_part.id });
  beganAgo(p, minutes);
  for (let i = 0; i < taps; i++) await next(p);
  const after = await load(p);
  await quiet(p, "pause", { part_id: after.active_part.id });
  return load(p);
}
export const sittingsOf = (p) => JSON.parse(psql(`SELECT coalesce(json_agg(json_build_object('id', s.id, 'minutes', s.minutes, 'rows', (SELECT count(*) FROM work_session_items w WHERE w.session_id = s.id AND NOT w.in_progress),
  'partway', (SELECT count(*) FROM work_session_items w WHERE w.session_id = s.id AND w.in_progress), 'ended_by', d.ended_by, 'cut', d.cut_minutes) ORDER BY s.created_at, s.id), '[]')
  FROM work_sessions s LEFT JOIN craft_sitting_details d ON d.session_id = s.id WHERE s.project_id = '${p.id}';`));
/** Adjust time on a saved sitting: +`delta` minutes, with the body the sheet sends. */
export async function adjustSaved(p, delta) {
  const v = await load(p), target = Adjust.adjustTargetOf(v);
  assert.equal(target?.kind, "sitting", "Adjust time opens on today's sitting");
  return call(R.session.PATCH, p.who, "PATCH", `/api/work-sessions/${target.sitting.id}`, { id: target.sitting.id }, Adjust.sittingAdjustBody(target.sitting, delta));
}
/** Adjust time on the running sitting: +`delta` minutes, with the body the sheet sends. */
export async function adjustTimer(p, delta) {
  const v = await load(p), target = Adjust.adjustTargetOf(v);
  assert.equal(target?.kind, "timer", "Adjust time opens on the running sitting");
  return posted(p, "timer", Adjust.timerAdjustBody(target.timer, delta));
}
/** This project's line on the Pace tab. */
export async function pace(p) {
  const body = good(await call(R.pace.GET, p.who, "GET", `/api/craft/pace?project_id=${p.id}`, {}), "Pace");
  const mine = body.projects.find((entry) => entry.project_id === p.id);
  assert.ok(mine, "the project is on Pace");
  assert.equal(mine.error, null, `Pace: ${mine.error}`);
  return mine.estimate;
}
export const percent = (view) => ravelryProgress(view, null).percent;

// ── Convert, the assistant's section tool, Mark reached and Match ────────────
export const convertPreview = async (p) => (await posted(p, "convert", { action: "preview" })).result;
/** Convert the offered section named `name` on every piece that has one, choosing what the sheet sends (`chosen`: what he changed in its preview). */
export async function convert(p, name, chosen) {
  const plan = await convertPreview(p);
  const picks = plan.sections.filter((s) => s.name === name && s.offered);
  assert.ok(picks.length, `Convert offers ${name}: ${JSON.stringify(plan.sections.map((s) => [s.part_name, s.name, s.offered, s.reason]))} ${JSON.stringify(plan.unchanged)}`);
  await posted(p, "convert", { action: "commit", choices: picks.map((s) => convertChoice(s, chosen)) });
  return plan;
}
export async function segments(p) {
  return JSON.parse(psql(`SELECT coalesce(json_agg(json_build_object('id', s.id, 'part', c.name, 'name', s.name, 'kind', s.kind, 'repeat_rows', s.repeat_rows, 'from_row', s.from_row, 'to_row', s.to_row,
    'word', s.row_word, 'flat', s.flat, 'reached_count', s.reached_count, 'estimate', s.estimate_repeats, 'start_stitches', s.start_stitches, 'close_check', s.close_check) ORDER BY c.sort_order, s.sort_order, s.from_row), '[]')
    FROM craft_segments s JOIN craft_parts c ON c.id = s.part_id WHERE c.project_id = '${p.id}';`));
}
/** The section tool (Edit section and the assistant): preview, then commit. */
export async function assistantSection(p, segmentId, changes) {
  const preview = (await posted(p, "section", { action: "preview", segment_id: segmentId, changes })).result;
  return (await posted(p, "section", { action: "commit", segment_id: segmentId, changes, fingerprint: preview.fingerprint })).result;
}
/** Mark reached on the section on the screen: the route's { status, body }. */
export async function markReached(p, confirm) {
  const v = await load(p), measure = v.active_part.measure;
  assert.ok(measure, "the section on the screen is measured");
  const reply = await post(p, "reached", { action: "mark", part_id: v.active_part.id, segment_id: measure.segment_id, ...(confirm ? { confirm: true } : {}) });
  age(p);
  return reply;
}
export const undoReached = (p, changeId) => post(p, "reached", { action: "undo", change_id: changeId });

/** The blanket as Brent's carries it: band checks on the bands and quarter rows on the piece. No screen or route sets these. */
export function likeTheLiveBlanket(p, bandNames) {
  const names = bandNames.map((n) => `'${n}'`).join(",");
  // Set exactly: Set up now asks after every section with a count step, and the live blanket has the question on its bands.
  psql(`UPDATE craft_segments SET close_check = (name IN (${names})) WHERE part_id IN (SELECT id FROM craft_parts WHERE project_id = '${p.id}');
UPDATE craft_parts SET quarters = true WHERE project_id = '${p.id}';`);
}

// ── Remove, Reset and the count question ─────────────────────────────────────
export const remove = (p) => call(R.view.DELETE, p.who, "DELETE", `/api/craft/${p.id}`, { projectId: p.id });
export const resetPreview = (p) => call(R.reset.GET, p.who, "GET", `/api/craft/${p.id}/reset`, { projectId: p.id });
export const resetCommit = (p, preview) => call(R.reset.POST, p.who, "POST", `/api/craft/${p.id}/reset`, { projectId: p.id }, { fingerprint: preview.fingerprint, names: preview.plan.parts.map((part) => part.name) });
/** The count step of a section's task, ticked (what Confirm on “Count is 195?” leaves behind). */
export function tickBandCheck(p, name) {
  psql(`SET session_replication_role = replica; UPDATE task_checklist_items i SET is_done = true, completed_at = now() FROM craft_segments s, craft_parts c
    WHERE s.name = '${name}' AND s.part_id = c.id AND c.project_id = '${p.id}' AND i.task_id = s.task_id AND i.craft_part_id IS NULL AND lower(btrim(i.text)) LIKE 'count%';`);
}
