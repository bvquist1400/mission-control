#!/usr/bin/env node
// Craft slice 2 Part B on a disposable LOCAL stack (CRAFT_TEST_*): the new counter over the app's own routes (auth as a
// signed-in user, RLS on). Each step sends what the screen sends (the correction from counterModel, the undo the view
// offers, the quiet timer's own rules) and reads the screen rendered from the reply. The mock's acceptance test first.
// Fake data shaped like the 12/18 mittens, a hat and a flat scarf (no live ids, no real text). The new modules load
// softly, so on 532c4a9 (Part A only) each test fails on its own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { url, anon, key, psql, sleep, test, finish, user, dropUsers, age, tapKey, seedMittens, seedPiece, shown, sittings, doneIn, convert, correct } from "./fixtures/craft/slice1.mjs";
import { counter } from "./fixtures/craft/counter-html.mjs";

process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
process.env.MISSION_CONTROL_API_KEY = `craft-slice2-app-test-${randomUUID()}`;
delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;
registerHooks({ load(u, context, nextLoad) {
  if (u.startsWith("file:") && u.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (u.startsWith("file:") && u.endsWith("/components/ui/Modal.tsx")) {
    return { format: "module", shortCircuit: true, source: `import { jsx, jsxs } from "react/jsx-runtime";
export function Modal({ open, title, children }) { return open ? jsxs("div", { role: "dialog", "aria-modal": "true", "aria-label": title, children: [jsx("h2", { children: title }), children] }) : null; }` };
  }
  if (u.startsWith("file:") && u.endsWith(".tsx")) {
    const fileName = fileURLToPath(u);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(u, context);
} });
const { NextRequest } = await import("next/server.js");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const soft = async (path) => { try { return await import(path); } catch (e) { console.error(`(not loaded: ${path}: ${e.message.split("\n")[0]})`); return {}; } };
const ROUTES = {};
for (const name of ["row", "total", "reached", "match", "switch-back", "raise-undo", "add-back", "quiet-timer", "row-gauge"]) ROUTES[name] = await import(`../src/app/api/craft/[projectId]/${name}/route.ts`);
const detailRoute = await import("../src/app/api/craft/[projectId]/route.ts");
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const V = await soft("../src/lib/craft/counter-view.ts"), Q = await soft("../src/lib/craft/quiet-timer.ts"), L = await soft("../src/lib/craft/last-change.ts");

const ctx = (projectId) => ({ params: Promise.resolve({ projectId }) });
const req = (who, method, path, body) => {
  const r = new NextRequest(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(r, { supabase: who.client, userId: who.id, user: { id: who.id }, authSource: "session" });
  return r;
};
const post = async (projectId, name, body) => {
  const res = await ROUTES[name].POST(req(a, "POST", `/api/craft/${projectId}/${name}`, body), ctx(projectId));
  return { status: res.status, body: await res.json() };
};
const saved = async (projectId, name, body) => {
  const r = await post(projectId, name, body);
  assert.equal(r.status, 200, `${name} ${JSON.stringify(body)}: ${JSON.stringify(r.body).slice(0, 400)}`);
  age(projectId);
  return r.body;
};
const getView = async (projectId) => (await detailRoute.GET(req(a, "GET", `/api/craft/${projectId}`), ctx(projectId))).json();
const shows = (view) => counter(renderToStaticMarkup(createElement(CraftScreen, { view })));
const place = (view) => { const c = shows(view); return `${c.section} · ${c.eyebrow} ${c.number}`; };

// What the screen's buttons send (CraftScreen's nextRowNow, setCount and undoBy).
const tapNext = (view, k = tapKey()) => ({ part_id: view.active_part.id, mode: "next", client_key: k, position: view.place });
const tapCount = (view, sign, k = tapKey()) => ({ part_id: view.active_part.id, mode: "correct", client_key: k, position: view.place, to_row: V.counterModel(view)[sign] });
const undoCall = (change) => {
  const { undo } = change;
  if (undo.via === "row") return ["row", undo.body.mode === "correct" ? { ...undo.body, client_key: L.undoKey(change.id) } : { ...undo.body }];
  if (undo.via === "match") return ["match", { action: "unmatch", segment_id: undo.segment_id }];
  return [undo.via, { action: "undo", change_id: undo.change_id }];
};
/** Presses Undo last change… (the raise's own sheet: preview, then commit). */
const undoLast = async (projectId, view) => {
  assert.ok(view.last_change, "there is a change to take back");
  if (view.last_change.undo.via === "raise") {
    const change_id = view.last_change.undo.change_id, plan = await saved(projectId, "raise-undo", { action: "preview", change_id });
    return (await saved(projectId, "raise-undo", { action: "commit", change_id, fingerprint: plan.result.fingerprint })).view;
  }
  return (await saved(projectId, ...undoCall(view.last_change))).view;
};
const segs = (projectId, except) => psql(`SELECT md5(string_agg((to_jsonb(s) - 'match_segment_id' - 'updated_at')::text, ',' ORDER BY s.id)) || '|' || coalesce(string_agg(s.id::text, ',') FILTER (WHERE s.match_segment_id IS NOT NULL AND s.id <> '${except}'), '-') FROM craft_segments s JOIN craft_parts p ON p.id = s.part_id WHERE p.project_id = '${projectId}';`);
const matchOf = (segId) => psql(`SELECT coalesce(match_segment_id::text, '-') FROM craft_segments WHERE id = '${segId}';`);
const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));

const a = await user("craft-slice2-app");
// The local stack's clock can run behind this machine's ("JWT issued at future"): wait until the token is accepted.
for (let i = 0; i < 60; i += 1) {
  const probe = await a.client.from("craft_projects").select("project_id").limit(1);
  if (!probe.error || !/issued at future/i.test(probe.error.message ?? "")) break;
  await sleep(500);
}
/** The mock's start: Mitten 1's Hand measured at 20, Mitten 2's Hand measured and not begun. */
async function mittensAt20() {
  const m = seedMittens(a.id, { damaged: false });
  await convert(a, m.projectId, [m.segs.hand, m.segs.hand2]);
  await correct(a, m.m1, 20);
  age(m.projectId);
  return m;
}
const clearTimer = () => psql(`DELETE FROM craft_timers WHERE user_id='${a.id}';`);
const timerOf = () => psql(`SELECT coalesce((SELECT project_id::text || '|' || (running_since IS NOT NULL) FROM craft_timers WHERE user_id='${a.id}'), 'none');`);
const sessionsOf = (projectId) => Number(psql(`SELECT count(*) FROM work_sessions WHERE project_id='${projectId}';`));
const beganAgo = (minutes) => psql(`SET session_replication_role = replica; UPDATE craft_timers SET sitting_started_at = now() - interval '${minutes} minutes', running_since = now() - interval '${minutes} minutes' WHERE user_id = '${a.id}';`);

try {
  await test("S2B db 1 the README test: Hand 20 → Mark reached → Top decreases Round 1 of 6, 'Hand complete · 20 repeats' and Match Mitten 2, nothing else changed; Undo → 20; past the estimate → 27", async () => {
    const m = await mittensAt20();
    const v = await getView(m.projectId), others = `i.task_id <> '${m.tasks.hand}'`;
    assert.equal(place(v), "Hand · Repeats completed 20");
    const rest = shown(m.projectId, others), sat = sittings(m.projectId);
    const reached = await saved(m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
    const c = shows(reached.view);
    assert.deepEqual([c.section, c.eyebrow, c.number, c.of, c.primary], ["Top decreases", "Round", "1", "of 6 rounds", "Next round"]);
    assert.deepEqual(c.cue, { kind: "complete", title: "Hand complete · 20 repeats", text: "Use this count on Mitten 2?", button: "Match Mitten 2" });
    assert.equal(V.arrivalText(reached.view, m.m1), "Top decreases · Round 1", "the toast");
    assert.deepEqual([shown(m.projectId, others), sittings(m.projectId), doneIn(m.m1, m.segs.hand)], [rest, sat, 20], "no other section, no sitting, no extra round");
    const back = await saved(m.projectId, "reached", { action: "undo", change_id: reached.result.change_id });
    assert.equal(place(back.view), "Hand · Repeats completed 20");
    let view = back.view;
    for (let i = 0; i < 7; i++) view = (await saved(m.projectId, "row", tapNext(view))).view;
    const past = shows(view);
    assert.deepEqual([past.eyebrow, past.number, past.of, past.primary, past.cue.button], ["Repeats completed", "27", "past the estimate", "Next round", "Mark reached"], "never moves on by itself");
    assert.equal(shown(m.projectId, others), rest);
  });

  await test("S2B db 2 Fix count to 35 changes only the Hand; Match changes only Mitten 2's match_segment_id and shows the guide there; Undo match clears it", async () => {
    const m = await mittensAt20();
    const others = `i.task_id <> '${m.tasks.hand}'`, rest = shown(m.projectId, others), sat = sittings(m.projectId);
    const fixed = await saved(m.projectId, "row", { ...tapCount(await getView(m.projectId), "plus"), to_row: 35 });
    assert.deepEqual([place(fixed.view), shown(m.projectId, others), sittings(m.projectId)], ["Hand · Repeats completed 35", rest, sat]);
    await saved(m.projectId, "row", { ...tapCount(fixed.view, "plus"), to_row: 20 });
    const reached = await saved(m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
    const offer = reached.view.match_offer;
    assert.deepEqual([offer.segment_id, offer.targets], [m.segs.hand, [{ segment_id: m.segs.hand2, part_name: "Mitten 2" }]], "Mitten 3's Hand is listed, not measured: not offered");
    const items = shown(m.projectId), structure = segs(m.projectId, m.segs.hand2);
    const matched = await saved(m.projectId, "match", { action: "match", segment_id: offer.targets[0].segment_id, match_segment_id: offer.segment_id });
    assert.deepEqual([matchOf(m.segs.hand2), shown(m.projectId), segs(m.projectId, m.segs.hand2), sittings(m.projectId)], [m.segs.hand, items, structure, sat], "a reference only");
    assert.deepEqual([shows(matched.view).cue.text, shows(matched.view).cue.button], ["Mitten 2 will use this as a guide.", "Undo match"]);
    psql(`UPDATE craft_projects SET active_part_id='${m.m2}' WHERE project_id='${m.projectId}';`);
    const two = shows(await getView(m.projectId));
    assert.deepEqual([two.part, two.number, two.cue.text], ["Mitten 2", "0", "Above the thumb gap · Mitten 1 reached at 20"]);
    await saved(m.projectId, "match", { action: "unmatch", segment_id: m.segs.hand2 });
    assert.deepEqual([matchOf(m.segs.hand2), shown(m.projectId), segs(m.projectId, m.segs.hand2)], ["-", items, structure]);
  });

  await test("S2B db 3 the hat's needle change, the scarf's sides row by row, and every project resuming at its own place in Projects", async () => {
    const hat = seedPiece(a.id, { name: "Fake Hat", stitches: 84, sections: [{ name: "Brim", word: "round", rows: rows(3, (n) => `Rnd ${n} · k1, p1`), ticked: 2 }, { name: "Body", word: "round", rows: rows(5, (n) => `Rnd ${n} · ${n === 1 ? "Switch to 4 mm needles. Knit every stitch" : "Knit every stitch"}`) }] });
    psql(`UPDATE craft_projects SET gear='3.5 mm needles' WHERE project_id='${hat.projectId}';`);
    const h = await getView(hat.projectId), brim = shows(h);
    assert.deepEqual([brim.number, brim.of, brim.primary, brim.meta, brim.cue.title, brim.cue.text, brim.plusOff], ["3", "of 3 rounds", "Finish round", ["84 stitches", "3.5 mm needles"], "Next · Body", "Switch to 4 mm needles.", true]);
    const body = await saved(hat.projectId, "row", tapNext(h));
    assert.deepEqual([place(body.view), shows(body.view).meta[1], V.arrivalText(body.view, hat.part)], ["Body · Round 1", "4 mm needles", "Body · Round 1"]);
    const scarf = seedPiece(a.id, { name: "Fake Scarf", stitches: 29, sections: [{ name: "Seed stitch", word: "row", rows: rows(6, (n) => `Row ${n} · Knit 1, purl 1`), ticked: 2 }] });
    psql(`UPDATE craft_segments SET row_word='row', flat=true WHERE id='${scarf.segs["Seed stitch"]}';`);
    let v = await getView(scarf.projectId);
    const sides = [];
    for (let i = 0; i < 3; i++) { sides.push(`${shows(v).eyebrow} ${shows(v).number}`); v = (await saved(scarf.projectId, "row", tapNext(v))).view; }
    assert.deepEqual(sides, ["Row · Right side 3", "Row · Wrong side 4", "Row · Right side 5"]);
    const list = (await getView(hat.projectId)).projects;
    const at = (id) => { const p = list.find((entry) => entry.id === id); return [p?.section, p?.place]; };
    assert.deepEqual([at(hat.projectId), at(scarf.projectId)], [["Body", "Round 1 of 5"], ["Seed stitch", "Row 6 of 6"]]);
    assert.equal(place(await getView(scarf.projectId)), "Seed stitch · Row · Wrong side 6");
  });

  await test("S2B db 4 − and + are corrections in this section: one each, the same key twice counts once, no sitting and no tap time touched; off at the ends", async () => {
    const m = await mittensAt20();
    clearTimer();
    let v = await getView(m.projectId);
    const sat = sittings(m.projectId), tapped = v.last_next_at;
    const k = tapKey(), body = tapCount(v, "minus", k);
    v = (await saved(m.projectId, "row", body)).view;
    assert.equal(shows(v).number, "19");
    const again = await saved(m.projectId, "row", body);
    assert.deepEqual([again.result.duplicate, shows(again.view).number], [true, "19"]);
    v = (await saved(m.projectId, "row", tapCount(again.view, "plus"))).view;
    assert.deepEqual([shows(v).number, sittings(m.projectId), v.last_next_at], ["20", sat, tapped], "never knitting, time or a tap");
    const zero = (await saved(m.projectId, "row", { ...tapCount(v, "minus"), to_row: 0 })).view;
    assert.deepEqual([shows(zero).number, shows(zero).minusOff, V.counterModel(zero).minus], ["0", true, null]);
    const hat = seedPiece(a.id, { name: "Fake Hat", sections: [{ name: "Body", word: "round", rows: rows(4, (n) => `Rnd ${n} · knit`), ticked: 2 }] });
    const at3 = await getView(hat.projectId);
    const at4 = (await saved(hat.projectId, "row", tapCount(at3, "plus"))).view;
    assert.deepEqual([shows(at4).number, shows(at4).plusOff, shows(at4).primary], ["4", true, "Finish round"]);
    const done = (await saved(hat.projectId, "row", tapNext(at4))).view;
    assert.deepEqual([shows(done).eyebrow, shows(done).number, shows(done).primary], ["Finished", "✓", "Undo finish"]);
    const open = await undoLast(hat.projectId, done);
    assert.deepEqual([shows(open).number, shows(open).primary], ["4", "Finish round"], "Undo finish");
  });

  await test("S2B db 5 Undo last change… takes back each kind, newest first, back to where it started: Match, Mark reached, a correction, two Nexts", async () => {
    const m = await mittensAt20();
    const seen = [];
    let v = await getView(m.projectId);
    for (let i = 0; i < 2; i++) v = (await saved(m.projectId, "row", tapNext(v))).view;
    v = (await saved(m.projectId, "row", tapCount(v, "minus"))).view;
    assert.equal(shows(v).number, "21");
    v = (await saved(m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand })).view;
    v = (await saved(m.projectId, "match", { action: "match", segment_id: m.segs.hand2, match_segment_id: m.segs.hand })).view;
    for (let i = 0; i < 5; i++) { seen.push(v.last_change?.title); v = await undoLast(m.projectId, v); seen.push(place(v)); }
    assert.deepEqual(seen, ["Match", "Top decreases · Round 1", "Mark reached", "Hand · Repeats completed 21", "Count adjusted", "Hand · Repeats completed 22", "Next round", "Hand · Repeats completed 21", "Next round", "Hand · Repeats completed 20"]);
    assert.equal(matchOf(m.segs.hand2), "-");
  });

  await test("S2B db 6 Undo last change… for a Next that finished its section, Switch back, added rounds and Add back", async () => {
    const hat = seedPiece(a.id, { name: "Fake Hat", sections: [{ name: "Brim", word: "round", rows: rows(3, (n) => `Rnd ${n} · k1, p1`), ticked: 2 }, { name: "Body", word: "round", rows: rows(5, (n) => `Rnd ${n} · knit`) }] });
    let v = (await saved(hat.projectId, "row", tapNext(await getView(hat.projectId)))).view;
    assert.deepEqual([v.last_change.text, v.last_change.undo.body.mode], ["Brim · finished", "undo_one"]);
    v = await undoLast(hat.projectId, v);
    assert.equal(place(v), "Brim · Round 3");
    v = (await saved(hat.projectId, "total", { part_id: hat.part, total: 10, expected_total: 8, text: "knit", work_type: "stockinette" })).view;
    assert.equal(v.last_change.text, "2 rounds added to Fake Hat");
    v = await undoLast(hat.projectId, v);
    assert.equal(v.active_part.total_rows, 8);

    const m = await mittensAt20();
    const plan = await saved(m.projectId, "switch-back", { action: "preview" });
    v = (await saved(m.projectId, "switch-back", { action: "commit", fingerprint: plan.result.fingerprint })).view;
    assert.equal(v.last_change.title, "Switch back");
    assert.equal(shows(v).eyebrow, "Round", "listed again");
    assert.equal(v.last_change.part_name, "Mitten 2", "both pieces' Hands went back: one change each");
    v = await undoLast(m.projectId, await undoLast(m.projectId, v));
    assert.equal(shows(v).eyebrow, "Repeats completed", "measured again");

    clearTimer();
    const s = await mittensAt20();
    await saved(s.projectId, "quiet-timer", { action: "start", client_key: tapKey(), part_id: s.m1 });
    await saved(s.projectId, "row", tapNext(await getView(s.projectId)));
    psql(`UPDATE craft_projects SET break_minutes = 60 WHERE project_id='${s.projectId}';`);
    beganAgo(300);
    psql(`SET session_replication_role = replica; UPDATE craft_counter_changes SET created_at = now() - interval '290 minutes' WHERE project_id='${s.projectId}'; UPDATE task_checklist_items SET completed_at = now() - interval '290 minutes' WHERE completed_at > now() - interval '1 hour' AND task_id IN (SELECT id FROM tasks WHERE project_id='${s.projectId}');`);
    const cut = await saved(s.projectId, "quiet-timer", { action: "settle", client_key: tapKey() });
    assert.equal(cut.result.saved?.ended_by, "break", JSON.stringify(cut.result));
    const id = psql(`SELECT id FROM work_sessions WHERE project_id='${s.projectId}';`), minutes = () => Number(psql(`SELECT minutes FROM work_sessions WHERE id='${id}';`)), was = minutes();
    v = (await saved(s.projectId, "add-back", { action: "add", session_id: id })).view;
    assert.ok(minutes() > was);
    assert.match(v.last_change.text, /added back to a sitting$/);
    await undoLast(s.projectId, v);
    assert.equal(minutes(), was);
  });

  await test("S2B db 7 an Undo offered on an old screen is refused with plain words and changes nothing", async () => {
    const m = await mittensAt20();
    const old = (await saved(m.projectId, "row", tapNext(await getView(m.projectId)))).view; // this screen offers 21 → 20
    await saved(m.projectId, "row", tapNext(old)); // another device goes on to 22
    const before = shown(m.projectId);
    const r = await post(m.projectId, ...undoCall(old.last_change));
    assert.equal(r.status, 409, JSON.stringify(r.body).slice(0, 300));
    assert.ok(r.body.error.length > 20 && !/stale|undefined|null|\{/.test(r.body.error), r.body.error);
    assert.equal(shown(m.projectId), before);
    assert.equal(shows(r.body.view).number, "22", "and the screen shows the real count");
    const reached = await saved(m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
    await saved(m.projectId, "row", tapNext(reached.view));
    const gone = await post(m.projectId, ...undoCall(old.last_change));
    assert.equal(gone.status, 409);
  });

  /** The screen's timer over the real route; `lose` drops the next answers after the server has done the work. */
  const screenTimer = (projectId) => {
    const sent = []; let lose = 0;
    const quiet = Q.createQuietTimer(async (body) => {
      sent.push({ ...body });
      const r = await post(projectId, "quiet-timer", body);
      if (lose > 0) { lose--; return { ok: false, status: null, body: null, reason: null }; }
      return { ok: r.status === 200, status: r.status, body: r.body, reason: r.body.reason ?? null };
    }, tapKey);
    return { quiet, sent, lose: (n = 1) => { lose = n; } };
  };
  await test("S2B db 8 play and pause through the quiet timer: the clock keeps today's total; a pause whose answer was lost is sent again as the same call and saves one sitting", async () => {
    clearTimer();
    const m = await mittensAt20(), t = screenTimer(m.projectId);
    const started = await t.quiet.start(m.m1);
    assert.equal(started.reply.body.view.timer.running, true);
    await saved(m.projectId, "row", tapNext(started.reply.body.view));
    beganAgo(20);
    const running = await getView(m.projectId);
    assert.match(shows(running).clock, /^(19:5\d|20:0\d)$/);
    t.lose();
    const lost = await t.quiet.pause(m.m1, running.timer.version);
    assert.equal(lost.state, "unanswered");
    const again = await t.quiet.settle(m.m1); // back on the page: the same pause, not a settle
    assert.deepEqual([again.state, again.action, again.reply.body.result.duplicate], ["answered", "pause", true]);
    assert.deepEqual(t.sent[1], t.sent[2]);
    assert.deepEqual([sessionsOf(m.projectId), timerOf()], [1, "none"]);
    const v = again.reply.body.view;
    assert.deepEqual([shows(v).clock, shows(v).timer], ["20:00", "Start timer"], "today's 20 minutes stay on the clock");
  });
  await test("S2B db 9 a lost pause that saved nothing is never sent after a newer start: sent again it would pause the new sitting", async () => {
    clearTimer();
    const m = await mittensAt20(), t = screenTimer(m.projectId);
    const first = await t.quiet.start(m.m1);
    t.lose();
    await t.quiet.pause(m.m1, first.reply.body.view.timer.version); // under a minute: nothing saved, the timer cleared
    assert.deepEqual([sessionsOf(m.projectId), timerOf()], [0, "none"]);
    const second = await t.quiet.start(m.m1);
    assert.equal(t.quiet.retry(), null);
    await t.quiet.settle(m.m1);
    assert.deepEqual(t.sent.map((b) => b.action), ["start", "pause", "start", "settle"]);
    assert.equal(timerOf(), `${m.projectId}|true`, "the new sitting still runs");
    assert.equal(second.reply.body.view.timer.running, true);
  });
  await test("S2B db 10 reading the screen never saves or stops a timer; the settle it sends does, past the break, and says so; a start on another project saves this one's sitting", async () => {
    clearTimer();
    const m = await mittensAt20(), t = screenTimer(m.projectId);
    await t.quiet.start(m.m1);
    await saved(m.projectId, "row", tapNext(await getView(m.projectId)));
    psql(`UPDATE craft_projects SET break_minutes = 60 WHERE project_id='${m.projectId}';`);
    beganAgo(12);
    const hat = seedPiece(a.id, { name: "Fake Hat", sections: [{ name: "Body", word: "round", rows: rows(4, (n) => `Rnd ${n} · knit`), ticked: 1 }] });
    await getView(m.projectId); await getView(hat.projectId);
    assert.deepEqual([sessionsOf(m.projectId), timerOf()], [0, `${m.projectId}|true`]);
    assert.equal((await t.quiet.settle(null)).reply.body.result.saved, null, "under the break: nothing");
    const other = await getView(hat.projectId);
    assert.deepEqual([shows(other).clock, shows(other).timer, other.other_timer?.project_name], ["00:00", "Start timer", "Fake Mittens"]);
    const onHat = await screenTimer(hat.projectId).quiet.start(hat.part);
    assert.deepEqual([onHat.reply.body.result.saved.ended_by, onHat.reply.body.result.saved.minutes, timerOf()], ["switch", 12, `${hat.projectId}|true`]);
    clearTimer();
  });

  await test("S2B db 11 'about N in so far' comes with the row gauge and goes with it", async () => {
    const m = await mittensAt20();
    psql(`UPDATE craft_segments SET measure_unit='in', measure_amount=3 WHERE id='${m.segs.hand}';`);
    assert.equal(shows(await getView(m.projectId)).cue.text, "Above the thumb gap");
    await saved(m.projectId, "row-gauge", { rows_per_inch: 7 });
    assert.equal(shows(await getView(m.projectId)).cue.text, "Above the thumb gap · about 2.9 in so far");
    await saved(m.projectId, "row-gauge", { rows_per_inch: null });
    assert.equal(shows(await getView(m.projectId)).cue.text, "Above the thumb gap");
  });
} finally {
  clearTimer();
  await dropUsers();
}
finish("Craft slice 2 app (DB)");
