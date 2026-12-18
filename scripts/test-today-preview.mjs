#!/usr/bin/env node
// Baseline redesign v2, Slice A: the opt-in preview of the new Today at
// /preview/today (and the labelled sample week at ?sample=1). Pins the pure
// rules (column widths from the date, folding, one actionable home per task,
// deadline labels, checklist ticks, the sample plan / Undo reducer, the
// editor's explicit "Move due date" on the preview), that "Plan for" is never
// bound to a due-date write, and that the current board and the CSS outside
// the preview are left alone.
// Offline (no database, network or browser). Run: npm run test:today-preview
// TODAY_PREVIEW_TEST_ROOT=<checkout> runs it against another checkout (the fail-before run).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire, registerHooks } from "node:module";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = path.resolve(process.env.TODAY_PREVIEW_TEST_ROOT || process.cwd());
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(root, rel));
const readIf = (rel) => (exists(rel) ? read(rel) : "");

registerHooks({
  load(url, context, nextLoad) {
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

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${String(error?.message ?? error).split("\n").slice(0, 6).join("\n     ")}`);
  }
}
async function load(rel) {
  if (!exists(rel)) {
    console.log(`(${rel} does not exist)`);
    return null;
  }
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

const P = await load("src/lib/today/today-preview.ts");
const S = await load("src/lib/today/today-preview-sample.ts");
const X = await load("src/lib/explicit-due.ts");
const board = await load("src/lib/today/today-board.ts");
const CardMod = await load("src/components/today-preview/PreviewCard.tsx");
const DueMod = await load("src/components/tasks/panel/ExplicitDueFact.tsx");
const { createElement: h } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");

// Tuesday 15 Dec 2026, 9:05 AM ET. The week runs Mon 14 – Sun 20 Dec.
const NOW = new Date("2026-12-15T14:05:00.000Z");
const TODAY = "2026-12-15";
const WEEK = "2026-12-14";
const endOf = (date) => need(board, "today-board").dueAtForBoardDay(date);
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const task = (id, extra = {}) => ({ id, title: id, status: "Planned", due_at: endOf(TODAY), start_at: null, tags: [], project: null, priority_score: 50, ...extra });
const inWeek = (t) => {
  const due = t.due_at ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(t.due_at)) : null;
  return Boolean(due && due >= WEEK && due <= "2026-12-20");
};

// ── 1. Way in and out ──────────────────────────────────────────────────

await test("the preview lives at /preview/today; the sample week at ?sample=1", () => {
  const p = need(P, "today-preview");
  assert.equal(p.TODAY_PREVIEW_PATH, "/preview/today");
  assert.equal(p.isTodayPreviewPath("/preview/today"), true);
  assert.equal(p.isTodayPreviewPath("/preview/today/"), true);
  assert.equal(p.isTodayPreviewPath("/preview/today?sample=1"), true);
  assert.equal(p.isTodayPreviewPath("/"), false);
  assert.equal(p.isTodayPreviewPath("/preview/todayx"), false);
  assert.equal(p.isSampleRequest("1"), true);
  assert.equal(p.isSampleRequest(["1"]), true);
  assert.equal(p.isSampleRequest(["1", "1"]), false);
  assert.equal(p.isSampleRequest("true"), false);
  assert.equal(p.isSampleRequest(undefined), false);
});

await test("back to the current board and into the preview keep the scope", () => {
  const p = need(P, "today-preview");
  assert.equal(p.currentBoardHref("work"), "/");
  assert.equal(p.currentBoardHref("personal"), "/?mode=personal");
  assert.equal(p.currentBoardHref("all"), "/?mode=all");
  assert.equal(p.previewHref("work"), "/preview/today");
  assert.equal(p.previewHref("all"), "/preview/today?mode=all");
  assert.equal(p.previewHref("work", true), "/preview/today?sample=1");
});

await test("the Work selector is the board's own scope (?mode, default work) and keeps the sample flag", () => {
  const p = need(P, "today-preview");
  const options = p.previewScopeOptions("?sample=1&task=0d127adc-0000-4000-8000-000000000001");
  assert.deepEqual(options.map((o) => o.label), ["Work", "Personal", "All"]);
  assert.deepEqual(options.map((o) => o.href), ["/preview/today?sample=1", "/preview/today?sample=1&mode=personal", "/preview/today?sample=1&mode=all"]);
  assert.equal(options.find((o) => o.active).value, "work");
  assert.equal(p.previewScopeOptions("mode=personal").find((o) => o.active).value, "personal");
  assert.equal(p.previewScopeOptions("mode=bogus").find((o) => o.active).value, "work", "an unknown scope is the default, as on /");
});

await test("words: serif date, week picker, day labels", () => {
  const p = need(P, "today-preview");
  assert.equal(p.heroDateLabel("2026-12-15"), "Tuesday, December 15");
  assert.equal(p.heroDateLabel("2027-01-01"), "Friday, January 1");
  assert.equal(p.weekPickerLabel("2026-12-14"), "Dec 14 – 20");
  assert.equal(p.weekPickerLabel("2026-11-30"), "Nov 30 – Dec 6");
  assert.equal(p.weekPickerLabel("2026-12-28"), "Dec 28 – Jan 3");
  assert.equal(p.previewDayLabel("2026-12-16"), "Wed 16");
  assert.equal(p.previewLongDayLabel("2026-12-16"), "Wednesday 16");
});

// ── 2. Column widths from the date ─────────────────────────────────────

await test("column widths come from the date: the reference's Tuesday is .79 / 1.25 / 1 / 1 / 1", () => {
  const p = need(P, "today-preview");
  assert.deepEqual(p.previewWeights(WEEK, "2026-12-15"), [0.79, 1.25, 1, 1, 1]);
  assert.deepEqual(p.previewWeights(WEEK, "2026-12-14"), [1.25, 1, 1, 1, 1], "Monday");
  assert.deepEqual(p.previewWeights(WEEK, "2026-12-17"), [0.79, 0.79, 0.79, 1.25, 1], "Thursday");
  assert.deepEqual(p.previewWeights(WEEK, "2026-12-18"), [0.79, 0.79, 0.79, 0.79, 1.25], "Friday");
  assert.deepEqual(p.previewWeights(WEEK, "2026-12-19"), [0.79, 0.79, 0.79, 0.79, 0.79], "Saturday: every weekday is behind");
  assert.deepEqual(p.previewWeights("2026-12-07", "2026-12-15"), [1, 1, 1, 1, 1], "a past week is even");
  assert.deepEqual(p.previewWeights("2026-12-21", "2026-12-15"), [1, 1, 1, 1, 1], "a later week is even");
  assert.equal(p.previewGridTracks(WEEK, "2026-12-15"), "minmax(0,0.79fr) minmax(0,1.25fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)");
});

await test("day heads: Today on today, n open only when something is open", () => {
  const p = need(P, "today-preview");
  assert.deepEqual(p.previewColumnHead("2026-12-15", TODAY, 3), { date: "2026-12-15", tense: "today", heading: "Today", day: 15, openText: "3 open" });
  assert.deepEqual(p.previewColumnHead("2026-12-14", TODAY, 0), { date: "2026-12-14", tense: "past", heading: "Mon", day: 14, openText: null });
  assert.equal(p.previewColumnHead("2026-12-16", TODAY, 2).heading, "Wed");
});

// ── 3. Folding ─────────────────────────────────────────────────────────

await test("earlier done work folds to 'n done' and expands; today's and later days' never fold", () => {
  const p = need(P, "today-preview");
  assert.deepEqual(p.doneFold("past", 2, false), { kind: "folded", count: 2, text: "2 done" });
  assert.deepEqual(p.doneFold("past", 2, true), { kind: "shown", count: 2, canFold: true });
  assert.deepEqual(p.doneFold("past", 0, false), { kind: "none" });
  assert.deepEqual(p.doneFold("today", 1, false), { kind: "shown", count: 1, canFold: false });
  assert.deepEqual(p.doneFold("future", 1, false), { kind: "shown", count: 1, canFold: false });
});

// ── 4. One actionable home per task ────────────────────────────────────

await test("an overdue task has one actionable entry (Overdue) plus a faded copy on its day; never a card", () => {
  const p = need(P, "today-preview");
  const tasks = [
    task("late-mon", { due_at: endOf("2026-12-14") }),
    task("late-last-week", { due_at: endOf("2026-12-09") }),
    task("today", { due_at: endOf(TODAY) }),
    task("wed", { due_at: endOf("2026-12-16") }),
    task("waits", { status: "Blocked/Waiting", due_at: endOf("2026-12-16") }),
    task("range", { start_at: endOf("2026-12-14"), due_at: endOf("2026-12-17") }),
    task("weekend-range", { start_at: endOf("2026-12-19"), due_at: endOf("2026-12-20") }),
    task("sat", { due_at: endOf("2026-12-19") }),
  ];
  const done = [task("done-mon", { status: "Done", finished_at: "2026-12-14T15:00:00.000Z", due_at: endOf("2026-12-16") })];
  const model = p.previewWeekModel({ tasks, waiting: [], done, weekStart: WEEK, todayDate: TODAY, now: NOW, isInWeek: inWeek });
  assert.deepEqual(model.overdue.map((t) => t.id), ["late-last-week", "late-mon"], "oldest first");
  assert.deepEqual(model.waiting.map((t) => t.id), ["waits"]);
  const byDay = Object.fromEntries(model.days.map((day) => [day.date, day]));
  assert.deepEqual(byDay["2026-12-14"].late.map((t) => t.id), ["late-mon"], "faded copy on Monday");
  assert.equal(model.days.flatMap((day) => day.late).some((t) => t.id === "late-last-week"), false, "no copy outside the shown week");
  assert.deepEqual(byDay[TODAY].open.map((t) => t.id), ["today"]);
  assert.deepEqual(byDay["2026-12-16"].open.map((t) => t.id), ["wed"], "the waiting task is not on its day");
  assert.deepEqual(byDay["2026-12-14"].done.map((t) => t.id), ["done-mon"], "done on the day it was finished");
  assert.deepEqual(model.lane.map((item) => item.task.id), ["range"]);
  assert.deepEqual(byDay["2026-12-16"].running.map((t) => t.id), ["range"]);
  assert.deepEqual(byDay["2026-12-19"].running.map((t) => t.id), ["weekend-range"]);
  assert.deepEqual(byDay["2026-12-19"].open.map((t) => t.id), ["sat"]);
  const counts = p.actionableCounts(model);
  for (const [id, count] of counts) assert.equal(count, 1, `${id} is actionable once`);
  assert.deepEqual([...counts.keys()].sort(), ["late-last-week", "late-mon", "range", "sat", "today", "waits", "wed", "weekend-range"].sort());
});

await test("a waiting task stays in Waiting even when the board read carries it too; a reopened task is not also a done line", () => {
  const p = need(P, "today-preview");
  const waitingRow = task("w", { status: "Blocked/Waiting", due_at: endOf("2026-12-14") });
  const reopened = task("again", { due_at: endOf("2026-12-17") });
  const model = p.previewWeekModel({
    tasks: [waitingRow, reopened],
    waiting: [waitingRow],
    done: [{ ...reopened, status: "Done", finished_at: "2026-12-14T15:00:00.000Z" }],
    weekStart: WEEK,
    todayDate: TODAY,
    now: NOW,
    isInWeek: inWeek,
  });
  assert.deepEqual(model.waiting.map((t) => t.id), ["w"]);
  assert.deepEqual(model.overdue, [], "a waiting task is never Overdue");
  assert.equal(model.days.some((day) => day.late.length > 0), false, "and leaves no late copy");
  assert.equal(model.days.some((day) => day.done.some((t) => t.id === "again")), false);
});

// ── 5. Deadline labels ─────────────────────────────────────────────────

await test("a deadline label shows only when it adds something", () => {
  const p = need(P, "today-preview");
  const at = (date, hhmm) => {
    // 14:00 ET in December = 19:00Z
    const [hh, mm] = hhmm.split(":").map(Number);
    return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), hh + 5, mm)).toISOString();
  };
  const label = (columnDate, dueAt, extra = {}) => p.deadlineLabel({ columnDate, dueAt, todayDate: TODAY, now: NOW, ...extra });
  assert.equal(label(TODAY, endOf(TODAY)), null, "due at the end of the card's own day: nothing");
  assert.deepEqual(label(TODAY, endOf("2026-12-17")), { text: "Due Thu", tone: "normal" }, "planned before the deadline");
  assert.deepEqual(label(TODAY, at("2026-12-17", "14:00")), { text: "Due Thu 2 PM", tone: "normal" });
  assert.deepEqual(label(TODAY, at(TODAY, "14:00")), { text: "Due 2 PM", tone: "normal" }, "timed today");
  assert.deepEqual(label(TODAY, at(TODAY, "08:00")), { text: "Late · was due 8 AM", tone: "late" }, "passed earlier today");
  assert.deepEqual(label("2026-12-14", endOf("2026-12-14")), { text: "Late · was due Mon", tone: "late" });
  assert.deepEqual(label(TODAY, endOf("2026-11-30")), { text: "Late · was due Nov 30", tone: "late" });
  assert.deepEqual(label(TODAY, endOf("2026-12-28")), { text: "Due Dec 28", tone: "normal" }, "more than a week out");
  assert.deepEqual(label(TODAY, endOf(TODAY), { done: true }), { text: "Done", tone: "done" });
  assert.equal(label(TODAY, null), null, "no deadline, no label");
});

// ── 6. Checklist ticks ─────────────────────────────────────────────────

await test("ticks and counts only when a checklist really exists", () => {
  const p = need(P, "today-preview");
  assert.equal(p.progressTicks(null), null);
  assert.equal(p.progressTicks([]), null, "no checklist, no ticks (no invented progress)");
  assert.deepEqual(p.progressTicks([{ is_done: false }, { is_done: true }, { is_done: false }]), { ticks: [true, false, false], text: "1/3", label: "1 of 3 checklist items done" });
  const long = Array.from({ length: 20 }, (_, i) => ({ is_done: i < 10 }));
  const ticks = p.progressTicks(long);
  assert.equal(ticks.ticks.length, 8, "a long checklist draws 8 ticks");
  assert.equal(ticks.ticks.filter(Boolean).length, 4, "in proportion");
  assert.equal(ticks.text, "10/20");
});

await test("the meeting line: under way or next, and how many more", () => {
  const p = need(P, "today-preview");
  const ev = (title, start, end) => ({ title, start, end });
  const events = [ev("B", "2026-12-15T18:00:00Z", "2026-12-15T19:00:00Z"), ev("A", "2026-12-15T15:30:00Z", "2026-12-15T16:00:00Z"), ev("Early", "2026-12-15T13:00:00Z", "2026-12-15T13:30:00Z")];
  const line = p.meetingLine(events, NOW.getTime());
  assert.equal(line.next.title, "A");
  assert.equal(line.now, false);
  assert.equal(line.more, 1);
  assert.equal(line.total, 3);
  assert.equal(p.meetingLine(events, Date.parse("2026-12-15T15:40:00Z")).now, true);
  assert.equal(p.meetingLine(events, Date.parse("2026-12-15T23:00:00Z")).next, null);
});

// ── 7. The sample week: plan / Undo ────────────────────────────────────

await test("sample: plan Tue → Wed keeps Due Thu, moves nothing downstream, Undo restores", () => {
  const s = need(S, "today-preview-sample");
  const start = s.initialSampleState();
  const before = JSON.stringify(start.tasks);
  const exportTask = start.tasks.find((t) => t.id === "s-export");
  assert.equal(s.sampleDayOf(exportTask), "2026-12-15");
  assert.equal(exportTask.due, "2026-12-17");
  const after = s.sampleReducer(start, { type: "plan", id: "s-export", date: "2026-12-16" });
  const moved = after.tasks.find((t) => t.id === "s-export");
  assert.equal(s.sampleDayOf(moved), "2026-12-16", "now on Wednesday");
  assert.equal(moved.due, "2026-12-17", "still due Thursday");
  assert.equal(after.message, "Planned for Wed 16 · Due Thu 17");
  for (const t of after.tasks) {
    const was = start.tasks.find((x) => x.id === t.id);
    assert.equal(t.due, was.due, `${t.id}'s deadline is untouched`);
    if (t.id !== "s-export") assert.deepEqual(t, was, `${t.id} is untouched`);
  }
  const downstream = after.tasks.find((t) => t.after === "s-export");
  assert.ok(downstream, "the fixture has a task that waits on it");
  assert.equal(downstream.due, "2026-12-18");
  assert.equal(JSON.stringify(start.tasks), before, "the reducer never mutates");
  const undone = s.sampleReducer(after, { type: "undo" });
  assert.equal(JSON.stringify(undone.tasks), before, "Undo restores the week exactly");
  assert.equal(undone.message, null);
  assert.equal(undone.undo, null);
});

await test("sample: a plan past the deadline, into the past, or on a done / waiting / overdue task is refused and changes nothing", () => {
  const s = need(S, "today-preview-sample");
  const start = s.initialSampleState();
  for (const [id, date, pattern] of [
    ["s-export", "2026-12-18", /deadline \(Thu 17\)/],
    ["s-export", "2026-12-14", /from today/],
    ["s-agenda", "2026-12-16", /done task/],
    ["s-roster", "2026-12-16", /waiting/],
    ["s-access", "2026-12-15", /overdue/i],
  ]) {
    const next = s.sampleReducer(start, { type: "plan", id, date });
    assert.equal(JSON.stringify(next.tasks), JSON.stringify(start.tasks), `${id} → ${date} changes nothing`);
    assert.match(next.message, pattern);
    assert.equal(next.undo, null);
  }
});

