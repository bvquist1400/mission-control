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
import { url, anon, key, psql, rpc, sleep, test, finish, user, dropUsers, age, tapKey, seedMittens, seedPiece, shown, sittings, doneIn, convert, correct } from "./fixtures/craft/slice1.mjs";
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
for (const name of ["row", "total", "reached", "match", "switch-back", "raise-undo", "add-back", "quiet-timer", "row-gauge", "sittings", "check", "frog", "timer", "break"]) ROUTES[name] = await import(`../src/app/api/craft/[projectId]/${name}/route.ts`);
const detailRoute = await import("../src/app/api/craft/[projectId]/route.ts");
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const taskCraftRoute = await soft("../src/app/api/tasks/[id]/craft/route.ts"), PV = await soft("../src/lib/craft/pattern-view.ts"), A = await import("../src/lib/craft/actions.ts");
const { CraftPacePage } = await soft("../src/components/craft/CraftPacePage.tsx"), PP = await soft("../src/lib/craft/pace-page.ts");
/** The Pace page's props with one project's details and no pace read yet. */
const pageProps = (view, extra = {}) => ({ openId: view.project.id, pace: { reply: null, old: true, failed: false }, places: [], shown: { id: view.project.id, view, failed: false }, runningId: null, change: { busy: null, failed: null, retry() {}, onAnyway() {}, onLink() {} }, unsaved: "", locked: false, busy: null, breakTime: null,
  on: { show() {}, resume() {}, again() {}, log() {}, addBack() {}, undoAddBack() {}, adjust() {}, remove() {} }, ...extra });