await test("sample: no action can write a deadline", () => {
  const s = need(S, "today-preview-sample");
  let state = s.initialSampleState();
  const dues = JSON.stringify(state.tasks.map((t) => [t.id, t.due]));
  for (const action of [
    { type: "plan", id: "s-export", date: "2026-12-17" },
    { type: "toggleDone", id: "s-dates" },
    { type: "toggleStep", id: "s-form", index: 3 },
    { type: "toggleDone", id: "s-dates" },
    { type: "plan", id: "s-update", date: "2026-12-18" },
    { type: "undo" },
    { type: "dismiss" },
  ]) {
    state = s.sampleReducer(state, action);
    assert.equal(JSON.stringify(state.tasks.map((t) => [t.id, t.due])), dues, `${action.type} leaves every deadline`);
  }
  // Slice C: a quick add makes a NEW sample task due on the day it was added on; it still moves no existing deadline.
  const added = s.sampleReducer(state, { type: "add", title: "A sample add", date: "2026-12-16", scope: "work", id: "s-new-1" });
  assert.equal(JSON.stringify(added.tasks.filter((t) => t.id !== "s-new-1").map((t) => [t.id, t.due])), dues, "add leaves every existing deadline");
  const src = read("src/lib/today/today-preview-sample.ts");
  const addCase = src.slice(src.indexOf("case 'add':"), src.indexOf("case 'undo':"));
  assert.doesNotMatch(src.replace(addCase, ""), /\bdue:\s*action\./, "no action's value becomes a due (outside a new task's own)");
  assert.doesNotMatch(src, /fetch\(|localStorage|sessionStorage|document\.cookie/, "client-side only, nothing saved");
});

await test("sample: done / reopen and checklist ticks, each with Undo; reset", () => {
  const s = need(S, "today-preview-sample");
  const start = s.initialSampleState();
  const done = s.sampleReducer(start, { type: "toggleDone", id: "s-dates" });
  assert.equal(done.tasks.find((t) => t.id === "s-dates").done, "2026-12-15");
  assert.ok(done.undo);
  assert.equal(s.sampleReducer(done, { type: "undo" }).tasks.find((t) => t.id === "s-dates").done, null);
  const reopened = s.sampleReducer(start, { type: "toggleDone", id: "s-agenda" });
  assert.equal(reopened.tasks.find((t) => t.id === "s-agenda").done, null);
  const ticked = s.sampleReducer(start, { type: "toggleStep", id: "s-export", index: 1 });
  assert.deepEqual(ticked.tasks.find((t) => t.id === "s-export").steps.map((x) => x.done), [true, true, false]);
  assert.equal(s.sampleReducer(start, { type: "toggleDone", id: "s-roster" }), start, "a waiting task has no circle");
  assert.equal(JSON.stringify(s.sampleReducer(ticked, { type: "reset" }).tasks), JSON.stringify(start.tasks));
});

await test("sample: the fixture reproduces the reference's week shape (Overdue 1, Waiting 2, Tue 3 open + 1 done, Mon 2 done)", () => {
  const s = need(S, "today-preview-sample");
  const tasks = s.sampleTasks().filter((t) => s.sampleInScope(t, "work"));
  assert.equal(tasks.filter((t) => s.isLate(t)).length, 1);
  assert.equal(tasks.filter((t) => t.waiting).length, 2);
  const on = (date) => tasks.filter((t) => !t.waiting && !s.isLate(t) && s.sampleDayOf(t) === date);
  assert.equal(on("2026-12-15").filter(s.isOpen).length, 3);
  assert.equal(on("2026-12-15").filter((t) => t.done).length, 1);
  assert.equal(on("2026-12-14").filter((t) => t.done).length, 2);
  assert.equal(s.SAMPLE_TODAY, "2026-12-15");
  assert.equal(s.SAMPLE_WEEK_START, "2026-12-14");
  assert.equal(s.leadText(tasks.find((t) => t.id === "s-export")), "2 days before the deadline");
});

// ── 8. "Plan for" is never a due-date write ────────────────────────────

const previewDir = "src/components/today-preview";
const previewFiles = exists(previewDir) ? fs.readdirSync(path.join(root, previewDir)).filter((f) => /\.(tsx?|css)$/.test(f)).map((f) => `${previewDir}/${f}`) : [];

await test("no preview component can reach the due-date path (cascade, Move to…, board day moves)", () => {
  assert.ok(previewFiles.length >= 4, "the preview's components exist");
  for (const file of previewFiles) {
    const src = read(file);
    assert.doesNotMatch(src, /useDateCascade|DateCascadeProvider|changeDueDate|dueAtForBoardDay|moveUpdates|moveToChoices|MoveToMenu|updateTask\(/, `${file} has no due-date write`);
    assert.doesNotMatch(src, /due_at\s*:/, `${file} never builds a due_at update`);
    assert.doesNotMatch(src, /method:\s*["'](PATCH|POST|PUT|DELETE)["']/, `${file} sends no write of its own`);
  }
  // Step 3: the one edit the preview makes itself is a plan move; its body and its Undo carry plan_day and nothing else.
  const real = read(`${previewDir}/TodayPreview.tsx`);
  // Fix round 1: the plan write lives in savePlanWithUndo (shared with the task panel); the preview only hands it the mutation.
  assert.equal((real.match(/savePlanWithUndo\(\{/g) ?? []).length, 1, "one plan write, in handlePlan");
  assert.equal((real.match(/updateTaskWithUndo/g) ?? []).length, 2, "imported once, handed to it once");
  assert.match(real, /mutate: updateTaskWithUndo,/);
  const lib = read("src/lib/today/today-preview.ts");
  const calls = [...lib.matchAll(/return mutate\(([^,]+),\s*(\{[^}]*\}),\s*(\{[^}]*\}),/g)];
  assert.equal(calls.length, 1, "one write in savePlanWithUndo");
  assert.equal(calls[0][2], "{ plan_day: planDay }", "the PATCH body is plan_day alone");
  assert.equal(calls[0][3], "{ plan_day: undoPlan }", "and so is its Undo");
});

await test("step 3: the real preview plans by drag and 'Plan for…' (plan only); the sample week still never touches the network", () => {
  const real = readIf(`${previewDir}/TodayPreview.tsx`);
  assert.ok(real, "TodayPreview.tsx exists");
  assert.match(real, /plan=\{boardPlan\}/, "real cards are draggable (drag to plan)");
  assert.match(real, /cardMenu=\{cardMenu\}/, "and have the Plan for… menu");
  assert.match(real, /const outcome = planDropOutcome\(task, date, todayDate, now\);\s*if \(outcome\.kind === "plan"\) void handlePlan\(taskId, outcome\.date\);\s*else if \(outcome\.kind === "due"\) openMoveDue\(taskId, outcome\.date\);/, "a drop plans, or (Overdue) asks for a new due date");
  assert.match(real, /function openMoveDue\(taskId: string, day: string \| null = null\) \{\s*requestMoveDue\(taskId, day\);\s*openTask\(/, "Move due date opens the task's own form (the due-date path), never a write here");
  assert.match(real, /if \(!task \|\| item\.done \|\| task\.status === "Blocked\/Waiting"\) return null;/, "no menu on done or waiting tasks");
  const menu = read(`${previewDir}/PlanForMenu.tsx`);
  assert.match(menu, /<h4 id=\{headingId\}>Plan for…<\/h4>/, "the menu is called Plan for… (renamed from Move to…)");
  assert.doesNotMatch(menu.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ""), /fetch\(|due_at|useTaskMutation/, "the menu itself writes nothing");
  const sample = readIf(`${previewDir}/SampleToday.tsx`) + readIf(`${previewDir}/SampleTaskSheet.tsx`);
  assert.match(sample, /Plan for/, "the sample week has Plan for");
  assert.match(sample, /type: "plan"/, "and it dispatches to the local reducer");
  assert.doesNotMatch(sample, /fetch\(|useTaskMutation|useTaskPanel|localStorage|document\.cookie/, "the sample week never touches the network or real tasks");
});

await test("a card is draggable only when the sample hands it a plan handler", () => {
  const mod = need(CardMod, "PreviewCard");
  const item = { id: "t1", title: "Check the export", project: { name: "Reports", swatch: "#96592A" }, label: { text: "Due Thu", tone: "normal" }, ticks: { ticks: [true, false, false], text: "1/3", label: "1 of 3 checklist items done" }, done: false, canComplete: true, open: false };
  const real = renderToStaticMarkup(h(mod.PreviewCard, { item, onOpen: () => {}, onToggleDone: () => {} }));
  assert.doesNotMatch(real, /draggable="true"/);
  assert.match(real, /aria-label="Complete Check the export"/);
  assert.match(real, /Reports/);
  assert.match(real, /Due Thu/);
  assert.match(real, /1\/3/);
  assert.match(real, /data-task-open="t1"/, "the panel's ↑ / ↓ can walk it");
  const sample = renderToStaticMarkup(h(mod.PreviewCard, { item, onOpen: () => {}, onToggleDone: () => {}, plan: { onDragStart: () => {}, onDragEnd: () => {} } }));
  assert.match(sample, /draggable="true"/);
  const bare = renderToStaticMarkup(h(mod.PreviewCard, { item: { ...item, ticks: null, label: null }, onOpen: () => {} }));
  assert.doesNotMatch(bare, /btp-ticks/, "no checklist, no ticks");
  assert.doesNotMatch(bare, /btp-label/, "no label when it adds nothing");
  const done = renderToStaticMarkup(h(mod.PreviewCard, { item: { ...item, done: true, canComplete: false }, onOpen: () => {} }));
  assert.doesNotMatch(done, /<button[^>]*class="btp-check/, "a real done card's circle is a mark, not a button (reopen lives in the editor)");
});

// ── 9. The editor's deadline on the preview: explicit Move due date ────

await test("the editor on the preview shows the deadline read-only; blur and Enter never save; only Move due date's confirm does", () => {
  const x = need(X, "explicit-due");
  assert.equal(x.panelDeadlineMode("/preview/today"), "explicit");
  assert.equal(x.panelDeadlineMode("/"), "inline", "the current board's editor is unchanged");
  assert.equal(x.panelDeadlineMode("/backlog"), "inline");
  let step = x.explicitDueStep(x.EXPLICIT_DUE_CLOSED, { type: "blur" });
  assert.equal(step.save, null);
  step = x.explicitDueStep(x.EXPLICIT_DUE_CLOSED, { type: "enter" });
  assert.equal(step.save, null);
  step = x.explicitDueStep(x.EXPLICIT_DUE_CLOSED, { type: "change", value: "2026-12-18" });
  assert.equal(step.state.editing, false, "typing needs Move due date first");
  step = x.explicitDueStep(x.EXPLICIT_DUE_CLOSED, { type: "open", saved: "2026-12-17" });
  assert.deepEqual(step.state, { editing: true, draft: "2026-12-17" });
  step = x.explicitDueStep(step.state, { type: "change", value: "2026-12-18" });
  for (const type of ["blur", "enter"]) {
    const again = x.explicitDueStep(step.state, { type });
    assert.equal(again.save, null, `${type} with a changed date writes nothing`);
    assert.deepEqual(again.state, step.state, `${type} keeps the draft open`);
  }
  assert.equal(x.explicitDueStep(step.state, { type: "escape" }).save, null);
  assert.equal(x.explicitDueStep(step.state, { type: "cancel" }).state.editing, false);
  assert.equal(x.explicitDueStep(step.state, { type: "confirm", saved: "2026-12-17" }).save, "2026-12-18", "only the confirm saves");
  assert.equal(x.explicitDueStep({ editing: true, draft: "2026-12-17" }, { type: "confirm", saved: "2026-12-17" }).save, null, "the same date saves nothing");
});

await test("the explicit Due control renders read-only, and its input never saves on blur or Enter", () => {
  const mod = need(DueMod, "ExplicitDueFact");
  const html = renderToStaticMarkup(h(mod.ExplicitDueFact, { task: { id: "t", due_at: endOf("2026-12-17") }, disabled: false, onSave: () => {} }));
  assert.doesNotMatch(html, /<input/, "no date box until Move due date is picked");
  assert.match(html, /Move due date/);
  assert.match(html, /Dec 17|12\/17|2026-12-17/);
  const src = read("src/components/tasks/panel/ExplicitDueFact.tsx");
  assert.match(src, /explicitDueStep/);
  assert.doesNotMatch(src, /onBlur=\{[^}]*onSave/, "blur never calls onSave");
  const saves = src.match(/onSave\(/g) ?? [];
  assert.equal(saves.length, 1, "one save call");
  assert.match(src, /type: "confirm"[\s\S]{0,200}onSave\(/, "and it follows the confirm");
});

await test("the panel picks the mode from the page; the current board's inline Due box is exactly as before", () => {
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /deadlineMode=\{panelDeadlineMode\(pathname\)\}/);
  const body = read("src/components/tasks/panel/TaskPanelBody.tsx");
  assert.match(body, /deadlineMode === "explicit" \? \(\s*<ExplicitDueFact/);
  // The original box: saves on blur or Enter, through the same save (the cascade).
  assert.match(body, /function DueFact\(\{ task, disabled, onSave \}[\s\S]*?onBlur=\{commit\}[\s\S]*?if \(event\.key === "Enter"\) \{\s*event\.preventDefault\(\);\s*commit\(\);/);
  assert.match(body, /deadlineMode = "inline"/, "inline is the default");
  // Both controls save through the one path (detail.updateTask → the date cascade).
  const saves = body.match(/onSave=\{\(value\) => void save\(\{ due_at: value \? localDateInputToEndOfDayIso\(value\) : null \}\)\}/g) ?? [];
  assert.equal(saves.length, 2, "the explicit Move due date saves exactly like the inline box");
  const meta = read("src/components/tasks/TaskMetaEditor.tsx");
  assert.match(meta, /lockDue\?: boolean/);
  assert.match(body, /<TaskMetaEditor[\s\S]*?lockDue=\{deadlineMode === "explicit"\}/, "All fields' Due is locked on the preview too");
  assert.match(meta, /disabled=\{isMutating \|\| lockDue\}/);
});

// ── 10. The current board and everything outside the preview ───────────

await test("the preview route reads through the same query layer as / (ET day boundaries) and needs sign-in", () => {
  const page = read("src/app/preview/today/page.tsx");
  assert.match(page, /redirect\("\/login"\)/);
  assert.match(page, /normalizeTaskScope\(/);
  assert.match(page, /isSampleRequest\(/);
  const section = read(`${previewDir}/TodayPreviewSection.tsx`);
  for (const q of ["queryWeeklyBoardTasks", "queryWaitingSummary", "queryWeekDoneTasks", "queryTodayCalendar", "queryNeedsReviewCount"]) {
    assert.match(section, new RegExp(`${q}\\(`), q);
  }
  assert.match(section, /from "@\/lib\/today\/queries"/);
  assert.match(section, /DEFAULT_WORKDAY_CONFIG\.timezone/);
});

await test("the current board gets one quiet link in, the preview a link back", () => {
  const weekBoard = read("src/components/today/sections/WeekBoard.tsx");
  assert.match(weekBoard, /href=\{previewHref\(mode\)\}[\s\S]{0,120}Try the new Today/);
  const all = previewFiles.map(read).join("\n");
  assert.match(all, /Back to the current board/);
  assert.match(all, /currentBoardHref\(/);
  const shell = read("src/components/layout/AppShell.tsx");
  assert.match(shell, /"\/preview\/today"/, "full width under the bar, like the v5 pages");
});

await test("the top bar keeps its usual header everywhere but the preview", () => {
  const bar = read("src/components/layout/TopBar.tsx");
  assert.match(bar, /isTodayPreviewPath\(pathname\) \? \(/);
  assert.match(bar, /<header className="bar-surface sticky top-0 z-30 bg-bar pt-\[env\(safe-area-inset-top\)\] text-bar-ink">/, "the usual bar is still there");
  assert.match(bar, /<TabBar pathname=\{pathname\} \/>/, "phone tabs on every page, the preview too");
  assert.match(bar, /<UniversalSearchPalette/);
  assert.match(bar, /<ShortcutsDialog/);
  const head = read(`${previewDir}/PreviewHead.tsx`);
  for (const piece of [/Daily brief/, /Add task/, /aria-label="Space"/, /onOpenSearch/, /<AccountMenu/, /PRIMARY_NAV/, /MORE_NAV/, /Back to the current board/]) assert.match(head, piece, String(piece));
});

await test("preview CSS is scoped to the preview, follows the app's theme choice and uses the reference tokens", () => {
  const css = read(`${previewDir}/today-preview.css`);
  // `:where(.btp, .btp-head)` (zero-specificity resets) counts as scoped: fold it before splitting on commas.
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/:where\(\.btp, \.btp-head\)/g, ".btp");
  const selectors = [];
  // Top-level rules and rules inside @media / @container blocks.
  const re = /([^{}@]+)\{[^{}]*\}/g;
  let match;
  while ((match = re.exec(stripped))) {
    for (const sel of match[1].split(",")) {
      const s = sel.trim();
      if (!s || /^(from|to|\d+%)$/.test(s)) continue;
      selectors.push(s);
    }
  }
  assert.ok(selectors.length > 40);
  for (const s of selectors) assert.match(s, /^\.btp/, `scoped: ${s}`);
  assert.doesNotMatch(stripped, /color-scheme/, "never sets color-scheme (the app's System · Light · Dark owns it)");
  assert.doesNotMatch(stripped, /prefers-color-scheme/, "never reads the OS directly");
  for (const token of ["#f6f6f1", "#fffefa", "#193c40", "#195862", "#e1eeea", "#dce0d8", "#192326", "#243034", "#edf6ef", "#a4d5d9", "#253e43", "#3a4c50"]) {
    assert.match(stripped, new RegExp(token, "i"), token);
  }
  assert.match(stripped, /Georgia/, "serif date");
  assert.match(stripped, /@media \(prefers-reduced-motion: reduce\)/);
});

await test("the Nashville art is local: river, bridge, skyline and sun, no network", () => {
  const art = read(`${previewDir}/NashvilleArt.tsx`);
  assert.match(art, /<circle cx="205" cy="56" r="32" fill="#e8a065"/, "sun");
  assert.match(art, /M226 85q60-51 123 0 59-51 121 0/, "bridge arches");
  assert.match(art, /M0 87Q51 56 86 61/, "river bank");
  assert.match(art, /M359 85V41h5V26/, "skyline tower");
  assert.doesNotMatch(art, /https?:\/\//);
});

await test("no user-facing text in the preview names the AI product", () => {
  for (const file of [...previewFiles, "src/lib/today/today-preview.ts", "src/lib/today/today-preview-sample.ts", "src/components/tasks/panel/ExplicitDueFact.tsx"]) {
    assert.doesNotMatch(readIf(file), /Claude|Anthropic/, file);
  }
});

// ── 11. Fix round 1 (reviews of 935995c) ───────────────────────────────

const PanelLib = await load("src/lib/task-panel.ts");
const SOME_TASK = "0d127adc-0000-4000-8000-000000000001";

await test("sample week: a task in the URL opens nothing (sample + task resolves no task), ordinary deep links still do", () => {
  const panel = need(PanelLib, "task-panel");
  const p = need(P, "today-preview");
  assert.equal(panel.SAMPLE_WEEK_PATH, p.TODAY_PREVIEW_PATH, "task-panel's copy of the preview path matches");
  assert.equal(panel.SAMPLE_WEEK_PARAM, p.SAMPLE_PARAM, "and of the sample flag");
  const q = (search) => new URLSearchParams(search);
  for (const search of [`sample=1&task=${SOME_TASK}`, `task=${SOME_TASK}&sample=1&mode=all`, `sample=1&expand=${SOME_TASK}`, `mode=personal&sample=1&sample=1&task=${SOME_TASK}`]) {
    for (const path of ["/preview/today", "/preview/today/"]) {
      assert.equal(panel.taskIdFromParams(q(search), path), null, `${path}?${search} opens no task`);
      assert.equal(panel.isSampleWeekPage(path, q(search)), true);
    }
  }
  // A reader with get() only (no getAll) still counts the sample.
  assert.equal(panel.taskIdFromParams({ get: (name) => ({ sample: "1", task: SOME_TASK })[name] ?? null }, "/preview/today"), null);
  assert.equal(panel.taskIdFromParams(q(`task=${SOME_TASK}`), "/preview/today"), SOME_TASK, "the real preview's deep link still opens");
  assert.equal(panel.taskIdFromParams(q(`task=${SOME_TASK}&mode=all`), "/preview/today"), SOME_TASK);
  assert.equal(panel.taskIdFromParams(q(`sample=0&task=${SOME_TASK}`), "/preview/today"), SOME_TASK, "only sample=1 is the sample");
  assert.equal(panel.taskIdFromParams(q(`sample=1&task=${SOME_TASK}`), "/"), SOME_TASK, "other pages never look at sample");
  assert.equal(panel.taskIdFromParams(q(`sample=1&expand=${SOME_TASK}`), "/backlog"), SOME_TASK);
  // Opening a task from the sample (search) leaves it for the real preview, keeping the scope.
  assert.equal(panel.sampleWeekExitHref("/preview/today", `?sample=1&mode=all`, SOME_TASK), `/preview/today?mode=all&task=${SOME_TASK}`);
  assert.equal(panel.sampleWeekExitHref("/preview/today", `?task=${SOME_TASK}&sample=1`, SOME_TASK), `/preview/today?task=${SOME_TASK}`);
  assert.equal(panel.sampleWeekExitHref("/preview/today", "", SOME_TASK), null, "the real preview opens in place");
  assert.equal(panel.sampleWeekExitHref("/", "?sample=1", SOME_TASK), null);
});

await test("sample week: the shared panel host mounts no real editor (no detail read, no save) for sample + task", async () => {
  // Render the real TaskPanelProvider with next/navigation and TaskPanel stubbed: the stub records every
  // task id the host would mount the real editor for (TaskPanel → TaskPanelBody → useTaskDetail: the
  // record's read and every save, Park, Done and Move due date).
  const nav = { pathname: "/", search: "", mounted: [] };
  globalThis.__todayPreviewNav = nav;
  const stubs = new Map([
    ["next/navigation", "export const usePathname = () => globalThis.__todayPreviewNav.pathname; export const useSearchParams = () => new URLSearchParams(globalThis.__todayPreviewNav.search); export const useRouter = () => ({ push() {}, replace() {}, refresh() {} });"],
    ["@/components/tasks/panel/TaskPanel", "export function TaskPanel(props) { globalThis.__todayPreviewNav.mounted.push(props.taskId); return null; }"],
  ]);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (stubs.has(specifier) && context.parentURL?.endsWith("/TaskPanelProvider.tsx")) {
        return { url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}`, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  const Provider = need(await load("src/components/tasks/panel/TaskPanelProvider.tsx"), "TaskPanelProvider");
  // Slice B: on the preview the page draws the same panel beside its week (InlineTaskPanel, rendered by the
  // page); the shell's host leaves that path alone, so the editor is mounted once, never twice.
  const page = () => (Provider.InlineTaskPanel ? h(Provider.InlineTaskPanel) : h("main", null, "page"));
  const mountsFor = (pathname, search) => {
    nav.pathname = pathname;
    nav.search = search;
    nav.mounted = [];
    renderToStaticMarkup(h(Provider.TaskPanelProvider, { widths: { today: 480, tasks: 480, other: 480 } }, page()));
    return nav.mounted;
  };
  assert.deepEqual(mountsFor("/preview/today", `task=${SOME_TASK}`), [SOME_TASK], "the stub sees the real preview's deep link, mounted once (the check works)");
  assert.deepEqual(mountsFor("/", `task=${SOME_TASK}`), [SOME_TASK], "and the current board's");
  for (const search of [`sample=1&task=${SOME_TASK}`, `task=${SOME_TASK}&sample=1`, `sample=1&mode=personal&task=${SOME_TASK}`]) {
    assert.deepEqual(mountsFor("/preview/today", search), [], `/preview/today?${search}: no real editor`);
  }
  // The editor's reads and writes live only under that host.
  const src = (rel) => read(rel).replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
  const users = (pattern) => fs.readdirSync(path.join(root, "src"), { recursive: true }).filter((f) => /\.tsx?$/.test(f) && pattern.test(src(`src/${f}`))).map((f) => `src/${f}`.replace(/\\/g, "/")).sort();
  assert.deepEqual(users(/useTaskDetail\(/), ["src/components/tasks/panel/TaskPanelBody.tsx", "src/hooks/useTaskDetail.ts"], "the record's read and saves: only the editor body");
  assert.deepEqual(users(/<TaskPanelBody\b/), ["src/components/tasks/panel/TaskPanel.tsx"], "the body: only inside the panel");
  assert.deepEqual(users(/<TaskPanel\b/), ["src/components/tasks/panel/TaskPanelProvider.tsx"], "the panel: only from the host");
  const provider = src("src/components/tasks/panel/TaskPanelProvider.tsx");
  assert.match(provider, /const taskId = taskIdFromParams\(params, pathname\);[\s\S]*?if \(!taskId\) return null;\s*return <TaskPanel /, "the host mounts the editor only for a resolved task");
  assert.match(provider, /const exit = sampleWeekExitHref\([\s\S]{0,80}\);\s*if \(exit\) \{\s*router\.push\(exit\);\s*return;\s*\}/, "openTask (search) on the sample leaves for the real preview before touching the URL");
});

await test("current board: the Try link takes only the heading row's free space, so the legend and everything else stay put", () => {
  const css = read("src/components/today/today-board.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector) => {
    const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `${selector} rule exists`);
    return m[1];
  };
  const head = rule(".tb-head");
  const link = rule(".tb-head .tb-try");
  const columnGap = head.match(/gap:\s*\d+px\s+(\d+)px;/)?.[1];
  assert.ok(columnGap, "the row's column gap");
  assert.match(rule(".tb-rangelegend"), /margin-left:\s*auto;/, "the legend keeps base's right-edge auto margin");
  assert.doesNotMatch(link, /margin-left:\s*auto/, "no second auto margin to share the row's free space with the legend");
  assert.match(link, /flex:\s*1 1 0(px)?;/, "a zero basis: it can never wrap the row onto another line");
  assert.match(link, /min-width:\s*0;/);
  assert.match(link, new RegExp(`margin-left:\\s*-${columnGap}px;`), "a negative margin cancels its gap: it adds no width at all");
  assert.doesNotMatch(link, /padding-(left|right)|padding:|border|(?<![-\w])width:/, "no horizontal padding, border or width of its own");
  assert.match(link, /overflow:\s*hidden;/);
  // In the markup it sits before the legend, so the legend is still the row's last item.
  const board = read("src/components/today/sections/WeekBoard.tsx");
  const headRow = board.slice(board.indexOf('<div className="tb-head">'), board.indexOf("{weekLoading ? ("));
  assert.ok(headRow.indexOf('className="tb-try"') > 0 && headRow.indexOf('className="tb-try"') < headRow.indexOf('className="tb-rangelegend"'), "link before the legend");
});

await test("current board: only the Try link's own text is clickable; the box that fills the heading's free space is not the link", () => {
  const board = read("src/components/today/sections/WeekBoard.tsx");
  const headRow = board.slice(board.indexOf('<div className="tb-head">'), board.indexOf("{weekLoading ? ("));
  assert.doesNotMatch(headRow, /<Link\b[^>]*className="tb-try"/, "the row-filling box is not the link (a click on blank heading went to the preview)");
  assert.match(headRow, /<span className="tb-try">\s*<Link href=\{previewHref\(mode\)\}[^>]*>[\s\S]*?<\/Link>\s*<\/span>/, "a plain span takes the free space; the link sits inside it");
  const css = read("src/components/today/today-board.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const linkRules = [...css.matchAll(/(^|\n)([^{}\n]*\.tb-try\b[^{}\n]*\ba\b[^{}\n]*)\{([^}]*)\}/g)].filter((m) => !/\.tb-tryday/.test(m[2]));
  assert.ok(linkRules.some((m) => /^\.tb-head \.tb-try a\s*$/.test(m[2].trim())), "the link inside has its own rule");
  for (const m of linkRules) {
    // Inline, or an inline block shrunk to its text (16 px in, so a wrapped label's lines both start there).
    assert.doesNotMatch(m[3], /flex|(?<![-\w])width|padding|position|inset|display:\s*(?!inline-block|none)\w/, `${m[2].trim()}: the link's box is its text`);
    assert.doesNotMatch(m[3], /margin-(right|top)|margin:/, `${m[2].trim()}: no margin that would widen its box`);
  }
  assert.doesNotMatch(css.match(/(?:^|\n)\.tb-head \.tb-try\s*\{([^}]*)\}/)[1], /cursor/, "the holder doesn't look clickable");
});

await test("current board: the Try link's label is never cut off; in a tight row it wraps to two lines, then shortens, within the row's 28 px", () => {
  const css = read("src/components/today/today-board.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const holder = css.match(/(?:^|\n)\.tb-head \.tb-try\s*\{([^}]*)\}/)[1];
  assert.doesNotMatch(holder, /white-space:\s*nowrap|text-overflow/, 'no ellipsis ("Try the new T…" at 800 px)');
  assert.match(holder, /container-type:\s*inline-size;/, "the steps follow the span's own width");
  assert.match(holder, /font:\s*500 12px\/1 var\(--font-mono\);/, "12 px lines in a monospace font, so ch measures the label");
  assert.match(holder, /max-height:\s*28px;/, "never taller than the row's line (the pager / Show done, 28 px)");
  assert.match(css, /\.tb-pager button\s*\{[^}]*height:\s*28px;/, "the pager that sets the row's line is 28 px");
  const gap = holder.match(/margin-left:\s*-(\d+)px;/)[1];
  const link = css.match(/(?:^|\n)\.tb-head \.tb-try a\s*\{([^}]*)\}/)[1];
  assert.match(link, new RegExp(`margin-left:\\s*${gap}px;`), "the link starts where the row's gap would have put it");
  // The labels, one shown at a time.
  const board = read("src/components/today/sections/WeekBoard.tsx");
  const m = board.match(/<span className="tb-try">\s*<Link href=\{previewHref\(mode\)\}>\s*<span className="tb-try-long">([^<]+)<\/span>\s*<span className="tb-try-short">([^<]+)<\/span>\s*<\/Link>\s*<\/span>/);
  assert.ok(m, "a long and a short label inside the one link");
  const [, long, short] = m;
  assert.equal(long, "Try the new Today");
  assert.match(short, /\bToday\b/, "the short label still says where it goes");
  const words = (t) => t.split(" ");
  const twoLineMin = (t) => Math.min(...words(t).slice(1).map((_, i) => Math.max(words(t).slice(0, i + 1).join(" ").length, words(t).slice(i + 1).join(" ").length)));
  const step = (q) => css.match(new RegExp(`@container \\(width < calc\\((\\d+)ch \\+ ${gap}px\\)\\)\\s*\\{([\\s\\S]*?)\\n\\}`, "g"))?.map((b) => b.match(/(\d+)ch/)[1] + "::" + b) ?? [];
  const steps = step();
  const at = (n) => steps.find((x) => x.startsWith(`${n}::`));
  // One line down to the whole label's length; below it, two lines (closer underline, 13 px lines, 1 px into the underline room).
  assert.ok(at(long.length), `a step at ${long.length}ch: below it the label is on two lines`);
  assert.match(at(long.length), /line-height:\s*13px;[\s\S]*margin-bottom:\s*-1px;/, "2 x 13 - 1 + 3 = 28 px");
  // Below the narrowest two-line fit of the long label, the short one; below the short one's, nothing.
  assert.ok(at(twoLineMin(long)), `a step at ${twoLineMin(long)}ch (the long label's narrowest two lines)`);
  assert.match(at(twoLineMin(long)), /\.tb-try-long\s*\{\s*display:\s*none;[\s\S]*\.tb-try-short\s*\{\s*display:\s*inline;/);
  assert.ok(Math.max(...words(short).map((w) => w.length)) < twoLineMin(long), "the short label fits where the long one can't");
  assert.ok(at(twoLineMin(short)), `a step at ${twoLineMin(short)}ch (the short label's narrowest two lines)`);
  assert.match(at(twoLineMin(short)), /\.tb-head \.tb-try a\s*\{\s*display:\s*none;/, "with no room for either, it hides rather than show a fragment");
  assert.match(css, /(?:^|\n)\.tb-head \.tb-try-short\s*\{\s*display:\s*none;/, "the short label is off by default");
});

await test("Move due date never saves an empty or half-typed date (it can't clear the deadline); Clear due date is its own control", () => {
  const x = need(X, "explicit-due");
  const open = x.explicitDueStep(x.EXPLICIT_DUE_CLOSED, { type: "open", saved: "2026-12-17" }).state;
  // Chrome reports a half-typed date box as "": confirm must neither save nor close.
  for (const draft of ["", "2026-12-", "2026-02-30"]) {
    const typed = x.explicitDueStep(open, { type: "change", value: draft }).state;
    const step = x.explicitDueStep(typed, { type: "confirm", saved: "2026-12-17" });
    assert.equal(step.save, null, `confirm with ${JSON.stringify(draft)} saves nothing`);
    assert.equal(step.clear, undefined, "and clears nothing");
    assert.deepEqual(step.state, typed, "the draft stays open to finish");
  }
  assert.equal(typeof x.isMovableDueDraft, "function", "a whole-date check exists");
  for (const draft of ["2026-12-18", "2027-01-01", "2028-02-29"]) assert.equal(x.isMovableDueDraft(draft), true, draft);
  for (const draft of ["", "2026-12-", "2026-1-18", "2026-02-30", "2027-02-29", "12/18/2026", "0000-01-01", " 2026-12-18", "2026-12-18T00:00"]) {
    assert.equal(x.isMovableDueDraft(draft), false, JSON.stringify(draft));
  }
  // No event, in any order, ever asks to save "" (the old path that sent due_at: null).
  const events = [{ type: "open", saved: "2026-12-17" }, { type: "change", value: "" }, { type: "change", value: "2026-12-18" }, { type: "blur" }, { type: "enter" }, { type: "confirm", saved: "2026-12-17" }, { type: "escape" }, { type: "cancel" }];
  for (let seed = 0; seed < 400; seed += 1) {
    let state = x.EXPLICIT_DUE_CLOSED;
    for (let i = 0; i < 6; i += 1) {
      const step = x.explicitDueStep(state, events[(seed * 7 + i * 3 + (seed >> i)) % events.length]);
      assert.ok(step.save === null || x.isMovableDueDraft(step.save), `never saves ${JSON.stringify(step.save)}`);
      state = step.state;
    }
  }
  // Clear: only the explicit event, only while editing a task that has a deadline.
  assert.equal(x.explicitDueStep(x.EXPLICIT_DUE_CLOSED, { type: "clear", saved: "2026-12-17" }).clear, undefined, "not before Move due date is opened");
  const noDue = x.explicitDueStep(x.EXPLICIT_DUE_CLOSED, { type: "open", saved: "" }).state;
  assert.equal(x.explicitDueStep(noDue, { type: "clear", saved: "" }).clear, undefined, "nothing to clear");
  const cleared = x.explicitDueStep(open, { type: "clear", saved: "2026-12-17" });
  assert.equal(cleared.clear, true);
  assert.equal(cleared.save, null);
  assert.equal(cleared.state.editing, false);

  const fact = read("src/components/tasks/panel/ExplicitDueFact.tsx");
  assert.match(fact, /disabled=\{disabled \|\| !whole\}/, "Move due date is off until the box holds a whole date");
  assert.match(fact, /Pick a whole date to move it\./, "with the reason beside it");
  assert.match(fact, /if \(step\.save\) onSave\(step\.save\)/, "and saves only a date (never \"\")");
  assert.match(fact, /if \(send\(\{ type: "clear", saved \}\)\.clear\) onClear\(\);[\s\S]{0,60}Clear due date/, "removing the deadline is its own labelled button");
  const body = read("src/components/tasks/panel/TaskPanelBody.tsx");
  assert.match(body, /onClear=\{\(\) => void clearDueWithUndo\(\)\}/);
  assert.match(body, /async function clearDueWithUndo\(\)[\s\S]*?save\(\{ due_at: null \}\)[\s\S]*?label: "Undo"[\s\S]*?updateTask\(\{ due_at: previousDueAt \}/, "Clear has Undo, which puts the same date back");
  assert.match(body, /<DueFact\s+task=\{task\}\s+disabled=\{busy\}\s+onSave=\{\(value\) => void save\(\{ due_at: value \? localDateInputToEndOfDayIso\(value\) : null \}\)\}\s+\/>/, "the current board's inline box is untouched (no Clear, no lock)");
});

await test("checklist ticks: the strip takes the row and the count sits at its right edge (reference .progressline)", () => {
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /\.btp-ticks > span\s*\{/, "no rule that grows every span (it made the count take half the row)");
  assert.match(css, /\.btp-ticks > span:first-child\s*\{[^}]*flex:\s*1;/, "the strip grows");
  assert.match(css, /\.btp-ticks > span:last-child\s*\{[^}]*flex:\s*none;/, "the count keeps its own width");
  const card = read(`${previewDir}/PreviewCard.tsx`);
  assert.match(card, /<div className="btp-ticks"[^>]*>\s*<span aria-hidden="true">[\s\S]*?<\/span>\s*<span aria-hidden="true">\{ticks\.text\}<\/span>\s*<\/div>/, "strip first, count last");
});

await test("small phones: the preview head fits a 320 px screen on one row (no sideways scroll)", () => {
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  const block = (query) => {
    const start = css.indexOf(`@media (${query}) {`);
    assert.ok(start >= 0, `@media (${query}) exists`);
    let depth = 0;
    for (let i = css.indexOf("{", start); i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
    }
    return "";
  };
  const narrow = block("max-width: 400px");
  assert.match(narrow, /\.btp-head-row\s*\{[^}]*gap:\s*2px;/);
  assert.match(narrow, /\.btp-head \.btp-ghost,\s*\.btp-head \.btp-link\s*\{[^}]*padding-inline:\s*7px;/);
  assert.match(narrow, /\.btp-head \.btp-brief b\s*\{[^}]*position:\s*absolute;/, "the brief count adds no width");
  assert.match(block("max-width: 352px"), /\.btp-head \.btp-word\s*\{\s*display:\s*none;/, "below 353 px the mark gives way");
  const head = read(`${previewDir}/PreviewHead.tsx`);
  assert.match(head, /Back to the current board/, "the way back stays in the Today menu without the mark");
});

await test("phone tabs: Today stays lit on the preview (and only Today)", async () => {
  const nav = need(await load("src/components/layout/nav-items.tsx"), "nav-items");
  const today = nav.PRIMARY_NAV.find((item) => item.label === "Today");
  assert.equal(today.href, "/", "the Today tab still goes to the current board");
  for (const path of ["/preview/today", "/preview/today/"]) {
    assert.equal(nav.isActive(path, today), true, `${path} lights Today`);
    assert.deepEqual(nav.NAV_ITEMS.filter((item) => nav.isActive(path, item)).map((item) => item.label), ["Today"], "nothing else");
    assert.equal(nav.isMoreActive(path), false);
  }
  assert.equal(nav.isActive("/", today), true, "the current board as before");
  assert.equal(nav.isActive("/preview/todayx", today), false);
  assert.equal(nav.isActive("/backlog", today), false);
  assert.match(read("src/components/layout/TopBar.tsx"), /<TabBar pathname=\{pathname\} \/>/, "the tab bar reads the same pathname");
});

await test("touch phones: a card's title stays level with its circle and still has a 44 px target (reference today-phone.png)", () => {
  const css = read("src/components/today-preview/today-preview.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const coarse = css.slice(css.indexOf("@media (pointer: coarse)"));
  const block = coarse.slice(0, coarse.indexOf("\n}\n") + 3);
  assert.ok(block.length > 30, "the touch block");
  // The general 44 px rule stretches every button; a card title must not be centred in that height.
  assert.match(block, /\.btp button,[\s\S]*?min-height:\s*44px;/, "touch targets stay 44 px in general");
  const m = block.match(/\.btp \.btp-cardtop \.btp-title\s*\{([^}]*)\}/);
  assert.ok(m, "the card title has its own touch rule (it sat ~13 px below the circle)");
  assert.match(m[1], /min-height:\s*0;/, "not stretched: the text starts at the top, beside the circle");
  const pad = Number(m[1].match(/padding-block:\s*(\d+(?:\.\d+)?)px;/)?.[1]);
  const back = Number(m[1].match(/margin-block:\s*-(\d+(?:\.\d+)?)px;/)?.[1]);
  assert.ok(pad > 0 && pad === back, "padding gives the target its height and an equal negative margin takes the space back");
  // Its smallest one-line height: the narrow font (13 px) at the title's 1.4 line height.
  const narrow = css.match(/@container \(max-width: 920px\)\s*\{[\s\S]*?\.btp-title\s*\{\s*font-size:\s*(\d+)px;/)?.[1];
  const lh = css.match(/(?:^|\n)\.btp-title\s*\{[^}]*line-height:\s*([\d.]+);/)?.[1];
  assert.ok(narrow && lh, "the title's narrow size and line height");
  assert.ok(Number(narrow) * Number(lh) + 2 * pad >= 44, `one line is ${Number(narrow) * Number(lh)} px + ${2 * pad} px of padding: at least 44`);
});

await test("current board: the way into the preview is there in Day view too (where phones land), below the list", () => {
  const board = read("src/components/today/sections/WeekBoard.tsx");
  assert.match(board, /\{dayView \?\? \([\s\S]*?\n      \)\}\n[\s\S]{0,200}\{dayView \? \(\s*<p className="tb-tryday">\s*<Link href=\{previewHref\(mode\)\}>Try the new Today<\/Link>\s*<\/p>\s*\) : null\}/, "after the day list, only in Day view");
  assert.equal(board.split("Try the new Today").length - 1, 2, "one link per view: the week heading's and the day view's");
  const css = read("src/components/today/today-board.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.tb-tryday\s*\{[^}]*margin-top:/);
  assert.match(css, /@media \(pointer: coarse\)\s*\{\s*\.tb-tryday a\s*\{\s*min-height:\s*44px;/, "a phone-sized target");
});

// ── Fix round 3 (design owner's notes, 12/16) ──────────────────────────

await test("the preview's editor has no Clear for the deadline outside Move due date (current board keeps its Clear)", async () => {
  // Render the real editor pieces the panel shows on the preview: the Due fact at the top (closed) and
  // All fields (TaskMetaEditor with lockDue). Any button that clears or sets the deadline there, other
  // than opening Move due date, would be a way around it.
  const fact = need(DueMod, "ExplicitDueFact");
  const withDue = { id: "t", due_at: endOf("2026-12-17") };
  const closed = renderToStaticMarkup(h(fact.ExplicitDueFact, { task: withDue, disabled: false, onSave: () => {}, onClear: () => {} }));
  assert.doesNotMatch(closed, /Clear/, "the closed Due fact offers no Clear (it lives inside Move due date)");
  assert.equal((closed.match(/<button/g) ?? []).length, 1, "only the Move due date button");

  const Meta = need(await load("src/components/tasks/TaskMetaEditor.tsx"), "TaskMetaEditor");
  const record = {
    id: "t", title: "A task", description: null, status: "Planned", task_type: "Task", priority_score: 50, estimated_minutes: null,
    due_at: endOf("2026-12-17"), start_at: null, tags: [], project_id: null, project: null, section_id: null, sprint_id: null,
    implementation_id: null, implementation: null, waiting_on: null, recurrence: null, recurring_template_id: null,
  };
  const render = (lockDue) => renderToStaticMarkup(h(Meta.TaskMetaEditor, { task: record, isSaving: false, onUpdate: async () => null, onReplaceTask: () => {}, lockDue }));
  const dueButtons = (html) => [...html.matchAll(/<button[^>]*aria-label="Due: ([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(dueButtons(render(false)), ["Today", "Tomorrow", "Next week", "clear"], "the current board's Due box keeps its chips and Clear (the check sees them)");
  assert.deepEqual(dueButtons(render(true)), [], "on the preview, All fields' Due has no Clear and no date chips, not even disabled ones");
  assert.match(render(true), /Use Move due date at the top to change the deadline\./, "it points to Move due date instead");
});

await test("sample: a task's note never contradicts its dates, wherever it is planned (today, tomorrow, another day, or an old plan)", async () => {
  // The sheet shows the plan in "Plan for" and the deadline under Due; the note below is fixed text,
  // so it must name neither a plan day nor a relative day (reference today-panel.png: "The handoff is
  // due Thursday."). Render the real sheet for every open task on every day it can be planned for.
  const s = need(S, "today-preview-sample");
  const Sheet = need(await load("src/components/today-preview/SampleTaskSheet.tsx"), "SampleTaskSheet");
  const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
  const relative = /\b(today|tonight|tomorrow|yesterday|this (morning|afternoon|evening))\b|\bplan(?:ned|ning)? (?:it )?for\b/i;
  const week = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${WEEK}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
  const days = (t) => week.filter((date) => s.planRefusal(t, date) === null);
  const states = [];
  for (const t of s.sampleTasks()) {
    assert.doesNotMatch(t.note, relative, `${t.id}: "${t.note}" names a day relative to its plan`);
    for (const [index, name] of LONG.entries()) {
      if (new RegExp(`\\b${name}\\b`).test(t.note)) assert.equal(index, weekday(t.due), `${t.id}: "${t.note}" names ${name}, but only its deadline (${s.shortDay(t.due)}) may be named`);
    }
    states.push({ ...t, label: "as it starts" });
    for (const date of days(t)) states.push({ ...t, plan: date, label: date === TODAY ? "today" : date === "2026-12-16" ? "tomorrow" : `on ${s.shortDay(date)}` });
    if (!t.done && !t.waiting && !s.isLate(t)) states.push({ ...t, plan: "2026-12-01", label: "an old plan (shows on today)" });
  }
  assert.ok(states.filter((t) => t.id === "s-export").length >= 4, "the export check is tried on today, tomorrow and its deadline day");
  for (const t of states) {
    const html = renderToStaticMarkup(h(Sheet.SampleTaskSheet, { task: t, dispatch: () => {}, onClose: () => {} }));
    const text = html
      .replace(/<select[\s\S]*?<\/select>/g, " ")
      .replace(/<label[^>]*>Plan for<\/label>/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/Sample week · today is \w+ \d+ · nothing is saved/, " ")
      .replace(/Pick a day from today through the deadline/g, " ")
      .replace(/&#x27;|&quot;|&amp;/g, " ");
    assert.ok(text.includes(t.note.slice(0, 12)), `${t.id}: the rendered sheet carries the note (the check reads real text)`);
    assert.doesNotMatch(text, relative, `${t.id} planned ${t.label}: the sheet says "${text.match(relative)?.[0]}"`);
    for (const [index, name] of LONG.entries()) {
      if (new RegExp(`\\b${name}\\b`).test(text)) assert.equal(index, weekday(t.due), `${t.id} planned ${t.label}: the sheet names ${name}`);
    }
    const lead = s.leadText(t);
    const gap = Math.round((Date.parse(`${t.due}T00:00:00Z`) - Date.parse(`${s.sampleDayOf(t)}T00:00:00Z`)) / 86_400_000);
    assert.equal(lead, gap > 0 ? `${gap} ${gap === 1 ? "day" : "days"} before the deadline` : null, `${t.id} planned ${t.label}: the lead line matches the dates`);
  }
  const next = s.sampleReducer(s.initialSampleState(), { type: "plan", id: "s-export", date: "2026-12-16" });
  assert.equal(next.message, "Planned for Wed 16 · Due Thu 17", "the toolbar note says the plan and the deadline as they are");
});


// ── Slice B: the panel beside the week, phone Day-first, keyboard ──────

const Nav = await load("src/lib/today/today-preview-nav.ts");
const TP = await load("src/lib/task-panel.ts");

await test("Slice B: which view shows: a ?day= link opens that day, a phone opens on today's list, else the week", () => {
  const n = need(Nav, "today-preview-nav");
  const bounds = { start: WEEK, end: "2026-12-20" };
  assert.deepEqual(n.previewView({ dayParam: null, phone: false, phoneWeek: false, todayDate: TODAY }), { mode: "week", day: null }, "desktop: the week");
  assert.deepEqual(n.previewView({ dayParam: null, phone: true, phoneWeek: false, todayDate: TODAY }), { mode: "day", day: TODAY }, "phone: today's list first (today-phone.png)");
  assert.deepEqual(n.previewView({ dayParam: null, phone: true, phoneWeek: true, todayDate: TODAY }), { mode: "week", day: null }, "phone after picking Week: the week");
  assert.deepEqual(n.previewView({ dayParam: "2026-12-19", phone: false, phoneWeek: false, todayDate: TODAY }), { mode: "day", day: "2026-12-19" }, "a direct day link, weekend included");
  assert.deepEqual(n.previewView({ dayParam: "2026-12-19", phone: true, phoneWeek: true, todayDate: TODAY }), { mode: "day", day: "2026-12-19" }, "a day link wins over Week on a phone");
  assert.deepEqual(n.previewView({ dayParam: "2027-01-05", phone: false, phoneWeek: false, todayDate: TODAY, bounds }), { mode: "week", day: null }, "the sample week ignores a day outside it");
  assert.deepEqual(n.previewView({ dayParam: "2027-01-05", phone: true, phoneWeek: false, todayDate: TODAY, bounds }), { mode: "day", day: TODAY }, "and a phone still lands on its today");
  assert.equal(n.dayToOpen(WEEK, TODAY), TODAY, "Day from this week: today");
  assert.equal(n.dayToOpen("2026-12-21", TODAY), "2026-12-21", "Day from another week: its Monday");
  assert.equal(n.previewStepDay("2026-12-18", "next"), "2026-12-19", "› goes on into the weekend");
  assert.equal(n.previewStepDay("2026-12-20", "next"), "2026-12-21", "and across weeks for real tasks");
  assert.equal(n.previewStepDay("2026-12-20", "next", bounds), null, "the sample stops at Sunday");
  assert.equal(n.previewStepDay(WEEK, "prev", bounds), null, "and at Monday");
  assert.equal(n.PREVIEW_PHONE_QUERY, "(max-width: 767px)", "the current board's phone breakpoint");
});

await test("Slice B: with a task open the week becomes grouped rows; keyboard order is the order shown", () => {
  const n = need(Nav, "today-preview-nav");
  assert.equal(n.previewBoardLayout({ mode: "week", panelOpen: false }), "week");
  assert.equal(n.previewBoardLayout({ mode: "week", panelOpen: true }), "grouped", "today-panel.png: grouped rows beside the panel");
  assert.equal(n.previewBoardLayout({ mode: "day", panelOpen: true }), "day", "the Day view stays a list");
  // The order itself is the page's (the panel reads the cards shown, in page order): see "Slice B fix 2" below.
  assert.equal(n.previewTaskOrder, undefined, "no second, unused copy of the order (Codex P2: it had no production caller)");
  const order = ["a", "b", "c"];
  assert.equal(n.cardKeyTarget(order, "a", "ArrowDown"), "b");
  assert.equal(n.cardKeyTarget(order, "b", "ArrowUp"), "a");
  assert.equal(n.cardKeyTarget(order, "c", "ArrowDown"), null, "no wrap at the end");
  assert.equal(n.cardKeyTarget(order, "a", "ArrowUp"), null, "or the start");
  assert.equal(n.cardKeyTarget(order, "a", "ArrowLeft"), null, "only ↑ / ↓");
});

/**
 * The task lists in rendered markup, as the panel reads them from the page: each element carrying
 * data-task-list, with the data-task-open cards inside it in page order and the classes of every
 * element around each card (to apply the page's own show / hide rules).
 */
function taskListsIn(html) {
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  const stack = [];
  const lists = [];
  const attr = (text, name) => text.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null;
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    const [, closing, tag, attrs, selfClosing] = match;
    if (closing) {
      while (stack.length && stack.pop().tag !== tag) {}
      continue;
    }
    const element = { tag, cls: attr(attrs, "class") ?? "" };
    const list = attr(attrs, "data-task-list");
    const card = attr(attrs, "data-task-open");
    if (card !== null) {
      const around = [...stack.map((item) => item.cls), element.cls].join(" ");
      for (const open of stack) if (open.list) open.list.items.push({ id: card, around });
    }
    if (list !== null) {
      element.list = { name: list, cls: element.cls, items: [] };
      lists.push(element.list);
    }
    if (!VOID.has(tag) && !selfClosing) stack.push(element);
  }
  return lists;
}

await test("Slice B fix 2: the panel's ↑ ↓ walk the list on screen (grouped rows, or the week when its columns come back)", async () => {
  const t = need(TP, "task-panel");
  assert.equal(typeof t.inlinePanelOrder, "function", "inlinePanelOrder exists");
  const Board = need(await load("src/components/today-preview/PreviewBoard.tsx"), "PreviewBoard");
  const item = (id, extra = {}) => ({ id, title: `Task ${id}`, project: null, label: null, ticks: null, done: false, canComplete: true, open: false, ...extra });
  const dates = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
  const cards = { "2026-12-14": ["m1"], "2026-12-15": ["t1", "t2"], "2026-12-17": ["th"], "2026-12-18": ["f1", "f2"], "2026-12-19": ["sat"], "2026-12-20": ["sun"] };
  const done = { "2026-12-14": ["m-done"], "2026-12-15": ["t-done"] };
  const days = dates.map((date) => ({
    date,
    head: { heading: "Day", day: Number(date.slice(-2)), tense: date < TODAY ? "past" : date === TODAY ? "today" : "future", openText: null },
    cards: (cards[date] ?? []).map((id) => item(id)),
    done: (done[date] ?? []).map((id) => item(id, { done: true })),
    late: [], history: [], running: [], canAdd: false,
  }));
  const view = { weekStart: WEEK, todayDate: TODAY, tracks: "1fr", days, lane: [{ item: item("lane"), startCol: 1, endCol: 2 }], overdue: [], waiting: [item("f2"), item("w2")], weekLabel: "Dec 14 – 20", isCurrentWeek: true };
  const props = { view, day: TODAY, mode: "week", panelOpen: true, panel: h("aside", { className: "tp-panel" }), expandedDone: new Set(), onDrawer() {}, onMode() {}, onDay() {}, onOpen() {}, onToggleFold() {}, pager: {} };
  const lists = taskListsIn(renderToStaticMarkup(h(Board.PreviewBoard, { ...props, drawer: "waiting" })));
  const index = (cls) => lists.findIndex((list) => list.cls.split(" ").includes(cls));
  const [mini, week, drawer] = [index("btp-mini"), index("btp-weekview"), index("btp-drawer")];
  assert.ok(mini >= 0 && week >= 0 && drawer >= 0, "the grouped rows, the week and the Waiting list are all task lists");
  assert.equal(lists[mini].name, lists[week].name, "the week and its grouped rows are one list under one name (counterparts)");
  // The page's own rule: the grouped rows show while the board is under 900 px, the week's columns from 900 px.
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.btp-layout\[data-layout="grouped"\] \.btp-weekview\s*\{\s*display:\s*none;\s*\}\s*@container btp-work \(min-width: 900px\)\s*\{\s*\.btp-layout\[data-layout="grouped"\] \.btp-weekview\s*\{\s*display:\s*block;\s*\}\s*\.btp-layout\[data-layout="grouped"\] \.btp-mini\s*\{\s*display:\s*none;/);
  const snapshot = (wide) => lists.map((list) => ({ name: list.name, items: list.items.map(({ id, around }) => ({ id, shown: !around.split(" ").includes(wide ? "btp-mini" : "btp-weekview") })) }));
  const narrow = snapshot(false);
  const wide = snapshot(true);
  const grouped = ["lane", "m1", "m-done", "t1", "t2", "t-done", "th", "f1", "f2", "sat", "sun"];
  const weekOrder = ["lane", "m1", "t1", "t2", "t-done", "th", "f1", "f2"];
  assert.deepEqual(narrow[mini].items.map((x) => x.id), grouped, "the grouped rows: every day Mon–Sun, Done rows included");
  assert.deepEqual(wide[week].items.map((x) => x.id), weekOrder, "the week: Mon–Fri; Monday's Done folded; the weekend row has no cards");
  // Week → grouped: opened in the week's columns, which the panel then hides (bd28d5a walked the hidden week).
  const fromWeek = t.inlinePanelOrder(narrow, week, "f2");
  assert.deepEqual(fromWeek, grouped, "opened in the week, the grouped rows on screen are walked");
  assert.equal(t.neighbourTaskId(fromWeek, "f2", "down"), "sat", "Friday → Saturday");
  assert.equal(t.neighbourTaskId(t.inlinePanelOrder(narrow, week, "sun"), "sun", "up"), "sat", "and the weekend both ways");
  assert.equal(t.neighbourTaskId(t.inlinePanelOrder(narrow, week, "t1"), "t1", "up"), "m-done", "earlier Done rows shown by the grouped rows are reached");
  // Grouped → wide week: opened in the grouped rows, then the board widens and the columns come back.
  const fromGrouped = t.inlinePanelOrder(wide, mini, "m1");
  assert.deepEqual(fromGrouped, weekOrder, "opened in the grouped rows, the week on screen is walked");
  assert.equal(t.neighbourTaskId(fromGrouped, "m1", "down"), "t1", "Monday → Tuesday (Monday's folded Done is not on screen)");
  // Queues keep their boundary: Waiting has no counterpart, even for a task that is on the board too.
  assert.deepEqual(t.inlinePanelOrder(narrow, drawer, "f2"), ["f2", "w2"], "opened from Waiting, ↑ ↓ stay in Waiting");
  // The old fallback stays: a task shown nowhere walks the whole list it came from.
  assert.deepEqual(t.inlinePanelOrder(wide, mini, "m-done"), grouped, "no shown copy anywhere: the whole list it was opened in (listOrder)");
  // A link opens with no list: the first list that shows the task (the week at 1920, not the hidden grouped rows).
  assert.deepEqual(t.inlinePanelOrder(wide, null, "th"), weekOrder);
  assert.deepEqual(t.inlinePanelOrder(narrow, null, "th"), grouped);
  assert.equal(t.inlinePanelOrder(narrow, null, "nowhere"), null, "in no list: the caller walks the page, as before");
  // The production caller: the panel beside the week reads the page's lists through inlinePanelOrder; the fixed panel is unchanged.
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /function taskOrder\(taskId: string, listRoot: Element \| null, inline = false\): string\[\] \{\s*const scope = [^\n]+\n\s*if \(inline\) \{[\s\S]*?const order = inlinePanelOrder\(snapshots, opening >= 0 \? opening : null, taskId\);\s*if \(order\) return order;\s*\}\s*let root: Element \| null = listRoot && document\.contains\(listRoot\) \? listRoot : null;/, "inline only; the fixed panel's resolution follows unchanged");
  assert.equal((frame.match(/taskOrder\(taskId, listRootRef\.current, inline\)/g) ?? []).length, 2, "the header arrows and ↑ ↓ both use it");
  assert.match(frame, /if \(inline\) \{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*const context = getOpenContext\(\);\s*if \(context !== openContextRef\.current\) \{\s*openContextRef\.current = context;\s*listRootRef\.current = context\.list;/, "beside the week a card clicked while the panel is open sets the list ↑ ↓ walk");
});

await test("Slice B: the sample panel opens, moves and closes in page memory only", () => {
  const n = need(Nav, "today-preview-nav");
  const closed = n.SAMPLE_PANEL_CLOSED;
  assert.deepEqual(closed, { open: null, openedAt: 0, scrollY: 0 });
  const one = n.samplePanelReducer(closed, { type: "open", id: "s-export", at: 100 });
  assert.deepEqual(one, { open: "s-export", openedAt: 100, scrollY: 0 }, "opening records the moment it slid in");
  assert.equal(n.samplePanelReducer(one, { type: "open", id: "s-export", at: 200 }), one, "the same card again changes nothing");
  assert.deepEqual(n.samplePanelReducer(one, { type: "open", id: "s-form", at: 300 }), { open: "s-form", openedAt: 100, scrollY: 0 }, "another card keeps the panel (no second slide-in)");
  assert.deepEqual(n.samplePanelReducer(one, { type: "close" }), closed);
  assert.equal(n.samplePanelReducer(closed, { type: "close" }), closed);
  assert.equal(n.samplePanelReducer(one, { type: "visible", ids: ["s-export", "s-form"] }), one, "still shown: stays open");
  assert.deepEqual(n.samplePanelReducer(one, { type: "visible", ids: ["s-furnace"] }), closed, "not shown any more (another scope): closes");
});

await test("Slice B: the sample never mounts a real task; its panel is the shared frame with its own body", () => {
  const sample = readIf(`${previewDir}/SampleToday.tsx`) + readIf(`${previewDir}/SampleTaskSheet.tsx`);
  assert.match(sample, /<LocalTaskPanel\b/, "the sample uses the same panel frame (LocalTaskPanel → TaskPanel)");
  assert.doesNotMatch(sample, /TaskPanelBody|useTaskDetail|useTaskPanel|openTask\(|InlineTaskPanel|hrefWithTask|[?&]task=/, "and never the real editor, the URL's task, or the shared opener");
  assert.doesNotMatch(sample, /fetch\(|useTaskMutation|localStorage|document\.cookie/, "no network, storage or cookie");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /\{local \? \(\s*local\.body\(headingRef, closeTask\)\s*\) : \(\s*<TaskPanelBody /, "with `local` the frame renders the page's body, never TaskPanelBody");
  assert.match(frame, /const openTask = local \? local\.onOpen : shared\.openTask;\s*const closeTask = local \? local\.onClose : shared\.closeTask;/, "and opens / closes through the page's own state");
  assert.match(frame, /if \(!local\) document\.cookie = panelCookie\(screen, next\);/, "a sample resize saves nothing");
  assert.match(frame, /data-task-panel=\{local \? undefined : taskId\}/, "no real task id on the sample's panel");
  const provider = read("src/components/tasks/panel/TaskPanelProvider.tsx");
  assert.match(provider, /export function LocalTaskPanel\([\s\S]*?<TaskPanel key="local" taskId=\{itemId\} screen="today" initialWidth=\{width\} initialAuto=\{auto\} onWidthSaved=\{saveWidth\} layout="inline" local=\{local\} \/>/);
  assert.match(provider, /export function LocalTaskPanel\([\s\S]*?const saveWidth = useCallback\(\(next: number, nextAuto\?: boolean\) => saveSample\(\{ width: next, auto: Boolean\(nextAuto\) \}\), \[saveSample\]\);/, "the sample's width stays in page memory (the provider's, fix round b2)");
  assert.doesNotMatch(provider, /document\.cookie|localStorage|sessionStorage/, "the provider writes no cookie or storage for it");
  assert.match(provider, /export function InlineTaskPanel\(\) \{[\s\S]*?const taskId = taskIdFromParams\(params, pathname\);[\s\S]*?if \(!panelDocksInPage\(pathname\)\) return null;\s*if \(!taskId\) return null;/, "the preview's inline panel resolves the task exactly as the host does (none on the sample)");
});

await test("step 3: 'Plan for' on real tasks saves plan_day only (days after the due day off, none on multi-day); Due is read-only until Move due date", async () => {
  const src = readIf("src/components/tasks/panel/PreviewPlanDue.tsx");
  assert.ok(src, "PreviewPlanDue.tsx exists");
  const code = src.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
  assert.doesNotMatch(code, /\bsave\w*\(|update\w*\(|due_at\s*:(?!\s*(?:string|task\.due_at\b))|useTask|[Cc]ascade|method:/, "its only write is the onPlan it is handed");
  assert.match(code, /fetch\(`\/api\/tasks\/\$\{encodeURIComponent\(taskId\)\}\/plan-moves`/, "it reads the plan's history (GET)");
  assert.equal((code.match(/fetch\(/g) ?? []).length, 1, "and that is its only request");
  const Plan = need(await load("src/components/tasks/panel/PreviewPlanDue.tsx"), "PreviewPlanDue");
  const fact = need(DueMod, "ExplicitDueFact");
  const writes = [];
  const todayDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const dueDay = addDays(todayDate, 2);
  const due = h(fact.ExplicitDueFact, { task: { id: "t", due_at: endOf(dueDay) }, disabled: false, onSave: (v) => writes.push(v), onClear: () => writes.push("clear") });
  const html = renderToStaticMarkup(h(Plan.PreviewPlanDue, { task: { id: "t", due_at: endOf(dueDay), start_at: null, plan_day: null, status: "Not Started" }, due, onPlan: (v) => writes.push(v) }));
  assert.match(html, /<label[^>]*>Plan for<\/label><select(?![^>]*disabled)[^>]*>/, "Plan for is a live select");
  assert.match(html, /<option value="" selected="">Not planned · its due day, [A-Z][a-z]{2} \d+<\/option>/, "unplanned: it sits on its due day");
  const options = [...html.matchAll(/<option value="(\d{4}-\d{2}-\d{2})"( disabled="")?>([^<]*)<\/option>/g)];
  assert.equal(options.length, 14, "two weeks of days");
  assert.deepEqual(options.slice(0, 3).map((o) => Boolean(o[2])), [false, false, false], "today through the due day can be picked");
  assert.ok(options.slice(3).every((o) => o[2] && /after it&#x27;s due \(|after it's due \(/.test(o[3])), "every later day is off, with the reason");
  assert.match(html, /<span>Due<\/span><div class="tp-due-explicit"><b>[^<]*<\/b><button[^>]*class="tp-due-move"[^>]*>Move due date<\/button><\/div>/, "Due: the date as text and the labelled Move due date, a separate field");
  assert.doesNotMatch(html, /<input/, "no date box until Move due date is pressed");
  assert.match(html, /never the deadline/, "it says why");
  assert.deepEqual(writes, [], "rendering writes nothing");
  const multi = renderToStaticMarkup(h(Plan.PreviewPlanDue, { task: { id: "t", due_at: endOf(dueDay), start_at: endOf(todayDate), plan_day: null, status: "In Progress" }, due, onPlan: () => {} }));
  assert.doesNotMatch(multi, /Plan for/, "a multi-day task has no Plan for (its start says when work begins)");
  const late = renderToStaticMarkup(h(Plan.PreviewPlanDue, { task: { id: "t", due_at: endOf(addDays(todayDate, -2)), start_at: null, plan_day: null, status: "Planned" }, due, onPlan: () => {} }));
  assert.match(late, /<select[^>]*disabled=""/, "a task past its due day can't be planned (every day is after it)");
  assert.match(late, /past its due date: give it a new due date first/, "and it says to move the due date first");
  const body = read("src/components/tasks/panel/TaskPanelBody.tsx");
  assert.match(body, /\{deadlineMode === "explicit" \? <PreviewPlanDue task=\{task\} due=\{dueControl\} disabled=\{busy\} onPlan=\{planTask\} \/> : null\}/, "the editor shows it only on the preview, and saves plan_day alone (savePlanWithUndo, fix round 1)");
  assert.match(body, /\{deadlineMode === "explicit" \? null : \(\s*<div>\s*<span>Due<\/span>\s*\{dueControl\}/, "and the facts grid drops its Due there (one Due control, not two)");
  assert.match(body, /if \(fieldsStart === "unset"\) \{\s*setFieldsStart\("set"\);\s*if \(deadlineMode === "explicit"\) setFieldsOpen\(false\);\s*\}/, "All fields starts folded on the preview only (set in the first render)");
});

await test("Slice B: the panel sits beside the preview's week (never over it), 37% to start, at most 55%", () => {
  const t = need(TP, "task-panel");
  assert.equal(t.panelDocksInPage("/preview/today"), true);
  assert.equal(t.panelDocksInPage("/preview/today/"), true);
  for (const other of ["/", "/backlog", "/portfolio", "/preview", "/preview/todayx"]) assert.equal(t.panelDocksInPage(other), false, `${other}: the shell's fixed panel as before`);
  assert.equal(t.panelScreenForPath("/preview/today"), "today", "the preview remembers Today's width");
  // Slice C (Slice B follow-up b): one minimum, the panel's own 360 px (was 340 for a drag, 360 for the keys).
  assert.equal(t.inlinePanelCssWidth(null), "max(360px, 37%)", "never picked (automatic): the reference's 37%");
  assert.equal(t.inlinePanelCssWidth(600), "min(600px, 55%)", "picked: that width, never over 55% of the row");
  assert.equal(t.inlinePanelCssWidth(200), "min(360px, 55%)", "and never under 360 px");
  assert.equal(t.clampInlinePanelWidth(900, 1000), 550);
  assert.equal(t.clampInlinePanelWidth(100, 1000), 360);
  assert.equal(t.clampInlinePanelWidth(420, 1000), 420);
  assert.equal(t.inlinePanelMaxWidth(500), 360, "a narrow row still allows the minimum");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /\{inline \? \([\s\S]{0,260}<style dangerouslySetInnerHTML=\{\{ __html: `@media \(min-width:\$\{PANEL_DOCK_MIN_WINDOW\}px\)\{\.tp-panel\[data-layout="inline"\]\{width:\$\{inlinePanelCssWidth\(autoWidth \? null : width\)\} !important\}\}` \}\} \/>\s*\) : \(\s*<style/, "inline: only the panel's own width, no page padding or outline (the page lays the panel out itself)");
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.btp-layout\[data-panel\]\s*\{[^}]*display:\s*flex;/, "board and panel side by side");
  assert.match(css, /\.btp \.tp-panel\[data-layout="inline"\]\s*\{[^}]*position:\s*sticky;/, "the panel scrolls with the page, then sticks");
  const panelCss = read("src/components/tasks/panel/task-panel.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(panelCss, /html:has\(\.tp-panel:not\(\[data-layout="inline"\]\)\) \.tp-reflow\s*\{\s*display:\s*none;/, "below 1024 the sheet is drawn over a page that keeps its place (every other page still hides it)");
  assert.match(css, /\.btp-layout\[data-panel\] > \.btp-workarea\s*\{\s*visibility:\s*hidden;/, "but out of the tab order and the screen reader");
});

await test("Slice B fix 1: the panel's header never slides under the top bar, and the panel never makes the page longer", () => {
  const t = need(TP, "task-panel");
  assert.equal(typeof t.inlinePanelHeight, "function", "inlinePanelHeight exists");
  const H = (input) => t.inlinePanelHeight({ viewport: 900, top: 233, stickyTop: 70, room: 2000, below: 57, ...input });
  // bd28d5a: the height followed the room under the panel's top, so it grew as the page scrolled, became the
  // tallest thing in the row, never stuck, and its title and × went under the top bar (Fable finding 1).
  assert.equal(H({}), 900 - 233 - 12, "at rest: down to 12 px above the window's bottom (Mark done in view)");
  assert.equal(H({ top: 70 }), 900 - 57 - 70, "stuck under the top bar: still short enough that the page's end can't push it under the bar");
  assert.equal(H({ top: 0 }), H({ top: 70 }), "its top is never taken as above where it sticks");
  assert.equal(H({ top: 70, room: 500 }), 500, "never taller than the row is without it (a short week: the page is no longer than the board makes it)");
  for (const [viewport, below] of [[768, 57], [720, 57], [900, 57], [1080, 57], [600, 57], [900, 300]]) {
    for (const room of [400, 700, 1200, 3000]) {
      const height = t.inlinePanelHeight({ viewport, top: 70, stickyTop: 70, room, below });
      if (viewport - below - 70 < t.INLINE_PANEL_MIN_HEIGHT) continue;
      // At the end of the page the row's bottom is `below` above the window's bottom; the panel's bottom can't pass it.
      assert.ok(viewport - below - height >= 70, `${viewport} px window, ${room} px board: at the end of the page the panel starts under the top bar`);
      assert.ok(height <= room, `${viewport} px window, ${room} px board: no taller than the board`);
      assert.ok(70 + height <= viewport - 12, `${viewport} px window: Mark done stays in view while stuck`);
    }
  }
  assert.equal(H({ viewport: 300, top: 70, room: 100 }), t.INLINE_PANEL_MIN_HEIGHT, "a tiny window still shows the header and a few lines");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /panel\.style\.maxHeight = `\$\{height\}px`/, "the inline panel's height comes from inlinePanelHeight");
  assert.match(frame, /const height = inlinePanelHeight\(\{ viewport: window\.innerHeight, top: panel\.getBoundingClientRect\(\)\.top, stickyTop, room, below \}\);/);
  assert.match(frame, /panel\.style\.maxHeight = "0px";\s*panel\.style\.overflow = "hidden";\s*const rect = row\.getBoundingClientRect\(\);\s*room = rect\.height;/, "room is the row measured without the panel");
  assert.doesNotMatch(frame, /window\.innerHeight - top - 12/, "no longer grows with the scroll");
  // Astra (fix round 1): the controls have their own row, as in today-panel.png; the body scrolls below it, never behind it.
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  const topRules = [...css.matchAll(/\.btp \.tp-panel\[data-layout="inline"\] \.tp-top\s*\{([^}]*)\}/g)].map((m) => m[1]).join(";");
  assert.ok(topRules.length > 0, "the inline panel styles its controls row");
  assert.doesNotMatch(topRules, /position:\s*(absolute|fixed|sticky)/, "the controls row is in the panel's flow, above the scrolling body");
  assert.match(topRules, /justify-content:\s*flex-end/, "↑ ↓, Open full page and × at the right of their row");
  assert.doesNotMatch(css, /\.tp-crumb:first-child\s*\{[^}]*padding-right/, "no room reserved beside the controls inside the body any more");
  assert.match(frame, /<div className="tp-top">[\s\S]*?<\/div>\s*\{local \? \(/, "the controls row comes before the body, outside it");
});

await test("Slice B fix 3: a picked width of exactly 500 px is a picked width; the automatic share is its own state", () => {
  const t = need(TP, "task-panel");
  // bd28d5a: inlinePanelCssWidth(500) meant "never picked", so a drag or [ / ] landing on 500 snapped to 37% (Codex P3,
  // Fable 4: at 1490 px the 37% share is 540, [ lands on 500, which showed 540 again: [ never narrowed).
  // (The second argument is bd28d5a's signature, so the fail-before run exercises its "never picked" rule; it is ignored now.)
  assert.equal(t.inlinePanelCssWidth(t.PANEL_DEFAULT_WIDTH.today, "today"), "min(500px, 55%)", "500 picked is 500");
  assert.equal(t.inlinePanelCssWidth(null), "max(360px, 37%)", "the automatic share is null, not a number");
  const row = 1460; // a 1490 px window
  const share = Math.round(row * t.INLINE_PANEL_DEFAULT_SHARE);
  let shown = share;
  const seen = [shown];
  for (let i = 0; i < 6; i += 1) {
    const picked = t.clampInlinePanelWidth(t.nudgePanelWidth(shown, "[", Number.POSITIVE_INFINITY), row);
    const css = t.inlinePanelCssWidth(picked, "today");
    shown = Number(css.match(/min\((\d+)px/)[1]);
    seen.push(shown);
  }
  assert.deepEqual(seen, [540, 500, 460, 420, 380, 360, 360], "each [ narrows the panel until the keys' limit, through 500");
  assert.equal(t.inlineWidthStartsAuto(t.PANEL_DEFAULT_WIDTH.today, "today"), true, "a fresh page with no width picked (or Today's default) starts automatic");
  assert.equal(t.inlineWidthStartsAuto(620, "today"), false, "a width picked on Today is used");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /const \[autoWidth, setAutoWidth\] = useState\(inline && initialAuto\);/, "the panel keeps 'automatic' apart from its width");
  assert.match(frame, /setAutoWidth\(auto\);\s*onWidthSaved\(next, auto\);/, "every save says whether it is automatic (only the double-click is)");
  assert.match(frame, /setWidth\(next\);\s*saveWidth\(next, inline\);\s*\}, \[screen, saveWidth, inline\]\);/, "double-click: back to automatic beside the week");
  assert.match(frame, /if \(inline\) \{\s*setWidth\(latest\);\s*setAutoWidth\(false\);\s*\}/, "a drag starts from the width shown");
  const provider = read("src/components/tasks/panel/TaskPanelProvider.tsx");
  assert.match(provider, /const \[inlineAuto, setInlineAuto\] = useState\(\(\) => inlineWidthStartsAuto\(widths\.today, "today"\)\);/, "the page remembers it while open and closed again");
  assert.match(provider, /if \(screen === "today"\) setInlineAuto\(auto \?\? inlineWidthStartsAuto\(width, "today"\)\);/, "Today's own panel keeps the old reading of its saves");
  assert.match(provider, /initialAuto=\{inlineAuto\} onWidthSaved=\{saveWidth\} layout="inline" \/>/);
  assert.match(provider, /<TaskPanel key=\{screen\} taskId=\{taskId\} screen=\{screen\} initialWidth=\{known\[screen\]\} onWidthSaved=\{saveWidth\} \/>/, "the fixed panel's host is unchanged");
});

await test("Slice B fix 4: the ‹ › buttons of the day and week pickers show their whole focus ring", () => {
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.btp-weekpicker\s*\{[^}]*overflow:\s*hidden;/, "the picker clips its rounded corners (so a ring drawn outside is cut)");
  assert.match(css, /\.btp-weekpicker button:focus-visible\s*\{\s*outline-offset:\s*-2px;\s*\}/, "its buttons draw the ring inside (Fable finding 3)");
});

await test("Slice B fix 5: on phones a long Waiting / Overdue note wraps below the title instead of squeezing it", () => {
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  const narrow = css.match(/@container \(max-width: 630px\) \{\s*\.btp-tbar \.btp-weekpicker[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(narrow, "the narrow (phone) block");
  assert.match(narrow, /\.btp-row\s*\{\s*flex-wrap:\s*wrap;/, "a row may take a second line");
  assert.match(narrow, /\.btp-row > \.btp-title\s*\{\s*min-width:\s*min\(100%, 8rem\);/, "the title keeps at least 8rem, so a long note goes below (Fable finding 2: 7 px at 320)");
});

/**
 * The production TaskPanel run under a small hook and DOM model (no browser): React's hooks in call order, effects
 * after each render, refs attached as React attaches them, and timers, frames, window/document listeners and
 * ResizeObservers held here and fired by the test. The page has the preview's board twice under one list name
 * (week columns and grouped rows), one of them shown at a time; `wide` says which, as the container rule does.
 * Codex's header-order probe (fix round b2), widened to every way the shown list changes with the same task open.
 */
function panelUnderModel({ layout = "inline", taskId = "f2", wide: wideAtStart = true, openedIn = "week" } = {}) {
  const transpile = (s) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const rules = { exports: {} };
  vm.runInNewContext(transpile(read("src/lib/task-panel.ts")), { exports: rules.exports, module: rules, require: createRequire(import.meta.url), URLSearchParams });
  const m = { wide: wideAtStart, opened: null, cookie: "" };
  const hooks = [];
  const pending = [];
  const timers = [];
  const frames = [];
  const winEvents = new Map();
  const docEvents = new Map();
  const observers = [];
  let dirty = false;
  let cursor = 0;
  let tree = null;
  const listen = (map, name, fn) => (map.get(name) ?? map.set(name, new Set()).get(name)).add(fn);
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], (value) => {
        const next = typeof value === "function" ? value(hooks[i]) : value;
        if (!Object.is(next, hooks[i])) {
          hooks[i] = next;
          dirty = true;
        }
      }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { current: initial };
      return hooks[i];
    },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!hooks[i] || !same(hooks[i].deps, deps)) hooks[i] = { fn, deps };
      return hooks[i].fn;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!hooks[i] || !same(hooks[i].deps, deps)) {
        const old = hooks[i];
        hooks[i] = { deps };
        pending.push(() => {
          old?.cleanup?.();
          hooks[i].cleanup = fn();
        });
      }
    },
  };
  // The board: Monday, an earlier Done row (grouped rows only), Friday's two cards, then the weekend (grouped rows only).
  const card = (id, copy) => ({ getAttribute: () => id, getClientRects: () => ((copy === "week") === m.wide ? [{}] : []), querySelector: () => ({ scrollIntoView() {}, closest: () => null }) });
  const weekCards = ["m1", "f1", "f2"].map((id) => card(id, "week"));
  const miniCards = ["m1", "m-done", "f1", "f2", "sat", "sun"].map((id) => card(id, "mini"));
  const list = (cards) => ({ getAttribute: () => "board", querySelectorAll: () => cards, querySelector: () => cards[0], getClientRects: () => [{}] });
  const mini = list(miniCards);
  const week = list(weekCards);
  const scope = { querySelectorAll: (selector) => (selector === "[data-task-list]" ? [mini, week] : [...miniCards, ...weekCards]), querySelector: () => null };
  const context = { list: openedIn === "week" ? week : mini, opener: null, scrollY: 0 };
  const shared = { getOpenContext: () => context, openTask: (id) => (m.opened = id), closeTask() {}, openedHere: () => false };
  const row = { children: [], getBoundingClientRect: () => ({ height: 1400, width: 1880, bottom: 1500, top: 100, right: 1900 }) };
  const board = { getBoundingClientRect: () => ({ height: 1400, width: 1380 }) };
  const panelElement = { style: { removeProperty() {} }, parentElement: row, getBoundingClientRect: () => ({ top: 100, width: 500, right: 1900, bottom: 1000 }), contains: () => false };
  row.children = [board, panelElement];
  const documentModel = {
    body: scope,
    activeElement: null,
    documentElement: { scrollHeight: 1600, classList: { add() {}, remove() {} } },
    contains: () => true,
    querySelector: (selector) => (selector === ".tp-reflow" ? scope : null),
    addEventListener: (name, fn) => listen(docEvents, name, fn),
    removeEventListener: (name, fn) => docEvents.get(name)?.delete(fn),
    set cookie(value) { m.cookie = value; },
    get cookie() { return m.cookie; },
  };
  const windowModel = {
    innerWidth: 1920,
    innerHeight: 1080,
    scrollY: 0,
    addEventListener: (name, fn) => listen(winEvents, name, fn),
    removeEventListener: (name, fn) => winEvents.get(name)?.delete(fn),
    setTimeout: (fn) => timers.push(fn),
    clearTimeout() {},
    requestAnimationFrame: (fn) => frames.push(fn),
    cancelAnimationFrame() {},
    matchMedia: () => ({ matches: false }),
    scrollTo() {},
  };
  class ResizeObserverModel {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      observers.push(this);
    }
    observe(target) { this.targets.add(target); }
    disconnect() { this.targets.clear(); }
  }
  const jsx = (type, props) => ({ type, props });
  const mod = { exports: {} };
  vm.runInNewContext(transpile(read("src/components/tasks/panel/TaskPanel.tsx")), {
    exports: mod.exports,
    module: mod,
    document: documentModel,
    window: windowModel,
    getComputedStyle: () => ({ top: "70px", display: "block" }),
    ResizeObserver: ResizeObserverModel,
    HTMLElement: class {},
    CSS: { escape: (x) => x },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "next/navigation") return { usePathname: () => "/preview/today", useSearchParams: () => new URLSearchParams() };
      if (name.endsWith("/TaskPanelProvider")) return { useTaskPanel: () => shared };
      if (name === "@/lib/task-panel") return rules.exports;
      if (name === "@/lib/explicit-due") return { panelDeadlineMode: () => "explicit" };
      return {};
    },
  });
  const find = (node, test) => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = find(child, test);
        if (found) return found;
      }
      return null;
    }
    if (node.props && test(node.props)) return node;
    return find(node.props?.children, test);
  };
  const props = { taskId, screen: "today", initialWidth: 500, initialAuto: true, onWidthSaved() {}, layout };
  const render = () => {
    do {
      dirty = false;
      cursor = 0;
      tree = mod.exports.TaskPanel(props);
      // As React commits: the panel's own element is attached before effects run.
      const aside = find(tree, (p) => p.className === "tp-panel");
      if (aside?.props.ref) aside.props.ref.current = panelElement;
      while (pending.length) pending.shift()();
    } while (dirty);
  };
  const settle = () => {
    for (let round = 0; round < 5 && (frames.length || timers.length); round += 1) {
      while (frames.length) frames.shift()();
      render();
      while (timers.length) timers.shift()();
      render();
    }
  };
  render();
  settle();
  const button = (label) => find(tree, (p) => p["aria-label"] === label).props;
  const key = (k) => {
    const event = { key: k, target: { tagName: "DIV", isContentEditable: false, closest: () => null }, preventDefault() {} };
    for (const fn of docEvents.get("keydown") ?? []) fn(event);
    render();
  };
  return {
    m,
    windowModel,
    observers,
    resizeListeners: () => winEvents.get("resize")?.size ?? 0,
    settle,
    nextDisabled: () => button("Next task").disabled,
    prevDisabled: () => button("Previous task").disabled,
    clickNext: () => button("Next task").onClick(),
    key,
    /** The window is resized and the board flips between the week and the grouped rows. */
    resizeWindow(width, wide) {
      windowModel.innerWidth = width;
      m.wide = wide;
      for (const fn of winEvents.get("resize") ?? []) fn();
      settle();
    },
    /** Only the board resizes (no window resize, no width set here): what a ResizeObserver on the row sees. */
    boardResized(wide) {
      m.wide = wide;
      for (const observer of observers) if (observer.targets.has(board)) observer.callback([{ target: board }]);
      settle();
    },
    /** Drag the grip to a new width; the container flips as the board narrows. */
    drag(toX, wide) {
      const grip = find(tree, (p) => p.className === "tp-grip").props;
      const gripListeners = new Map();
      const target = { setPointerCapture() {}, addEventListener: (name, fn) => gripListeners.set(name, fn), removeEventListener: (name) => gripListeners.delete(name) };
      grip.onPointerDown({ button: 0, preventDefault() {}, currentTarget: target, pointerId: 1 });
      render();
      gripListeners.get("pointermove")?.({ clientX: toX });
      while (frames.length) frames.shift()();
      render();
      m.wide = wide;
      gripListeners.get("pointerup")?.({});
      render();
      settle();
    },
  };
}

// 0c380e7: the header's order was read when the task changed (and once 400 ms later), so after the board flipped
// between the week and the grouped rows the buttons kept the old list's ends while the arrow keys walked the new
// one (Opus re-check finding 1, Codex Sol P2). One test per way the shown list changes with the same task open.
await test("Slice B fix round b2: window 1920 → 1440 (week → grouped rows): the header's Next turns on and opens Saturday, as ↓ does", () => {
  const a = panelUnderModel();
  assert.equal(a.nextDisabled(), true, "control: in the wide week Friday's last card is the last shown, Next is off");
  a.resizeWindow(1440, false);
  assert.equal(a.nextDisabled(), false, "after the resize the grouped rows show Saturday next: the header's Next is on");
  a.clickNext();
  assert.equal(a.m.opened, "sat", "and clicking it opens Saturday");
  const keys = panelUnderModel();
  keys.resizeWindow(1440, false);
  keys.key("ArrowDown");
  assert.equal(keys.m.opened, "sat", "↓ and the header agree");
});

await test("Slice B fix round b2: window 1440 → 1920 (grouped rows → week): Friday's last card ends the list, the header's Next turns off", () => {
  const b = panelUnderModel({ wide: false, openedIn: "mini" });
  assert.equal(b.nextDisabled(), false, "control: in the grouped rows Saturday follows Friday");
  b.resizeWindow(1920, true);
  assert.equal(b.nextDisabled(), true, "after widening into the week Friday's last card is the last shown: Next is off");
  b.clickNext();
  b.key("ArrowDown");
  assert.equal(b.m.opened, null, "neither the button nor ↓ goes anywhere");
});

await test("Slice B fix round b2: ] and [ change the panel's width and the board flips: the header follows both ways", () => {
  const c = panelUnderModel();
  c.m.wide = false;
  for (let i = 0; i < 3; i += 1) c.key("]");
  c.settle();
  assert.equal(c.nextDisabled(), false, "after ] the header follows the grouped rows (no window resize)");
  c.m.wide = true;
  c.key("[");
  c.settle();
  assert.equal(c.nextDisabled(), true, "after [ the week is back and Friday's last card is the end again");
});

await test("Slice B fix round b2: a grip drag that turns the week into grouped rows turns the header's Next on", () => {
  const d = panelUnderModel();
  d.drag(1200, false);
  assert.equal(d.nextDisabled(), false);
});

await test("Slice B fix round b2: the board's own resize (no window resize, no width picked) is enough, both ways", () => {
  const e = panelUnderModel();
  e.boardResized(false);
  assert.equal(e.nextDisabled(), false, "grouped rows: Saturday next");
  e.boardResized(true);
  assert.equal(e.nextDisabled(), true, "week again: the end");
  assert.equal(e.prevDisabled(), false, "Previous stays on (Friday's first card is before it either way)");
});

await test("Slice B fix round b2: the fixed panel (/) adds no listener or observer for the header order", () => {
  const fixed = panelUnderModel({ layout: "fixed" });
  assert.equal(fixed.resizeListeners(), 1, "one window resize listener, as at 0c380e7 (its maximum width)");
  assert.equal(fixed.observers.length, 0, "no ResizeObserver");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  const effect = frame.match(/\/\/ Beside the preview's week the list on screen changes[\s\S]*?\n  \}, \[inline\]\);/)?.[0] ?? "";
  assert.ok(effect, "the inline panel re-reads the order when the list on screen changes");
  assert.match(effect, /^[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*useEffect\(\(\) => \{\s*if \(!inline\) return;/, "inline only");
});

await test("Slice B fix round b2: in the phone sheet Open full page is a whole 44 px target, like ↑ ↓ ×", () => {
  const css = read(`${previewDir}/today-preview.css`).replace(/\/\*[\s\S]*?\*\//g, "");
  const sheet = css.match(/@media \(max-width: 1023px\) \{[\s\S]*?\n\}/g)?.find((block) => block.includes('.tp-panel[data-layout="inline"] .tp-full')) ?? "";
  assert.ok(sheet, "the preview's phone-sheet block styles Open full page");
  const rules = [...sheet.matchAll(/\.btp \.tp-panel\[data-layout="inline"\] \.tp-full\s*\{([^}]*)\}/g)].map((m) => m[1]).join(";");
  assert.match(rules, /min-height:\s*44px/, "at least 44 px tall (0c380e7: 12 px text + 13 px padding each side = 40)");
  assert.match(rules, /align-items:\s*center/, "its words in the middle of the target");
  assert.match(sheet, /\.btp \.tp-panel\[data-layout="inline"\] \.tp-icon\s*\{\s*width:\s*44px;\s*height:\s*44px;/, "the same height as ↑ ↓ × beside it");
  const shared = read("src/components/tasks/panel/task-panel.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(shared, /\.tp-full\s*\{\s*padding:\s*14px 10px;\s*\}/, "the shared sheet's rule (every other page) is as it was");
});

/** Components under the hook model with their own hooks each (an instance is a mounted component; drop it to unmount). */
function hookRuntime() {
  let dirty = false;
  let current = null;
  const values = new Map();
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const slot = () => [current.hooks, current.cursor++];
  const react = {
    createContext(init) {
      const ctx = { init };
      ctx.Provider = { ctx };
      return ctx;
    },
    useContext: (ctx) => (values.has(ctx) ? values.get(ctx) : ctx.init),
    useState(initial) {
      const [hooks, i] = slot();
      if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], (value) => {
        const next = typeof value === "function" ? value(hooks[i]) : value;
        if (!Object.is(next, hooks[i])) {
          hooks[i] = next;
          dirty = true;
        }
      }];
    },
    useRef(initial) {
      const [hooks, i] = slot();
      if (!(i in hooks)) hooks[i] = { current: initial };
      return hooks[i];
    },
    useCallback(fn, deps) {
      const [hooks, i] = slot();
      if (!hooks[i] || !same(hooks[i].deps, deps)) hooks[i] = { value: fn, deps };
      return hooks[i].value;
    },
    useMemo(fn, deps) {
      const [hooks, i] = slot();
      if (!hooks[i] || !same(hooks[i].deps, deps)) hooks[i] = { value: fn(), deps };
      return hooks[i].value;
    },
    useEffect(fn, deps) {
      const [hooks, i] = slot();
      const instance = current;
      if (!hooks[i] || !same(hooks[i].deps, deps)) {
        const old = hooks[i];
        hooks[i] = { deps };
        instance.pending.push(() => {
          old?.cleanup?.();
          hooks[i].cleanup = fn();
        });
      }
    },
    Suspense: "Suspense",
  };
  const mount = (component, props) => {
    const instance = { hooks: [], pending: [], cursor: 0, tree: null };
    instance.render = () => {
      current = instance;
      instance.cursor = 0;
      instance.tree = component(props);
      current = null;
      while (instance.pending.length) instance.pending.shift()();
      return instance.tree;
    };
    instance.render();
    return instance;
  };
  return { react, values, mount, takeDirty: () => [dirty, (dirty = false)][0] };
}

await test("Slice B fix round b2: the sample panel keeps a picked width when it is closed and opened again (page memory, no cookie)", () => {
  const transpile = (s) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const rules = { exports: {} };
  vm.runInNewContext(transpile(read("src/lib/task-panel.ts")), { exports: rules.exports, module: rules, require: createRequire(import.meta.url), URLSearchParams });
  const rt = hookRuntime();
  const mod = { exports: {} };
  const cookies = [];
  const jsx = (type, props) => ({ type, props });
  vm.runInNewContext(transpile(read("src/components/tasks/panel/TaskPanelProvider.tsx")), {
    exports: mod.exports,
    module: mod,
    document: { addEventListener() {}, removeEventListener() {}, set cookie(v) { cookies.push(v); } },
    window: { setTimeout: () => 0, clearTimeout() {}, location: { pathname: "/preview/today", search: "?sample=1", hash: "" } },
    require(name) {
      if (name === "react") return rt.react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "next/navigation") return { useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => "/preview/today", useSearchParams: () => new URLSearchParams("sample=1") };
      if (name.endsWith("/TaskPanel")) return { TaskPanel: "TaskPanel" };
      if (name === "@/lib/task-panel") return rules.exports;
      return {};
    },
  });
  const find = (node, test) => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) return node.map((child) => find(child, test)).find(Boolean) ?? null;
    if (test(node)) return node;
    return find(node.props?.children, test);
  };
  for (const [stored, picks, expected] of [
    [540, [[420, false]], { width: 420, auto: false }],
    [500, [[500, false]], { width: 500, auto: false }],
    [500, [[620, false], [500, true]], { width: 500, auto: true }],
  ]) {
    const provider = rt.mount(mod.exports.TaskPanelProvider, { widths: { today: stored, tasks: 660, other: 560 }, children: null });
    // The provider's widths context, given to what renders under it (as React does).
    const provide = () => {
      for (const node of [provider.tree, provider.tree.props.children]) if (node?.type?.ctx) rt.values.set(node.type.ctx, node.props.value);
    };
    provide();
    const widthsCtx = provider.tree.props.children.type.ctx;
    const before = rt.values.get(widthsCtx);
    const open = () => find(rt.mount(mod.exports.LocalTaskPanel, { itemId: "s-export", local: {} }).tree, (n) => n.type === "TaskPanel").props;
    let panel = open();
    for (const [width, auto] of picks) {
      panel.onWidthSaved(width, auto);
      if (rt.takeDirty()) provider.render();
      provide();
      panel = open(); // the sample re-renders (or the panel was closed): read what it is given now
    }
    // Closed (the LocalTaskPanel unmounts with the panel) and opened again on another card: a fresh mount.
    const reopened = open();
    const label = `stored ${stored}, picked ${JSON.stringify(picks)}`;
    assert.equal(reopened.initialWidth, expected.width, `${label}: opened again at the picked width (0c380e7: back to ${stored})`);
    assert.equal(reopened.initialAuto, expected.auto, `${label}: and on the automatic share only if that was picked`);
    const after = rt.values.get(widthsCtx);
    assert.deepEqual(after.known, before.known, `${label}: the real panel's remembered widths are untouched`);
    assert.equal(after.inlineAuto, before.inlineAuto, `${label}: and so is the real panel's automatic share`);
  }
  assert.deepEqual(cookies, [], "no cookie is written");
});

await test("Slice B follow-ups: Undo stays in reach, the Start date's Clear says so, Move due date sits on one line", async () => {
  const sample = readIf(`${previewDir}/SampleToday.tsx`);
  assert.match(sample, /notice=\{noticeNode\("panel"\)\}/, "(a) the sample panel repeats the toolbar's note with its Undo");
  const Field = need(await load("src/components/ui/DateField.tsx"), "DateField");
  const field = (props) => renderToStaticMarkup(h(Field.DateField, { value: "2026-12-14", onChange: () => {}, label: "Start", chips: false, readBack: false, ...props }));
  assert.match(field({}), /aria-label="Start: clear"[^>]*>Clear<\/button>/, "the default chip is exactly as before (the current board)");
  assert.match(field({ clearText: "Clear start date" }), /aria-label="Clear start date"[^>]*>Clear start date<\/button>/, "(b) labelled when asked");
  const meta = read("src/components/tasks/TaskMetaEditor.tsx");
  assert.match(meta, /label="Start"[\s\S]{0,200}clearText=\{lockDue \? "Clear start date" : undefined\}/, "the preview's editor asks for it (lockDue = the preview)");
  const css = read("src/components/tasks/panel/task-panel.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(css, /\.tp-due-explicit\[role="group"\] \.tp-date\s*\{\s*flex:\s*1 1 100%;/, "(c) the date box takes its own line");
  assert.match(css, /\.tp-due-explicit\[role="group"\]\s*\{[^}]*row-gap:\s*0;/, "and the three buttons share the next, no tall gap");
});

await test("Slice B: grouped rows render beside the panel, the open row is marked in words too, and the toolbar has ‹ day ›", async () => {
  const Board = need(await load("src/components/today-preview/PreviewBoard.tsx"), "PreviewBoard");
  const item = (id, extra = {}) => ({ id, title: `Task ${id}`, project: null, label: null, ticks: null, done: false, canComplete: true, open: false, ...extra });
  const head = (date, tense) => ({ heading: "Day", day: Number(date.slice(-2)), tense, openText: null });
  const days = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"].map((date, i) => ({
    date, head: head(date, i < 1 ? "past" : i === 1 ? "today" : "future"), cards: i === 1 ? [item("a"), item("b", { open: true })] : i === 3 ? [item("c")] : [], done: [], late: [], history: [], running: [], canAdd: false,
  }));
  const view = { weekStart: WEEK, todayDate: TODAY, tracks: "1fr", days, lane: [], overdue: [], waiting: [], weekLabel: "Dec 14 – 20", isCurrentWeek: true };
  const props = { view, day: TODAY, drawer: null, expandedDone: new Set(), onDrawer() {}, onMode() {}, onDay() {}, onOpen() {}, onToggleFold() {}, pager: {} };
  const open = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", panelOpen: true, panel: h("aside", { className: "tp-panel" }) }));
  assert.match(open, /class="btp-layout" data-layout="grouped" data-panel=""/);
  assert.match(open, /<div class="btp-mini" data-task-list="board">/, "grouped rows");
  assert.match(open, /Tuesday 15<span class="btp-mini-today"> · Today<\/span>/, "day headings, today said in words");
  const mini = open.slice(open.indexOf('class="btp-mini"'), open.indexOf('class="btp-weekview"'));
  assert.doesNotMatch(mini, /Wednesday 16/, "empty days are left out of the grouped rows");
  assert.match(open, /aria-current="true">Task b<span class="btp-sr"> \(open in the panel\)<\/span>/, "the open row says so without colour");
  assert.match(open, /<\/div><aside class="tp-panel"><\/aside><\/div>/, "the panel sits beside the board, inside the layout row");
  const closed = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", panelOpen: false }));
  assert.doesNotMatch(closed, /btp-mini|data-panel/, "closed: the week as in Slice A");
  const dayHtml = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "day", panelOpen: false, dayNav: { onPrev() {}, onNext() {} } }));
  assert.match(dayHtml, /role="group" aria-label="Day"><button type="button" aria-label="Previous day">[\s\S]*?Tue 15[\s\S]*?aria-label="Next day"/, "Day view: ‹ Tue 15 › in the toolbar (today-phone.png)");
  assert.match(dayHtml, /aria-label="Tuesday 15, today"/, "the strip names today in words");
});


// ══ Slice C: quick add, checklist progress, return to place, one editor, follow-ups ══════════════

const Create = await load("src/lib/task-create.ts");
const Dates = await load("src/components/utils/dates.ts");
const APPS = [{ id: "app-other", name: "Epic" }, { id: "app-admin", name: "Admin" }];

await test("Slice C: quick add sends the New Task form's own request with the board's day defaults, and never a plan", () => {
  const c = need(Create, "task-create");
  const endOfDay = need(Dates, "dates").localDateInputToEndOfDayIso("2026-12-16");
  const expected = (tags, app) => ({
    title: "Call the vendor",
    description: null,
    implementation_id: app,
    sprint_id: null,
    estimated_minutes: 30,
    estimate_source: "manual",
    due_at: endOfDay,
    status: "Backlog",
    blocker: false,
    needs_review: false,
    task_type: "Task",
    waiting_on: null,
    tags,
    source_type: "Manual",
  });
  // What dac9338's TaskCreateForm posted for a board day add with only the name typed, per scope.
  assert.deepEqual(c.quickAddTaskBody({ title: "  Call the vendor ", dueDate: "2026-12-16", scope: "work", implementations: APPS }), expected([], "app-admin"), "Work: no tags, the Admin application");
  assert.deepEqual(c.quickAddTaskBody({ title: "Call the vendor", dueDate: "2026-12-16", scope: "all", implementations: APPS }), expected([], "app-admin"), "All: the same as Work (the board's form)");
  assert.deepEqual(c.quickAddTaskBody({ title: "Call the vendor", dueDate: "2026-12-16", scope: "personal", implementations: APPS }), expected(["personal"], null), "Personal: the personal tag, no application");
  assert.deepEqual(c.quickAddTaskBody({ title: "Call the vendor", dueDate: "2026-12-16", scope: "work", implementations: [] }), expected([], null), "no Admin application: none (as the form)");
  // The same builder the form itself uses, so the two can never drift apart.
  const draft = { ...c.initialManualTaskDraft(false, APPS, "2026-12-16", false), title: "Call the vendor" };
  assert.deepEqual(c.manualTaskCreateBody(draft, []), c.quickAddTaskBody({ title: "Call the vendor", dueDate: "2026-12-16", scope: "work", implementations: APPS }));
  const body = c.quickAddTaskBody({ title: "x", dueDate: "2026-12-16", scope: "work", implementations: APPS });
  assert.deepEqual(Object.keys(body).filter((key) => /plan/i.test(key) || key === "start_at"), [], "no plan (or start) field: the create path only sets a due date");
  const form = read("src/components/tasks/TaskCreateForm.tsx");
  assert.match(form, /const createdTask = await postManualTask\(manualTaskCreateBody\(draft, defaultTags\)\);/, "the New Task form posts through the shared builder and create call");
  assert.match(form, /const createInitialDraft = initialManualTaskDraft;/, "and starts from the shared defaults");
  const client = read("src/lib/tasks-client.ts");
  assert.match(client, /export async function postManualTask\([\s\S]{0,200}doFetch\("\/api\/tasks", \{\s*method: "POST"/, "one create call: POST /api/tasks");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /await postManualTask\(quickAddTaskBody\(\{ title, dueDate: date, scope: mode, implementations: options \}\)\)/, "the preview's quick add uses that same call and builder, with the page's scope");
  assert.match(real, /const options = mode === "personal" \? \[\] : await ensureImplementations\(\);/, "it waits for the applications list (the Admin default) outside Personal and never posts without it");
  assert.doesNotMatch(real, /fetch\("\/api\/tasks"/, "no create request of its own");
});

await test("Slice C: the quick add line says what it sets (\"Due Wed 16\"), never \"Plan for\"; Enter adds, Esc cancels", async () => {
  const n = need(Nav, "today-preview-nav");
  assert.equal(n.quickAddDueText("2026-12-16"), "Due Wed 16");
  assert.equal(n.quickAddDueText("2026-12-19"), "Due Sat 19");
  assert.equal(n.canQuickAdd("2026-12-15", "2026-12-15"), true, "today");
  assert.equal(n.canQuickAdd("2026-12-19", "2026-12-15"), true, "a later day, the weekend too");
  assert.equal(n.canQuickAdd("2026-12-14", "2026-12-15"), false, "not an earlier day (as the board's + add)");
  const Row = need(await load(`${previewDir}/PreviewQuickAdd.tsx`), "PreviewQuickAdd");
  const html = renderToStaticMarkup(h(Row.QuickAddRow, { date: "2026-12-16", onSubmit: () => true, onCancel() {} }));
  assert.match(html, /<span class="btp-qadd-due">Due Wed 16<\/span>/, "the line names the due date");
  assert.match(html, /New task, due Wednesday 16/, "and the box's name says it too");
  assert.match(html, /Enter adds · Esc cancels/);
  assert.doesNotMatch(html, /Plan/i, "never Plan for");
  const sampleHtml = renderToStaticMarkup(h(Row.QuickAddRow, { date: "2026-12-16", sample: true, onSubmit: () => true, onCancel() {} }));
  assert.match(sampleHtml, /sample, nothing is saved/, "the sample's line is labelled");
  const src = read(`${previewDir}/PreviewQuickAdd.tsx`);
  assert.match(src, /event\.key === "Escape"[\s\S]{0,120}onCancel\("escape"\)/, "Esc cancels");
  assert.match(src, /onSubmit=\{\(event\) => \{\s*event\.preventDefault\(\);\s*void submit\(\);/, "Enter submits the form (no page reload)");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /setQuick\(null\);\s*\}\);\s*focusAddControl\(date\);/, "after an add the line closes and focus goes back to the day's add control");
  assert.match(real, /if \(reason === "escape"\) focusAddControl\(date\);/, "after Esc too");
  assert.match(real, /setTasks\(\(current\) => \[task, \.\.\.current\.filter/, "the new card shows at once, no reload");
  assert.match(real, /action: \{ label: "Undo", onClick: \(\) => undoQuickAdd\(task\) \}/, "and Undo is offered");
  assert.match(real, /await deleteTaskRequest\(task\.id\);/, "Undo deletes it through the panel's own Delete request");
});

await test("Slice C: every day offers quick add on the board (columns, weekend, Day view) and the open line replaces its add", async () => {
  const Board = need(await load(`${previewDir}/PreviewBoard.tsx`), "PreviewBoard");
  const head = (date, tense) => ({ heading: "Day", day: Number(date.slice(-2)), tense, openText: null });
  const dates = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
  const days = dates.map((date, i) => ({ date, head: head(date, i < 1 ? "past" : i === 1 ? "today" : "future"), cards: [], done: [], late: [], history: [], running: [], canAdd: i >= 1 }));
  const view = { weekStart: WEEK, todayDate: TODAY, tracks: "1fr", days, lane: [], overdue: [], waiting: [], weekLabel: "Dec 14 – 20", isCurrentWeek: true };
  const quick = (date) => ({ date, onOpen() {}, onSubmit: () => true, onCancel() {} });
  const props = { view, day: TODAY, drawer: null, expandedDone: new Set(), onDrawer() {}, onMode() {}, onDay() {}, onOpen() {}, onToggleFold() {}, pager: {}, panelOpen: false };
  const week = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", quickAdd: quick(null) }));
  for (const date of dates.slice(1, 5)) assert.match(week, new RegExp(`data-add-day="${date}"`), `${date}: Add task in its column`);
  assert.doesNotMatch(week, /data-add-day="2026-12-14"/, "no add on an earlier day");
  assert.match(week, /class="btp-wkadd" data-add-day="2026-12-19"[^>]*aria-label="Add task for Saturday 19"/, "the weekend has its own small add");
  assert.match(week, /data-add-day="2026-12-20"/);
  const open = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", quickAdd: quick("2026-12-16") }));
  assert.match(open, /<form class="btp-qadd" data-add-form="2026-12-16">/, "the open line sits in Wednesday's column");
  assert.doesNotMatch(open, /<button[^>]*data-add-day="2026-12-16"/, "in place of its Add task");
  const weekend = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", quickAdd: quick("2026-12-19") }));
  assert.match(weekend, /<\/div><form class="btp-qadd" data-add-form="2026-12-19">/, "a weekend day's line opens under the weekend row");
  const day = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "day", day: "2026-12-17", quickAdd: quick(null) }));
  assert.match(day, /data-add-day="2026-12-17"/, "phone Day: Add task under the day's list");
  assert.match(day, /<div data-day="2026-12-17">/, "the day list says which day it is (focus returns there)");
  assert.match(week, /class="btp-col" data-day="2026-12-16"/, "columns say their day");
  assert.match(week, /class="btp-dh" data-day-head="2026-12-16"/, "and their heading is the day's own control");
});

await test("Slice C: the sample week's quick add stays in page memory (labelled, with Undo) and never writes", () => {
  const s = need(S, "today-preview-sample");
  const start = s.initialSampleState();
  const added = s.sampleReducer(start, { type: "add", title: "Water the plants", date: "2026-12-16", scope: "personal", id: "s-new-1" });
  const task = added.tasks.find((t) => t.id === "s-new-1");
  assert.ok(task, "added to the fixture");
  assert.deepEqual([task.title, task.plan, task.due, task.scope, task.done, task.waiting], ["Water the plants", "2026-12-16", "2026-12-16", "personal", null, false], "due (and shown) on that day, in the page's scope");
  assert.equal(added.message, "Added to the sample · Due Wed 16 · nothing is saved", "labelled");
  assert.equal(s.sampleReducer(added, { type: "undo" }).tasks.some((t) => t.id === "s-new-1"), false, "Undo takes it away");
  assert.equal(s.sampleReducer(start, { type: "add", title: "  ", date: "2026-12-16", scope: "work", id: "s-new-2" }), start, "an empty name adds nothing");
  assert.equal(s.sampleReducer(start, { type: "add", title: "Late", date: "2026-12-14", scope: "work", id: "s-new-3" }), start, "nor an earlier day");
  assert.equal(s.sampleReducer(start, { type: "add", title: "x", date: "2026-12-16", scope: "all", id: "s-new-4" }).tasks.at(-1).scope, "work", "All adds a work task (as the real form)");
  const sample = read(`${previewDir}/SampleToday.tsx`);
  assert.match(sample, /dispatch\(\{ type: "add", title, date, scope: mode, id: `s-new-\$\{addCount\.current\}` \}\)/, "the sample's quick add dispatches to the local reducer");
  assert.match(sample, /sample: true,/, "and its line is the labelled sample one");
  assert.doesNotMatch(sample, /postManualTask|deleteTaskRequest|quickAddTaskBody|fetch\(|useTaskMutation|useTaskPanel\b/, "no request, no real task");
});

await test("Slice C: real checklist progress on cards and rows, only with checklist items; long lists capped at 8 ticks", async () => {
  const p = need(P, "today-preview");
  const rows = (done, total) => Array.from({ length: total }, (_, i) => ({ is_done: i < done }));
  assert.equal(p.progressTicks([]), null, "no items: nothing (no fake progress)");
  assert.deepEqual(p.progressTicks(rows(3, 5)), { ticks: [true, true, true, false, false], text: "3/5", label: "3 of 5 checklist items done" });
  const filled = (done, total) => p.progressTicks(rows(done, total)).ticks.filter(Boolean).length;
  assert.equal(p.progressTicks(rows(1, 20)).ticks.length, 8, "a long list draws 8 ticks");
  assert.equal(filled(0, 20), 0, "none done: none filled");
  assert.equal(filled(1, 20), 1, "1 of 20 still shows a tick (round would show none)");
  assert.equal(filled(10, 20), 4, "half: half");
  assert.equal(filled(19, 20), 7, "19 of 20 is not drawn as finished");
  assert.equal(filled(20, 20), 8, "only a finished list fills every tick");
  assert.equal(p.progressTicks(rows(1, 20)).text, "1/20", "the count is always the real done/total");
  const mod = need(CardMod, "PreviewCard");
  const item = (ticks) => ({ id: "t1", title: "Check the export", project: null, label: null, ticks, done: false, canComplete: true, open: false });
  const withTicks = renderToStaticMarkup(h(mod.PreviewRow, { item: item(p.progressTicks(rows(3, 5))), onOpen() {} }));
  assert.match(withTicks, /class="btp-ticks" data-in-row="" role="img" aria-label="3 of 5 checklist items done"/, "a row (phone Day, grouped rows) shows the ticks too");
  assert.match(withTicks, /<span aria-hidden="true">3\/5<\/span>/);
  assert.doesNotMatch(renderToStaticMarkup(h(mod.PreviewRow, { item: item(null), onOpen() {} })), /btp-ticks/, "and nothing without a checklist");
  assert.match(renderToStaticMarkup(h(mod.PreviewCard, { item: item(p.progressTicks(rows(3, 5))), onOpen() {} })), /class="btp-ticks" role="img"/, "cards as before");
});

await test("Slice C: a tick in the panel moves the card's ticks at once (the panel tells the page its rows)", () => {
  const n = need(Nav, "today-preview-nav");
  const tasks = [{ id: "a", checklist_rows: [{ is_done: false, unit_count: null }] }, { id: "b" }];
  const next = n.withChecklistRows(tasks, "a", [{ is_done: true, unit_count: null }, { is_done: false }]);
  assert.deepEqual(next[0].checklist_rows, [{ is_done: true, unit_count: null }, { is_done: false, unit_count: null }], "the open task's rows are the panel's");
  assert.equal(next[1], tasks[1], "others untouched");
  assert.equal(n.withChecklistRows(tasks, "zzz", []), tasks, "a task the page doesn't show: the same array");
  const body = read("src/components/tasks/panel/TaskPanelBody.tsx");
  assert.match(body, /useEffect\(\(\) => \{\s*if \(!checklistTouched\.current\) return;\s*emitChecklistChanged\(\s*taskId,\s*detail\.checklist\.map/, "after a change made here the panel sends the checklist as it stands (the optimistic tick, or its revert)");
  for (const action of ["toggleChecklistItem", "addChecklistItem", "updateChecklistItem", "deleteChecklistItem"]) {
    assert.match(body, new RegExp(`touchChecklist\\(\\);\\s*void detail\\.${action}\\(`), `${action} marks the checklist changed`);
  }
  const provider = read("src/components/tasks/panel/TaskPanelProvider.tsx");
  assert.match(provider, /emitChecklistChanged: \(taskId, rows\) => \{\s*listeners\.current\.forEach\(\(listener\) => listener\.onChecklistChanged\?\.\(taskId, rows\)\);/, "the provider passes it to the page");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /onChecklistChanged: \(taskId, rows\) =>\s*applyLists\(\(lists\) => \(\{ tasks: withChecklistRows\(lists\.tasks, taskId, rows\)/, "the preview redraws the card's ticks from them");
  assert.match(read("src/lib/today/queries.ts"), /checklist_rows:task_checklist_items\(is_done, unit_count\)/, "and a reload reads the same rows (the board's read)");
});

await test("Slice C: the board follows panel saves at once (moved due date, Done, deleted, reopened)", () => {
  const n = need(Nav, "today-preview-nav");
  const lists = { tasks: [{ id: "a", status: "Planned", due_at: "2026-12-16T04:59:59.999Z" }, { id: "b", status: "Planned" }], waiting: [{ id: "w", status: "Blocked/Waiting" }], done: [{ id: "d", status: "Done", finished_at: "x" }] };
  const now = "2026-12-15T15:00:00.000Z";
  assert.equal(n.listsAfterPanelSave(lists, "a", { due_at: "2026-12-24T04:59:59.999Z" }, now).tasks[0].due_at, "2026-12-24T04:59:59.999Z", "a new due date moves the card");
  const done = n.listsAfterPanelSave(lists, "a", { status: "Done" }, now);
  assert.deepEqual([done.tasks.map((t) => t.id), done.done.map((t) => [t.id, t.finished_at])], [["b"], [["d", "x"], ["a", now]]], "Done: a done line on today");
  assert.deepEqual(n.listsAfterPanelSave(lists, "a", { status: "Parked" }, now).tasks.map((t) => t.id), ["b"], "Parked leaves the board");
  assert.deepEqual(n.listsAfterPanelSave(lists, "d", { status: "Planned" }, now).tasks.map((t) => t.id), ["d", "a", "b"], "a reopened done line is open again");
  assert.equal(n.listsAfterPanelSave(lists, "zzz", { status: "Done" }, now), lists, "a task the page doesn't hold: unchanged");
  assert.deepEqual(n.listsWithoutTask(lists, "w").waiting, [], "deleted: gone at once");
  assert.equal(n.listsAfterDateChanges(lists, [{ task_id: "b", due_at: "2026-12-18T04:59:59.999Z" }]).tasks[1].due_at, "2026-12-18T04:59:59.999Z", "cascade moves and their Undo");
  assert.equal(n.listsAfterDateChanges(lists, [{ task_id: "zzz", due_at: null }]), lists);
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /useTaskPanelEvents\(\{\s*onTaskUpdated: \(taskId, updates\) => applyLists\(\(lists\) => listsAfterPanelSave\(/, "the preview listens");
  assert.match(real, /onTaskDeleted: \(taskId\) => applyLists\(\(lists\) => listsWithoutTask\(lists, taskId\)\)/);
  assert.match(real, /onDatesChanged: \(changes\) => applyLists\(\(lists\) => listsAfterDateChanges\(lists, changes\)\)/);
});

await test("Slice C: closing the panel returns focus to the last card shown, else its day, else where it was opened from", () => {
  const t = need(TP, "task-panel");
  const base = { taskId: "b", cardShown: true, day: "2026-12-16", addShown: true, dayShown: true, openerShown: true };
  assert.deepEqual(t.inlineReturnTarget(base), { kind: "card", taskId: "b" }, "the card of the task shown last");
  assert.deepEqual(t.inlineReturnTarget({ ...base, cardShown: false }), { kind: "add", date: "2026-12-16" }, "card gone (deleted, moved off the week): its day's add control");
  assert.deepEqual(t.inlineReturnTarget({ ...base, cardShown: false, addShown: false }), { kind: "day", date: "2026-12-16" }, "an earlier day has no add: its heading");
  assert.deepEqual(t.inlineReturnTarget({ ...base, cardShown: false, day: null }), { kind: "opener" }, "never on the week (search, a link to another week): the control it came from");
  assert.deepEqual(t.inlineReturnTarget({ ...base, cardShown: false, day: null, openerShown: false }), { kind: "none" });
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /if \(inline\) \{[\s\S]{0,700}window\.requestAnimationFrame\(\(\) => \{\s*\/\/[^\n]*\n\s*if \(document\.querySelector\("\.tp-panel"\)\) return;\s*if \(animate\) window\.scrollTo\(0, scrollY\);\s*const target = inlineReturnElement\(taskIdRef\.current, dayRef\.current, opener, queueRef\.current\);/, "inline: page back where it was, then the LAST task's target (after ↑ ↓ / Next), not the first opener");
  assert.match(frame, /if \(inline\) \{\s*dayRef\.current = cardDay\(taskId\);\s*queueRef\.current = cardQueue\(taskId\);/, "the day is read when each task shows (kept for a card that later goes)");
  assert.match(frame, /\/\/ Phone: the page was hidden under the sheet[\s\S]{0,260}if \(opener && document\.contains\(opener\)\) opener\.focus\(\{ preventScroll: true \}\);/, "the fixed panel (/) is exactly as before");
});

await test("Slice C: search opens the task in the preview's own panel, in place, and an older card click doesn't take over", () => {
  const top = read("src/components/layout/TopBar.tsx");
  assert.match(top, /const openTaskFromSearch = useCallback\(\(taskId: string\) => openTask\(taskId\), \[openTask\]\);/, "a task picked in search opens in the panel on the page you're on");
  assert.match(read("src/components/layout/UniversalSearchPalette.tsx"), /if \(result\.entity === "task" && result\.recordId\) \{\s*onOpenTask\(result\.recordId\);/);
  const t = need(TP, "task-panel");
  assert.equal(t.hrefWithTask("/preview/today", "?mode=personal&day=2026-12-16", "11111111-1111-4111-8111-111111111111"), "/preview/today?mode=personal&day=2026-12-16&task=11111111-1111-4111-8111-111111111111", "the same page, its scope and day kept");
  assert.equal(t.panelDocksInPage("/preview/today"), true, "where the page draws the panel beside its week (InlineTaskPanel), not the shell's");
  const provider = read("src/components/tasks/panel/TaskPanelProvider.tsx");
  assert.match(provider, /cardId: card\.getAttribute\("data-task-open"\),/, "a card click records which task it was for");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /const fresh = !inline \|\| !context\.cardId \|\| context\.cardId === taskId;\s*openContextRef\.current = context;\s*listRootRef\.current = fresh \? context\.list : null;/, "beside the week, an older click (another task) gives neither its list nor its opener to a panel opened from search");
});

await test("Slice C follow-up (a): a cascade Undo with the panel open shows the restored date at once (/ and the preview)", () => {
  const t = need(TP, "task-panel");
  assert.deepEqual(t.ownDateChange([{ task_id: "x", due_at: "a" }, { task_id: "me", due_at: "2026-12-17T04:59:59.999Z" }], "me"), { due_at: "2026-12-17T04:59:59.999Z" }, "the open task's own date among the changes");
  assert.deepEqual(t.ownDateChange([{ task_id: "me", due_at: "a" }, { task_id: "me", due_at: null }], "me"), { due_at: null }, "the last one wins; a cleared date counts");
  assert.equal(t.ownDateChange([{ task_id: "x", due_at: "a" }], "me"), null, "only other tasks: nothing for the panel");
  const body = read("src/components/tasks/panel/TaskPanelBody.tsx");
  assert.match(body, /useTaskPanelEvents\(\{\s*onDatesChanged: \(changes\) => \{\s*const own = ownDateChange\(changes, taskId\);\s*if \(!own\) return;\s*setTask\(\(current\) => \(current && current\.id === taskId \? \{ \.\.\.current, due_at: own\.due_at \} : current\)\);\s*setReloadKey\(\(key\) => key \+ 1\);/, "the panel's body hears date changes (the toast's Undo) and shows its own at once, then reads the task again");
  assert.match(body, /\}, \[taskId, loadCommitments, reloadKey\]\);/, "the read runs again for that");
  const cascade = read("src/components/tasks/DateCascadeProvider.tsx");
  assert.match(cascade, /report\(datesChangedBy\(\{\s*restored: result\.reply\.cascade\?\.restored,\s*root: result\.reply\.root\.restored\s*\? result\.reply\.plan\s*\? \{ task_id: session\.request\.taskId, due_at: result\.reply\.root\.due_at, plan_day: result\.reply\.plan\.plan_day \}\s*: \{ task_id: session\.request\.taskId, due_at: result\.reply\.root\.due_at \}\s*: null,/, "Undo reports the task's own restored date (and the plan it put back, fix round 1)");
  assert.match(read("src/hooks/useTaskDetail.ts"), /onDatesChanged: \(changes\) => \{\s*onDatesChanged\?\.\(changes\);/, "through the panel's date changes (emitDatesChanged)");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /<TaskPanelBody key=\{taskId\} taskId=\{taskId\} headingRef=\{headingRef\} onClose=\{closeTask\} deadlineMode=\{panelDeadlineMode\(pathname\)\} \/>/, "one body for both layouts: / (inline Due box) and the preview (Move due date)");
});

await test("Slice C follow-up (b): the panel beside the week has one minimum width, 360 px, for drag, keys and the grip", () => {
  const t = need(TP, "task-panel");
  assert.equal(t.INLINE_PANEL_MIN_WIDTH, t.PANEL_MIN_WIDTH, "one minimum");
  assert.equal(t.INLINE_PANEL_MIN_WIDTH, 360);
  const row = 1000;
  assert.equal(t.clampInlinePanelWidth(300, row), 360, "a drag stops at 360");
  assert.equal(t.clampInlinePanelWidth(t.nudgePanelWidth(380, "[", Number.POSITIVE_INFINITY), row), 360, "[ stops at 360");
  assert.match(t.panelCookie("today", t.clampInlinePanelWidth(300, row)), /=360;/, "and the remembered width is what was shown (no 340 coming back as 360)");
  assert.match(read("src/components/tasks/panel/TaskPanel.tsx"), /aria-valuemin=\{inline \? INLINE_PANEL_MIN_WIDTH : PANEL_MIN_WIDTH\}/, "the grip says so");
});

// ── Slice C fix round 1 ─────────────────────────────────────────────────

/** Runs a slice of a component's source in a sandbox (TypeScript stripped), with the names it uses given. */
function runSlice(source, context) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(js, context);
  return context;
}

await test("Slice C fix 1: a save and its cascade in the same batch both land (the moved card keeps its new date)", () => {
  const n = need(Nav, "today-preview-nav");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  const wiring = real.slice(real.indexOf("  const applyLists ="), real.indexOf("  const now = new Date(nowMs);"));
  assert.ok(wiring.length > 0, "the preview's panel-event wiring is where it was");
  // React batches the setters of one event: every update is queued, then applied in order to the state as it
  // stands. A setter given a value replaces; a setter given a function updates what the earlier ones left.
  const initial = {
    tasks: [
      { id: "root", status: "Planned", due_at: "2026-12-24T04:59:59.999Z" },
      { id: "dependent", status: "Planned", due_at: "2026-12-25T04:59:59.999Z" },
    ],
    waiting: [],
    done: [],
  };
  const queue = [];
  const listSetter = (key) => (update) => queue.push((state) => ({ ...state, [key]: typeof update === "function" ? update(state[key]) : update }));
  let events = null;
  runSlice(wiring, {
    ...n,
    useTaskPanelEvents: (handlers) => (events = handlers),
    setLists: (update) => queue.push((state) => (typeof update === "function" ? update(state) : update)),
    setTasks: listSetter("tasks"),
    setWaiting: listSetter("waiting"),
    setDone: listSetter("done"),
    lists: initial,
    tasks: initial.tasks,
    waiting: initial.waiting,
    done: initial.done,
    Date,
  });
  assert.ok(events, "the preview subscribes to the panel's events");
  // DateCascadeProvider: a Move due date save reports the root (onSaved → onTaskUpdated), then at once the dependents it moved.
  events.onTaskUpdated("root", { due_at: "2026-12-29T04:59:59.999Z" });
  events.onDatesChanged([{ task_id: "dependent", due_at: "2026-12-30T04:59:59.999Z" }]);
  const state = queue.reduce((current, apply) => apply(current), initial);
  assert.deepEqual(
    state.tasks.map((task) => [task.id, task.due_at]),
    [
      ["root", "2026-12-29T04:59:59.999Z"],
      ["dependent", "2026-12-30T04:59:59.999Z"],
    ],
    "the root card shows its new date and stays there; the dependent moved too"
  );
  // The same for a tick and a delete in one batch, and a delete then a late save of the same task.
  queue.length = 0;
  events.onChecklistChanged("root", [{ is_done: true, unit_count: null }]);
  events.onTaskDeleted("dependent");
  const both = queue.reduce((current, apply) => apply(current), initial);
  assert.deepEqual(both.tasks.map((task) => [task.id, (task.checklist_rows ?? []).length]), [["root", 1]], "the tick and the delete both land");
});

await test("Slice C fix 2: after a quick add saves, focus lands on the day's Add task once React has put it back", () => {
  const boardSource = read(`${previewDir}/PreviewBoard.tsx`);
  const file = ts.createSourceFile("PreviewBoard.tsx", boardSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fn = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "focusAddControl");
  assert.ok(fn, "focusAddControl exists");
  const source = fn.getText(file).replace(/^export /, "");
  // A page where the saved line goes away a little later than the next frame (a production build renders an
  // update made after an await on its own schedule): frames 0 and 1 still show the line, frame 2 the Add task.
  const run = ({ active = "input", frameShown = 2, frames = 40 } = {}) => {
    let frame = 0;
    const pending = [];
    const focused = [];
    const body = { id: "body", closest: () => null };
    const input = { id: "input", closest: (sel) => (sel.includes("data-add-form") ? {} : null) };
    const elsewhere = { id: "elsewhere", closest: () => null };
    const control = { id: "add", getClientRects: () => [{}], focus() { focused.push(frame); doc.activeElement = control; }, closest: () => null };
    const doc = {
      body,
      activeElement: active === "input" ? input : active === "body" ? body : elsewhere,
      querySelector: (sel) => (sel.startsWith("[data-add-form") && frame < frameShown ? {} : null),
      querySelectorAll: (sel) => (sel.startsWith("[data-add-day") && frame >= frameShown ? [control] : []),
    };
    const context = { document: doc, CSS: { escape: (v) => v }, window: { requestAnimationFrame: (cb) => pending.push(cb) } };
    runSlice(`${source}\nthis.focusAddControl = focusAddControl;`, context);
    context.focusAddControl("2026-12-16");
    while (pending.length && frame < frames) {
      frame += 1;
      if (frame === frameShown && doc.activeElement === input) doc.activeElement = body; // the focused box went with the line
      pending.splice(0).forEach((cb) => cb());
    }
    return focused;
  };
  assert.deepEqual(run(), [2], "focus goes to Add task on the first frame it is back (not lost on the frame before)");
  assert.deepEqual(run({ frameShown: 0, active: "body" }), [0], "already back (flushed): focused at once");
  assert.deepEqual(run({ active: "elsewhere" }), [], "never takes focus from something the person moved to meanwhile");
  assert.deepEqual(run({ frameShown: 1000 }), [], "and gives up after a short while");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /flushSync\(\(\) => \{\s*setTasks\(\(current\) => \[task, \.\.\.current\.filter\(\(item\) => item\.id !== task\.id\)\]\);\s*setError\(null\);\s*setQuick\(null\);\s*\}\);\s*focusAddControl\(date\);/, "the real add closes its line in the DOM first, then focuses Add task");
});

await test("Slice C fix c2: a pending focus retry never takes focus from another day's quick add", () => {
  const boardSource = read(`${previewDir}/PreviewBoard.tsx`);
  const file = ts.createSourceFile("PreviewBoard.tsx", boardSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const fn = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "focusAddControl");
  assert.ok(fn, "focusAddControl exists");
  const source = fn.getText(file).replace(/^export /, "");
  const WED = "2026-12-16";
  const THU = "2026-12-17";
  // Esc on Wednesday's line (or a sample add) calls focusAddControl while Wednesday's line is still in the page,
  // so a retry is queued. Frame 1: Wednesday's line is gone and its Add task is back; `next` says what the person
  // did in between (nothing, opened Thursday's line and typed in it, opened it but focus is still on the page...).
  const run = (next) => {
    let frame = 0;
    const pending = [];
    const focused = [];
    const lines = new Set([WED]);
    const form = (day) => ({ day, getAttribute: (name) => (name === "data-add-form" ? day : null) });
    const inside = (day) => ({ id: `input-${day}`, closest: (sel) => (sel === "[data-add-form]" || sel === `[data-add-form="${day}"]` ? form(day) : null) });
    const body = { id: "body", closest: () => null };
    const thuAdd = { id: "add-thu", closest: () => null };
    const elsewhere = { id: "elsewhere", closest: () => null };
    const control = { id: "add-wed", getClientRects: () => [{}], focus() { focused.push(frame); doc.activeElement = control; }, closest: () => null };
    const doc = {
      body,
      activeElement: inside(WED),
      querySelector: (sel) => {
        for (const day of lines) if (sel === `[data-add-form="${day}"]`) return form(day);
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === "[data-add-form]") return [...lines].map(form);
        if (sel.startsWith("[data-add-form")) return [...lines].filter((day) => sel === `[data-add-form="${day}"]`).map(form);
        if (sel === `[data-add-day="${WED}"]`) return lines.has(WED) ? [] : [control];
        return [];
      },
    };
    const context = { document: doc, CSS: { escape: (v) => v }, window: { requestAnimationFrame: (cb) => pending.push(cb) } };
    runSlice(`${source}\nthis.focusAddControl = focusAddControl;`, context);
    context.focusAddControl(WED);
    assert.deepEqual(focused, [], "Wednesday's line is still shown, so the first try waits");
    frame = 1;
    lines.delete(WED);
    if (next === "thu-input") { lines.add(THU); doc.activeElement = inside(THU); }
    else if (next === "thu-open-body") { lines.add(THU); doc.activeElement = body; }
    else if (next === "thu-add") doc.activeElement = thuAdd;
    else if (next === "elsewhere") doc.activeElement = elsewhere;
    else doc.activeElement = body;
    while (pending.length && frame < 40) {
      pending.splice(0).forEach((cb) => cb());
      frame += 1;
    }
    return { focused, active: doc.activeElement.id };
  };
  assert.deepEqual(run("nothing"), { focused: [1], active: "add-wed" }, "nothing else happened: Wednesday's Add task gets focus once its line is gone");
  assert.deepEqual(run("thu-input"), { focused: [], active: `input-${THU}` }, "Thursday's line opened and its name box has focus: it keeps it");
  assert.deepEqual(run("thu-open-body"), { focused: [], active: "body" }, "Thursday's line opened before its box took focus: the retry is cancelled, not run");
  assert.deepEqual(run("thu-add"), { focused: [], active: "add-thu" }, "focus on Thursday's Add task: kept");
  assert.deepEqual(run("elsewhere"), { focused: [], active: "elsewhere" }, "focus on another control: kept");
});

await test("Slice C fix 3: a multi-day card carries its day, so closing after deleting it lands on that day's Add task", async () => {
  const p = need(P, "today-preview");
  assert.equal(typeof p.laneReturnDay, "function", "laneReturnDay exists");
  assert.equal(p.laneReturnDay({ dueDate: "2026-12-18", endCol: 4 }, WEEK), "2026-12-18", "due Friday this week: Friday");
  assert.equal(p.laneReturnDay({ dueDate: "2026-12-19", endCol: 4 }, WEEK), "2026-12-19", "due Saturday: Saturday (the weekend has its own add)");
  assert.equal(p.laneReturnDay({ dueDate: "2026-12-23", endCol: 4 }, WEEK), "2026-12-18", "due after this week: the last weekday it covers here");
  const Board = need(await load(`${previewDir}/PreviewBoard.tsx`), "PreviewBoard");
  const head = (date, tense) => ({ heading: "Day", day: Number(date.slice(-2)), tense, openText: null });
  const dates = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
  const days = dates.map((date, i) => ({ date, head: head(date, i < 1 ? "past" : i === 1 ? "today" : "future"), cards: [], done: [], late: [], history: [], running: [], canAdd: i >= 1 }));
  const item = { id: "span", title: "Run the survey", project: null, label: null, ticks: null, done: false, canComplete: true, open: false };
  const view = { weekStart: WEEK, todayDate: TODAY, tracks: "1fr", days, lane: [{ item, startCol: 2, endCol: 4, day: "2026-12-18" }], overdue: [], waiting: [], weekLabel: "Dec 14 – 20", isCurrentWeek: true };
  const props = { view, day: TODAY, drawer: null, expandedDone: new Set(), onDrawer() {}, onMode() {}, onDay() {}, onOpen() {}, onToggleFold() {}, pager: {} };
  const week = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", panelOpen: false }));
  assert.match(week, /<div class="btp-span" data-day="2026-12-18"[^>]*>(?:(?!<\/div>)[\s\S])*data-task-open="span"/, "the week's lane card sits in its day");
  const grouped = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", panelOpen: true }));
  assert.match(grouped, /<li data-day="2026-12-18">(?:(?!<\/li>)[\s\S])*data-task-open="span"/, "and so does its grouped row beside the panel");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /lane: model\.lane\.map\(\(placement\) => \(\{[\s\S]{0,400}day: laneReturnDay\(placement, weekStart\),/, "the real preview gives each lane card its day");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /return control\?\.closest\("\[data-day\]"\)\?\.getAttribute\("data-day"\) \?\? null;/, "the panel reads a card's day from the nearest data-day, lane cards included");
});

await test("Slice C fix 4: closing after deleting an overdue task lands on Overdue (its open list, else its button), not the page", async () => {
  const t = need(TP, "task-panel");
  const gone = { taskId: "late", cardShown: false, day: null, addShown: false, dayShown: false, openerShown: false };
  assert.deepEqual(t.inlineReturnTarget({ ...gone, queue: "overdue", queueShown: true }), { kind: "queue", queue: "overdue" }, "deleted from Overdue or its faded copy: back to Overdue");
  assert.deepEqual(t.inlineReturnTarget({ ...gone, queue: "waiting", queueShown: true }), { kind: "queue", queue: "waiting" }, "the same for Waiting");
  assert.deepEqual(t.inlineReturnTarget({ ...gone, queue: null, queueShown: false }), { kind: "none" }, "never in a queue: nothing new");
  assert.deepEqual(t.inlineReturnTarget({ ...gone, openerShown: true, queue: "overdue", queueShown: true }), { kind: "opener" }, "still there (a faded copy that was only opened): back on it, as before");
  assert.deepEqual(t.inlineReturnTarget({ ...gone, day: "2026-12-16", addShown: true, queue: "overdue", queueShown: true }), { kind: "add", date: "2026-12-16" }, "a day with Add task still wins");
  const Board = need(await load(`${previewDir}/PreviewBoard.tsx`), "PreviewBoard");
  const head = (date, tense) => ({ heading: "Day", day: Number(date.slice(-2)), tense, openText: null });
  const dates = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
  const late = { id: "late", title: "Send the export", tag: "Overdue ↗", label: "late", kind: "late" };
  const missed = { id: "gone", title: "Old", tag: "Missed", label: "missed", kind: "missed" };
  const days = dates.map((date, i) => ({ date, head: head(date, i < 1 ? "past" : i === 1 ? "today" : "future"), cards: [], done: [], late: i === 0 ? [late] : [], history: i === 0 ? [missed] : [], running: [], canAdd: i >= 1 }));
  const row = { id: "late", title: "Send the export", project: null, label: null, ticks: null, done: false, canComplete: true, open: false };
  const view = { weekStart: WEEK, todayDate: TODAY, tracks: "1fr", days, lane: [], overdue: [row], waiting: [], weekLabel: "Dec 14 – 20", isCurrentWeek: true };
  const props = { view, day: TODAY, expandedDone: new Set(), onDrawer() {}, onMode() {}, onDay() {}, onOpen() {}, onToggleFold() {}, pager: {}, panelOpen: false };
  const week = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", drawer: null }));
  assert.match(week, /<button type="button" class="btp-faded" data-kind="late" data-overdue-copy="late"/, "an overdue task's faded copy says whose copy it is");
  assert.doesNotMatch(week, /data-kind="missed" data-overdue-copy/, "a missed copy is not an overdue copy");
  assert.match(week, /class="btp-queue" data-queue="overdue"/, "Overdue's button is there to land on");
  const open = renderToStaticMarkup(h(Board.PreviewBoard, { ...props, mode: "week", drawer: "overdue" }));
  assert.match(open, /data-task-list="overdue"[\s\S]*data-task-open="late"/, "the open Overdue list holds its rows");
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  assert.match(frame, /function cardQueue\(taskId: string\): PanelQueue \| null \{[\s\S]{0,500}closest\("\[data-task-list\]"\)[\s\S]{0,300}data-overdue-copy=/, "the panel learns the task's queue from its row's list or its faded copy");
  assert.match(frame, /return document\.querySelector\(`\[data-overdue-copy="\$\{CSS\.escape\(taskId\)\}"\]`\) \? "overdue" : null;/, "the faded copy counts while hidden (beside the panel the week is grouped rows, which have no faded copies)");
  assert.match(frame, /function queueElement\(queue: PanelQueue\): HTMLElement \| null \{\s*return shownElement\(`\[data-task-list="\$\{queue\}"\] \[data-task-open\] \.btp-title`\) \?\? shownElement\(`\[data-queue="\$\{queue\}"\]`\);/, "it lands on the open list's first row, else the queue's button");
  assert.match(frame, /const target = inlineReturnElement\(taskIdRef\.current, dayRef\.current, opener, queueRef\.current\);/, "and uses the last task's queue on close");
});

await test("Slice C fix 5: closing the sample's panel puts the page back where it was when the panel opened", () => {
  const n = need(Nav, "today-preview-nav");
  const one = n.samplePanelReducer(n.SAMPLE_PANEL_CLOSED, { type: "open", id: "s-export", at: 100, scrollY: 240 });
  assert.equal(one.scrollY, 240, "opening records the page's scroll");
  assert.equal(n.samplePanelReducer(one, { type: "open", id: "s-form", at: 300, scrollY: 900 }).scrollY, 240, "another card while open keeps the opening scroll (as the real panel)");
  assert.equal(n.samplePanelReducer(one, { type: "close" }).scrollY, 0, "closed: nothing kept");
  // The panel frame's own open / close effect, run as the sample mounts it: opened at 240, the page scrolled since.
  const frame = read("src/components/tasks/panel/TaskPanel.tsx");
  const start = frame.indexOf("  useEffect(() => {\n    const context = getOpenContext();");
  const end = frame.indexOf("\n  // The order for", start);
  assert.ok(start > 0 && end > start, "the panel's open / close effect is where it was");
  let cleanup = null;
  let scroll = 1000;
  const frames = [];
  const target = { focus() {}, scrollIntoView() {} };
  const context = {
    useEffect: (fn) => (cleanup = fn()),
    getOpenContext: () => ({ list: null, opener: null, scrollY: 0, cardId: null }),
    inline: true,
    taskId: "s-export",
    local: { scrollY: 240, openedHere: true },
    openContextRef: { current: null },
    listRootRef: { current: null },
    headingRef: { current: null },
    dayRef: { current: null },
    queueRef: { current: null },
    taskIdRef: { current: "s-export" },
    animate: true,
    cardDay: () => null,
    cardQueue: () => null,
    inlineReturnElement: () => target,
    inView: () => true,
    document: { body: {}, activeElement: null, querySelector: () => null, contains: () => false },
    HTMLElement: class {},
    window: { scrollY: 1000, requestAnimationFrame: (fn) => frames.push(fn), scrollTo: (x, y) => (scroll = y), matchMedia: () => ({ matches: false }) },
  };
  runSlice(frame.slice(start, end), context);
  cleanup();
  frames.splice(0).forEach((fn) => fn());
  assert.equal(scroll, 240, "close restores the sample's opening scroll, not the shared provider's 0");
  const sample = read(`${previewDir}/SampleToday.tsx`);
  assert.equal((sample.match(/panelDispatch\(\{ type: "open", id, at: Date\.now\(\), scrollY: window\.scrollY \}\)/g) ?? []).length, 2, "both of the sample's opens record the scroll (a card, the panel's arrows)");
  assert.match(sample, /scrollY: panel\.scrollY,/, "and hand it to the panel");
});

await test("Slice C fix 6: the preview's Waiting rows read their checklist, so they show real ticks; / and the API read as before", async () => {
  const Q = need(await load("src/lib/today/queries.ts"), "queries");
  // A stand-in database: records each select, and answers the task read with one waiting task.
  const fakeClient = (row) => {
    const selects = [];
    const client = {
      from(table) {
        const result = { data: table === "tasks" ? [row] : [], error: null };
        const builder = new Proxy(
          {},
          {
            get(_target, key) {
              if (key === "then") return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
              if (key === "select") return (columns) => (selects.push([table, columns]), builder);
              return () => builder;
            },
          }
        );
        return builder;
      },
    };
    return { client, selects };
  };
  const row = { id: "w1", title: "Roster from the vendor", status: "Blocked/Waiting", tags: [], checklist_rows: [{ is_done: true, unit_count: null }, { is_done: false, unit_count: null }], step_tasks: [] };
  const plain = fakeClient(row);
  await Q.queryWaitingSummary(plain.client, "user", 100, "work");
  assert.doesNotMatch(plain.selects.find(([table]) => table === "tasks")[1], /checklist_rows/, "the shared read is unchanged by default (/ and view=waiting_summary)");
  const withProgress = fakeClient(row);
  const rows = await Q.queryWaitingSummary(withProgress.client, "user", 100, "work", { progress: true });
  assert.match(withProgress.selects.find(([table]) => table === "tasks")[1], /checklist_rows:task_checklist_items\(is_done, unit_count\)/, "the preview's Waiting read asks for the checklist rows (the board's own select)");
  assert.deepEqual(rows[0].checklist_rows.map((r) => r.is_done), [true, false], "and its rows carry them");
  const p = need(P, "today-preview");
  const breakInto = need(await load("src/lib/break-into-tasks.ts"), "break-into-tasks");
  assert.equal(p.progressTicks(breakInto.progressRowsFor(rows[0]).rows).text, "1/2", "so a Waiting row shows 1/2, as Overdue and the week do");
  const noList = await Q.queryWaitingSummary(fakeClient({ ...row, checklist_rows: [] }).client, "user", 100, "work", { progress: true });
  assert.equal(p.progressTicks(breakInto.progressRowsFor(noList[0]).rows), null, "and nothing without a checklist");
  assert.match(read(`${previewDir}/TodayPreviewSection.tsx`), /queryWaitingSummary\(supabase, userId, 100, mode, \{ progress: true \}\)/, "the preview asks for it");
  assert.match(read("src/components/today/sections/WeekBoardSection.tsx"), /queryWaitingSummary\(supabase, userId, 100, mode\),/, "/ does not");
  assert.match(read("src/app/api/tasks/route.ts"), /queryWaitingSummary\(supabase, userId, waitingLimit, scope\);/, "nor the API");
});

// ── Step 3: plan days (081) ─────────────────────────────────────────────
// Tuesday 15 Dec is "today" here (NOW); Thu 17 is a typical due day.

await test("step 3 placement: plan day, else due day (Q1); a plan with no due date by its plan (Q5)", () => {
  const p = need(P, "today-preview");
  const tasks = [
    task("planned-wed", { due_at: endOf("2026-12-17"), plan_day: "2026-12-16" }),
    task("due-thu", { due_at: endOf("2026-12-17"), plan_day: null }),
    task("undated-fri", { due_at: null, plan_day: "2026-12-18" }),
    task("due-next-week-planned-sat", { due_at: endOf("2026-12-22"), plan_day: "2026-12-19" }),
    task("due-thu-planned-next-week", { due_at: null, plan_day: "2026-12-21" }),
  ];
  const model = p.previewWeekModel({ tasks, waiting: [], done: [], weekStart: WEEK, todayDate: TODAY, now: NOW, isInWeek: inWeek });
  const byDay = Object.fromEntries(model.days.map((day) => [day.date, day.open.map((t) => t.id)]));
  assert.deepEqual(byDay["2026-12-16"], ["planned-wed"], "on its plan day, not its due day");
  assert.deepEqual(byDay["2026-12-17"], ["due-thu"], "unplanned: its due day, as before");
  assert.deepEqual(byDay["2026-12-18"], ["undated-fri"], "undated but planned: on its plan day");
  assert.deepEqual(byDay["2026-12-19"], ["due-next-week-planned-sat"], "planned this week, due next week: this week");
  assert.ok(!Object.values(byDay).flat().includes("due-thu-planned-next-week"), "planned for next week: not this week");
  assert.deepEqual(p.previewPlacedDay({ plan_day: null, due_at: null }, TODAY), { date: null, from: null }, "no plan, no due: no day (the Backlog)");
});

await test("step 3 roll-forward: a passed plan on an open task shows on today, with a quiet 'from Mon', never late, the plan unchanged (Q3)", () => {
  const p = need(P, "today-preview");
  const passed = task("passed", { due_at: endOf("2026-12-17"), plan_day: "2026-12-14" });
  assert.deepEqual(p.previewPlacedDay(passed, TODAY), { date: TODAY, from: "2026-12-14" });
  assert.equal(p.planFromText("2026-12-14", TODAY), "from Mon");
  assert.equal(p.planFromText("2026-12-02", TODAY), "from Dec 2", "more than a week back: the date");
  const undated = task("passed-undated", { due_at: null, plan_day: "2026-12-10" });
  const model = p.previewWeekModel({ tasks: [passed, undated], waiting: [], done: [], weekStart: WEEK, todayDate: TODAY, now: NOW, isInWeek: inWeek });
  const today = model.days.find((day) => day.date === TODAY);
  assert.deepEqual(today.open.map((t) => t.id).sort(), ["passed", "passed-undated"], "both on today (an undated one too, even planned last week)");
  assert.deepEqual(model.overdue, [], "a passed plan is never Overdue");
  assert.equal(passed.plan_day, "2026-12-14", "the stored plan is not rewritten");
  assert.equal(model.days.flatMap((day) => day.late).length, 0, "no faded copy for a plan");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /const from = previewPlacedDay\(task, todayDate\)\.from;\s*return itemOf\(task, modelDay\.date, from \? \{ note: planFromText\(from, todayDate\) \} : \{\}\);/, "the card shows the note (as a quiet label, not a late tone)");
});

await test("step 3 Overdue ignores the plan: a task past its due date is in Overdue (and only there) whatever its plan", () => {
  const p = need(P, "today-preview");
  const late = task("late", { due_at: endOf("2026-12-14"), plan_day: "2026-12-14" });
  const lateOddPlan = task("late-odd", { due_at: endOf("2026-12-11"), plan_day: "2026-12-16" });
  const model = p.previewWeekModel({ tasks: [late, lateOddPlan], waiting: [], done: [], weekStart: WEEK, todayDate: TODAY, now: NOW, isInWeek: inWeek });
  assert.deepEqual(model.overdue.map((t) => t.id).sort(), ["late", "late-odd"]);
  assert.deepEqual(model.days.flatMap((day) => day.open).map((t) => t.id), [], "not also on a day");
  for (const [id, count] of p.actionableCounts(model)) assert.equal(count, 1, `${id} once`);
});

await test("step 3 Waiting: a planned waiting task stays in Waiting saying 'planned Thu', and is on its plan day once unblocked (Q8)", () => {
  const p = need(P, "today-preview");
  const waits = task("waits", { status: "Blocked/Waiting", due_at: endOf("2026-12-18"), plan_day: "2026-12-17" });
  const model = p.previewWeekModel({ tasks: [waits], waiting: [waits], done: [], weekStart: WEEK, todayDate: TODAY, now: NOW, isInWeek: inWeek });
  assert.deepEqual(model.waiting.map((t) => t.id), ["waits"]);
  assert.deepEqual(model.days.flatMap((day) => day.open), []);
  const unblocked = { ...waits, status: "Planned" };
  const after = p.previewWeekModel({ tasks: [unblocked], waiting: [], done: [], weekStart: WEEK, todayDate: TODAY, now: NOW, isInWeek: inWeek });
  assert.deepEqual(after.days.find((day) => day.date === "2026-12-17").open.map((t) => t.id), ["waits"]);
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /const planned = task\.plan_day \? `planned \$\{previewDayLabel\(task\.plan_day\)\.split\(" "\)\[0\]\}` : null;/, "the waiting line says the plan day");
});

await test("step 3 Plan for… choices: today to six days on; days after the due day off with the reason (Q2); the current day marked", () => {
  const p = need(P, "today-preview");
  const choices = p.planChoices({ dueAt: endOf("2026-12-17"), planDay: null, todayDate: TODAY });
  assert.deepEqual(choices.map((c) => c.label), ["Today", "Tomorrow", "Thu 17", "Fri 18", "Sat 19", "Sun 20", "Mon 21"]);
  assert.deepEqual(choices.map((c) => c.disabled), [false, false, false, true, true, true, true]);
  assert.deepEqual([...new Set(choices.filter((c) => c.disabled).map((c) => c.reason))], ["after it's due (Thu 17)"]);
  assert.deepEqual(choices.filter((c) => c.current).map((c) => c.date), ["2026-12-17"], "unplanned: it sits on its due day");
  const planned = p.planChoices({ dueAt: endOf("2026-12-17"), planDay: "2026-12-16", todayDate: TODAY });
  assert.deepEqual(planned.filter((c) => c.current).map((c) => c.date), ["2026-12-16"]);
  const passed = p.planChoices({ dueAt: endOf("2026-12-17"), planDay: "2026-12-14", todayDate: TODAY });
  assert.deepEqual(passed.filter((c) => c.current).map((c) => c.date), [TODAY], "a passed plan sits on today");
  assert.ok(p.planChoices({ dueAt: null, planDay: null, todayDate: TODAY }).every((c) => !c.disabled && !c.current), "no due date: every day open, none current");
});

await test("step 3 words after a plan move (Q9): 'Planned for Wed 16 · Due Thu 17'", () => {
  const p = need(P, "today-preview");
  assert.equal(p.planMessage("2026-12-16", endOf("2026-12-17")), "Planned for Wed 16 · Due Thu 17");
  assert.equal(p.planMessage("2026-12-18", null), "Planned for Fri 18");
  assert.equal(p.planMessage(null, endOf("2026-12-17")), "Not planned · sits on its due day, Thu 17");
});

await test("step 3 drops: plan today→due day; same day = nothing; past or after due refused; an Overdue card asks for a new due date (Q10)", () => {
  const p = need(P, "today-preview");
  const t = task("t", { due_at: endOf("2026-12-17"), plan_day: null });
  assert.deepEqual(p.planDropOutcome(t, "2026-12-16", TODAY, NOW), { kind: "plan", date: "2026-12-16" });
  assert.deepEqual(p.planDropOutcome(t, TODAY, TODAY, NOW), { kind: "plan", date: TODAY });
  assert.deepEqual(p.planDropOutcome(t, "2026-12-17", TODAY, NOW), { kind: "same" }, "its own (due) day");
  assert.deepEqual(p.planDropOutcome({ ...t, plan_day: "2026-12-16" }, "2026-12-16", TODAY, NOW), { kind: "same" });
  assert.deepEqual(p.planDropOutcome({ ...t, plan_day: "2026-12-16" }, "2026-12-17", TODAY, NOW), { kind: "plan", date: "2026-12-17" }, "back to the due day is a plan of that day");
  const after = p.planDropOutcome(t, "2026-12-18", TODAY, NOW);
  assert.equal(after.kind, "refuse");
  assert.match(after.message, /through the deadline \(Thu 17\)/);
  assert.equal(p.planDropOutcome(t, "2026-12-14", TODAY, NOW).kind, "refuse", "a day that has passed");
  assert.deepEqual(p.planDropOutcome(task("u", { due_at: null }), "2026-12-20", TODAY, NOW), { kind: "plan", date: "2026-12-20" }, "undated: any day from today");
  const late = task("late", { due_at: endOf("2026-12-14") });
  assert.deepEqual(p.planDropOutcome(late, "2026-12-18", TODAY, NOW), { kind: "due", date: "2026-12-18" }, "Overdue: a new due date, on the dropped day");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /else if \(outcome\.kind === "refuse"\) toast\(\{ tone: "danger", message: outcome\.message \}\);/, "a refusal says why and writes nothing");
});

await test("step 3 Undo of a plan move puts the plan back (a passed one as today); a cascade that moves a due day earlier pulls the local plan along", async () => {
  const lib = read("src/lib/today/today-preview.ts");
  assert.match(lib, /const undoPlan = restorablePlanDay\(before, dueAt, todayDate\);/);
  const n = need(await load("src/lib/today/today-preview-nav.ts"), "today-preview-nav");
  const lists = { tasks: [task("a", { due_at: endOf("2026-12-18"), plan_day: "2026-12-17" }), task("b", { due_at: endOf("2026-12-18"), plan_day: "2026-12-16" })], waiting: [], done: [] };
  const moved = n.listsAfterDateChanges(lists, [{ task_id: "a", due_at: endOf("2026-12-16") }, { task_id: "b", due_at: endOf("2026-12-21") }]);
  assert.equal(moved.tasks[0].plan_day, "2026-12-16", "due moved before the plan: the plan follows (as 081 does)");
  assert.equal(moved.tasks[1].plan_day, "2026-12-16", "due moved later: the plan stays");
  const unplanned = n.listsAfterDateChanges({ tasks: [{ id: "c", status: "Planned", due_at: endOf("2026-12-18") }], waiting: [], done: [] }, [{ task_id: "c", due_at: endOf("2026-12-16") }]);
  assert.equal("plan_day" in unplanned.tasks[0], false, "a task without the field is left without it");
});

await test("step 3 cards: the Plan for… button sits in the card's top row; an Overdue row can be dragged (and a done one not)", () => {
  const mod = need(CardMod, "PreviewCard");
  const item = { id: "t1", title: "Check the export", project: null, label: { text: "Due Thu", tone: "normal" }, ticks: null, done: false, canComplete: true, open: false };
  const html = renderToStaticMarkup(h(mod.PreviewCard, { item, onOpen: () => {}, menu: h("button", { className: "btp-pm-btn" }, "m") }));
  assert.match(html, /<div class="btp-cardtop">[\s\S]*?<button class="btp-pm-btn">m<\/button><\/div>/);
  assert.match(html, /Due Thu/, "a card planned before its due day says Due Thu (the board's deadline label)");
  const drag = { onDragStart: () => {}, onDragEnd: () => {} };
  assert.match(renderToStaticMarkup(h(mod.PreviewRow, { item, onOpen: () => {}, plan: drag })), /draggable="true"/);
  assert.doesNotMatch(renderToStaticMarkup(h(mod.PreviewRow, { item: { ...item, done: true }, onOpen: () => {}, plan: drag })), /draggable/);
  assert.doesNotMatch(renderToStaticMarkup(h(mod.PreviewRow, { item, onOpen: () => {} })), /draggable/, "rows are not draggable unless handed a plan");
});

await test("step 3 Move due date… opens the task's own Move due date form (on the dropped day); it saves only from that form's button", async () => {
  const req = need(await load("src/components/tasks/panel/moveDueRequest.ts"), "moveDueRequest");
  req.requestMoveDue("t1", "2026-12-18");
  assert.equal(req.takeMoveDueRequest("t2"), null, "another task's form ignores it");
  assert.deepEqual(req.takeMoveDueRequest("t1"), { taskId: "t1", day: "2026-12-18" });
  assert.equal(req.takeMoveDueRequest("t1"), null, "taken once");
  const fact = read("src/components/tasks/panel/ExplicitDueFact.tsx");
  assert.match(fact, /const request = takeMoveDueRequest\(task\.id\);[\s\S]*?setState\(request\.day \? explicitDueStep\(opened, \{ type: "change", value: request\.day \}\)\.state : opened\);/, "it opens (and fills in) the form; no save");
  const code = read("src/components/tasks/panel/moveDueRequest.ts").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
  assert.doesNotMatch(code, /fetch\(|due_at|save|update/, "the request writes nothing");
});

await test("step 3 reads: the preview also loads tasks planned up to Sunday (same scope); another week asks with plans=1; / reads as before", () => {
  const section = read(`${previewDir}/TodayPreviewSection.tsx`);
  assert.match(section, /queryPlannedBoardTasks\(supabase, userId, \{ from: null, to: weekRange\.end \}, 200, mode\)/);
  assert.match(section, /mergeBoardAndPlanned\(/);
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /scope: mode, plans: "1" \}\)/);
  assert.doesNotMatch(read("src/components/today/sections/WeekBoardSection.tsx"), /plan_day|queryPlannedBoardTasks/, "/ is unchanged");
  const route = read("src/app/api/tasks/route.ts");
  assert.match(route, /plans/, "the API knows plans=1");
});

// ── Fix round 1 (reviews of 073bff0) ──────────────────────────────────────

const earlierCascade = (extra = {}) => ({
  status: "not_applicable", mode: "same_gap", delta_workdays: 0, reason: "earlier", cascade_id: null, change_id: "tok",
  root_old_due_at: endOf("2026-12-17"), root_new_due_at: endOf("2026-12-16"), message: "", moves: [], skipped: [], project_flags: [], depth_limited: 0, planned_moves: 0, ...extra,
});

await test("fix r1 D1 (rule 5, Q4): a due date moved before the plan says so ('Due date moved to Wed 16 · plan moved to Wed 16 too') with Undo; no plan moved = no toast, as before", async () => {
  const view = need(await load("src/lib/date-cascade-view.ts"), "date-cascade-view");
  const model = view.toastForChange({ rootTitle: "Book the room", cascade: earlierCascade({ plan_moved: { from: "2026-12-17", to: "2026-12-16" } }), choice: "same_gap", origin: "patch" });
  assert.ok(model, "a toast");
  assert.equal(model.title, "Due date moved to Wed 16 · plan moved to Wed 16 too");
  assert.deepEqual(model.primary, { label: "Undo", action: "undo" }, "Undo puts both back");
  assert.equal(model.modes, null, "no How far (an earlier date moves no other task)");
  assert.match(model.left ?? "", /planned for Thu 17/, "it says where the plan was");
  assert.equal(view.toastForChange({ rootTitle: "Book the room", cascade: earlierCascade(), choice: "same_gap", origin: "patch" }), null, "no plan pulled: no toast (unchanged)");
  const flag = { project_id: "p", name: "Intake", target_date: "2026-12-16", latest_due_date: "2026-12-17", tasks_past_target: 1, rag_before: "Green", rag_after: "Yellow", includes_edited_task: true };
  const warned = view.toastForChange({ rootTitle: "Book the room", cascade: earlierCascade({ project_flags: [flag], plan_moved: { from: "2026-12-17", to: "2026-12-16" } }), choice: "same_gap", origin: "patch" });
  assert.match(warned.left ?? "", /plan moved to Wed 16 too/, "a project warning toast says it too");
});

await test("fix r1 D1: the Undo's words say the plan is back; the board and the open panel take the restored plan from the Undo", async () => {
  const view = need(await load("src/lib/date-cascade-view.ts"), "date-cascade-view");
  const reply = (plan) => ({ status: "undone", task_id: "t", title: "Book the room", cascade: null, message: "", plan, root: { restored: true, due_at: endOf("2026-12-17"), restore_due_at: endOf("2026-12-17"), requested: true } });
  const back = view.toastForUndo({ rootTitle: "Book the room", reply: reply({ restored: true, plan_day: "2026-12-17", restore_plan_day: "2026-12-17" }) });
  assert.match(JSON.stringify(back.sub), /plan is back on Thu 17/);
  const kept = view.toastForUndo({ rootTitle: "Book the room", reply: reply({ restored: false, plan_day: "2026-12-15", restore_plan_day: "2026-12-17" }) });
  assert.match(JSON.stringify(kept.sub), /plan was changed since, so it stays on Tue 15/);
  assert.doesNotMatch(JSON.stringify(view.toastForUndo({ rootTitle: "Book the room", reply: reply(null) }).sub), /plan/, "no plan in the change: not mentioned");
  assert.deepEqual(view.datesChangedBy({ root: { task_id: "t", due_at: endOf("2026-12-17"), plan_day: "2026-12-17" } }), [{ task_id: "t", due_at: endOf("2026-12-17"), plan_day: "2026-12-17" }]);
  const n = need(await load("src/lib/today/today-preview-nav.ts"), "today-preview-nav");
  const lists = { tasks: [task("t", { due_at: endOf("2026-12-16"), plan_day: "2026-12-16" })], waiting: [], done: [] };
  const undone = n.listsAfterDateChanges(lists, [{ task_id: "t", due_at: endOf("2026-12-17"), plan_day: "2026-12-17" }]);
  assert.equal(undone.tasks[0].plan_day, "2026-12-17", "the board puts the plan back too");
  const provider = read("src/components/tasks/DateCascadeProvider.tsx");
  assert.match(provider, /plan_day: result\.reply\.plan\.plan_day/, "the toast's Undo reports the plan with the due date");
});

await test("fix r1 D2 (rule 11, Q11): one plan save for the card, the menu and the panel: plan_day only, 'Planned for … · Due …' with Undo, and a failed Undo puts the screen back and says so", async () => {
  const p = need(P, "today-preview");
  assert.equal(typeof p.savePlanWithUndo, "function", "savePlanWithUndo exists");
  const calls = [];
  const applied = [];
  const mutate = async (taskId, updates, undoUpdates, handlers) => {
    calls.push({ taskId, updates, undoUpdates, message: handlers.message, failureMessage: handlers.failureMessage, undoFailureMessage: handlers.undoFailureMessage });
    handlers.onOptimistic?.();
    handlers.onRollback?.();
    handlers.onUndo?.();
    handlers.onUndoFailed?.();
    return true;
  };
  const apply = (value) => applied.push(value);
  await p.savePlanWithUndo({ taskId: "t", before: TODAY, planDay: "2026-12-16", dueAt: endOf("2026-12-17"), todayDate: TODAY, apply, mutate });
  assert.deepEqual(calls[0].updates, { plan_day: "2026-12-16" }, "plan_day only");
  assert.deepEqual(calls[0].undoUpdates, { plan_day: TODAY }, "Undo puts the plan back");
  assert.equal(calls[0].message, "Planned for Wed 16 · Due Thu 17");
  assert.equal(calls[0].failureMessage, "Couldn't change the plan.");
  assert.equal(calls[0].undoFailureMessage, "Couldn't undo: it's still planned for Wed 16.");
  assert.deepEqual(applied, ["2026-12-16", TODAY, TODAY, "2026-12-16"], "optimistic, rollback, undo, and a failed undo shows the new plan again");
  await p.savePlanWithUndo({ taskId: "t", before: "2026-12-16", planDay: null, dueAt: endOf("2026-12-17"), todayDate: TODAY, apply, mutate });
  assert.equal(calls[1].message, "Not planned · sits on its due day, Thu 17", "clearing says where it sits");
  assert.equal(calls[1].undoFailureMessage, "Couldn't undo: it's still not planned.");
  await p.savePlanWithUndo({ taskId: "t", before: "2026-12-16", planDay: "2026-12-16", dueAt: endOf("2026-12-17"), todayDate: TODAY, apply, mutate });
  assert.equal(calls.length, 2, "the same day: nothing sent");
  const body = read("src/components/tasks/panel/TaskPanelBody.tsx");
  assert.match(body, /savePlanWithUndo\(\{[\s\S]{0,400}mutate: updateTaskWithUndo/, "the panel's Plan for goes through it");
  assert.match(body, /apply: \(value\) => onTaskUpdated\(task\.id, \{ plan_day: value \}\)/, "and keeps the panel and the board in step (each step, Undo and a failed Undo too)");
  assert.doesNotMatch(body, /save\(\{ plan_day/, "never the plain save");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /savePlanWithUndo\(\{[\s\S]{0,400}mutate: updateTaskWithUndo/, "the card and the menu use the same one");
  const hook = read("src/hooks/useTaskMutation.ts");
  assert.match(hook, /handlers\.onUndoFailed\?\.\(\);/, "a failed Undo puts the screen back");
  assert.match(hook, /handlers\.undoFailureMessage/, "and says what stayed");
});

await test("fix r1 D3: a plan rolled forward onto its due day keeps 'Due Thu' (the mock's planTag compares the due day with the stored plan)", () => {
  const p = need(P, "today-preview");
  const thu = new Date("2026-12-17T14:05:00.000Z");
  assert.deepEqual(p.deadlineLabel({ columnDate: "2026-12-17", dueAt: endOf("2026-12-17"), todayDate: "2026-12-17", now: thu, planDate: "2026-12-15" }), { text: "Due Thu", tone: "normal" });
  assert.equal(p.deadlineLabel({ columnDate: "2026-12-17", dueAt: endOf("2026-12-17"), todayDate: "2026-12-17", now: thu }), null, "no plan: on its due day, as before");
  assert.equal(p.deadlineLabel({ columnDate: "2026-12-17", dueAt: endOf("2026-12-17"), todayDate: "2026-12-17", now: thu, planDate: "2026-12-17" }), null, "planned for the due day: as before");
  const real = read(`${previewDir}/TodayPreview.tsx`);
  assert.match(real, /deadlineLabel\(\{ columnDate, dueAt: task\.due_at, todayDate, now, done: isDone, planDate: task\.plan_day \?\? null \}\)/);
});

await test("fix r1 D4: the MCP words about what clears a plan are exact (Backlog with no date)", () => {
  const mcp = read("src/app/api/mcp/route.ts");
  assert.doesNotMatch(mcp, /Park, Backlog and a multi-day start clear it/);
  assert.match(mcp, /moving it to the Backlog with no date/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