const First = await soft("../src/lib/craft/check-first.ts");
const Sheets = await import("../src/components/craft/CraftSheets.tsx");
const Adj = await soft("../src/lib/craft/adjust-time.ts"), sessionRoute = await import("../src/app/api/work-sessions/[id]/route.ts"), paceRoute = await import("../src/app/api/craft/pace/route.ts");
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
  assert.equal(r.status, name === "frog" || name === "sittings" ? 201 : 200, `${name} ${JSON.stringify(body)}: ${JSON.stringify(r.body).slice(0, 400)}`);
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
    // The thumb step is due before round 1, so it comes first (fix round 1, item 7); Match follows once it is done.
    assert.deepEqual(c.cue, { kind: "check", title: "Before round 1", text: "Thumb: put 13 sts on waste yarn", button: "Done" });
    const cleared = await saved(m.projectId, "check", { item_ids: [m.items.thumbNote] });
    assert.deepEqual([place(cleared.view ?? await getView(m.projectId)), shows(await getView(m.projectId)).cue], ["Top decreases · Round 1", { kind: "complete", title: "Hand complete · 20 repeats", text: "Use this count on Mitten 2?", button: "Match Mitten 2" }]);
    assert.equal(V.arrivalText(reached.view, m.m1), "Hand complete · Top decreases · Round 1", "the toast (the cue is the thumb step)");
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
    await saved(m.projectId, "check", { item_ids: [m.items.thumbNote] });
    const items = shown(m.projectId), structure = segs(m.projectId, m.segs.hand2);
    const matched = await saved(m.projectId, "match", { action: "match", segment_id: offer.targets[0].segment_id, match_segment_id: offer.segment_id });
    assert.deepEqual([matchOf(m.segs.hand2), shown(m.projectId), segs(m.projectId, m.segs.hand2), sittings(m.projectId)], [m.segs.hand, items, structure, sat], "a reference only");
    assert.deepEqual([shows(matched.view).cue.text, shows(matched.view).cue.button], ["Mitten 2 will use this as a guide.", "Undo match"]);
    // Matched with a step due again: the step first, then Undo match.
    psql(`UPDATE task_checklist_items SET is_done=false, completed_at=NULL WHERE id='${m.items.thumbNote}';`);
    assert.equal(shows(await getView(m.projectId)).cue.button, "Done");
    await saved(m.projectId, "check", { item_ids: [m.items.thumbNote] });
    assert.equal(shows(await getView(m.projectId)).cue.button, "Undo match");
    const ticked = shown(m.projectId);
    psql(`UPDATE craft_projects SET active_part_id='${m.m2}' WHERE project_id='${m.projectId}';`);
    const two = shows(await getView(m.projectId));
    assert.deepEqual([two.part, two.number, two.cue.text], ["Mitten 2", "0", "Above the thumb gap · Mitten 1 reached at 20"]);
    await saved(m.projectId, "match", { action: "unmatch", segment_id: m.segs.hand2 });
    assert.deepEqual([matchOf(m.segs.hand2), shown(m.projectId), segs(m.projectId, m.segs.hand2)], ["-", ticked, structure]);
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
    assert.match(v.last_change.text, /added back to a session$/);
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

  // ── Part C ─────────────────────────────────────────────────────────────────
  const words = (markup) => markup.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
  /** Pace's line under a sitting the timer cut, as the screen draws it. */
  const cutLine = (view) => { assert.equal(typeof CraftPacePage, "function"); const m = renderToStaticMarkup(createElement(CraftPacePage, pageProps(view))).match(/<p class="ck-cut">([\s\S]*?)<\/p>/); return m ? words(m[1]) : null; };
  /** A real quiet sitting the timer ended at its break time: started 5 hours ago, one round 10 minutes in, break 60, settled now. */
  async function breakSitting() {
    clearTimer();
    const m = await mittensAt20();
    await saved(m.projectId, "quiet-timer", { action: "start", client_key: tapKey(), part_id: m.m1 });
    await saved(m.projectId, "row", tapNext(await getView(m.projectId)));
    psql(`UPDATE craft_projects SET break_minutes = 60 WHERE project_id='${m.projectId}';`);
    beganAgo(300);
    psql(`SET session_replication_role = replica; UPDATE craft_counter_changes SET created_at = now() - interval '290 minutes' WHERE project_id='${m.projectId}'; UPDATE task_checklist_items SET completed_at = now() - interval '290 minutes' WHERE completed_at > now() - interval '1 hour' AND task_id IN (SELECT id FROM tasks WHERE project_id='${m.projectId}');`);
    const cut = await saved(m.projectId, "quiet-timer", { action: "settle", client_key: tapKey() });
    assert.equal(cut.result.saved?.ended_by, "break", JSON.stringify(cut.result));
    const id = psql(`SELECT id FROM work_sessions WHERE project_id='${m.projectId}';`);
    return { m, id, minutes: () => Number(psql(`SELECT minutes FROM work_sessions WHERE id='${id}';`)), cutMinutes: Number(psql(`SELECT cut_minutes FROM craft_sitting_details WHERE session_id='${id}';`)) };
  }

  await test("S2C db 1 Pace's Add back on a real sitting the quiet timer ended at the break: the line offers exactly the cut minutes, adding gives them to that sitting only, and its Undo takes them off, from the toast or from the line", async () => {
    const { m, id, minutes, cutMinutes } = await breakSitting(), was = minutes(), time = A.minutesText(cutMinutes);
    assert.ok(cutMinutes >= 200, `${cutMinutes} cut`);
    let v = await getView(m.projectId);
    assert.deepEqual(v.recent_sittings.find((x) => x.id === id).cut, { state: "offer", minutes: cutMinutes, change_id: null });
    assert.equal(cutLine(v), `Ended by the timer Add back ${time} Adjust time Delete`);
    const rowsBefore = shown(m.projectId), sessions = sessionsOf(m.projectId);
    const added = await saved(m.projectId, "add-back", { action: "add", session_id: id });
    v = added.view;
    assert.equal(minutes(), was + cutMinutes);
    assert.equal(cutLine(v), `Ended by the timer · ${time} added back Undo Adjust time Delete`);
    assert.equal(v.recent_sittings.find((x) => x.id === id).cut.change_id, added.result.change_id, "the line's Undo is the toast's");
    // The same tap again (a retry): refused as already added, nothing added twice.
    const again = await post(m.projectId, "add-back", { action: "add", session_id: id });
    assert.deepEqual([again.status, again.body.reason, minutes()], [409, "already_added", was + cutMinutes]);
    v = (await saved(m.projectId, "add-back", { action: "undo", change_id: added.result.change_id })).view;
    assert.equal(minutes(), was);
    assert.equal(cutLine(v), `Ended by the timer Add back ${time} Adjust time Delete`, "offered again");
    assert.deepEqual([shown(m.projectId), sessionsOf(m.projectId)], [rowsBefore, sessions], "no round and no other sitting changed");
  });

  await test("S2C db 2 Add back's edges say it plainly: over 24 hours isn't offered (and the server refuses it); once the sitting was edited its Undo is gone (and refused)", async () => {
    const { m, id, minutes, cutMinutes } = await breakSitting();
    const set = (n) => psql(`UPDATE work_sessions SET minutes = ${n} WHERE id='${id}';`);
    const first = minutes();
    set(1441 - cutMinutes);
    assert.match(cutLine(await getView(m.projectId)), /can't be added back: the sitting would be over 24 hours Adjust time Delete$/);
    const refused = await post(m.projectId, "add-back", { action: "add", session_id: id });
    assert.deepEqual([refused.status, refused.body.reason, refused.body.error], [409, "too_long", "With those minutes the session would be over 24 hours. Nothing was changed."]);
    set(first);
    const added = await saved(m.projectId, "add-back", { action: "add", session_id: id });
    set(minutes() + 5);
    assert.match(cutLine(await getView(m.projectId)), /added back Adjust time Delete$/);
    const undo = await post(m.projectId, "add-back", { action: "undo", change_id: added.result.change_id });
    assert.deepEqual([undo.status, undo.body.reason, undo.body.error], [409, "changed_since", "That sitting was changed since, so this can't be undone. Nothing was changed."]);
  });

  await test("S2C db 3 the row gauge typed in Yarn & tools comes back on the view, and the Pattern tab's 'so far' line comes and goes with it", async () => {
    const m = await mittensAt20();
    psql(`UPDATE craft_segments SET measure_unit='in', measure_amount=3 WHERE id='${m.segs.hand}';`);
    const small = (v) => PV.patternModel(v).sections.find((x) => x.state === "now").small;
    let v = await getView(m.projectId);
    assert.equal(v.row_gauge, null);
    assert.doesNotMatch(small(v).join(" "), /so far/);
    v = (await saved(m.projectId, "row-gauge", { rows_per_inch: 7 })).view;
    assert.deepEqual([v.row_gauge, small(v).includes("About 2.9 in so far at your row gauge.")], [7, true], JSON.stringify(small(v)));
    v = (await saved(m.projectId, "row-gauge", { rows_per_inch: null })).view;
    assert.equal(v.row_gauge, null);
    assert.doesNotMatch(small(v).join(" "), /so far/);
  });

  await test("S2C db 4 Log sitting with the Hand still open: what the sheet says it saves is what the server saves (corrected rounds left out), and nothing in Top decreases is ticked or linked", async () => {
    clearTimer();
    const m = await mittensAt20(); // rounds 16 to 20 came from a correction
    let v = await getView(m.projectId);
    for (let i = 0; i < 2; i++) v = (await saved(m.projectId, "row", tapNext(v))).view;
    const server = psql(`SELECT coalesce(string_agg(craft_row::text, ',' ORDER BY craft_row), '') FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND is_done AND craft_tick_is_correction('${a.id}', id);`);
    assert.equal(v.row_states.filter((x) => x.corrected).map((x) => x.row).join(","), server, "the screen knows the same corrections as the server");
    assert.equal(server.split(",").length, 5);
    const part = v.active_part, { rows: can, total } = A.loggableRows(v.row_states, part);
    const top = Number(psql(`SELECT from_row FROM craft_segments WHERE id='${m.segs.top}';`));
    assert.ok(can.every((x) => x.row < top) && total < top);
    const from = can.filter((x) => x.done && x.corrected)[0].row - 1, form = { from, to: total, quarter: 0, note: "", key: `sit-${randomUUID()}`, minutesTouched: true, partway: false };
    const plan = A.sittingPlan(can, total, form.from, form.to);
    assert.equal(plan.link.length, 2, "two rounds were knitted");
    assert.deepEqual([plan.tick, plan.untick, A.partwayRow(can, total, form.to)], [[], [], null]);
    const res = await post(m.projectId, "sittings", A.logSittingBody(part, null, form, 25));
    assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 300));
    assert.deepEqual([res.body.result.saved_rows, res.body.result.in_progress_row ?? null], [plan.link, null]);
    assert.equal(shows(res.body.view).number, "22", "the count is untouched");
    assert.equal(doneIn(m.m1, m.segs.top), 0);
  });

  await test("S2C db 5 the task panel's place: any of the project's craft tasks gives the counter's own place and link; the open Hand's measuring step is named until Mark reached; a plain task and another person's task give nothing", async () => {
    const m = await mittensAt20();
    const ask = async (taskId, who = a) => { const r = await taskCraftRoute.GET(req(who, "GET", `/api/tasks/${taskId}/craft`), { params: Promise.resolve({ id: taskId }) }); assert.equal(r.status, 200); return r.json(); };
    const taskOf = (segId) => psql(`SELECT task_id FROM craft_segments WHERE id='${segId}';`), hand = taskOf(m.segs.hand);
    const step = psql(`SELECT id FROM task_checklist_items WHERE task_id='${hand}' AND craft_part_id IS NULL AND text LIKE 'Check: hand 3 in%';`);
    const place = { project_id: m.projectId, craft: "knit", line: "Fake Mittens · Hand · Repeats completed 20" };
    assert.deepEqual(await ask(hand), { resume: place, measure_step_ids: [step] });
    const elsewhere = await ask(taskOf(m.segs.top));
    assert.deepEqual(elsewhere.resume, place, "the project's place, whichever of its tasks is open");
    assert.ok(!elsewhere.measure_step_ids.includes(step));
    await saved(m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
    const after = await ask(hand);
    assert.deepEqual([after.resume.line, after.measure_step_ids], ["Fake Mittens · Top decreases · Round 1 of 6", []]);
    const plain = randomUUID();
    psql(`INSERT INTO tasks (id, user_id, title) VALUES ('${plain}', '${a.id}', 'Fake plain task');`);
    assert.deepEqual(await ask(plain), { resume: null, measure_step_ids: [] });
    const b = await user("craft-slice2-app-b");
    assert.deepEqual(await ask(hand, b), { resume: null, measure_step_ids: [] }, "another person's task");
  });

  await test("S2N db 1 a made-up cuff like Brent's, on round 18 with the 2.5 in step due: Not yet changes nothing in the database; 'Count round 18 anyway' counts one round and leaves the step an earlier one; Yes ticks the step, then the round", async () => {
    const STEP = "Check: cuff 2.5 in from cast-on? Then switch to US 7";
    const seed = () => {
      const p = seedPiece(a.id, { name: "Fake Mitten 2", stitches: 40, sections: [{ name: "Cuff", word: "round", ticked: 17, rows: [...rows(17, (n) => `Rnd ${n}${n > 14 ? " (est.)" : ""} · k1, p1 rib`), "Rnd 18 · knit (US 7)", "Rnd 19 · knit (US 7)"] }] });
      const step = randomUUID(), at = `(SELECT sort_order FROM task_checklist_items WHERE id='${p.items["Cuff:17"]}')`;
      psql(`UPDATE task_checklist_items SET sort_order = sort_order + 10 WHERE id IN ('${p.items["Cuff:18"]}','${p.items["Cuff:19"]}'); INSERT INTO task_checklist_items (id, user_id, task_id, text, is_done, sort_order) VALUES ('${step}','${a.id}','${p.tasks.Cuff}','${STEP}',false,${at} + 1);`);
      age(p.projectId);
      return { ...p, step };
    };
    const ticks = (p) => psql(`SELECT (SELECT count(*) FROM task_checklist_items WHERE task_id='${p.tasks.Cuff}' AND craft_row IS NOT NULL AND is_done) || '|' || (SELECT is_done FROM task_checklist_items WHERE id='${p.step}');`);
    const all = (p) => psql(`SELECT md5((SELECT string_agg(to_jsonb(i)::text, ',' ORDER BY i.id) FROM task_checklist_items i WHERE i.task_id='${p.tasks.Cuff}') || (SELECT to_jsonb(c)::text FROM craft_projects c WHERE c.project_id='${p.projectId}')) || '|' || (SELECT count(*) FROM craft_counter_changes WHERE project_id='${p.projectId}') || '|' || (SELECT count(*) FROM work_sessions WHERE project_id='${p.projectId}');`);
    /** Presses one of the sheet's buttons; what goes to the routes is what the screen sends. */
    const press = async (p, button) => {
      const view = await getView(p.projectId), sent = [], calls = [];
      assert.deepEqual([shows(view).number, view.due_checks.map((check) => check.id), shows(view).cue.kind], ["18", [p.step], "check"]);
      const actions = First.checkFirstActions({ checkIds: view.due_checks.map((check) => check.id), close: () => {},
        next: () => { const body = tapNext(view); sent.push(["row", body.mode, body.position.done, Boolean(body.client_key)]); calls.push(saved(p.projectId, "row", body)); },
        tickChecks: async (ids) => { sent.push(["check", ids]); await saved(p.projectId, "check", { item_ids: ids }); return { ok: true }; } });
      await actions[button]();
      await Promise.all(calls);
      return { sent, view: await getView(p.projectId) };
    };
    const p = seed(), was = all(p);
    assert.match(First.checkFirstWords(await getView(p.projectId)).notYet, /Keep going with k1, p1 rib until it's done; the extra rounds aren't counted\.$/);
    const no = await press(p, "notYet");
    assert.deepEqual([no.sent, all(p), ticks(p)], [[], was, "17|false"]);
    assert.deepEqual([shows(no.view).number, shows(no.view).cue.text, no.view.earlier_checks], ["18", "Cuff 2.5 in from cast-on? Then switch to US 7", []], "still round 18, the step still due");
    const on = await press(p, "anyway");
    assert.deepEqual([on.sent, ticks(p)], [[["row", "next", 17, true]], "18|false"]);
    assert.deepEqual([shows(on.view).number, on.view.due_checks, on.view.earlier_checks.map((check) => check.id)], ["19", [], [p.step]]);
    const q = seed(), yes = await press(q, "yes");
    assert.deepEqual([yes.sent, ticks(q)], [[["check", [q.step]], ["row", "next", 17, true]], "18|true"]);
    assert.deepEqual([shows(yes.view).number, yes.view.due_checks, yes.view.earlier_checks], ["19", [], []]);
  });

  await test("S2R app db 1 the sleeve's rounds 31, 32 and 33: the Pattern pane gives the counter's instruction, the decrease on 32 only, with 54 → 52 stitches", async () => {
    const p = seedPiece(a.id, { name: "Fake Sleeve", stitches: 60, sections: [{ name: "Cuff", word: "round", rows: rows(4, (n) => `Rnd ${n} · k2, p2`), ticked: 4 }, { name: "Sleeve", word: "round", rows: [], room: 80, check: "Check: sleeve 17 in from the cuff?" }] });
    const DEC = "knit to 3 before the marker, k2tog, k1, slip marker, k1, ssk, knit to end";
    const changes = { kind: "measured", measure_text: "sleeve 17 in from the cuff", measure_amount: 17, measure_unit: "in", estimate_repeats: 72, start_stitches: 60, lines: [{ words: "knit, slipping the marker" }],
      steps: [{ every_rows: 8, times: 6, words: DEC, stitch_change: -2 }, { every_rows: 6, times: 4, words: DEC, stitch_change: -2 }] };
    const pv = await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "preview", p_changes: changes });
    await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Sleeve, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
    await correct(a, p.part, 30); age(p.projectId);
    const seen = [];
    for (let i = 0; i < 3; i++) {
      const view = await getView(p.projectId), c = shows(view), now = PV.patternModel(view).sections.find((x) => x.state === "now");
      seen.push([c.number, c.instruction, c.meta[0]]);
      assert.equal(now.text[0], c.instruction, `round ${31 + i}`);
      if (i < 2) await saved(p.projectId, "row", tapNext(view));
    }
    assert.deepEqual(seen, [["30", "Knit, slipping the marker", "54 stitches"], ["31", `K${DEC.slice(1)}`, "54 → 52 stitches"], ["32", "Knit, slipping the marker", "52 stitches"]]);
  });

  await test("S2T db 1 the list says which projects are finished: stage Done with open rounds, Cancelled, every piece finished; On Hold and the rest aren't; /craft still opens the same one", async () => {
    const make = (name, ticked, stage) => { const p = seedPiece(a.id, { name, sections: [{ name: "Body", word: "round", rows: rows(4, (n) => `Rnd ${n} · knit`), ticked }] }); if (stage) psql(`UPDATE projects SET stage='${stage}' WHERE id='${p.projectId}';`); return p; };
    const made = { done: make("List done", 1, "Done"), cancelled: make("List cancelled", 1, "Cancelled"), knitted: make("List knitted", 4), hold: make("List on hold", 1, "On Hold"), open: make("List open", 1) };
    const { projects } = await getView(made.open.projectId);
    const says = Object.fromEntries(Object.entries(made).map(([k, p]) => [k, projects.find((x) => x.id === p.projectId).finished ?? null]));
    assert.deepEqual(says, { done: "Finished", cancelled: "Cancelled", knitted: "Finished", hold: null, open: null });
    assert.equal((await getView(made.done.projectId)).active_part.current_row, 2, "a finished project still opens at its place");
    psql(`DELETE FROM projects WHERE id IN ('${Object.values(made).map((p) => p.projectId).join("','")}');`);
  });

  // What the refusal's words name, sent as the screen sends it (S2T db 2, S2U).
  const hatId = seedPiece(a.id, { name: "Fake Hat 2", sections: [{ name: "Body", word: "round", rows: rows(4, (n) => `Rnd ${n} · knit`), ticked: 1 }] }).projectId;
  const press = {
    next: async (m, times) => { for (let i = 0; i < times; i++) await saved(m.projectId, "row", tapNext(await getView(m.projectId))); },
    plus: async (m, times) => { for (let i = 0; i < times; i++) await saved(m.projectId, "row", tapCount(await getView(m.projectId), "plus")); },
    /** The Ripped back sheet as it opens (the last round), or from the round the words name. */
    rip: async (m, fromN) => {
      const v = await getView(m.projectId), part = v.active_part, choices = A.undoChoices(v.row_states, part.total_rows, 40, v.undo_floor ?? 0, part.current_row);
      const from = fromN === null ? choices[0] : choices.find((row) => v.row_numbers[row].n === fromN && v.row_numbers[row].section === "Hand");
      assert.ok(from, `the sheet offers round ${fromN}`);
      return saved(m.projectId, "frog", A.frogBody(part, A.frogPlan(v.row_states, part.total_rows, part.id, v.rip_sittings, from, part.current_row), { note: "", key: tapKey(), exclude: [] }));
    },
  };
  const knit = async (m, times, end = "pause") => {
    clearTimer();
    const was = sessionsOf(m.projectId);
    await saved(m.projectId, "quiet-timer", { action: "start", part_id: m.m1, client_key: tapKey() });
    await press.next(m, times); beganAgo(12);
    if (end === "break") psql(`UPDATE craft_projects SET break_minutes = 60 WHERE project_id='${m.projectId}'; SET session_replication_role = replica; UPDATE craft_timers SET sitting_started_at = now() - interval '300 minutes', running_since = now() - interval '300 minutes' WHERE user_id='${a.id}'; UPDATE craft_counter_changes SET created_at = now() - interval '290 minutes' WHERE project_id='${m.projectId}'; UPDATE task_checklist_items SET completed_at = now() - interval '290 minutes' WHERE completed_at > now() - interval '1 hour' AND task_id IN (SELECT id FROM tasks WHERE project_id='${m.projectId}');`);
    await saved(end === "switch" ? hatId : m.projectId, "quiet-timer", { action: end === "break" ? "settle" : end, client_key: tapKey(), ...(end === "switch" ? {} : { part_id: m.m1 }) });
    assert.equal(sessionsOf(m.projectId), was + 1, end);
  };
  const mark = (m) => post(m.projectId, "reached", { action: "mark", part_id: m.m1, segment_id: m.segs.hand });
  const reachedAt = async (m, label) => { const r = await mark(m); assert.deepEqual([r.status, r.body.result?.reached_count ?? r.body.result?.repeats ?? r.body.error], [200, doneIn(m.m1, m.segs.hand)], label); return doneIn(m.m1, m.segs.hand); };
  const refused = async (m) => { const before = shown(m.projectId), r = await mark(m); assert.equal(r.status, 409); assert.equal(r.body.reason, "in_sitting"); assert.equal(shown(m.projectId), before, "nothing was changed"); return r.body.error; };

  await test("S2T db 2 Mark reached refused after Next, then pause, a switch or the break, then −: each step the words name, sent as the screen sends it, gets there; several, none counted and a round left partway too", async () => {
    const ONE = "Not marked: round 21 was counted in a saved session, then taken off. If you knitted it, tap Next, then Mark reached. If not: Ripped back in the ⋯ menu, Rip back, tap + once, then Mark reached. Nothing was changed.";
    for (const end of ["pause", "switch", "break"]) {
      const make = async () => { const m = await mittensAt20(); await knit(m, 1, end); await correct(a, m.m1, 20); age(m.projectId); assert.equal(await refused(m), ONE, end); return m; };
      const yes = await make(); await press.next(yes, 1); assert.equal(await reachedAt(yes, `${end}: Next`), 21);
      const no = await make(); await press.rip(no, null); await press.plus(no, 1); assert.equal(await reachedAt(no, `${end}: rip, +`), 20);
    }
    const two = async () => { const m = await mittensAt20(); await knit(m, 2); await correct(a, m.m1, 20); age(m.projectId); assert.match(await refused(m), /^Not marked: rounds 21–22 were counted .* tap Next 2 times, then Mark reached\. If not: tap \+ once, then Ripped back in the ⋯ menu from round 21, Rip back, then Mark reached\./); return m; };
    const twoYes = await two(); await press.next(twoYes, 2); assert.equal(await reachedAt(twoYes, "two: Next"), 22);
    const twoNo = await two(); await press.plus(twoNo, 1); await press.rip(twoNo, 21); assert.equal(await reachedAt(twoNo, "two: +, rip"), 20);
    const lower = async () => { const m = await mittensAt20(); await knit(m, 1); await correct(a, m.m1, 18); age(m.projectId); assert.match(await refused(m), /^Not marked: round 21 was counted .* tap Next 3 times, .* tap \+ 2 times, then Ripped back in the ⋯ menu from round 19,/); return m; };
    const lowYes = await lower(); await press.next(lowYes, 3); assert.equal(await reachedAt(lowYes, "below: Next"), 21);
    const lowNo = await lower(); await press.plus(lowNo, 2); await press.rip(lowNo, 19); assert.equal(await reachedAt(lowNo, "below: +, rip"), 18);
    const zero = await mittensAt20(); await correct(a, zero.m1, 0); age(zero.projectId); await knit(zero, 1); await correct(a, zero.m1, 0); age(zero.projectId);
    assert.match(await refused(zero), /^Not marked: round 1 was counted .* tap Next, then Mark reached\. Nothing was changed\.$/); await press.next(zero, 1); assert.equal(await reachedAt(zero, "none counted: Next"), 1);
    // Left partway in Log sitting, never counted: Next is the way out (Ripped back can't take it out of the sitting's details).
    const part = await mittensAt20(); await press.next(part, 1); await correct(a, part.m1, 20); age(part.projectId);
    const v = await getView(part.projectId), t = Date.now();
    await saved(part.projectId, "sittings", { part_id: part.m1, use_timer: false, timer_version: null, minutes: 10, started_at: new Date(t - 1200000).toISOString(), ended_at: new Date(t - 600000).toISOString(), from_row: v.active_part.current_row - 1, to_row: v.active_part.current_row - 1, to_quarter: 0, expected_row: v.active_part.current_row, note: null, idempotency_key: tapKey(), in_progress: true });
    assert.equal(await refused(part), "Not marked: round 21 isn't finished but is in a saved session. When you've knitted it, tap Next, then Mark reached. Nothing was changed.");
    await press.next(part, 1); assert.equal(await reachedAt(part, "partway: Next"), 21);
    clearTimer();
  });

  /** Log sitting for the round being worked on, left partway (none finished). */
  const leavePartway = async (m, minutes = 10) => {
    const v = await getView(m.projectId), t = Date.now(), at = v.active_part.current_row;
    await saved(m.projectId, "sittings", { part_id: m.m1, use_timer: false, timer_version: null, minutes, started_at: new Date(t - 1200000).toISOString(), ended_at: new Date(t - 600000).toISOString(), from_row: at - 1, to_row: at - 1, to_quarter: 0, expected_row: at, note: null, idempotency_key: tapKey(), in_progress: true });
  };
  await test("S2U db 1 the refusal names Ripped back only where it gets there: a round both finished and partway, and one whose partway place outlived its link, get Next only (and Ripped back really is refused); 40 + taps still reach the named round, 41 don't", async () => {
    const NEXT = (which, them, taps) => `Not marked: ${which} counted in a saved session, then taken off. If you knitted ${them}, tap Next${taps}, then Mark reached. Nothing was changed.`;
    const both = async () => { const m = await mittensAt20(); await knit(m, 1); await correct(a, m.m1, 20); age(m.projectId); await leavePartway(m); assert.equal(await refused(m), NEXT("round 21 was", "it", "")); return m; };
    const yes = await both(); await press.next(yes, 1); assert.equal(await reachedAt(yes, "both: Next"), 21);
    // What round 2 told her to do: the place in the sitting's details stays, so it is refused again, now with no link left.
    const old = await both(); await press.rip(old, null); await press.plus(old, 1);
    const state = (await getView(old.projectId)).row_states.find((s) => s.row === 48);
    assert.deepEqual([state.done, state.linked, state.in_progress, state.kept_partway], [false, false, false, true], "only the details are left");
    assert.equal(await refused(old), "Not marked: round 21 isn't finished but is in a saved session. When you've knitted it, tap Next, then Mark reached. Nothing was changed.");
    await press.next(old, 1); assert.equal(await reachedAt(old, "details only: Next"), 21);
    // A round counted later, over that surviving detail, then taken off again.
    const again = await both(); await press.rip(again, null); await press.plus(again, 1); await knit(again, 1); await correct(a, again.m1, 20); age(again.projectId);
    assert.equal(await refused(again), NEXT("round 21 was", "it", "")); await press.next(again, 1); assert.equal(await reachedAt(again, "counted over details: Next"), 21);
    // The picker's 40: at 61 with 20 left, + 40 times shows rounds 21 to 60; at 62, + 41 times would show 22 to 61.
    const far = async (times) => { const m = await mittensAt20(); await knit(m, times); await correct(a, m.m1, 20); age(m.projectId); return m; };
    const edge = await far(41);
    assert.match(await refused(edge), /^Not marked: rounds 21–61 were counted .* tap Next 41 times, .* If not: tap \+ 40 times, then Ripped back in the ⋯ menu from round 21, Rip back, then Mark reached\./);
    await press.plus(edge, 40); await press.rip(edge, 21); assert.equal(await reachedAt(edge, "40: +, rip"), 20);
    const past = await far(42);
    assert.equal(await refused(past), NEXT("rounds 21–62 were", "that far", " 42 times"));
    await press.next(past, 42); assert.equal(await reachedAt(past, "41: Next"), 62);
    clearTimer();
  });

  await test("S2U db 2 Ripped back and Undo rounds… on an open measured section: the sheet says what the server does, with a later section's rows saved, none after it, or one ticked there; from a saved sitting or none; then Next and Mark reached; a fixed section is unchanged", async () => {
    const words = (view, mode, to) => renderToStaticMarkup(createElement(Sheets.UndoRowsSheet, { open: true, onClose: () => {}, view, part: view.active_part, send: async () => ({ ok: true }), initialMode: mode, initialTo: to }))
      .replace(/<!-- -->/g, "").replace(/&#x27;/g, "'").match(/Takes off [^<]*/)?.[0];
    const only = async () => { // the open section is the piece's last: no row after it
      const p = seedPiece(a.id, { name: "Fake Sleeve 2", sections: [{ name: "Cuff", word: "round", rows: rows(4, (n) => `Rnd ${n} · k2, p2`), ticked: 4 }, { name: "Hand", word: "round", rows: [], room: 80, check: "Check: sleeve 17 in from the cuff?" }] });
      const changes = { kind: "measured", measure_text: "sleeve 17 in from the cuff", measure_amount: 17, measure_unit: "in", estimate_repeats: 72, lines: [{ words: "knit" }] };
      const pv = await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Hand, p_action: "preview", p_changes: changes });
      await rpc(a, "craft_section_structure", { p_segment_id: p.segs.Hand, p_action: "commit", p_changes: changes, p_fingerprint: pv.fingerprint });
      await correct(a, p.part, 20); age(p.projectId);
      return { projectId: p.projectId, m1: p.part, segs: { hand: p.segs.Hand } };
    };
    const ticked = async () => { // a later section already has a ticked round
      const m = await mittensAt20();
      psql(`UPDATE task_checklist_items SET is_done = true, completed_at = '2026-12-10T23:00:00Z' WHERE craft_part_id='${m.m1}' AND craft_row = (SELECT from_row FROM craft_segments WHERE id='${m.segs.top}');`);
      return m;
    };
    const ticks = (m) => psql(`SELECT coalesce(string_agg(craft_row::text, ',' ORDER BY craft_row), '') FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND is_done;`).split(",").map(Number);
    /** Goes back `count` rounds in a mode; the sheet's words, its plan and the database must agree. */
    const back = async (m, mode, count, label) => {
      const v = await getView(m.projectId), part = v.active_part, was = ticks(m), n = v.place.done;
      const choices = A.undoChoices(v.row_states, part.total_rows, mode === "rip" ? 40 : undefined, v.undo_floor ?? 0, part.current_row), from = choices[count - 1];
      assert.equal(choices[0], part.current_row - 1, `${label}: the first choice is the round before the place`);
      const said = words(v, mode, from), first = n - count + 1;
      assert.ok(said?.startsWith(count === 1 ? `Takes off Hand round ${n}` : `Takes off Hand rounds ${first}–${n}`) && new RegExp(`(Hand )?[Rr]ound ${first} next\\.$`).test(said), `${label}: ${said}`);
      const r = mode === "rip" ? await press.rip(m, first) : await saved(m.projectId, "row", { part_id: part.id, mode: "undo", expected_row: part.current_row, to_row: from });
      const plan = mode === "rip" ? A.frogPlan(v.row_states, part.total_rows, part.id, v.rip_sittings, from, part.current_row) : A.fixCountPlan(v.row_states, part.total_rows, from, part.current_row);
      assert.deepEqual(was.filter((row) => !ticks(m).includes(row)), mode === "rip" ? plan.ripped : plan.untick, `${label}: exactly those rounds`);
      assert.equal((mode === "rip" ? plan.ripped : plan.untick).length, count);
      assert.equal(r.view.active_part.current_row, mode === "rip" ? plan.from : plan.next, `${label}: the next round`);
      assert.equal(doneIn(m.m1, m.segs.hand), n - count);
      return { plan, result: r.result, said };
    };
    /** Next still counts, and the section can be marked reached once its saved rounds are counted again or ripped. */
    const goesOn = async (m, label) => { const n = doneIn(m.m1, m.segs.hand); await press.next(m, 1); assert.equal(doneIn(m.m1, m.segs.hand), n + 1, `${label}: Next`); assert.equal(await reachedAt(m, `${label}: Mark reached`), n + 1); };
    for (const [label, make] of [["rows after", mittensAt20], ["none after", only], ["ticked after", ticked]]) {
      for (const mode of ["rip", "undo"]) for (const count of [1, 3]) {
        const m = await make(); clearTimer();
        await back(m, mode, count, `${label}, ${mode} ${count}`);
        await goesOn(m, `${label}, ${mode} ${count}`);
      }
      // One round, then several, already taken off (the place is a saved round now), then ripped further.
      for (const off of [1, 3]) { const m = await make(); await correct(a, m.m1, 20 - off); age(m.projectId); await back(m, "rip", 2, `${label}, ${off} off`); await goesOn(m, `${label}, ${off} off`); }
      // From a saved sitting: part of it, then all of it with one round more.
      const part = await make(); await knit(part, 3);
      const some = await back(part, "rip", 1, `${label}, sitting in part`);
      assert.deepEqual([some.plan.all.length, some.plan.partly.length, some.result.excluded.length, some.result.links_removed], [0, 1, 0, 1]);
      await goesOn(part, `${label}, sitting in part`);
      const whole = await make(); await knit(whole, 2);
      const all = await back(whole, "rip", 3, `${label}, whole sitting`);
      assert.deepEqual([all.plan.all.map((s) => s.id), all.result.excluded.length, all.result.links_removed], [all.result.excluded, 1, 2]);
      await goesOn(whole, `${label}, whole sitting`);
      clearTimer();
    }
    // Ripped rounds come back with + (the sheet's hint says Fix count): the count and the place are as before.
    const undone = await mittensAt20(), before = (await getView(undone.projectId)).active_part.current_row;
    await back(undone, "rip", 2, "put back"); await press.plus(undone, 2);
    assert.deepEqual([doneIn(undone.m1, undone.segs.hand), (await getView(undone.projectId)).active_part.current_row], [20, before]);
    // A fixed section: the same as before this round.
    const hat = seedPiece(a.id, { name: "Fake Hat 3", sections: [{ name: "Body", word: "round", rows: rows(8, (n) => `Rnd ${n} · knit`), ticked: 5 }] }); age(hat.projectId);
    const hv = await getView(hat.projectId), hp = hv.active_part;
    assert.deepEqual(A.undoChoices(hv.row_states, hp.total_rows, 40, 0, hp.current_row), A.undoChoices(hv.row_states, hp.total_rows, 40, 0));
    const fixed = A.frogPlan(hv.row_states, hp.total_rows, hp.id, hv.rip_sittings, 4, hp.current_row);
    assert.deepEqual(fixed, A.frogPlan(hv.row_states, hp.total_rows, hp.id, hv.rip_sittings, 4));
    assert.equal((await saved(hat.projectId, "frog", A.frogBody(hp, fixed, { note: "", key: tapKey(), exclude: [] }))).view.active_part.current_row, 4);
  });
  await test("CT db 1 (S2 round 4) a round ticked on its own after the current one: the refusal gives the Next way only, with the right number of taps, and it gets there; the plain two and three rounds keep the recipe", async () => {
    const tickAlone = (m, n) => psql(`UPDATE task_checklist_items SET is_done = true, completed_at = now() WHERE craft_part_id='${m.m1}' AND craft_row = ${27 + n};`);
    const NEXT = (which, them, taps) => `Not marked: ${which} counted in a saved session, then taken off. If you knitted ${them}, tap Next${taps}, then Mark reached. Nothing was changed.`;
    /** Round 22 left partway, then finished through 23 and lowered to 20; with `link` gone only the sitting's details name it. */
    const codex = async (link) => {
      const m = await mittensAt20(); await press.next(m, 2); await correct(a, m.m1, 21); age(m.projectId); await leavePartway(m); await press.next(m, 1); await knit(m, 1); await correct(a, m.m1, 20); age(m.projectId);
      if (!link) psql(`DELETE FROM work_session_items w USING task_checklist_items i WHERE i.id = w.checklist_item_id AND w.in_progress AND i.craft_part_id='${m.m1}' AND i.craft_row = 49;`);
      tickAlone(m, 22);
      const at = (await getView(m.projectId)).row_states.find((s) => s.row === 49);
      assert.deepEqual([at.done, at.in_progress, Boolean(at.kept_partway)], [true, link, !link], "22 is ticked and left partway");
      return m;
    };
    for (const link of [true, false]) {
      const m = await codex(link);
      assert.equal(await refused(m), NEXT("round 23 was", "that far", " 2 times"));
      await press.next(m, 2); assert.equal(await reachedAt(m, `22 ticked alone, ${link ? "link" : "details"}: Next`), 23);
      // The recipe round 3 gave here goes in a circle: 22's partway place then stands in the way.
      const circle = await codex(link); await press.plus(circle, 2); await press.rip(circle, 21);
      assert.match(await refused(circle), /^Not marked: round 22 isn't finished but is in a saved session/);
    }
    // A ticked round past the last one in the way.
    const past = async () => { const m = await mittensAt20(); await knit(m, 2); await press.next(m, 1); await correct(a, m.m1, 20); age(m.projectId); tickAlone(m, 23); return m; };
    const p = await past(); assert.equal(await refused(p), NEXT("rounds 21–22 were", "that far", " 2 times"));
    await press.next(p, 2); assert.equal(await reachedAt(p, "23 ticked past them: Next"), 23);
    for (const n of [2, 3]) {
      const m = await mittensAt20(); await knit(m, n); await correct(a, m.m1, 20); age(m.projectId);
      assert.match(await refused(m), new RegExp(`tap Next ${n} times, .* If not: tap \\+ ${n === 2 ? "once" : "2 times"}, then Ripped back in the ⋯ menu from round 21,`));
      await press.plus(m, n - 1); await press.rip(m, 21); assert.equal(await reachedAt(m, `plain ${n}: +, rip`), 20);
    }
    clearTimer();
  });

  // ── Craft time: Adjust time ──
  const patch = async (id, body, who = a) => { const res = await sessionRoute.PATCH(req(who, "PATCH", `/api/work-sessions/${id}`, body), { params: Promise.resolve({ id }) }); return { ok: res.status === 200, status: res.status, body: await res.json(), error: null }; };
  const quietly = (m, action, more = {}) => saved(m.projectId, "quiet-timer", { action, part_id: m.m1, client_key: tapKey(), ...more });
  /** One Save of the sheet on the running sitting, as the screen sends it. */
  const adjustTimer = async (m, view, delta) => { const r = await post(m.projectId, "timer", Adj.timerAdjustBody(view.timer, delta)); return { ok: r.status === 200, error: null, ...r }; };
  const sat = (id) => { const [minutes, date, start, end, out, reason] = psql(`SELECT concat_ws('|', minutes, session_date, coalesce(extract(epoch FROM started_at)::text, '-'), coalesce(extract(epoch FROM ended_at)::text, '-'), exclude_from_stats, coalesce(exclude_reason, '-')) FROM work_sessions WHERE id='${id}';`).split("|"); return { minutes: Number(minutes), date, start: start === "-" ? null : Number(start), end: end === "-" ? null : Number(end), out, reason }; };
  const everythingElse = (id) => psql(`SELECT md5(concat_ws('|', (SELECT (to_jsonb(w) - 'minutes' - 'started_at' - 'updated_at')::text FROM work_sessions w WHERE id='${id}'), (SELECT string_agg(to_jsonb(x)::text, ',' ORDER BY x.checklist_item_id) FROM work_session_items x WHERE session_id='${id}'), (SELECT to_jsonb(d)::text FROM craft_sitting_details d WHERE session_id='${id}')));`);
  const shot = (v) => ({ kind: "sitting", sitting: v.recent_sittings[0] });
  const speedOf = async (projectId) => { const res = await paceRoute.GET(req(a, "GET", `/api/craft/pace?project_id=${projectId}`)); const { estimate } = (await res.json()).projects.find((p) => p.project_id === projectId); return Object.fromEntries(estimate.sheet.facts.map((f) => [f.key, f.strong])); };

  await test("CT db 2 the running sitting: add and take off, then pause; the start moves for added time only; the version, a new sitting with the same version and a lost answer are all told apart", async () => {
    const m = await mittensAt20(); clearTimer();
    await quietly(m, "start"); await press.next(m, 2); beganAgo(18);
    let v = await getView(m.projectId); const first = v.timer;
    assert.deepEqual(Adj.adjustTargetOf(v), { kind: "timer", timer: v.timer });
    const add = await adjustTimer(m, v, 5);
    assert.deepEqual([add.status, add.body.view.timer.version, Math.round(add.body.view.timer.elapsed_seconds / 60)], [200, first.version + 1, 23]);
    // The same Save again after no answer: its own change is recognised, nothing is added twice.
    const again = await adjustTimer(m, v, 5);
    assert.deepEqual([again.status, Adj.adjustOutcome({ kind: "timer", timer: first }, 5, again, true).state, Math.round((await getView(m.projectId)).timer.elapsed_seconds / 60)], [409, "saved", 23]);
    // Another screen's sheet, still at 18: refused, with the time as it is.
    const other = Adj.adjustOutcome({ kind: "timer", timer: first }, 1, await adjustTimer(m, v, 1), false);
    assert.deepEqual([other.state, Adj.adjustedMinutes(other.target, 0, Date.now())], ["changed", 23]);
    v = await getView(m.projectId);
    const less = await adjustTimer(m, v, -1); assert.equal(Math.round(less.body.view.timer.elapsed_seconds / 60), 22);
    // A pause with the version the first sheet had is refused; with the one on the screen it saves.
    assert.equal((await post(m.projectId, "quiet-timer", { action: "pause", part_id: m.m1, client_key: tapKey(), expected_version: first.version })).body.reason, "stale");
    const out = await quietly(m, "pause", { expected_version: less.body.view.timer.version }), s = sat(out.result.saved.session_id);
    assert.deepEqual([out.result.saved.minutes, out.result.saved.rows, out.view.today.minutes, Math.round((s.end - s.start) / 60)], [22, 2, 22, 22]);
    assert.equal(Number(psql(`SELECT adjust_minutes FROM craft_sitting_details WHERE session_id='${out.result.saved.session_id}';`)), 4);
    // A new sitting starts again at version 1: the old sheet's Save must not reach it.
    clearTimer(); await quietly(m, "start"); beganAgo(10); const old = await getView(m.projectId); await quietly(m, "pause"); await quietly(m, "start");
    psql(`UPDATE craft_timers SET version = ${old.timer.version} WHERE user_id='${a.id}';`);
    const wrong = await adjustTimer(m, old, 5);
    assert.deepEqual([wrong.status, wrong.body.reason, Adj.adjustOutcome({ kind: "timer", timer: old.timer }, 5, wrong, true).state], [409, "stale", "changed"]);
    assert.equal((await getView(m.projectId)).timer.adjust_seconds, 0);
    // Paused meanwhile: said, nothing changed.
    const live = await getView(m.projectId); beganAgo(3); const fresh = await getView(m.projectId); await quietly(m, "pause"); assert.ok(live.timer);
    const gone = Adj.adjustOutcome({ kind: "timer", timer: fresh.timer }, 5, await adjustTimer(m, fresh, 5), false);
    assert.deepEqual([gone.state, gone.closed], ["refused", true]);
    clearTimer();
  });

  await test("CT db 3 after an adjust: the break's cut, a switch, under a minute, and past midnight come out right", async () => {
    // The break: 300 min running, last tap 290 min ago, break 60: it ends 230 min ago.
    const broken = async (delta) => {
      const m = await mittensAt20(); clearTimer(); await quietly(m, "start"); await press.next(m, 1);
      psql(`UPDATE craft_projects SET break_minutes = 60 WHERE project_id='${m.projectId}'; SET session_replication_role = replica; UPDATE craft_timers SET sitting_started_at = now() - interval '300 minutes', running_since = now() - interval '300 minutes' WHERE user_id='${a.id}'; UPDATE task_checklist_items SET completed_at = now() - interval '290 minutes' WHERE completed_at > now() - interval '1 hour' AND task_id IN (SELECT id FROM tasks WHERE project_id='${m.projectId}');`);
      if (delta) assert.equal((await adjustTimer(m, await getView(m.projectId), delta)).status, 200);
      return (await quietly(m, "settle")).result.saved;
    };
    const plain = await broken(0), more = await broken(5), less = await broken(-5);
    assert.deepEqual([plain, more, less].map((x) => [x.ended_by, x.minutes, x.cut_minutes, x.rows]), [["break", 70, 230, 1], ["break", 75, 230, 1], ["break", 65, 230, 1]]);
    // A switch to another project saves the adjusted time.
    const m = await mittensAt20(); clearTimer(); await quietly(m, "start"); await press.next(m, 1); beganAgo(18);
    await adjustTimer(m, await getView(m.projectId), -5);
    const moved = (await saved(hatId, "quiet-timer", { action: "switch", client_key: tapKey() })).result.saved;
    assert.deepEqual([moved.ended_by, moved.minutes, moved.rows], ["switch", 13, 1]);
    // Under a minute left: with no round nothing is saved; with one it is 1 minute.
    for (const [taps, want] of [[0, null], [1, 1]]) {
      const x = await mittensAt20(); clearTimer(); await quietly(x, "start"); await press.next(x, taps);
      psql(`SET session_replication_role = replica; UPDATE craft_timers SET sitting_started_at = now() - interval '110 seconds', running_since = now() - interval '110 seconds' WHERE user_id='${a.id}';`);
      const v = await getView(x.projectId);
      assert.deepEqual([Adj.canAdjust({ kind: "timer", timer: v.timer }, -1, Date.now()), (await adjustTimer(x, v, -1)).status], [false, 200], "the sheet doesn't offer it; the server would take it");
      assert.equal((await quietly(x, "pause")).result.saved?.minutes ?? null, want);
    }
    // Started just after midnight and 10 min added: 074 starts it on the day before, as the sheet says.
    const y = await mittensAt20(); clearTimer(); await quietly(y, "start"); await press.next(y, 1);
    psql(`SET session_replication_role = replica; UPDATE craft_timers SET sitting_started_at = ((now() AT TIME ZONE 'America/New_York')::date + interval '5 minutes') AT TIME ZONE 'America/New_York', running_since = now() - interval '18 minutes' WHERE user_id='${a.id}';`);
    const v = await getView(y.projectId); assert.match(Adj.movedText({ kind: "timer", timer: v.timer }, 10), /at 11:55 PM, so it is saved on that day$/);
    await adjustTimer(y, v, 10); const night = (await quietly(y, "pause")).result;
    assert.deepEqual([night.saved.minutes, night.saved.session_date < v.today.date, night.today_minutes], [28, true, 0]);
    clearTimer();
  });

  await test("CT db 4 a saved sitting: only its minutes change, and its start when they need the room; the same Save twice counts once; changed since is refused with the sitting as it is; its day, rows and 'left out' stay", async () => {
    const m = await mittensAt20(); await knit(m, 2);
    let v = await getView(m.projectId); const id = v.recent_sittings[0].id, was = sat(id), rest = everythingElse(id), count = shown(m.projectId);
    assert.deepEqual([was.minutes, Adj.adjustTargetOf(v).sitting.id], [12, id]);
    const save = async (delta, view = v) => { const body = Adj.sittingAdjustBody(shot(view).sitting, delta); return patch(id, body); };
    const up = await save(5); assert.equal(up.status, 200);
    assert.deepEqual([sat(id).minutes, Math.round((was.start - sat(id).start) / 60), sat(id).end], [17, 5, was.end], "5 min earlier, the same end");
    assert.equal((await save(5)).status, 200, "sent again after no answer"); assert.equal(sat(id).minutes, 17);
    const late = Adj.adjustOutcome(shot(v), 1, await save(1), false);
    assert.deepEqual([late.state, late.target.sitting.minutes, sat(id).minutes], ["changed", 17, 17], "the second screen's sheet, opened at 12");
    v = await getView(m.projectId); assert.equal(v.today.minutes, 17);
    const start = sat(id).start; await save(-5); assert.deepEqual([sat(id).minutes, sat(id).start, sat(id).end], [12, start, was.end], "a break taken out");
    v = await getView(m.projectId); await save(5); assert.deepEqual([sat(id).minutes, sat(id).start], [17, start], "the room is there");
    assert.equal(everythingElse(id), rest); assert.equal(shown(m.projectId), count, "no round changed");
    // Another field changed since: said, shown as it is, nothing saved (fix round 1). Two Saves at once from the same sheet: one wins.
    v = await getView(m.projectId); psql(`UPDATE work_sessions SET note = 'fake note' WHERE id='${id}';`); const noted = Adj.adjustOutcome(shot(v), 1, await save(1), false);
    assert.deepEqual([noted.state, noted.target.sitting.minutes, sat(id).minutes], ["changed", 17, 17]);
    assert.equal((await patch(id, Adj.sittingAdjustBody(noted.target.sitting, 1))).status, 200, "set again on what the sheet shows now"); assert.equal(sat(id).minutes, 18);
    v = await getView(m.projectId); const both = await Promise.all([save(5), save(1)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]); assert.equal(sat(id).minutes, both[0].status === 200 ? 23 : 19);
    // Left out of speed stays left out.
    psql(`UPDATE work_sessions SET exclude_from_stats = true, exclude_reason = 'ripped back round 21' WHERE id='${id}';`);
    v = await getView(m.projectId); await save(1); assert.deepEqual([sat(id).out, sat(id).reason], ["t", "ripped back round 21"]);
    // Limits, unknown fields, another person's sitting, a deleted one; the plain PATCH is as it was.
    const version = { expected_updated_at: psql(`SELECT to_json(updated_at) #>> '{}' FROM work_sessions WHERE id='${id}';`) };
    for (const body of [{ minutes: 0, expected_minutes: 5, ...version }, { minutes: 1441, expected_minutes: 5, ...version }, { minutes: 5.5, expected_minutes: 5, ...version }, { expected_minutes: 5, ...version }, { minutes: 6, expected_minutes: 5, note: "x", ...version }, { minutes: 6, expected_minutes: 5 }, { minutes: 6, expected_minutes: 5, expected_updated_at: null }, { minutes: 6, expected_minutes: 5, expected_updated_at: "soon" }]) assert.equal((await patch(id, body)).status, 400, JSON.stringify(body));
    const b = await user("craft-slice2-app-c"); assert.equal((await patch(id, { minutes: 30, expected_minutes: sat(id).minutes, ...version }, b)).status, 404);
    const far = await patch(id, { minutes: 300 }); assert.deepEqual([far.status, /more than start/.test(far.body.error)], [400, true]);
    // Across midnight, and with no stored times.
    const at = (iso) => `${iso}'::timestamptz`, set = (date, from, to, minutes) => psql(`UPDATE work_sessions SET session_date='${date}', started_at=${from ? `'${at(from)}` : "NULL"}, ended_at=${to ? `'${at(to)}` : "NULL"}, minutes=${minutes} WHERE id='${id}';`);
    set("2026-12-20", "2026-12-20T05:05:00Z", "2026-12-20T05:23:00Z", 18); v = await getView(m.projectId); await save(10);
    assert.deepEqual([sat(id).minutes, sat(id).date, sat(id).start, sat(id).end], [28, "2026-12-20", null, Date.parse("2026-12-20T05:23:00Z") / 1000]);
    set("2026-12-19", "2026-12-20T04:50:00Z", "2026-12-20T05:20:00Z", 30); v = await getView(m.projectId); await save(10);
    assert.deepEqual([sat(id).minutes, sat(id).date, sat(id).start], [40, "2026-12-19", Date.parse("2026-12-20T04:40:00Z") / 1000]);
    set("2026-12-20", null, null, 45); v = await getView(m.projectId); await save(5); assert.deepEqual([sat(id).minutes, sat(id).date, sat(id).start, sat(id).end], [50, "2026-12-20", null, null], "two days ago, minutes only");
    psql(`DELETE FROM work_sessions WHERE id='${id}';`); assert.equal((await patch(id, { minutes: 30, expected_minutes: 50, ...version })).status, 404);
    clearTimer();
  });

  await test("CT db 5 Add back and an adjust: after one, neither Pace nor Undo last change… offers the Undo the server refuses; at its own minutes again both do; Add back after an adjust adds the cut to the adjusted time", async () => {
    const { m, id, minutes, cutMinutes } = await breakSitting();
    const adjust = async (delta) => patch(id, Adj.sittingAdjustBody((await getView(m.projectId)).recent_sittings.find((x) => x.id === id), delta));
    const first = minutes(); await adjust(-5);
    const added = await saved(m.projectId, "add-back", { action: "add", session_id: id }); assert.equal(minutes(), first - 5 + cutMinutes);
    let v = await getView(m.projectId); assert.match(cutLine(v), /added back Undo Adjust time Delete$/); assert.equal(v.last_change.kind, "add_back");
    await adjust(5); v = await getView(m.projectId);
    assert.match(cutLine(v), /added back Adjust time Delete$/); assert.notEqual(v.last_change?.kind, "add_back");
    assert.equal((await post(m.projectId, "add-back", { action: "undo", change_id: added.result.change_id })).body.reason, "changed_since");
    await adjust(-5); v = await getView(m.projectId); assert.match(cutLine(v), /added back Undo Adjust time Delete$/);
    await saved(m.projectId, "add-back", { action: "undo", change_id: added.result.change_id }); assert.equal(minutes(), first - 5);
  });

  await test("CT db 6 the speed when he forgot to start: rounds counted with the timer off are in no sitting, so Adjust makes it look slower and Log sitting… doesn't; the sheet says so; with none counted before Start, Adjust is right", async () => {
    // Every round really takes 3 minutes. 1–10 in one good sitting; 11–15 with the timer off (15 min); 16–20 timed (15 min).
    const make = async (off) => {
      clearTimer();
      const p = seedPiece(a.id, { name: "Fake Speed Hat", stitches: 60, sections: [{ name: "Body", word: "round", rows: rows(60, (n) => `Rnd ${n} · knit`), ticked: 0 }] }), m = { projectId: p.projectId, m1: p.part };
      psql(`UPDATE task_checklist_items SET unit_count = 60 WHERE craft_part_id='${p.part}';`);
      const timed = async (n, minutes) => { await quietly(m, "start"); await press.next(m, n); beganAgo(minutes); return (await quietly(m, "pause")).result.saved; };
      await timed(10, 30);
      if (off) { await press.next(m, 5); psql(`SET session_replication_role = replica; UPDATE task_checklist_items SET completed_at = now() - interval '20 minutes' WHERE craft_part_id='${p.part}' AND craft_row BETWEEN 11 AND 15;`); }
      const s = await timed(off ? 5 : 10, 15); assert.equal(s.rows, off ? 5 : 10);
      return { m, id: s.session_id };
    };
    const one = await make(true), before = await speedOf(one.m.projectId), v = await getView(one.m.projectId), target = Adj.adjustTargetOf(v);
    assert.equal(Adj.rowsWithoutTime(target, v.row_states, v.today.date), 5);
    await patch(one.id, Adj.sittingAdjustBody(target.sitting, 15)); const adjusted = await speedOf(one.m.projectId);
    const two = await make(true);
    const t = Date.now(); await saved(two.m.projectId, "sittings", { part_id: two.m.m1, use_timer: false, timer_version: null, minutes: 15, started_at: new Date(t - 40 * 60000).toISOString(), ended_at: new Date(t - 25 * 60000).toISOString(), from_row: 10, to_row: 20, to_quarter: 0, expected_row: 21, note: null, idempotency_key: tapKey(), in_progress: false });
    const logged = await speedOf(two.m.projectId), after = await getView(two.m.projectId);
    assert.equal(Adj.rowsWithoutTime(Adj.adjustTargetOf(after), after.row_states, after.today.date), 0);
    const three = await make(false), lateStart = await speedOf(three.m.projectId), v3 = await getView(three.m.projectId), t3 = Adj.adjustTargetOf(v3);
    assert.equal(Adj.rowsWithoutTime(t3, v3.row_states, v3.today.date), 0);
    await patch(three.id, Adj.sittingAdjustBody(t3.sitting, 15)); const right = await speedOf(three.m.projectId);
    console.log("    speed:", JSON.stringify({ before, adjusted, logged, lateStart, right }));
    assert.deepEqual([before.speed, adjusted.speed, logged.speed, lateStart.speed, right.speed].map((x) => x.match(/[\d.]+/)[0]), ["3.0", "4.0", "3.0", "2.3", "3.0"]);
    clearTimer();
  });

  await test("CT db 7 today's line follows Next, the minus, a pause, Adjust time, Undo and Mark reached: always the estimate's own number; a fixed section goes down by one a round; an open one says 'At least'", async () => {
    const { todayLine } = await import("../src/lib/craft/today-line.ts");
    const read = async (m) => { const v = await getView(m.projectId), res = await paceRoute.GET(req(a, "GET", `/api/craft/pace?project_id=${m.projectId}`)), { estimate } = (await res.json()).projects[0], line = todayLine(estimate, v.today.date); return { v, line, estimate, n: Number(line?.text.match(/(\d+) rounds? to go today/)?.[1] ?? NaN) }; };
    const dueIn = (m, days) => psql(`UPDATE projects SET target_date = (now() AT TIME ZONE 'America/New_York')::date + ${days} WHERE id='${m.projectId}';`);
    clearTimer();
    const p = seedPiece(a.id, { name: "Fake Day Hat", stitches: 60, sections: [{ name: "Body", word: "round", rows: rows(60, (k) => `Rnd ${k} · knit`), ticked: 0 }] }), hat = { projectId: p.projectId, m1: p.part };
    psql(`UPDATE task_checklist_items SET unit_count = 60 WHERE craft_part_id='${p.part}';`);
    const none = await read(hat); assert.deepEqual([none.line, none.v.project.target_date], [null, null], "no due date");
    dueIn(hat, 5); const start = await read(hat); assert.equal(start.n, 10, "60 rounds, 6 days with today"); assert.ok(start.v.project.target_date); assert.equal(start.line.bar, 0);
    await quietly(hat, "start"); await press.next(hat, 3); const three = await read(hat); assert.deepEqual([three.n, three.line.bar], [7, 0.3]);
    await correct(a, hat.m1, 2); assert.equal((await read(hat)).n, 8, "the minus");
    await undoLast(hat.projectId, await getView(hat.projectId)); assert.equal((await read(hat)).n, 7, "Undo last change");
    beganAgo(30); const sitting = (await quietly(hat, "pause")).result.saved; const paused = await read(hat); assert.equal(paused.n, paused.estimate.rows_to_go_today);
    await patch(sitting.session_id, Adj.sittingAdjustBody(paused.v.recent_sittings.find((x) => x.id === sitting.session_id), 45 - sitting.minutes)); const longer = await read(hat);
    assert.equal(longer.n, longer.estimate.rows_to_go_today); assert.ok(longer.estimate.minutes_to_go_today > paused.estimate.minutes_to_go_today, "more time for the same rounds: more minutes to go");
    await press.next(hat, 9); assert.deepEqual((await read(hat)).line, { text: "Done for today", bar: 1 });
    // The mittens: the Hand is open until Mark reached, so the day is a floor; then Mitten 2's Hand still is.
    const m = await mittensAt20(); dueIn(m, 2); await press.next(m, 1); const open = await read(m);
    assert.match(open.line.text, /^At least \d+ rounds to go today/); assert.equal(open.n, open.estimate.rows_to_go_today);
    assert.equal(await reachedAt(m, "Mark reached"), 21); const after = await read(m);
    assert.match(after.line.text, /^At least /); assert.deepEqual([after.n, after.line.bar], [after.estimate.rows_to_go_today, after.estimate.front.bar]);
    clearTimer();
  });

  await test("CT db 8 (P2-1) two screens on one saved sitting: a lost Save sent again never undoes the other's correction, nor does a first Save on a sitting changed and put back; at the wanted time already nothing is written; the pause's own reply has the version", async () => {
    const m = await mittensAt20(); clearTimer(); await quietly(m, "start"); await press.next(m, 1); beganAgo(20);
    const reply = await quietly(m, "pause"), id = reply.result.saved.session_id;
    const row = () => psql(`SELECT concat_ws('|', minutes, updated_at, coalesce(note, '-')) FROM work_sessions WHERE id='${id}';`), minutes = () => sat(id).minutes;
    const opened = async () => ({ kind: "sitting", sitting: (await getView(m.projectId)).recent_sittings.find((x) => x.id === id) }), was = minutes();
    const save = (target, delta) => patch(id, Adj.sittingAdjustBody(target.sitting, delta));
    // Codex's steps. A adds 5 and loses the answer; B takes the 5 off again; A's Retry is the same request.
    const a1 = await opened(); assert.equal((await save(a1, 5)).status, 200); assert.equal(minutes(), was + 5);
    const b1 = await opened(); assert.equal((await save(b1, -5)).status, 200); const after = row();
    const again = Adj.adjustOutcome(a1, 5, await save(a1, 5), true);
    assert.deepEqual([again.state, again.target?.sitting.minutes, row() === after], ["changed", was, true], "B's correction stands");
    // Changed and put back before A's first Save.
    const a2 = await opened(); for (const delta of [3, -3]) assert.equal((await save(await opened(), delta)).status, 200);
    const put = row(); assert.equal(minutes(), was); assert.equal(Adj.adjustOutcome(a2, 5, await save(a2, 5), false).state, "changed"); assert.equal(row(), put);
    // A lost Save that did land, sent again; and one another screen made first: the time is right already, so nothing is written.
    const a3 = await opened(); await save(a3, 5); const landed = row(); assert.equal((await save(a3, 5)).status, 200); assert.equal(row(), landed);
    psql(`UPDATE work_sessions SET note = 'fake' WHERE id='${id}';`); const withNote = row(); assert.equal((await save(a3, 5)).status, 200); assert.equal(row(), withNote);
    // The pause's reply: its fresh view has the sitting with its version, the one a save goes through on.
    assert.equal(reply.view.recent_sittings.find((x) => x.id === id).updated_at !== null, true);
    const n = await mittensAt20(); await quietly(n, "start"); await press.next(n, 1); beganAgo(18); const p = await quietly(n, "pause"), fresh = p.view.recent_sittings.find((x) => x.id === p.result.saved.session_id);
    const own = await patch(fresh.id, Adj.sittingAdjustBody(fresh, 5)); assert.deepEqual([own.status, own.body.session.minutes], [200, fresh.minutes + 5]);
    // The read for a sitting without one gives the same version as the view.
    const listed = await (await (await import("../src/app/api/work-sessions/route.ts")).GET(req(a, "GET", `/api/work-sessions?project_id=${n.projectId}&since=${fresh.date}`))).json();
    assert.equal(listed.sessions.find((x) => x.id === fresh.id).updated_at, (await getView(n.projectId)).recent_sittings.find((x) => x.id === fresh.id).updated_at);
    clearTimer();
  });

  await test("LW db 1 a start, pause or switch that lost its words and is sent again: the same sitting comes back, saved once, and the running timer stays as it was; a second tap with a new key saves nothing more either", async () => {
    const m = await mittensAt20(); clearTimer(); const n = () => Number(psql(`SELECT count(*) FROM work_sessions WHERE project_id='${m.projectId}';`)), base = n(), again = async (id, body) => { await saved(id, "quiet-timer", body); return saved(id, "quiet-timer", body); };
    const timer = () => psql(`SELECT project_id || '|' || sitting_started_at || '|' || version FROM craft_timers WHERE user_id='${a.id}';`);
    const start = { action: "start", part_id: m.m1, client_key: tapKey() }; await saved(m.projectId, "quiet-timer", start); const ran = timer();
    assert.ok((await saved(m.projectId, "quiet-timer", start)).view.timer.running); await quietly(m, "start"); assert.equal(timer(), ran, "Start again, by Retry or by a new tap: the same timer");
    await press.next(m, 1); beganAgo(18); const v = await getView(m.projectId);
    const pause = { action: "pause", part_id: m.m1, client_key: tapKey(), expected_version: v.timer.version }, first = (await saved(m.projectId, "quiet-timer", pause)).result.saved, second = await saved(m.projectId, "quiet-timer", pause);
    assert.deepEqual([second.result.saved.session_id, second.result.saved.minutes, second.view.timer, n() - base], [first.session_id, first.minutes, null, 1]);
    assert.deepEqual([(await quietly(m, "pause", { expected_version: v.timer.version })).result.saved ?? null, n() - base], [null, 1], "or tapped again while the pill still says running");
    await quietly(m, "start"); await press.next(m, 1); beganAgo(12); const both = await again(hatId, { action: "switch", client_key: tapKey() });
    assert.deepEqual([both.result.saved.minutes, both.result.saved.project_id === m.projectId, n() - base], [12, true, 2]);
    clearTimer();
  });

  // ── Slice 3 (Pace) ─────────────────────────────────────────────────────────
  /** A hat of 60 even rounds, its first two knitted in 20 minutes. */
  const paceHat = async () => {
    clearTimer();
    const p = seedPiece(a.id, { name: "Fake Pace Hat", stitches: 60, sections: [{ name: "Body", word: "round", rows: rows(60, (n) => `Rnd ${n} · knit`), ticked: 0 }] }), m = { projectId: p.projectId, m1: p.part };
    await quietly(m, "start"); await press.next(m, 2); beganAgo(20); await quietly(m, "pause");
    return m;
  };
  const roundSpeed = async (m) => (await speedOf(m.projectId)).speed.match(/[\d.]+/)[0];
  const todayOf = async (m) => (await getView(m.projectId)).today.minutes;

  await test("C3 db 1 (Q1) the wait before the timer stopped is in today's minutes, not in speed; Add back counts it all, its Undo takes it out again; an Adjust, and a round undone and counted again, leave it out", async () => {
    const m = await paceHat(); assert.equal(await roundSpeed(m), "10.0");
    // Started 200 minutes ago, rounds 3 and 4 at 10 and 20 minutes, then nothing: the timer ends 45 minutes after the last tap.
    psql(`SET session_replication_role = replica; UPDATE work_sessions SET started_at = started_at - interval '5 hours', ended_at = ended_at - interval '5 hours' WHERE project_id='${m.projectId}';`);
    await quietly(m, "start"); await press.next(m, 2); beganAgo(200);
    for (const [row, ago] of [[1, 320], [2, 310], [3, 190], [4, 180]]) psql(`SET session_replication_role = replica; UPDATE craft_counter_changes SET created_at = now() - interval '${ago} minutes' WHERE kind='next' AND ticked_ids @> ARRAY(SELECT id FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row=${row}) AND project_id='${m.projectId}';
UPDATE task_checklist_items SET completed_at = now() - interval '${ago} minutes' WHERE craft_part_id='${m.m1}' AND craft_row=${row};`);
    const cut = (await quietly(m, "settle")).result.saved; assert.deepEqual([cut.ended_by, cut.minutes, cut.rows], ["break", 65, 2]);
    const before = await todayOf(m);
    assert.equal(await roundSpeed(m), "10.0", "20 of its 65 minutes (before slice 3: 21.3)");
    const added = await saved(m.projectId, "add-back", { action: "add", session_id: cut.session_id });
    assert.equal(await todayOf(m), before + cut.cut_minutes); assert.equal(await roundSpeed(m), "55.0", "all 200 minutes");
    await saved(m.projectId, "add-back", { action: "undo", change_id: added.result.change_id }); assert.equal(await roundSpeed(m), "10.0");
    const set = async (to) => { const now = (await getView(m.projectId)).recent_sittings.find((x) => x.id === cut.session_id); assert.equal((await patch(now.id, Adj.sittingAdjustBody(now, to - now.minutes))).status, 200); };
    await set(50); assert.equal(await roundSpeed(m), "10.0", "Adjusted to 50: still 20 to the last tap");
    await set(65);
    await correct(a, m.m1, 3); await press.next(m, 1); const again = Number(await roundSpeed(m));
    assert.ok(again >= 9.7 && again <= 10, `round 4 undone and counted again: its first tap is still in the log (these tests age the log a few seconds a call; without it, 7.5): ${again}`);
    clearTimer();
  });

  await test("C3 db 2 a pause in the middle of a round: no speed while the round is open (was 25.0 min a round), nor once it is finished with the timer off; with the round's other minutes when a sitting finishes it; today always has them", async () => {
    const m = await paceHat(), start = await todayOf(m);
    await quietly(m, "start"); beganAgo(30); const half = (await quietly(m, "pause")).result.saved; assert.deepEqual([half.minutes, half.rows, half.partway], [30, 0, true]);
    assert.equal(await roundSpeed(m), "10.0"); assert.equal(await todayOf(m), start + 30);
    await press.next(m, 1); assert.equal(await roundSpeed(m), "10.0", "round 3 finished with the timer off");
    const other = await paceHat(); await quietly(other, "start"); beganAgo(30); await quietly(other, "pause");
    await quietly(other, "start"); await press.next(other, 1); beganAgo(4); await quietly(other, "pause");
    assert.equal(await roundSpeed(other), "18.0", "20 + 30 + 4 minutes over 3 rounds"); assert.equal(await todayOf(other), start + 34);
    clearTimer();
  });

  const { todayLine: lineOf } = await import("../src/lib/craft/today-line.ts");
  const dueDays = (projectId, days) => psql(`UPDATE projects SET target_date = (now() AT TIME ZONE 'America/New_York')::date + ${days} WHERE id='${projectId}';`);
  /** The page as the screen builds it, one gift's card on it, and the counter's own read of that project. */
  const pageAt = async (projectId) => {
    const read = async (query) => (await paceRoute.GET(req(a, "GET", `/api/craft/pace${query}`))).json();
    const v = await getView(projectId), all = await read(""), own = (await read(`?project_id=${projectId}`)).projects[0].estimate;
    const page = PP.buildPacePage(all.projects, all.shared, new Map((v.projects ?? []).map((p) => [p.id, p]))), gift = page.gifts.find((g) => g.project_id === projectId);
    // One case apart: the counter says "Done for today", the card's minutes are under their need.
    const said = lineOf(own, v.today.date)?.text ?? null, short = said === "Done for today" && gift && gift.bar !== null && gift.bar < 1;
    if (short) assert.match(gift.line, /^Today's (row|round) goal met( · No time logged)?$/); else assert.equal(gift?.line ?? null, said, "the card and the counter say the same");
    return { v, page, gift, own, toGo: own.rows_to_go_today, spent: Number(gift?.today.match(/^\d+/)?.[0]) };
  };

  await test("C3 db 3 Pace after each write: Next, −, +, Undo, a pause, Adjust time, a delete: the card, the counter's line and the header all have the new numbers; soonest gift first; another project's card stays as it was", async () => {
    // Pace reads every craft project one after the other; the ones the tests before left aren't needed any more.
    psql(`DELETE FROM craft_projects WHERE user_id='${a.id}';`);
    const hat = await paceHat(), other = await paceHat(); dueDays(hat.projectId, 5); dueDays(other.projectId, 9); psql(`UPDATE projects SET name = 'Fake Other Hat' WHERE id='${other.projectId}';`);
    const start = await pageAt(hat.projectId), still = start.page.gifts.find((g) => g.project_id === other.projectId);
    const at = start.page.gifts.map((g) => g.project_id); assert.ok(at.indexOf(hat.projectId) < at.indexOf(other.projectId)); assert.equal(start.gift.section, "Body");
    const after = async (what, togo, spent = start.spent) => { const now = await pageAt(hat.projectId); assert.deepEqual([now.toGo, now.spent, now.page.minutes_today - start.page.minutes_today], [start.toGo + togo, spent, spent - start.spent], what); return now; };
    await quietly(hat, "start"); await press.next(hat, 3); await after("Next", -3);
    await correct(a, hat.m1, 4); await after("−", -2); await press.plus(hat, 2); await after("+", -4);
    await undoLast(hat.projectId, await getView(hat.projectId)); await after("Undo last change", -3);
    beganAgo(30); const sitting = (await quietly(hat, "pause")).result.saved; const paused = await after("a pause", -3, start.spent + 30);
    const target = paused.v.recent_sittings.find((x) => x.id === sitting.session_id); assert.equal((await patch(target.id, Adj.sittingAdjustBody(target, 5))).status, 200); await after("Adjust time", -3, start.spent + 35);
    // Delete: the time goes from the day and the speed, the rounds stay ticked; again is a 404 the screen reads as gone.
    const del = async () => (await sessionRoute.DELETE(req(a, "DELETE", `/api/work-sessions/${target.id}`), { params: Promise.resolve({ id: target.id }) })).status;
    const fast = await roundSpeed(hat); assert.notEqual(fast, "10.0"); assert.equal(await del(), 200); const gone = await after("Delete", -3);
    assert.deepEqual([gone.v.active_part.done_rows, gone.v.recent_sittings.some((x) => x.id === target.id), await roundSpeed(hat), await del()], [5, false, "10.0", 404]);
    const last = gone.page.gifts.find((g) => g.project_id === other.projectId); assert.deepEqual({ ...last, shared: "" }, { ...still, shared: "" });
    clearTimer(); psql(`UPDATE projects SET target_date = NULL WHERE id IN ('${hat.projectId}','${other.projectId}');`);
  });

  await test("C3 db 4 the break time read and set from Pace: the craft's default, a slow round's longer time, only when I pause; another person's project and a wrong piece say not found", async () => {
    const m = await paceHat(), get = async (query, who = a) => { const res = await ROUTES.break.GET(req(who, "GET", `/api/craft/${m.projectId}/break?${query}`), ctx(m.projectId)); return [res.status, (await res.json()).minutes_now ?? null]; }, mine = `part_id=${m.m1}&row=3`;
    assert.deepEqual(await get(mine), [200, 45]); assert.equal((await getView(m.projectId)).break_minutes, null, "none set: the default");
    const set = async (minutes) => { await saved(m.projectId, "break", { minutes }); return [(await getView(m.projectId)).break_minutes, (await get(mine))[1]]; };
    assert.deepEqual(await set(90), [90, 90]); assert.deepEqual(await set(0), [0, 0]); const [kept, now] = await set(30); assert.ok(kept === 30 && now >= 30 && now <= 32, `${kept} ${now}: 10 minutes a round, so three are just about it`);
    // 2 rounds in 20 minutes; now 2 more in 90: a round takes about 27 minutes, so three of them outlast the 30 set.
    await quietly(m, "start"); await press.next(m, 2); beganAgo(90); await quietly(m, "pause"); const [, slow] = await get(`part_id=${m.m1}&row=5`); assert.ok(slow >= 60, `${slow}`);
    assert.deepEqual([await get(`part_id=${randomUUID()}&row=3`), await get("part_id=x&row=3"), await get(`part_id=${m.m1}&row=0`)], [[404, null], [400, null], [400, null]]);
    assert.deepEqual(await get(mine, await user("craft-slice2-app-c")), [404, null]); clearTimer();
  });

  await test("C3 db 5 ten taps on an open measured section past its estimate: the card and the counter's line agree on every tap, stay a floor, and never say done for the piece", async () => {
    const m = await mittensAt20(); clearTimer(); await press.next(m, 7); dueDays(m.projectId, 2); const seen = [];
    for (let tap = 0; tap <= 10; tap++) { const now = await pageAt(m.projectId); assert.ok(/^(Done for today|Today's round goal met.*|At least .*)$/.test(now.gift.line), now.gift.line); assert.match(now.gift.until[0], /at least 1 more/); assert.match(now.gift.stats[0].value, /^At least /); seen.push(now.toGo); if (tap < 10) await press.next(m, 1); }
    console.log(`    ten taps, rounds to go today: ${seen.join(", ")}`); seen.forEach((n, i) => assert.ok(i === 0 || n <= seen[i - 1], seen.join()));
    psql(`UPDATE projects SET target_date = NULL WHERE id='${m.projectId}';`);
  });

  /** Puts one round's tap (its tick and its line in the log) at a time. */
  const tapAt = (m, row, at) => `UPDATE craft_counter_changes SET created_at = ${at} WHERE kind='next' AND ticked_ids @> ARRAY(SELECT id FROM task_checklist_items WHERE craft_part_id='${m.m1}' AND craft_row=${row}) AND project_id='${m.projectId}';
UPDATE task_checklist_items SET completed_at = ${at} WHERE craft_part_id='${m.m1}' AND craft_row=${row};`;

  await test("C3 r1 db 1 1,001 sittings the timer ended on another project, and 250 more on this one: this sitting's wait still stays out of speed", async () => {
    const other = await paceHat(), m = await paceHat();
    /** `n` old break-ended sittings with no rows, copied from the project's own. */
    const load = (x, n) => psql(`SET session_replication_role = replica;
WITH base AS (SELECT w, d FROM work_sessions w JOIN craft_sitting_details d ON d.session_id = w.id WHERE w.project_id='${x.projectId}' LIMIT 1),
 made AS (SELECT gen_random_uuid() AS id, i FROM generate_series(1, ${n}) i),
 s AS (INSERT INTO work_sessions SELECT (jsonb_populate_record(b.w, jsonb_build_object('id', made.id, 'source_ref', 'client:quiet:load-' || made.id, 'session_date', '2025-01-01', 'started_at', '2025-01-01T12:00:00Z', 'ended_at', '2025-01-01T12:20:00Z'))).* FROM base b, made)
INSERT INTO craft_sitting_details SELECT (jsonb_populate_record(b.d, jsonb_build_object('session_id', made.id, 'ended_by', 'break'))).* FROM base b, made;`);
    load(other, 1001); load(m, 250);
    await quietly(m, "start"); await press.next(m, 1); beganAgo(200); psql(`SET session_replication_role = replica; ${[[1, 320], [2, 310], [3, 190]].map(([row, ago]) => tapAt(m, row, `now() - interval '${ago} minutes'`)).join("")}`);
    const cut = (await quietly(m, "settle")).result.saved; assert.deepEqual([cut.ended_by, cut.minutes], ["break", 55]);
    assert.equal(Number(psql(`SELECT count(*) FROM craft_sitting_details WHERE user_id='${a.id}' AND ended_by='break';`)) > 1250, true);
    assert.equal(await roundSpeed(m), "10.0", "three rounds in 20 + 10 minutes, not 20 + 55");
    psql(`SET session_replication_role = replica; DELETE FROM craft_sitting_details d USING work_sessions w WHERE w.id = d.session_id AND w.source_ref LIKE 'client:quiet:load-%'; DELETE FROM work_sessions WHERE source_ref LIKE 'client:quiet:load-%';`);
    clearTimer();
  });

  await test("C3 r1 db 2 (Fable) four days of three 10-minute rounds, one hat paused each time, one left to the timer: the same forecast, needs, chip and shared time on the card; Add back brings the wait into all of it, and today's bar", async () => {
    psql(`DELETE FROM craft_projects WHERE user_id='${a.id}';`);
    const make = async (left) => {
      clearTimer(); const p = seedPiece(a.id, { name: "Fake Day Hat", stitches: 60, sections: [{ name: "Body", word: "round", rows: rows(60, (n) => `Rnd ${n} · knit`), ticked: 0 }] }), m = { projectId: p.projectId, m1: p.part }; m.sat = [];
      for (let i = 0; i < 4; i += 1) {
        const mine = [1, 2, 3].map((n) => 3 * i + n), began = left ? 900 : 30;
        await quietly(m, "start"); await press.next(m, 3); beganAgo(began); psql(`SET session_replication_role = replica; ${mine.map((row, k) => tapAt(m, row, `now() - interval '${began - 10 * (k + 1)} minutes'`)).join("")}`);
        const { session_id: id, minutes, ended_by } = (await quietly(m, left ? "settle" : "pause")).result.saved; m.sat.push({ id, minutes }); assert.equal(ended_by, left ? "break" : "pause"); if (!left) assert.equal(minutes, 30); else assert.ok(minutes >= 75, String(minutes));
        // That was 3, 2, 1 days ago, and today: the sitting, then its taps 10, 20 and 30 minutes in.
        psql(`SET session_replication_role = replica; UPDATE work_sessions SET session_date = (now() AT TIME ZONE 'America/New_York')::date - ${3 - i}, started_at = started_at - interval '${3 - i} days', ended_at = ended_at - interval '${3 - i} days' WHERE id='${id}';`);
      }
      // Last, as each call above ages the log a few seconds.
      m.sat.forEach(({ id }, i) => psql(`SET session_replication_role = replica; ${[1, 2, 3].map((n) => tapAt(m, 3 * i + n, `(SELECT started_at + interval '${10 * n} minutes' FROM work_sessions WHERE id='${id}')`)).join("")}`));
      dueDays(m.projectId, 9); return m;
    };
    const paused = await make(false), one = await pageAt(paused.projectId); psql(`UPDATE projects SET target_date = NULL WHERE id='${paused.projectId}';`);
    const broke = await make(true), two = await pageAt(broke.projectId), total = broke.sat[3].minutes;
    const said = one.gift.today, saidToo = two.gift.today, rest = ({ gift }) => ({ ...gift, today: "", project_id: "" });
    assert.deepEqual(rest(two), rest(one), "time left, daily pace, forecast, today's bar and line, the shared time"); assert.match(said, /^30 of \d+ min today$/);
    assert.equal(saidToo, `${said.replace("min today", "min knit")} · ${total} min total`);
    assert.deepEqual([two.own.chip, two.own.finish, two.own.forecast, two.own.sheet.warn], [one.own.chip, one.own.finish, one.own.forecast, one.own.sheet.warn]); assert.equal(two.own.forecast.cadence_minutes_per_day, 30); assert.equal(one.own.chip.label, "Behind");
    console.log(`    left to the timer, minutes saved: ${broke.sat.map((x) => x.minutes).join(", ")}; the card: ${two.gift.today}; forecast ${two.gift.stats[2].value}`);
    const cut = (await getView(broke.projectId)).recent_sittings.find((x) => x.id === broke.sat[3].id).cut.minutes, added = await saved(broke.projectId, "add-back", { action: "add", session_id: broke.sat[3].id }), back = await pageAt(broke.projectId);
    assert.equal(back.spent, total + cut); assert.equal(back.page.knit_today, back.page.minutes_today); assert.equal(back.own.forecast.cadence_minutes_per_day, (90 + total + cut) / 4); assert.equal(back.own.forecast.longest_day_minutes, total + cut); assert.notEqual(back.own.sheet.facts.find((f) => f.key === "speed").strong, one.own.sheet.facts.find((f) => f.key === "speed").strong);
    await saved(broke.projectId, "add-back", { action: "undo", change_id: added.result.change_id }); assert.equal((await pageAt(broke.projectId)).spent, 30);
    clearTimer(); psql(`UPDATE projects SET target_date = NULL WHERE id='${broke.projectId}';`);
  });

} finally {
  clearTimer();
  await dropUsers();
}
finish("Craft slice 2 app (DB)");
