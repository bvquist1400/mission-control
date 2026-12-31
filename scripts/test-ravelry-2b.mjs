#!/usr/bin/env node
// Ravelry 2b Release A, offline (Baseline 7a6176f8): needles, gauge and craft notes edited in Baseline go to the linked
// Ravelry project by themselves. Field mapping, Baseline's own notes inside a longer text, changed on Ravelry, retry,
// undo, the off switch, nothing old, who may set a send off, the assistant's preview, and the screen's words. The fake
// database marks edits the way migration 088's triggers do (the triggers themselves: test:craft-088-db). No network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
globalThis.fetch = async (input) => { throw new Error(`network is off in test-ravelry-2b: ${typeof input === "string" ? input : input.url}`); };
const UID = "00000000-0000-4000-8000-0000000000aa", OTHER = "00000000-0000-4000-8000-0000000000bb";
const ENV = { RAVELRY_USERNAME: "testknitter", RAVELRY_KEY_USER: "key-user-SECRET", RAVELRY_KEY_PASSWORD: "key-pass-SECRET", RAVELRY_OWNER_ID: UID };
Object.assign(process.env, ENV);
delete process.env.RAVELRY_AUTO_SEND; delete process.env.RAVELRY_TEST_API_BASE;

const { NextRequest } = await import("next/server");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const F = await import("../src/lib/ravelry/fields.ts");
const client = await import("../src/lib/ravelry/client.ts");
const config = await import("../src/lib/ravelry/config.ts");
const service = await import("../src/lib/ravelry/service.ts");
const http = await import("../src/lib/ravelry/http.ts");
const edits = await import("../src/lib/ravelry/edits.ts");
const later = await import("../src/lib/ravelry/edits-later.ts");
const state = await import("../src/lib/ravelry/state.ts");
const words = await import("../src/lib/ravelry/words.ts");
const route = (path) => import(`../src/app/api/craft/[projectId]/${path}/route.ts`);
const R = { notes: await route("notes"), gear: await route("gear"), preview: await route("gear/preview"), rowGauge: await route("row-gauge"), edits: await route("ravelry/edits"), link: await route("ravelry/link"), send: await route("ravelry/send") };

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/ravelry/${name}.json`, import.meta.url), "utf8"));
const FX = { project: fixture("project").project, pattern: fixture("pattern").pattern, sizes: fixture("needle_sizes").needle_sizes };
const SIZES = F.needleSizes(FX.sizes), HOOKS = F.needleSizes(FX.sizes, true);
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e); } }
async function quiet(fn) { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } }

// ── A fake Ravelry ───────────────────────────────────────────────────────────
function fakeRavelry({ project = {}, onUpdate = null } = {}) {
  const calls = [];
  let current = { ...structuredClone(FX.project), notes: "Public words", private_notes: "", ...project };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fake = { calls, get project() { return current; }, set project(next) { current = next; }, onUpdate, before: null,
    posts: () => calls.filter((c) => c.method === "POST").map((c) => c.data),
    fetcher: async (url, init = {}) => {
      const u = new URL(url), method = init.method ?? "GET";
      const data = init.body ? JSON.parse(new URLSearchParams(String(init.body)).get("data")) : null;
      calls.push({ method, path: u.pathname + u.search, data });
      const cut = await fake.before?.(method, u.pathname, calls);
      if (cut) return cut;
      if (method === "GET" && u.pathname === "/needles/sizes.json") return reply(200, { needle_sizes: FX.sizes });
      if (method === "GET" && u.pathname === "/projects/testknitter/list.json") return reply(200, { projects: [current] });
      if (method === "GET" && u.pathname.startsWith("/projects/testknitter/")) return reply(200, { project: current });
      if (method === "GET" && u.pathname === `/patterns/${FX.pattern.id}.json`) return reply(200, { pattern: FX.pattern });
      if (method === "POST" && u.pathname === "/projects/testknitter/900005.json") {
        const saved = { ...data, ...(data.needle_sizes ? { needle_sizes: data.needle_sizes.map((id) => FX.sizes.find((s) => s.id === id)) } : {}) };
        current = fake.onUpdate ? fake.onUpdate(current, saved) : { ...current, ...saved };
        const lost = await fake.after?.();
        return lost ?? reply(200, { project: current });
      }
      return reply(404, {});
    } };
  http.setRavelryFetchForTests(fake.fetcher); service.clearRavelryCaches(); edits.clearRavelrySizes();
  return fake;
}
service.setCheckRetryMsForTests(0);

// ── A fake database that marks edits as 088's triggers do ────────────────────
const PROJECT = "11111111-1111-4111-8111-111111111111", PART1 = "22222222-2222-4222-8222-222222222221", PART2 = "22222222-2222-4222-8222-222222222222";
const linkRow = (id = 900005, part = null, n = 1) => ({ id: `link-${n}`, user_id: UID, project_id: PROJECT, part_id: part, kind: "ravelry", title: "Scarf", url: `https://www.ravelry.com/projects/testknitter/my-scarf#id=${id}`, sort_order: 0, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" });
const partRow = (id, name, order = 0) => ({ id, user_id: UID, project_id: PROJECT, name, sort_order: order, total_rows: 4, row_word: "row", quarters: false, stitch_count: null, created_at: "2026-11-01T00:00:00Z" });
let clock = Date.parse("2026-12-30T20:00:00Z");
const oldNote = (n, text) => ({ id: `0000000${n}-0000-4000-8000-000000000000`, user_id: UID, project_id: PROJECT, part_id: null, row: null, text, session_id: null, created_at: `2026-11-0${n}T00:00:00Z` });
function fakeDb({ gear = "US 8 / 5 mm · 20 sts = 4 in stockinette", row_gauge = null, craft = "knit", links = [linkRow()], notes = [] } = {}) {
  const tables = { projects: [{ id: PROJECT, user_id: UID, name: "Mom's Christmas Scarf", target_date: null }],
    craft_projects: [{ project_id: PROJECT, user_id: UID, craft, gear, row_gauge, active_part_id: null, created_at: "2026-11-01T00:00:00Z" }],
    craft_parts: [partRow(PART1, "Mitten 1"), partRow(PART2, "Mitten 2", 1)], craft_links: structuredClone(links), craft_notes: structuredClone(notes), craft_ravelry_sync: [], craft_ravelry_claims: [], craft_gear_commits: [], notes: [], note_links: [], craft_yarns: [], task_checklist_items: [], tasks: [] };
  let seq = 0;
  const hooks = { fail: null, beforeUpdate: null, target: null };
  // 088's craft_ravelry_target: a link that lost its piece is not the whole project's, but still one of the links.
  const projects = () => tables.craft_links.filter((row) => row.url.includes("/projects/"));
  const target = (part) => {
    const id = (row) => Number(row.url.match(/#id=(\d+)$/)[1]), at = (p) => projects().filter((row) => row.part_id === p && (p !== null || row.updated_at === row.created_at)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    const hit = (part && at(part)) || at(null) || (!part && projects().length === 1 ? projects()[0] : null);
    return hit ? id(hit) : null;
  };
  const mark = (ravelry_id, field, extra) => {
    if (ravelry_id === null) return;
    let row = tables.craft_ravelry_sync.find((r) => r.ravelry_id === ravelry_id && r.field === field);
    if (!row) { row = { project_id: PROJECT, ravelry_id, field, user_id: UID, rev: 0, was: null, note_ids: [], sent: null, seen: null, sending: null, answer: null, accept: null, warning: null }; tables.craft_ravelry_sync.push(row); }
    Object.assign(row, { state: "waiting", rev: row.rev + 1, edited_at: new Date(clock).toISOString(), tries: 0, next_try_at: null, detail: null, was: extra.gone ? { ...row.was, ...extra.gone } : row.was ?? extra.was ?? null, note_ids: extra.note ? [...row.note_ids, extra.note] : row.note_ids });
  };
  const gearSaved = (row, next) => {
    const was = { gear: row.gear, row_gauge: row.row_gauge };
    Object.assign(row, next);
    if (was.gear !== row.gear) mark(target(null), "needles", { was });
    if (was.gear !== row.gear || was.row_gauge !== row.row_gauge) mark(target(null), "gauge", { was });
  };
  function query(table) {
    const conds = []; let op = "select", payload = null, returning = false;
    const rows = () => (tables[table] ?? []).filter((row) => conds.every((cond) => cond(row)));
    const run = () => {
      const error = hooks.fail?.(table, op, payload);
      if (error) return { data: null, error };
      if (op === "insert") {
        if (table === "craft_ravelry_claims" && tables[table].some((row) => row.user_id === payload.user_id && row.ravelry_id === payload.ravelry_id)) return { data: null, error: { code: "23505", message: "claimed" } };
        const list = (Array.isArray(payload) ? payload : [payload]).map((row) => ({ id: table === "craft_gear_commits" ? ++seq : `${String(++seq).padStart(8, "0")}-1111-4111-8111-000000000000`, created_at: new Date(clock + seq).toISOString(), ...row })).map((row) => ({ updated_at: row.created_at, ...row }));
        tables[table].push(...list);
        if (table === "craft_notes") for (const row of list) mark(target(row.part_id), "notes", { note: row.id });
        return { data: structuredClone(list), error: null };
      }
      if (op === "update") hooks.beforeUpdate?.(table, payload);
      const hit = rows();
      if (op === "delete") { tables[table] = tables[table].filter((row) => !hit.includes(row));
        if (table === "craft_notes") for (const row of hit) for (const s of tables.craft_ravelry_sync) if (s.field === "notes" && s.note_ids.includes(row.id)) {
          if (s.ravelry_id === target(row.part_id)) mark(s.ravelry_id, "notes", { gone: { [row.id]: row.part_id } }); else s.note_ids = s.note_ids.filter((id) => id !== row.id); } }
      if (op === "update") for (const row of hit) { if (table === "craft_projects") gearSaved(row, payload); else Object.assign(row, structuredClone(payload)); }
      return { data: op === "select" || returning ? structuredClone(hit) : null, error: null };
    };
    const one = (none) => { const out = run(); return Promise.resolve(out.error ? out : out.data?.length ? { data: out.data[0], error: null } : { data: null, error: none }); };
    const q = { select() { returning = true; return q; }, eq(c, v) { conds.push((r) => r[c] === v); return q; }, in(c, v) { conds.push((r) => v.includes(r[c])); return q; }, is(c, v) { conds.push((r) => (r[c] ?? null) === v); return q; },
      lt(c, v) { conds.push((r) => Date.parse(r[c]) < Date.parse(v)); return q; },
      like(c, p) { const re = new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, "[\\s\\S]*")}$`); conds.push((r) => re.test(r[c] ?? "")); return q; }, gte() { return q; }, order() { return q; }, limit() { return q; },
      insert(v) { op = "insert"; payload = v; return q; }, update(v) { op = "update"; payload = v; return q; }, delete() { op = "delete"; return q; },
      range(a, b) { const out = run(); return Promise.resolve(out.error ? out : { data: out.data.slice(a, b + 1), error: null }); }, single: () => one({ code: "PGRST116", message: "none" }), maybeSingle: () => one(null),
      then(ok, no) { return Promise.resolve(run()).then(ok, no); } };
    return q;
  }
  const rpc = async (name, args) => {
    if (name === "craft_ravelry_target") { await hooks.target?.(); return { data: target(args.p_part_id), error: null }; }
    if (name === "craft_remove_blockers") return { data: [], error: null };
    if (name === "craft_set_row_gauge") { gearSaved(tables.craft_projects[0], { row_gauge: args.p_rows_per_inch }); return { data: { status: "ok" }, error: null }; }
    if (name === "craft_set_gear_from_ravelry") { tables.craft_projects[0].gear = args.p_gear; for (const s of tables.craft_ravelry_sync) if (s.field !== "notes") Object.assign(s, { state: "idle", rev: s.rev + 1, was: null, sent: null, seen: null, sending: null, answer: null, accept: null, detail: null }); return { data: null, error: null }; }
    return { data: null, error: { code: "PGRST202", message: name } };
  };
  return { tables, hooks, from: query, rpc, sync: (field, id = 900005) => tables.craft_ravelry_sync.find((r) => r.field === field && r.ravelry_id === id) };
}
const noView = (error) => error;
async function call(db, handler, method, body, { user = UID, source = "session", query = "" } = {}) {
  const r = new NextRequest(`http://localhost/api/craft/${PROJECT}/x${query}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(r, { supabase: db, userId: user, user: { id: user }, authSource: source });
  const res = await handler(r, { params: Promise.resolve({ projectId: PROJECT }) });
  return { status: res.status, body: await res.json().catch(noView) };
}
// The work planned behind a reply (Next's `after`), run by the test when it says so.
let planned = [];
later.setLaterForTests((work) => { planned.push(work); }, 0);
const settle = async () => { const work = planned; planned = []; clock += 60_000; for (const one of work) await one(); };
const setGear = async (db, needles, opts) => {
  const p = await call(db, R.preview.POST, "POST", { change: { kind: "needles", needles } }, opts);
  if (p.status !== 200) return p;
  return call(db, R.gear.POST, "POST", { change: { kind: "needles", needles }, token: p.body.token }, opts);
};
const addNote = async (db, text, part) => { clock += 1000; const r = await call(db, R.notes.POST, "POST", { text, ...(part ? { part_id: part } : {}) }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.note.id; };
const act = (db, body, opts) => call(db, R.edits.POST, "POST", body, opts);
const itemOf = (reply, field) => reply.body.edits.items.find((item) => item.field === field);
const sized = (...ids) => ids.map((id) => FX.sizes.find((s) => s.id === id));
const ran = (fake) => fake.calls.length;

// ── Reading the line ─────────────────────────────────────────────────────────
const needlesOf = (line, crochet = false) => { const r = F.readNeedles(F.splitGear(line).needles, crochet ? HOOKS : SIZES, crochet); return r.sure ? r.value : "ask"; };
const gaugeIn = (line) => { const r = F.readGauge(F.splitGear(line).gauge); return r.sure ? [r.value.gauge, r.value.row_gauge, r.value.gauge_divisor, r.value.gauge_pattern] : "ask"; };
await test("Needles: sizes are looked up in Ravelry's list, US and mm said together must be one size, two sizes are two, and brand, length and use change nothing", () => {
  for (const [line, ids] of [["US 8 / 5 mm", [8]], ["US 8", [8]], ["5 mm", [8]], ["5.0mm", [8]], ["US 8 (5 mm) bamboo 32\" circular", [8]], ["US 6 / 4 mm, US 8 / 5 mm", [6, 8]], ["US 8, 5 mm", [8]],
    ["4 mm for ribbing and 5 mm for body", [6, 8]], ["US 10½", [11]], ["US 10 1/2", [11]], ["US 10.5 / 6.5 mm", [11]], ["US 0", [1]], ["7 mm", [30]], ["ChiaoGoo US 7", [7]], ["", []],
    ["US 8 / 5 mm · 20 sts × 28 rows = 4 in stockinette", [8]], ["US 8 / 5 mm, 20 sts = 4 in", [8]], ["20 sts = 4 in stockinette, US 8", [8]], ["US 8 / 5 mm · pattern needs 200 yards", [8]]]) assert.deepEqual(needlesOf(line), ids, line);
  for (const [line, ids] of [["H / 5 mm", [8]], ["H-8 (5 mm)", [8]], ["5 mm hook", [8]], ["H hook", [8]], ["K/6.5 mm", [11]]]) assert.deepEqual(needlesOf(line, true), ids, line);
});
await test("Needles: words that don't read one way only are asked about, never guessed", () => {
  for (const line of ["size 8", "8", "US 8 / 4 mm", "US 9", "4,5 mm", "US 8 or 7", "US 8 too big, trying 7", "not US 8", "US 8?", "bamboo needles", "same as last time", "8 mm", "20 sts = 4 in on US 8", "US 2 (3 mm)"]) assert.equal(needlesOf(line), "ask", line);
  for (const line of ["G / 5 mm", "H-6", "hook"]) assert.equal(needlesOf(line, true), "ask", line);
});
await test("Gauge: stitches, rows, inches and the stitch pattern, in the ways it is written; anything unsure is asked about", () => {
  for (const [line, want] of [["20 sts × 28 rows = 4 in stockinette", [20, 28, 4, "stockinette"]], ["US 8, 20 sts x 28 rows = 4 in", [20, 28, 4, null]], ["20sts=4\"", [20, null, 4, null]], ["5 sts per inch", [5, null, 1, null]],
    ["18 stitches and 24 rounds over 10 cm in St st", [18, 24, 4, "St st"]], ["gauge: 20.5 sts = 4 inches garter", [20.5, null, 4, "garter"]], ["28 rows = 4 in", [null, 28, 4, null]], ["28 rows x 20 sts = 4 in", [20, 28, 4, null]],
    ["US 8 needles, gauge 20 sts to 4 in", [20, null, 4, null]], ["20 sts = 4 in k1, p1 rib", [20, null, 4, "k1, p1 rib"]], ["US 8", [null, null, null, null]], ["", [null, null, null, null]]]) assert.deepEqual(gaugeIn(line), want, line);
  for (const line of ["20 sts", "20-22 sts = 4 in", "20 sts = 3 in", "20 sts in stockinette", "gauge ok", "20 x 28 = 4 in", "20 sts = 4 in on US 8", "20 sts = 4 in, 22 sts = 4 in washed", "about 20 sts = 4 in", "US 8, ~20 sts = 4 in"]) assert.equal(gaugeIn(line), "ask", line);
});
const gaugePlan = (now, was, current = {}, extra = {}) => F.planGauge({ now: { row_gauge: null, ...now }, was: was && { row_gauge: null, ...was }, current: { ...F.NO_GAUGE, ...current }, sizes: SIZES, crochet: false, seen: null, sending: null, accept: null, answer: null, last: null, ...extra });
await test("Row gauge: rows per inch × the gauge's inches; it joins the inches Ravelry has; of two numbers that differ, the one just edited counts, and both edited is asked", () => {
  const line = "20 sts = 4 in";
  assert.deepEqual(gaugePlan({ gear: line, row_gauge: 7 }, { gear: line }, { gauge: 20, gauge_divisor: 4 }).body, { row_gauge: 28 });
  assert.deepEqual(gaugePlan({ gear: "US 8", row_gauge: 7.25 }, { gear: "US 8" }).body, { row_gauge: 7.25, gauge_divisor: 1 }, "no gauge anywhere: per 1 inch");
  assert.deepEqual(gaugePlan({ gear: "US 8", row_gauge: 7 }, { gear: "US 8" }, { gauge: 18, gauge_divisor: 4 }).body, { row_gauge: 28 }, "Ravelry's stitches and inches stay");
  assert.equal(gaugePlan({ gear: "US 8", row_gauge: 7 }, { gear: "US 8" }, { gauge: 18 }).kind, "ask", "stitches there without inches: can't be joined");
  const rows = "20 sts × 28 rows = 4 in", there = { gauge: 20, row_gauge: 28, gauge_divisor: 4 };
  assert.deepEqual(gaugePlan({ gear: rows, row_gauge: 7.5 }, { gear: rows, row_gauge: 7 }, there).body, { row_gauge: 30 });
  assert.deepEqual(gaugePlan({ gear: "20 sts × 32 rows = 4 in", row_gauge: 7 }, { gear: rows, row_gauge: 7 }, there).body, { row_gauge: 32 });
  assert.equal(gaugePlan({ gear: "20 sts × 32 rows = 4 in", row_gauge: 6 }, { gear: rows, row_gauge: 7 }, there).kind, "ask");
  // Taken away again: only what was Baseline's goes.
  assert.deepEqual(gaugePlan({ gear: "US 8" }, { gear: "US 8", row_gauge: 7 }, { gauge: 18, row_gauge: 28, gauge_divisor: 4 }).body, { row_gauge: null });
});
await test("Gauge: only the parts that differ are sent; a part the line never named is Ravelry's own; a gauge taken out of the line is cleared", () => {
  assert.deepEqual(gaugePlan({ gear: "21 sts = 4 in" }, { gear: "20 sts = 4 in" }, { gauge: 20, gauge_divisor: 4, gauge_pattern: "washed" }).body, { gauge: 21 });
  assert.deepEqual(gaugePlan({ gear: "US 8" }, { gear: "US 8 · 20 sts = 4 in stockinette" }, { gauge: 20, gauge_divisor: 4, gauge_pattern: "stockinette" }).body, { gauge: null, gauge_divisor: null, gauge_pattern: null });
  assert.equal(gaugePlan({ gear: "US 7 · 20 sts = 4 in" }, { gear: "US 8 · 20 sts = 4 in" }).kind, "unedited", "only the needles changed");
  assert.equal(gaugePlan({ gear: "whatever fits, 20 by 28" }, { gear: "US 8 · 20 sts = 4 in" }, { gauge: 20, gauge_divisor: 4 }).kind, "ask", "a line that no longer reads never clears the gauge");
});

// ── Baseline's own notes inside a longer text ────────────────────────────────
const notesPlan = ({ sent = null, ...input }) => F.planNotes({ block: "", ids: ["n"], carried: ["n"], current: "", seen: null, sending: null, accept: null, ...input, sent: sent && { ids: ["n"], ...sent } });
/** Writes `block` into `current` as Ravelry would then hold it. */
const wrote = (current, block, known = {}) => { const p = notesPlan({ block, current, ...known }); assert.equal(p.kind, "write", JSON.stringify(p)); return { text: p.full, sent: p.sent, seen: p.full }; };
await test("Notes: word for word after whatever is there, with a blank line and nothing else; changed and removed in place; the rest of the text never changes", () => {
  const theirs = "Gift for Mom.\nBlock it wet!";
  const one = wrote(theirs, "Used 2 skeins");
  assert.equal(one.text, `${theirs}\n\nUsed 2 skeins`);
  const two = wrote(one.text, "Used 2 skeins\n\nLonger cuff", one);
  assert.equal(two.text, `${theirs}\n\nUsed 2 skeins\n\nLonger cuff`);
  // Brent writes around them on ravelry.com: before, after.
  const around = `Yarn from the fair\n\n${two.text}\n\nWash cold`;
  const three = wrote(around, "Used 3 skeins", two);
  assert.equal(three.text, `Yarn from the fair\n\n${theirs}\n\nUsed 3 skeins\n\nWash cold`);
  const none = notesPlan({ block: "", current: three.text, ...three });
  assert.deepEqual([none.full, none.sent], [`Yarn from the fair\n\n${theirs}\n\nWash cold`, null]);
  const back = notesPlan({ block: "", current: one.text, ...one });
  assert.equal(back.full, theirs, "taken out again, the text is exactly what it was");
  assert.equal(wrote("", "Only mine").text, "Only mine");
  assert.equal(wrote("Ends open\n", "Mine").text, "Ends open\n\nMine");
  assert.equal(notesPlan({ block: "", current: "Mine\n\nTheirs", sent: { text: "Mine", at: 0, glue: "" }, seen: "Mine" }).full, "Theirs");
});
await test("Notes: found by place when the same words stand twice, across Windows line ends, and only as whole lines; not found or altered is \"changed\", never a guess", () => {
  const twice = "Row 5\n\nRow 5", sent = { text: "Row 5", at: 7, glue: "\n\n" };
  assert.equal(notesPlan({ block: "Row 6", current: twice, sent, seen: twice }).full, "Row 5\n\nRow 6", "his own \"Row 5\" stays");
  assert.equal(notesPlan({ block: "Row 6", current: `x\n\n${twice}`, sent, seen: twice }).kind, "changed", "moved, and which one is Baseline's isn't sure");
  const crlf = "Theirs\r\n\r\nLine 1\r\nLine 2\r\n\r\nMore";
  assert.equal(notesPlan({ block: "Line 1\nLine 3", current: crlf, sent: { text: "Line 1\nLine 2", at: 8, glue: "\n\n" }, seen: crlf.replace(/\r\n/g, "\n") }).full, "Theirs\r\n\r\nLine 1\r\nLine 3\r\n\r\nMore");
  const known = { sent: { text: "Used 2 skeins", at: 0, glue: "" }, seen: "Used 2 skeins" };
  for (const current of ["Used 2 skeins and a bit", "Used 3 skeins", "", "I Used 2 skeins"]) assert.equal(notesPlan({ block: "Used 4 skeins", current, ...known }).kind, "changed", JSON.stringify(current));
  assert.equal(notesPlan({ block: "", current: "", ...known }).kind, "settled", "gone on both sides");
});
await test("Notes: \"Send Baseline's\" replaces only words known to be Baseline's, keeps every other character, and adds them only where none of them can be; else nothing goes and it says so", () => {
  const known = { sent: { text: "Used 2 skeins", at: 6, glue: "\n\n" }, seen: "Top.\n\nUsed 2 skeins\n\nEnd." };
  const pick = (current, extra = {}) => { const p = notesPlan({ block: "Used 3 skeins", current, accept: current, ...known, ...extra }); return p.kind === "write" ? p.full : `${p.kind} ${p.lost}`; };
  assert.equal(pick("Top.\n\nEnd."), "Top.\n\nUsed 3 skeins\n\nEnd.", "he took them out: they go back where they stood");
  // His own words stand there, or may: rewritten, a line added, taken out with something else changed, all new.
  for (const current of ["Top.\n\nUsed 5 skeins!\n\nEnd.", "Top.\n\nUsed 5 skeins!\n\nWash cold\n\nEnd.", "Top.\n\nWash cold\n\nEnd.", "Top, new.\n\nEnd.", "All new words"]) assert.equal(pick(current), "changed true", current);
  assert.equal(notesPlan({ block: "Used 3 skeins", current: "Changed again", accept: "All new words", ...known }).kind, "changed", "Ravelry moved on since he was shown it");
  // What Ravelry made of a write, read right after it, is Baseline's too: found exactly, wherever it stands now.
  const sending = { full: "Gift\n\nRow 12 🧶", sent: { text: "Row 12 🧶", at: 6, glue: "\n\n", ids: ["n"] }, before: "Gift", altered: true, stored: { text: "Row 12", at: 6, glue: "\n\n", ids: ["n"] } }, on = { sent: null, seen: null, sending };
  assert.equal(pick("Heading\n\nGift\n\nRow 12\n\nWash cold", on), "Heading\n\nGift\n\nUsed 3 skeins\n\nWash cold");
  assert.equal(pick("Heading\n\nGift\n\nRow 12 done", on), "changed true");
  assert.equal(pick("Gift", on), "Gift\n\nUsed 3 skeins", "he took it out");
  assert.equal(pick("Heading\n\nGift\n\nRow 12", { ...on, sending: { ...sending, stored: null } }), "changed true", "not known which are Baseline's: never a second copy");
});
await test("Notes: what Ravelry made of a write is only taken as Baseline's when the text around it is as written and no line came in", () => {
  const sending = { full: "Top\n\nLove 🎉\n\nEnd", sent: { text: "Love 🎉", at: 5, glue: "\n\n", ids: ["n"] }, before: "Top\n\nEnd" };
  assert.deepEqual(F.notesStored("Top\r\n\r\nLove\r\n\r\nEnd", sending), { text: "Love", at: 5, glue: "\n\n", ids: ["n"] });
  for (const after of ["Top\n\nLove\n\nWash cold\n\nEnd", "New top\n\nLove\n\nEnd", "Tip\n\nLove\n\nEnd", "Top\n\nLove\n\nEnt", "Top\n\nEnd", "Top\n\nLove\n\nLast"]) assert.equal(F.notesStored(after, sending), null, after);
});

// ── The client ───────────────────────────────────────────────────────────────
await test("Client: the sizes read and the update of six fields are the only additions; the body is rebuilt from the allow-list and an empty or odd one never leaves", async () => {
  const ok = (m, p) => client.isAllowedRavelryRequest(m, p, "testknitter");
  assert.ok(ok("GET", "/needles/sizes.json?craft=knitting"));
  for (const [m, p] of [["POST", "/needles/sizes.json"], ["GET", "/needles/types.json"], ["PUT", "/packs/1.json"], ["POST", "/packs/create.json"], ["DELETE", "/projects/testknitter/900005.json"], ["POST", "/projects/create.json"], ["POST", "/projects/someone/900005.json"]]) assert.equal(ok(m, p), false, `${m} ${p}`);
  assert.deepEqual(client.FIELD_UPDATE_KEYS, ["needle_sizes", "gauge", "row_gauge", "gauge_divisor", "gauge_pattern", "private_notes"]);
  assert.deepEqual(client.fieldUpdateBody({ gauge: 20, notes: "x", name: "y", progress: 100, packs: [], project_status_id: 2 }), { gauge: 20 });
  for (const bad of [{}, { notes: "x" }, { needle_sizes: ["8"] }, { needle_sizes: [0] }, { gauge: "20" }, { gauge: 0 }, { gauge: Infinity }, { gauge_pattern: "x".repeat(201) }, { private_notes: null }]) assert.throws(() => client.fieldUpdateBody(bad), RangeError, JSON.stringify(bad));
  const fake = fakeRavelry();
  const c = client.createRavelryClient(config.readRavelryConfig(ENV), fake.fetcher);
  await c.updateFields(900005, { private_notes: "Hi", notes: "public!" });
  assert.deepEqual(fake.calls, [{ method: "POST", path: "/projects/testknitter/900005.json", data: { private_notes: "Hi" } }]);
  assert.deepEqual(client.progressUpdateBody({ progress: 5, private_notes: "x" }), { progress: 5 }, "Send's own body is as it was");
});

// ── An edit goes by itself ───────────────────────────────────────────────────
await test("An edit is answered first, and goes after a quiet moment: a full copy, one write of only the edited fields, a check read; then \"Up to date\"", async () => {
  const fake = fakeRavelry({ project: { needle_sizes: sized(8), private_notes: "Gift" } }), db = fakeDb();
  const saved = await setGear(db, "US 7 / 4.5 mm · 20 sts = 4 in stockinette");
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(ran(fake), 0, "nothing reaches Ravelry before the reply");
  assert.equal(saved.body.view.ravelry.edits.items.find((i) => i.field === "needles").state, "waiting");
  await settle();
  assert.deepEqual(fake.posts(), [{ needle_sizes: [7] }], "the gauge is in the same line but wasn't edited");
  assert.deepEqual(fake.calls.map((c) => `${c.method} ${c.path}`), ["GET /projects/testknitter/900005.json", "GET /needles/sizes.json?craft=knitting", "POST /projects/testknitter/900005.json", "GET /projects/testknitter/900005.json"]);
  const copy = db.tables.notes[0];
  assert.match(copy.title, /^Ravelry copy before an edit · Mom's Christmas Scarf · /);
  assert.doesNotMatch(copy.title, /not checked yet/);
  assert.match(copy.body_markdown, /"private_notes": "Gift"/);
  assert.deepEqual([copy.status, db.tables.note_links[0].entity_id], ["archived", PROJECT]);
  const s = await state.loadRavelryState(db, UID, PROJECT, ENV);
  assert.deepEqual(s.edits.items.map((i) => [i.field, i.state, i.sent]), [["needles", "idle", true], ["gauge", "idle", false]]);
  assert.deepEqual([fake.project.notes, fake.project.private_notes, fake.project.progress], ["Public words", "Gift", null]);
});
await test("Edits made close together go as one write: needles, gauge, row gauge and two notes", async () => {
  const fake = fakeRavelry(), db = fakeDb({ gear: null });
  await setGear(db, "US 8 / 5 mm");
  await setGear(db, "US 8 / 5 mm · 20 sts = 4 in stockinette");
  await call(db, R.rowGauge.POST, "POST", { rows_per_inch: 7 });
  await addNote(db, "Long tail cast on"); await addNote(db, "  Sl first st of every row.\nKeep it loose.  ");
  await settle();
  assert.deepEqual(fake.posts(), [{ needle_sizes: [8], gauge: 20, row_gauge: 28, gauge_divisor: 4, gauge_pattern: "stockinette", private_notes: "Long tail cast on\n\nSl first st of every row.\nKeep it loose." }]);
  assert.equal(fake.project.notes, "Public words", "the public notes are never written");
});
await test("A newer edit moves the send along: the first one's turn leaves it alone, and the wait counts from the last edit", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  const ctx = { supabase: db, userId: UID, projectId: PROJECT, config: config.readRavelryConfig(ENV), client: client.createRavelryClient(config.readRavelryConfig(ENV), fake.fetcher) };
  await addNote(db, "First"); const first = clock;
  clock += 15_000; await addNote(db, "Second");
  await edits.runRavelryEdits({ ...ctx, now: () => first + edits.QUIET_MS });
  assert.equal(ran(fake), 0);
  await edits.runRavelryEdits({ ...ctx, now: () => clock + edits.QUIET_MS });
  assert.deepEqual(fake.posts(), [{ private_notes: "First\n\nSecond" }]);
  planned = [];
});
await test("Nothing old is sent: older notes stay in Baseline, a line nobody touched isn't sent, opening the page sends nothing, and an edit before the link doesn't count", async () => {
  const fake = fakeRavelry(), db = fakeDb({ notes: [oldNote(1, "Old one"), oldNote(2, "Old two")] });
  assert.equal((await act(db, { action: "run", force: true })).status, 200);
  assert.equal(ran(fake), 0, "nothing waits, nothing is read");
  await addNote(db, "New one"); await settle();
  assert.deepEqual(fake.posts(), [{ private_notes: "New one" }]);
  await call(db, R.notes.DELETE, "DELETE", { id: oldNote(1).id }); await settle();
  assert.equal(fake.posts().length, 1, "removing an old note, never sent, sends nothing");
  const loose = fakeDb({ links: [] });
  await setGear(loose, "US 7"); await addNote(loose, "Before the link"); await settle();
  loose.tables.craft_links.push(linkRow());
  await act(loose, { action: "run", force: true });
  assert.deepEqual([fake.posts().length, loose.tables.craft_ravelry_sync.length], [1, 0]);
});
await test("Import again (\"Use Ravelry's\") is not an edit: nothing waits, nothing is sent back", async () => {
  const fake = fakeRavelry({ project: { needle_sizes: sized(6) } }), db = fakeDb({ gear: "US 8" });
  const r = await call(db, R.link.POST, "POST", { ravelry_id: 900005, part_id: null, gear: "ravelry" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(db.tables.craft_projects[0].gear, /^US 6 \/ 4 mm/);
  assert.equal(db.tables.craft_ravelry_sync.length, 0);
  assert.equal(fake.posts().length, 0);
  // His next edit starts from there.
  await setGear(db, db.tables.craft_projects[0].gear.replace("US 6 / 4 mm", "US 7 / 4.5 mm")); await settle();
  assert.deepEqual(fake.posts(), [{ needle_sizes: [7] }]);
});
await test("Which Ravelry project: a note on a linked piece goes to that piece's, everything else to the whole project's or the only one; two linked pieces and no whole project: the line goes nowhere", async () => {
  const seen = [];
  const both = fakeDb({ links: [linkRow(900005, null, 1), linkRow(900077, PART2, 2)] });
  await addNote(both, "On piece 1", PART1); await addNote(both, "On piece 2", PART2); await setGear(both, "US 7");
  seen.push(both.tables.craft_ravelry_sync.map((r) => `${r.field} ${r.ravelry_id}`).sort());
  const pieces = fakeDb({ links: [linkRow(900005, PART1, 1), linkRow(900077, PART2, 2)] });
  const p = await call(pieces, R.preview.POST, "POST", { change: { kind: "needles", needles: "US 7" } });
  assert.doesNotMatch(p.body.summary, /Ravelry/);
  await setGear(pieces, "US 7"); seen.push(pieces.tables.craft_ravelry_sync.length);
  assert.deepEqual(seen, [["gauge 900005", "needles 900005", "notes 900005", "notes 900077"], 0]);
  planned = [];
});

// ── Undo ─────────────────────────────────────────────────────────────────────
await test("Undo goes too: the needles line put back, a note taken away; and an edit undone before it left sends nothing", async () => {
  const fake = fakeRavelry({ project: { needle_sizes: sized(8), private_notes: "Gift" } }), db = fakeDb({ gear: "US 8" });
  await setGear(db, "US 7"); const note = await addNote(db, "Oops"); await settle();
  assert.deepEqual([fake.project.needle_sizes.map((n) => n.id), fake.project.private_notes], [[7], "Gift\n\nOops"]);
  await setGear(db, "US 8"); await call(db, R.notes.DELETE, "DELETE", { id: note }); await settle();
  assert.deepEqual(fake.posts()[1], { needle_sizes: [8], private_notes: "Gift" });
  await setGear(db, "US 6"); await setGear(db, "US 8"); await settle();
  assert.equal(fake.posts().length, 2);
  await setGear(db, null); await settle();
  assert.deepEqual(fake.posts()[2], { needle_sizes: [] }, "a cleared line clears the field Baseline filled");
});

// ── Changed on Ravelry ───────────────────────────────────────────────────────
const conflict = async () => {
  const fake = fakeRavelry({ project: { needle_sizes: sized(8) } }), db = fakeDb({ gear: "US 8" });
  await setGear(db, "US 7"); await addNote(db, "Used 2 skeins"); await settle();
  fake.project = { ...fake.project, needle_sizes: sized(10), private_notes: "Used 5 skeins, it's huge" };
  await setGear(db, "US 6"); await addNote(db, "Blocked"); await settle();
  return { fake, db };
};
await test("Changed on ravelry.com since the last send: Baseline doesn't write over it, says what each side has, and later edits don't either", async () => {
  const { fake, db } = await conflict();
  assert.equal(fake.posts().length, 1, "only the first send");
  const s = (await state.loadRavelryState(db, UID, PROJECT, ENV)).edits.items;
  const of = (field) => s.find((i) => i.field === field);
  assert.deepEqual([of("needles").state, of("needles").changed.ravelry, of("needles").changed.baseline], ["changed", "US 10 / 6 mm", "US 6 / 4 mm"]);
  assert.deepEqual([of("notes").state, of("notes").changed.ravelry, of("notes").changed.baseline], ["changed", "Used 5 skeins, it's huge", "Used 2 skeins\n\nBlocked"]);
  await setGear(db, "US 4"); await settle(); await act(db, { action: "run", force: true });
  assert.equal(fake.posts().length, 1);
  assert.equal(db.sync("needles").state, "changed");
});
await test("He picks Baseline's: it goes (the rest of the notes stay); he picks Ravelry's: nothing is sent, and his next edit goes as usual", async () => {
  const { fake, db } = await conflict();
  const start = (await act(db, { action: "run" })).body.edits.items;
  const needles = start.find((i) => i.field === "needles"), notes = start.find((i) => i.field === "notes");
  const kept = await act(db, { action: "keep", ravelry_id: 900005, field: "needles", id: needles.changed.id, stays: "ravelry" });
  assert.deepEqual([kept.status, itemOf(kept, "needles").state, fake.posts().length], [200, "idle", 1]);
  assert.equal(db.tables.craft_projects[0].gear, "US 6", "nothing changes in Baseline");
  // He rewrote Baseline's words there: they are his now, so nothing is replaced and nothing is added twice.
  assert.equal(notes.changed.lost, true);
  const used = await act(db, { action: "keep", ravelry_id: 900005, field: "notes", id: notes.changed.id, stays: "baseline" });
  assert.deepEqual([itemOf(used, "notes").state, itemOf(used, "notes").changed.lost, fake.posts().length], ["changed", true, 1]);
  // He takes them out: now they can go back.
  fake.project = { ...fake.project, private_notes: "" };
  for (let i = 0; i < 2; i++) await act(db, { action: "keep", ravelry_id: 900005, field: "notes", id: db.sync("notes").detail.id, stays: "baseline" });
  assert.deepEqual([db.sync("notes").state, fake.posts()[1]], ["idle", { private_notes: "Used 2 skeins\n\nBlocked" }]);
  await setGear(db, "US 4"); await settle();
  assert.deepEqual(fake.posts()[2], { needle_sizes: [4] });
  // Notes after "Keep Ravelry's": only the new one is added, below Ravelry's text.
  const other = await conflict(), id = other.db.sync("notes").detail.id;
  await act(other.db, { action: "keep", ravelry_id: 900005, field: "notes", id, stays: "ravelry" });
  await addNote(other.db, "Fresh"); await settle();
  assert.equal(other.fake.project.private_notes, "Used 5 skeins, it's huge\n\nFresh");
});
await test("An answer for something that moved on is refused; Ravelry changed again after he was shown it: asked again, not written over", async () => {
  const { fake, db } = await conflict();
  const id = db.sync("needles").detail.id;
  fake.project = { ...fake.project, needle_sizes: sized(11) };
  const r = await act(db, { action: "keep", ravelry_id: 900005, field: "needles", id, stays: "baseline" });
  assert.deepEqual([itemOf(r, "needles").state, itemOf(r, "needles").changed.ravelry, fake.posts().length], ["changed", "US 10½ / 6.5 mm", 1]);
  const old = await act(db, { action: "keep", ravelry_id: 900005, field: "needles", id, stays: "baseline" });
  assert.deepEqual([old.status, old.body.reason], [409, "changed"]);
});
await test("The first edit of a field Ravelry holds something else in is a question too; an empty field is simply filled", async () => {
  const fake = fakeRavelry({ project: { needle_sizes: sized(10), gauge: null } }), db = fakeDb({ gear: null });
  await setGear(db, "US 7 · 20 sts = 4 in"); await settle();
  assert.deepEqual(fake.posts(), [{ gauge: 20, gauge_divisor: 4 }]);
  assert.equal(db.sync("needles").state, "changed");
});

// ── Ravelry stores it a little differently ───────────────────────────────────
const plain = (now, data) => ({ ...now, ...data, ...(typeof data.private_notes === "string" ? { private_notes: data.private_notes.replace(/\p{Extended_Pictographic}/gu, "").replace(/ +$/gm, "") } : {}) });
await test("Ravelry drops an emoji: that is said once, later notes add nothing by themselves, and \"Send Baseline's\" replaces what is there instead of adding it again", async () => {
  const fake = fakeRavelry({ project: { private_notes: "Gift" }, onUpdate: plain }), db = fakeDb();
  await addNote(db, "Love it 🎉 so far"); await settle();
  assert.deepEqual([fake.project.private_notes, db.sync("notes").state], ["Gift\n\nLove it  so far", "changed"]);
  for (const text of ["Two", "Three"]) { await addNote(db, text); await settle(); await act(db, { action: "run", force: true }); }
  assert.deepEqual([fake.posts().length, db.sync("notes").state], [1, "changed"]);
  const pick = (stays) => act(db, { action: "keep", ravelry_id: 900005, field: "notes", id: db.sync("notes").detail.id, stays });
  await pick("baseline");
  assert.deepEqual([fake.project.private_notes, db.sync("notes").state], ["Gift\n\nLove it  so far\n\nTwo\n\nThree", "changed"], "in its place, once");
  // The same again changes nothing there: he still gets to pick, and nothing piles up.
  await pick("baseline"); await addNote(db, "Four"); await settle();
  assert.deepEqual([fake.project.private_notes, db.sync("notes").state], ["Gift\n\nLove it  so far\n\nTwo\n\nThree", "changed"]);
  await pick("ravelry"); await addNote(db, "Five"); await settle();
  assert.deepEqual([fake.project.private_notes, db.sync("notes").state], ["Gift\n\nLove it  so far\n\nTwo\n\nThree\n\nFive", "idle"]);
});
await test("A send nobody could check: found by its words, sent again only if the text is as it was before it, else he picks", async () => {
  const unsure = async (after) => {
    const fake = fakeRavelry({ project: { private_notes: "Gift" } }), db = fakeDb(); let posted = false;
    fake.before = (method) => { if (method === "POST") posted = true; else if (posted) return new Response("", { status: 503 }); };
    await addNote(db, "Maybe"); await settle();
    assert.equal(db.sync("notes").detail.reason, "unconfirmed");
    fake.before = null; fake.project = { ...fake.project, private_notes: after };
    await addNote(db, "More"); await settle();
    return [fake.project.private_notes, db.sync("notes").state];
  };
  assert.deepEqual(await unsure("Gift\n\nMaybe"), ["Gift\n\nMaybe\n\nMore", "idle"]);
  assert.deepEqual(await unsure("Gift\n\nMaybe\n\nHis own"), ["Gift\n\nMaybe\n\nMore\n\nHis own", "idle"]);
  assert.deepEqual(await unsure("Gift"), ["Gift\n\nMaybe\n\nMore", "idle"], "it never arrived");
  assert.deepEqual(await unsure("Gift\n\nMay be"), ["Gift\n\nMay be", "changed"]);
});
const pickNotes = (db, stays = "baseline") => act(db, { action: "keep", ravelry_id: 900005, field: "notes", id: db.sync("notes").detail.id, stays });
await test("\"Send Baseline's\" never takes his own lines out: after a send that never arrived, a dropped emoji, or his edit of Baseline's words", async () => {
  // Never arrived, never checked; he writes a line.
  let fake = fakeRavelry({ project: { private_notes: "Gift" } }), db = fakeDb(), posted = false;
  fake.before = (m) => { if (m === "POST") posted = true; return posted ? new Response("", { status: 503 }) : null; };
  await addNote(db, "Used 2 skeins"); await settle();
  fake.before = null; fake.project = { ...fake.project, private_notes: "Gift\n\nWash cold, lay flat" };
  await act(db, { action: "run", force: true }); assert.equal(db.sync("notes").state, "changed");
  await pickNotes(db);
  assert.deepEqual([fake.project.private_notes, db.sync("notes").state, db.sync("notes").detail.lost], ["Gift\n\nWash cold, lay flat", "changed", true]);
  // No answer, and by the check read his own line stands there: it isn't taken for what Ravelry made of the note.
  fake = fakeRavelry({ project: { private_notes: "Gift" } }); db = fakeDb();
  const his = fake; fake.before = (m) => { if (m !== "POST") return null; his.project = { ...his.project, private_notes: "Gift\n\nWash cold" }; return new Response("", { status: 503 }); };
  await addNote(db, "Used 2 skeins"); await settle(); fake.before = null;
  await pickNotes(db); assert.deepEqual([fake.project.private_notes, db.sync("notes").detail.lost], ["Gift\n\nWash cold", true]);
  // A dropped emoji, then his line below: only what Ravelry made of the note is replaced.
  fake = fakeRavelry({ project: { private_notes: "Gift" }, onUpdate: plain }); db = fakeDb();
  await addNote(db, "Row 12 done 🧶"); await settle();
  fake.project = { ...fake.project, private_notes: `${fake.project.private_notes}\n\nWash cold, lay flat` };
  await addNote(db, "Bound off"); await settle(); await pickNotes(db);
  assert.deepEqual([fake.project.private_notes, fake.posts().length], ["Gift\n\nRow 12 done\n\nBound off\n\nWash cold, lay flat", 2]);
  // His edit of Baseline's words and his line below.
  fake = fakeRavelry({ project: { private_notes: "Gift" } }); db = fakeDb();
  await addNote(db, "Used 2 skeins"); await settle();
  fake.project = { ...fake.project, private_notes: "Gift\n\nUsed 3 skeins\n\nWash cold, lay flat" };
  await addNote(db, "Bound off"); await settle(); await pickNotes(db);
  assert.deepEqual([fake.project.private_notes, fake.posts().length], ["Gift\n\nUsed 3 skeins\n\nWash cold, lay flat", 1]);
});
await test("Never a second copy: with the text around an altered or unchecked note changed, it is replaced where it is sure, else nothing goes, however often he taps; Keep Ravelry's lets the next note go", async () => {
  for (const [change, want] of [[(t) => `Heading\n\n${t}`, "Heading\n\nGift\n\nLove it\n\nTwo"], [(t) => `Heading\n\n${t} so much`, null]]) {
    const fake = fakeRavelry({ project: { private_notes: "Gift" }, onUpdate: plain }), db = fakeDb();
    await addNote(db, "Love it 🎉"); await settle();
    const now = change(fake.project.private_notes); fake.project = { ...fake.project, private_notes: now };
    await addNote(db, "Two"); await settle();
    for (let i = 0; i < 3; i++) if (db.sync("notes").state === "changed") await pickNotes(db);
    assert.equal(fake.project.private_notes, want ?? now);
    if (want) continue;
    assert.deepEqual([db.sync("notes").state, db.sync("notes").detail.lost], ["changed", true]);
    await pickNotes(db, "ravelry"); await addNote(db, "Three"); await settle();
    assert.equal(fake.project.private_notes, `${now}\n\nThree`);
  }
});
await test("Never a second copy by itself: an emoji dropped in the middle of a line, \"Send Baseline's\" that arrives unchecked, then another note: it asks", async () => {
  const fake = fakeRavelry({ project: { private_notes: "Gift" }, onUpdate: plain }), db = fakeDb(); let posted = false;
  await addNote(db, "Love it 🎉 so far"); await settle(); await addNote(db, "Bound off"); await settle();
  fake.before = (m) => { if (m === "POST") posted = true; else if (posted) return new Response("", { status: 503 }); };
  await pickNotes(db); fake.before = null;
  assert.deepEqual([fake.project.private_notes, db.sync("notes").detail.reason], ["Gift\n\nLove it  so far\n\nBound off", "unconfirmed"]);
  await addNote(db, "Washed"); await settle();
  assert.deepEqual([fake.project.private_notes, db.sync("notes").state, fake.posts().length], ["Gift\n\nLove it  so far\n\nBound off", "changed", 2]);
});
await test("His own line with the same words is never taken for Baseline's after a send that didn't arrive", async () => {
  const fake = fakeRavelry({ project: { private_notes: "Row 5" } }), db = fakeDb();
  fake.before = (m) => (m === "POST" ? new Response("", { status: 503 }) : null);
  const note = await addNote(db, "Row 5"); await settle();
  assert.equal(db.sync("notes").state, "failed", "not \"up to date\" because his words are there");
  fake.before = null; fake.project = { ...fake.project, private_notes: "Row 5\n\nWash cold" };
  await act(db, { action: "run", force: true }); await call(db, R.notes.DELETE, "DELETE", { id: note }); await settle();
  assert.deepEqual([fake.project.private_notes, fake.posts().length], ["Row 5\n\nWash cold", 1]);
});
await test("Landed but never checked, and the next send is refused: the first one's words stay known, so nothing is added twice", async () => {
  const fake = fakeRavelry(), db = fakeDb(); let posted = false;
  fake.before = (method) => { if (method === "POST") posted = true; else if (posted) return new Response("", { status: 503 }); };
  await addNote(db, "One"); await settle();
  fake.before = (method) => (method === "POST" ? new Response("", { status: 403 }) : null);
  await addNote(db, "Two"); await settle();
  assert.deepEqual([db.sync("notes").state, db.sync("notes").sent.text, db.sync("notes").sending], ["failed", "One", null]);
  fake.before = null; await act(db, { action: "run", force: true });
  assert.equal(fake.project.private_notes, "One\n\nTwo");
});

// ── Only the part of the gauge he edited ─────────────────────────────────────
await test("Gauge: after \"Keep Ravelry's\" a row gauge edit sends the rows only, never the stitches he left on Ravelry; a stitch edit sends them again", async () => {
  const fake = fakeRavelry({ project: { gauge: 20, gauge_divisor: 4, row_gauge: null, gauge_pattern: null } }), db = fakeDb({ gear: "19 sts = 4 in" });
  fake.project = { ...fake.project, gauge: 19 };
  await setGear(db, "20 sts = 4 in"); await settle();
  assert.deepEqual(fake.posts(), [{ gauge: 20 }]);
  fake.project = { ...fake.project, gauge: 22 };
  await setGear(db, "24 sts = 4 in"); await settle();
  assert.equal(db.sync("gauge").state, "changed");
  await act(db, { action: "keep", ravelry_id: 900005, field: "gauge", id: db.sync("gauge").detail.id, stays: "ravelry" });
  await call(db, R.rowGauge.POST, "POST", { rows_per_inch: 7 }); await settle();
  assert.deepEqual([fake.posts()[1], db.sync("gauge").state], [{ row_gauge: 28 }, "idle"]);
  await call(db, R.rowGauge.POST, "POST", { rows_per_inch: 8 }); await settle();
  assert.deepEqual(fake.posts()[2], { row_gauge: 32 }, "still remembered");
  await setGear(db, "25 sts = 4 in"); await settle();
  assert.deepEqual([fake.posts()[3], fake.project.gauge], [{ gauge: 25 }, 25]);
});
await test("Gauge: a part left alone that differs on Ravelry isn't taken as seen, so a later edit of it is asked; other inches never change what Ravelry's own count means", async () => {
  const fake = fakeRavelry({ project: { gauge: 22, gauge_divisor: 4, row_gauge: null, gauge_pattern: null } }), db = fakeDb({ gear: "20 sts = 4 in" });
  await call(db, R.rowGauge.POST, "POST", { rows_per_inch: 7 }); await settle();
  assert.deepEqual([fake.posts(), db.sync("gauge").state], [[{ row_gauge: 28 }], "idle"]);
  await setGear(db, "21 sts = 4 in"); await settle();
  assert.deepEqual([fake.posts().length, db.sync("gauge").state], [1, "changed"]);
  assert.equal(gaugePlan({ gear: "5 sts = 1 in" }, { gear: "20 sts = 4 in" }, { gauge: 20, row_gauge: 30, gauge_divisor: 4 }).kind, "changed", "30 rows in 4 inches must not become 30 in 1");
  assert.deepEqual(gaugePlan({ gear: "20 sts = 4 in", row_gauge: 7 }, { gear: "20 sts = 4 in" }).body, { row_gauge: 28, gauge_divisor: 4 }, "the inches go with the rows");
});

// ── Asking ───────────────────────────────────────────────────────────────────
await test("Words that can't be read are asked about, with what did read; the pick goes to Ravelry and the line stays as typed; \"Don't send this\" sends nothing", async () => {
  const fake = fakeRavelry({ project: { needle_sizes: sized(8) } }), db = fakeDb({ gear: "US 8" });
  await setGear(db, "size 7ish · about 20 sts"); await settle();
  assert.equal(fake.posts().length, 0);
  const s = (await act(db, { action: "run" })).body.edits.items;
  const needles = s.find((i) => i.field === "needles"), gauge = s.find((i) => i.field === "gauge");
  assert.deepEqual([needles.state, needles.ask.words, gauge.state, gauge.ask.gauge.gauge], ["ask", "size 7ish", "ask", 20]);
  const sizes = await call(db, R.edits.GET, "GET");
  assert.deepEqual(sizes.body.sizes.find((x) => x.id === 7), { id: 7, text: "US 7 / 4.5 mm" });
  assert.equal((await act(db, { action: "answer", ravelry_id: 900005, field: "needles", id: needles.ask.id, value: [999] })).status, 400);
  assert.equal((await act(db, { action: "answer", ravelry_id: 900005, field: "gauge", id: gauge.ask.id, value: { gauge: 20 } })).status, 400, "inches are needed");
  await act(db, { action: "answer", ravelry_id: 900005, field: "needles", id: needles.ask.id, value: [7] });
  assert.deepEqual(fake.posts(), [{ needle_sizes: [7] }]);
  const left = await act(db, { action: "answer", ravelry_id: 900005, field: "gauge", id: gauge.ask.id, value: null });
  assert.deepEqual([itemOf(left, "gauge").state, fake.posts().length, db.tables.craft_projects[0].gear], ["idle", 1, "size 7ish · about 20 sts"]);
});

// ── Failures ─────────────────────────────────────────────────────────────────
const wait = (db, minutes) => { for (const row of db.tables.craft_ravelry_sync) if (row.next_try_at) row.next_try_at = new Date(Date.now() - minutes * 1000).toISOString(); };
await test("Ravelry down: the edit is saved all the same, the line says Couldn't send with the reason, and the next run (page open, or the tap) sends it", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  fake.before = () => new Response("", { status: 503 });
  await addNote(db, "Saved anyway"); await settle();
  assert.equal(db.tables.craft_notes.length, 1);
  const item = (await act(db, { action: "run" })).body.edits.items[0];
  assert.deepEqual([item.state, item.reason, Boolean(item.next_try_at)], ["failed", "busy", true]);
  const n = ran(fake); await act(db, { action: "run" });
  assert.equal(ran(fake), n, "not before its time");
  fake.before = null; wait(db, 1);
  assert.equal(itemOf(await act(db, { action: "run" }), "notes").state, "idle");
  assert.deepEqual(fake.posts(), [{ private_notes: "Saved anyway" }]);
});
await test("Refused (4xx, a missing or wrong key): nothing was written, the copy is put away; a refusal isn't tried again by itself, and Try again does", async () => {
  for (const [status, reason] of [[422, "bad_request"], [400, "bad_request"], [401, "key"], [403, "key"], [404, "gone"]]) {
    const fake = fakeRavelry(), db = fakeDb();
    fake.before = (method) => (method === "POST" ? new Response("", { status }) : null);
    await addNote(db, "Hm"); await settle();
    const row = db.sync("notes");
    assert.deepEqual([row.state, row.detail.reason, row.next_try_at === null, row.sending, db.tables.notes[0].status], ["failed", reason, reason !== "key", null, "archived"], String(status));
    assert.doesNotMatch(db.tables.notes[0].title, /not checked yet/, String(status));
    const n = ran(fake); await act(db, { action: "run" }); assert.equal(ran(fake), n, String(status));
    fake.before = null; await act(db, { action: "run", force: true });
    assert.deepEqual([fake.project.private_notes, fake.posts().length], ["Hm", 2], String(status));
  }
});
await test("No answer to the write: the check read decides. It landed → done; it didn't → tried again; can't be read → unconfirmed, checked first next time, never written twice", async () => {
  const lost = () => new Response("", { status: 504 });
  let fake = fakeRavelry(), db = fakeDb();
  fake.after = lost; await addNote(db, "Landed"); await settle();
  assert.deepEqual([db.sync("notes").state, fake.posts().length], ["idle", 1]);
  fake = fakeRavelry({ onUpdate: (now) => now }); db = fakeDb();
  fake.after = lost; await addNote(db, "Not landed"); await settle();
  assert.deepEqual([db.sync("notes").state, db.sync("notes").detail.reason, db.sync("notes").sending.value.before], ["failed", "busy", ""], "it may still arrive, so it stays known");
  fake.after = null; fake.onUpdate = null; fake.project = { ...fake.project, private_notes: "Not landed" };
  await addNote(db, "Next"); await settle();
  assert.equal(fake.project.private_notes, "Not landed\n\nNext", "it arrived late: found, not added twice");
  fake = fakeRavelry({ project: { private_notes: "Gift" } }); db = fakeDb();
  let posted = false;
  fake.before = (method) => { if (method === "POST") posted = true; else if (posted) return new Response("", { status: 503 }); };
  await addNote(db, "Maybe"); await settle();
  assert.deepEqual([db.sync("notes").state, db.sync("notes").detail.reason], ["failed", "unconfirmed"]);
  assert.match(db.tables.notes[0].title, /not checked yet$/);
  await addNote(db, "More");
  fake.before = null; await settle();
  assert.equal(fake.project.private_notes, "Gift\n\nMaybe\n\nMore", "its own words are found although the first send was never confirmed");
  assert.equal(fake.posts().length, 2);
  assert.doesNotMatch(db.tables.notes[0].title, /not checked yet/);
});
await test("A write Ravelry answers but doesn't take over is \"Couldn't send\", not \"Up to date\"; no copy, no write", async () => {
  fakeRavelry({ onUpdate: (now) => now }); const db = fakeDb();
  await addNote(db, "Ignored"); await settle();
  assert.deepEqual([db.sync("notes").state, db.sync("notes").detail.reason, db.sync("notes").next_try_at], ["failed", "not_applied", null]);
  const none = fakeDb(), clean = fakeRavelry();
  none.hooks.fail = (table, op) => (table === "notes" && op === "insert" ? { code: "XX000", message: "forced" } : null);
  await addNote(none, "No copy"); await quiet(settle);
  assert.deepEqual([clean.posts().length, none.sync("notes").detail.reason], [0, "copy_failed"]);
});
await test("Something else changed with the write: named, with the copy kept on the project's notes; \"seen\" puts it away", async () => {
  fakeRavelry({ project: { needle_sizes: sized(8), made_for: "Mom" }, onUpdate: (now, data) => ({ ...now, ...data, needle_sizes: [], made_for: null }) }); const db = fakeDb();
  await addNote(db, "Hi"); await settle();
  const item = (await act(db, { action: "run" })).body.edits.items[0];
  assert.deepEqual([item.state, item.warning.labels], ["idle", "Needles and Made for"]);
  assert.equal(db.tables.notes[0].status, "active");
  assert.equal(itemOf(await act(db, { action: "seen", ravelry_id: 900005, field: "notes" }), "notes").warning, null);
});
await test("Not his Ravelry project: read, never written, and it says so", async () => {
  const fake = fakeRavelry({ project: { user: { id: 1, username: "someone-else" }, needle_sizes: sized(8) } }), db = fakeDb({ gear: "US 8" });
  await setGear(db, "US 7"); await addNote(db, "Mine"); await settle(); await act(db, { action: "run", force: true });
  assert.deepEqual([fake.posts().length, db.sync("needles").detail.reason, db.sync("notes").detail.reason, db.sync("notes").next_try_at, db.tables.notes.length], [0, "not_yours", "not_yours", null, 0]);
  assert.ok(words.EDIT_REASONS.not_yours);
});
await test("A field missing from Ravelry's reply is not an empty field: nothing is written", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  delete fake.project.private_notes; delete fake.project.needle_sizes;
  await addNote(db, "x"); await setGear(db, "US 7 · 20 sts = 4 in stockinette"); await settle();
  assert.deepEqual([fake.posts().length, db.sync("notes").detail.reason, db.sync("needles").detail.reason], [0, "bad_reply", "bad_reply"]);
});
await test("An edit made while a send runs is kept: what went is remembered, and the newer edit goes next", async () => {
  const fake = fakeRavelry(), db = fakeDb({ gear: "US 8" });
  let once = true;
  fake.before = async (method) => { if (method === "POST" && once) { once = false; await setGear(db, "US 6"); await addNote(db, "Two"); } };
  await setGear(db, "US 7"); await addNote(db, "One"); planned = planned.slice(0, 1); await settle();
  assert.deepEqual([db.sync("needles").state, db.sync("needles").sent, db.sync("notes").state], ["waiting", [7], "waiting"]);
  await settle();
  assert.deepEqual(fake.posts(), [{ needle_sizes: [7], private_notes: "One" }, { needle_sizes: [6], private_notes: "One\n\nTwo" }]);
});
const claimed = (seconds, token = "other") => ({ user_id: UID, ravelry_id: 900005, token, until: new Date(Date.now() + seconds * 1000).toISOString() });
await test("One run at a time: a Ravelry project another server is sending to is left alone, and a run cut off is picked up after its time", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  await addNote(db, "x"); planned = [];
  db.tables.craft_ravelry_claims = [claimed(60)];
  await act(db, { action: "run", force: true });
  assert.deepEqual([ran(fake), db.tables.craft_ravelry_claims[0].token], [0, "other"], "the other run's claim is not let go");
  db.tables.craft_ravelry_claims = [claimed(-1)];
  await act(db, { action: "run", force: true });
  assert.deepEqual([fake.posts().length, db.tables.craft_ravelry_claims.length], [1, 0]);
});
await test("Claims have their own token: at the very same moment one run gets it; one that lost it meanwhile writes nothing and leaves the new owner's alone", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  const ctx = { supabase: db, userId: UID, projectId: PROJECT, config: config.readRavelryConfig(ENV), client: client.createRavelryClient(config.readRavelryConfig(ENV), fake.fetcher), now: () => clock };
  await addNote(db, "x"); planned = [];
  let during = null;
  fake.before = (method) => { if (method === "POST") during = db.tables.craft_ravelry_claims.map((c) => c.token); };
  await Promise.all([1, 2, 3].map(() => edits.runRavelryEdits(ctx, { force: true })));
  assert.deepEqual([fake.posts().length, during.length, db.tables.craft_ravelry_claims.length], [1, 1, 0]);
  // Another run took over between this one's read and its write.
  await addNote(db, "y"); planned = [];
  fake.before = (method) => { if (method === "GET") db.tables.craft_ravelry_claims = [claimed(60)]; };
  await edits.runRavelryEdits(ctx, { force: true });
  assert.deepEqual([fake.posts().length, db.tables.craft_ravelry_claims[0].token, db.sync("notes").sending], [1, "other", null]);
});
await test("Two craft projects on one Ravelry project: the second waits for the first one's read, write and check, then reads again; neither one's notes are lost", async () => {
  const fake = fakeRavelry({ project: { private_notes: "Gift" } }), one = fakeDb(), two = fakeDb();
  two.tables.craft_ravelry_claims = one.tables.craft_ravelry_claims;
  await addNote(one, "From one"); await addNote(two, "From two"); planned = [];
  const run = (db) => act(db, { action: "run", force: true });
  let other = null;
  // The second craft project's run starts right when the first one is about to write.
  fake.before = async (method) => { if (method === "POST" && !other) { other = true; two.tables.craft_ravelry_claims = one.tables.craft_ravelry_claims; await run(two); } };
  await run(one);
  assert.deepEqual([fake.posts().length, two.sync("notes").state], [1, "waiting"], "nothing in between");
  two.tables.craft_ravelry_claims = one.tables.craft_ravelry_claims;
  await run(two);
  assert.equal(fake.project.private_notes, "Gift\n\nFrom one\n\nFrom two");
});
await test("Rows are read again once the project is this run's: what another run sent since isn't sent twice", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  await addNote(db, "x"); planned = [];
  const from = db.from; let sent = false;
  db.from = (name) => { if (name === "craft_ravelry_claims" && !sent) { sent = true; Object.assign(db.sync("notes"), { state: "idle" }); } return from(name); };
  await act(db, { action: "run", force: true });
  assert.equal(ran(fake), 0);
});

// ── Only where its piece is linked now ───────────────────────────────────────
const relink = (db, n, id) => { db.tables.craft_links = db.tables.craft_links.map((row) => (row.id === `link-${n}` ? linkRow(id, row.part_id, n) : row)); };
const X = 900005, Y = 900077;
await test("Relinked before it left: a note for a piece now on another Ravelry project goes to neither, though the old one is still linked to another piece; the next note goes to the new one", async () => {
  const fake = fakeRavelry(), db = fakeDb({ links: [linkRow(X, PART1, 1), linkRow(X, PART2, 2)] });
  await addNote(db, "For the old one", PART1);
  relink(db, 1, Y); await settle();
  assert.deepEqual([ran(fake), db.sync("notes", X).state], [0, "idle"], "not even read");
  await addNote(db, "On piece 2", PART2); await settle();
  assert.deepEqual(fake.posts(), [{ private_notes: "On piece 2" }], "and never taken along later");
  await addNote(db, "After", PART1); planned = [];
  assert.deepEqual([db.sync("notes", X).state, db.sync("notes", Y).state, db.sync("notes", Y).note_ids.length], ["idle", "waiting", 1]);
});
await test("A dropped note stays dropped: linked back, with another piece's note going, it doesn't come along; one that went before is still known", async () => {
  const fake = fakeRavelry(), db = fakeDb({ links: [linkRow(X, PART1, 1), linkRow(X, PART2, 2)] });
  await addNote(db, "Went", PART1); await settle();
  await addNote(db, "Dropped", PART1);
  relink(db, 1, Y); await settle(); relink(db, 1, X);
  await addNote(db, "New", PART2); await settle();
  assert.equal(fake.project.private_notes, "Went\n\nNew");
  // The same when the other piece's note waits in the same run.
  await addNote(db, "Dropped too", PART1); await addNote(db, "Goes", PART2);
  relink(db, 1, Y); await settle(); relink(db, 1, X);
  if (db.sync("notes").state === "changed") await act(db, { action: "keep", ravelry_id: X, field: "notes", id: db.sync("notes").detail.id, stays: "baseline" });
  await addNote(db, "Last", PART2); await settle();
  assert.equal(fake.project.private_notes, "Went\n\nNew\n\nGoes\n\nLast");
});
await test("Relinked after it went: its words on the old project stay unless he says so; removing the note there now changes nothing by itself", async () => {
  const fake = fakeRavelry(), db = fakeDb({ links: [linkRow(X, PART1, 1), linkRow(X, PART2, 2)] });
  const first = await addNote(db, "Piece 1", PART1); await addNote(db, "Piece 2", PART2); await settle();
  assert.equal(fake.project.private_notes, "Piece 1\n\nPiece 2");
  relink(db, 1, Y);
  await call(db, R.notes.DELETE, "DELETE", { id: first }); await settle();
  assert.deepEqual([fake.posts().length, db.sync("notes", X).state], [1, "idle"]);
  await addNote(db, "More", PART2); await settle();
  assert.deepEqual([fake.posts().length, db.sync("notes", X).state], [1, "changed"], "taking piece 1's words out is his to say");
  await act(db, { action: "keep", ravelry_id: X, field: "notes", id: db.sync("notes", X).detail.id, stays: "baseline" });
  assert.equal(fake.project.private_notes, "Piece 2\n\nMore");
});
await test("Unlinked: nothing goes, whether before the run, or between the last read and the write", async () => {
  for (const when of ["before", "between"]) {
    const fake = fakeRavelry({ project: { needle_sizes: sized(8) } }), db = fakeDb({ gear: "US 8" });
    await setGear(db, "US 7"); await addNote(db, "x");
    if (when === "before") db.tables.craft_links = []; else fake.before = (method, path) => { if (path.startsWith("/projects/")) db.tables.craft_links = []; };
    await settle();
    assert.deepEqual([fake.posts().length, db.sync("needles").sending, db.sync("notes").sending, db.tables.craft_ravelry_claims.length], [0, null, null, 0], when);
    fake.before = null; await act(db, { action: "run", force: true });
    assert.deepEqual([fake.posts().length, db.sync("needles").state, db.sync("notes").state], [0, "idle", "idle"], when);
    if (when === "between") assert.ok(db.tables.notes.every((note) => note.status === "archived" && !/not checked yet/.test(note.title)), "the copy is put away");
  }
});
await test("Relinked between the last read and the write: the old project gets nothing", async () => {
  const fake = fakeRavelry({ project: { needle_sizes: sized(8) } }), db = fakeDb({ gear: "US 8" });
  await setGear(db, "US 7");
  fake.before = (method, path) => { if (path.startsWith("/needles/")) relink(db, 1, Y); };
  await settle(); fake.before = null; await act(db, { action: "run", force: true });
  assert.deepEqual([fake.posts().length, db.sync("needles", X).state, db.sync("needles", Y)], [0, "idle", undefined]);
  // A newer link beside the old one (an import half-way): the newer counts.
  const both = fakeDb({ gear: "US 8" }); await setGear(both, "US 7");
  both.tables.craft_links.push({ ...linkRow(Y, null, 2), created_at: "2026-12-30T21:00:00Z", updated_at: "2026-12-30T21:00:00Z" });
  const n = ran(fake); await settle(); assert.equal(ran(fake), n);
});
await test("Reset or a removed piece: its link doesn't become the whole project's, so the line keeps its own Ravelry project, or none", async () => {
  const lose = (db) => { for (const row of db.tables.craft_links) if (row.part_id === PART1) Object.assign(row, { part_id: null, updated_at: "2026-12-15T00:00:00Z" }); };
  const fake = fakeRavelry({ project: { needle_sizes: sized(8) } }), whole = fakeDb({ gear: "US 8", links: [linkRow(Y, PART1, 2), linkRow(X, null, 1)] });
  await setGear(whole, "US 7"); lose(whole); await settle();
  assert.deepEqual([fake.posts(), whole.sync("needles", Y)], [[{ needle_sizes: [7] }], undefined]);
  const pieces = fakeDb({ gear: "US 8", links: [linkRow(X, PART1, 1), linkRow(Y, PART2, 2)] });
  await addNote(pieces, "On the piece", PART1); lose(pieces);
  for (const note of pieces.tables.craft_notes) note.part_id = null;
  await settle(); await setGear(pieces, "US 7"); await settle();
  assert.deepEqual([fake.posts().length, pieces.sync("needles", X), pieces.sync("notes", X).state], [1, undefined, "idle"]);
});

await test("A progress Send that was never checked goes first: the edit waits for it, so its own compare stays true", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  db.tables.notes.push({ id: "copy-1", user_id: UID, title: "Ravelry copy before send · Scarf · Dec 30 · not checked yet", status: "active", created_at: "2026-12-30T00:00:00Z",
    body_markdown: `Sending: {"progress":50,"project_status_id":null,"status_name":null,"finished":false}\n\n\`\`\`json\n${JSON.stringify(fake.project)}\n\`\`\`` });
  db.tables.note_links.push({ id: "l", user_id: UID, note_id: "copy-1", entity_type: "project", entity_id: PROJECT });
  await addNote(db, "x"); await settle();
  assert.deepEqual([ran(fake), db.sync("notes").state, db.sync("notes").detail.reason], [0, "waiting", "send_first"]);
});

// ── Off, and who may ─────────────────────────────────────────────────────────
await test("The off switch: RAVELRY_AUTO_SEND=off stops every automatic send, tap included; edits wait, the screen says so, and they go once it is on again", async () => {
  const fake = fakeRavelry(), db = fakeDb();
  for (const value of ["off", "OFF", "false", "0", "no"]) assert.equal(config.ravelryEditsOn({ RAVELRY_AUTO_SEND: value }), false, value);
  for (const value of [undefined, "", "on"]) assert.equal(config.ravelryEditsOn({ RAVELRY_AUTO_SEND: value }), true, String(value));
  process.env.RAVELRY_AUTO_SEND = "off";
  try {
    await addNote(db, "While off"); assert.equal(planned.length, 0);
    const r = await act(db, { action: "run", force: true });
    assert.deepEqual([ran(fake), r.body.edits.on, r.body.edits.items[0].state], [0, false, "waiting"]);
    assert.doesNotMatch((await call(db, R.preview.POST, "POST", { change: { kind: "needles", needles: "US 7" } })).body.summary, /Ravelry/);
  } finally { delete process.env.RAVELRY_AUTO_SEND; }
  await act(db, { action: "run", force: true });
  assert.deepEqual(fake.posts(), [{ private_notes: "While off" }]);
});
await test("Who may set a send off: him in the browser or through the assistant's sign-in; a machine key's edit is saved and waits; no one else reaches the edits route", async () => {
  const fake = fakeRavelry();
  for (const [source, sends] of [["session", 1], ["mcp_oauth", 1], ["legacy_api_key", 0], ["bearer", 0]]) {
    const db = fakeDb(); planned = [];
    assert.equal((await setGear(db, "US 7", { source })).status, 200, source);
    assert.deepEqual([planned.length, db.sync("needles").state], [sends, "waiting"], source);
  }
  planned = [];
  assert.equal(config.ravelryEditGate(OTHER, "session", ENV).ok, false);
  for (const opts of [{ user: OTHER }, { source: "mcp_oauth" }, { source: "legacy_api_key" }]) {
    const r = await act(fakeDb(), { action: "run", force: true }, opts);
    assert.deepEqual([r.status, r.body.reason], [503, "not_set_up"], JSON.stringify(opts));
  }
  assert.equal(ran(fake), 0);
});
await test("The edits route takes only its own actions and fields", async () => {
  fakeRavelry(); const db = fakeDb(); await addNote(db, "x"); planned = [];
  for (const body of [{}, { action: "send" }, { action: "run", body: { notes: "x" } }, { action: "constructor" }, { action: "keep", ravelry_id: 900005, field: "notes", id: "x", stays: "both" }]) assert.equal((await act(db, body)).status, 400, JSON.stringify(body));
  assert.equal((await act(db, { action: "seen", ravelry_id: 1, field: "notes" })).status, 404);
  assert.equal((await act(db, { action: "answer", ravelry_id: 900005, field: "notes", id: "x", value: [1] })).status, 409, "nothing was asked");
});
await test("Before migration 088 there is no table: the screen reads as before and an edit is saved, with no word about edits", async () => {
  fakeRavelry(); const db = fakeDb();
  db.hooks.fail = (table) => (table === "craft_ravelry_sync" ? { code: "PGRST205", message: "no table" } : null);
  assert.equal((await state.loadRavelryState(db, UID, PROJECT, ENV)).edits, null);
  await addNote(db, "x"); await settle();
});
await test("The preview says a needles edit also goes to Ravelry, naming what goes; not for yarn, an unlinked project or the same words", async () => {
  fakeRavelry(); const db = fakeDb();
  const of = async (change, on = db) => (await call(on, R.preview.POST, "POST", { change }, { source: "mcp_oauth" })).body.summary;
  assert.match(await of({ kind: "needles", needles: "US 7 / 4.5 mm · 20 sts = 4 in stockinette" }), /\. The needles also go to your Ravelry project, by themselves\.$/);
  assert.match(await of({ kind: "needles", needles: "US 7 · 22 sts = 4 in" }), /The needles and gauge also go to your Ravelry project, by themselves\.$/);
  assert.match(await of({ kind: "needles", needles: "US 8 / 5 mm · 22 sts = 4 in" }), /The gauge also goes to your Ravelry project, by itself\.$/);
  assert.doesNotMatch(await of({ kind: "yarn_add", yarn: { name: "Rios" } }), /Ravelry project/);
  assert.doesNotMatch(await of({ kind: "needles", needles: "US 7" }, fakeDb({ links: [] })), /Ravelry/);
});

// ── The screen ───────────────────────────────────────────────────────────────
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  if (url.startsWith("file:") && url.endsWith("/components/ui/Modal.tsx")) return { format: "module", shortCircuit: true, source: 'import { createElement } from "react"; export function Modal({ open, title, children }) { return open ? createElement("div", { role: "dialog", "aria-label": title }, children) : null; }' };
  if (url.startsWith("file:") && url.endsWith(".tsx")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
  return nextLoad(url, context);
} });
const ui = await import("../src/components/craft/CraftRavelryEdits.tsx");
const link = { part_id: null, project: { link_id: "l", title: "My scarf", url: "https://www.ravelry.com/projects/testknitter/my-scarf#id=900005", ravelry_id: 900005, permalink: "my-scarf" }, pattern: null };
const item = (field, itemState, extra = {}) => ({ ravelry_id: 900005, field, state: itemState, sent: true, edited_at: "2026-12-30T20:00:00Z", next_try_at: null, reason: null, ask: null, changed: null, warning: null, ...extra });
const screen = (items, on = true) => ({ available: true, links: [link], yarns: [], edits: { on, items } });
const line = (items, on) => renderToStaticMarkup(createElement(ui.RavelryEditsLine, { state: screen(items, on), link, crochet: false, onOpen() {} })).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
await test("The line: Up to date, Waiting, Couldn't send, changed on Ravelry, can't read, turned off; what needs him comes first; nothing before the first edit", () => {
  assert.equal(line([item("needles", "idle")]), "|Edits: |Up to date|");
  assert.equal(line([item("needles", "idle"), item("notes", "waiting")]), "|Edits: |Waiting|");
  assert.equal(line([item("needles", "waiting"), item("notes", "failed")]), "|Edits: |Couldn&#x27;t send|See why|");
  assert.equal(line([item("needles", "failed"), item("notes", "changed")]), "|Edits: |Notes changed on Ravelry|Pick one|");
  assert.equal(line([item("needles", "ask"), item("gauge", "ask")]), "|Edits: |Can&#x27;t read the needles and gauge|Fill in|");
  assert.equal(line([item("notes", "waiting")], false), "|Edits: |Not sent, turned off|");
  assert.equal(line([item("needles", "idle", { sent: false })]), "");
  assert.equal(line([item("needles", "waiting", { ravelry_id: 5 })]), "", "another Ravelry project's edits are not this line's");
});
await test("The sheet: both versions with Keep Ravelry's / Send Baseline's, the sizes with what read already picked, the reason with Try again, and the warning", () => {
  const sheet = (items) => renderToStaticMarkup(createElement(ui.RavelryEditsSheet, { projectId: PROJECT, state: screen(items), link, crochet: false, onClose() {}, onEdits() {}, initialSizes: SIZES.map(({ id, text }) => ({ id, text })) }));
  const changed = sheet([item("notes", "changed", { changed: { id: "c", ravelry: "Used <5>", baseline: "Used 2" } })]);
  assert.match(changed, /Used &lt;5&gt;[\s\S]*Used 2[\s\S]*Keep Ravelry&#x27;s<\/button>[\s\S]*Send Baseline&#x27;s<\/button>/);
  const lost = sheet([item("notes", "changed", { changed: { id: "c", ravelry: "Used <5>", baseline: "Used 2", lost: true } })]);
  assert.match(lost, /Baseline can&#x27;t tell which of these words on Ravelry are its own, so it adds and removes nothing\.[\s\S]*Keep Ravelry&#x27;s<\/button>/);
  assert.doesNotMatch(lost, /Send Baseline&#x27;s|puts these notes back/);
  const ask = sheet([item("needles", "ask", { ask: { id: "a", words: "US 8 or 7", ids: [8], gauge: null } })]);
  assert.match(ask, /US 8 or 7[\s\S]*<label data-on=""><input type="checkbox" checked=""\/><span>US 8 \/ 5 mm<\/span>[\s\S]*Don&#x27;t send this[\s\S]*Send this size/);
  assert.match(sheet([item("notes", "failed", { reason: "busy" })]), /Ravelry didn&#x27;t answer\. Baseline tries again by itself while this page is open\.[\s\S]*Try again/);
  assert.match(sheet([item("notes", "idle", { warning: { labels: "Yarn", note_title: "Ravelry copy" } })]), /this also changed there: Yarn/);
  for (const reason of ["busy", "bad_reply", "unconfirmed", "key", "gone", "not_yours", "bad_request", "bad_value", "not_applied", "copy_failed", "send_first"]) assert.ok(words.EDIT_REASONS[reason], reason);
});
await test("The open page asks again when something is due: after the server's own turn, at a failure's time, never for a refusal", () => {
  const now = Date.parse("2026-12-30T20:00:00Z");
  assert.equal(ui.nextAsk([item("notes", "waiting")], now), words.EDIT_WAIT_MS);
  assert.ok(words.EDIT_WAIT_MS > edits.QUIET_MS);
  assert.equal(ui.nextAsk([item("notes", "waiting", { edited_at: "2026-12-29T20:00:00Z" })], now), 2000, "left over from yesterday: at once");
  assert.equal(ui.nextAsk([item("notes", "failed", { next_try_at: "2026-12-30T20:05:00Z" })], now), 300_000);
  assert.equal(ui.nextAsk([item("notes", "failed"), item("needles", "idle"), item("gauge", "changed")], now), null);
});
await test("Routes: the send behind a reply has time to finish, no cron was added, and no key or reply body is in any note or log", async () => {
  for (const r of [R.notes, R.gear, R.rowGauge, R.edits]) assert.equal(r.maxDuration, 90);
  assert.match(readFileSync(new URL("../src/app/api/mcp-upstream/[...path]/route.ts", import.meta.url), "utf8"), /^export const maxDuration = 90;$/m);
  assert.equal(JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).crons.length, 8);
  const fake = fakeRavelry(), db = fakeDb(), logged = [], error = console.error;
  console.error = (...args) => logged.push(args.map(String).join(" "));
  try { db.hooks.fail = (table, op) => (table === "notes" && op === "insert" ? { code: "XX000", message: "SECRET row" } : null); await addNote(db, "x"); await settle(); } finally { console.error = error; }
  assert.ok(logged.length); assert.doesNotMatch(logged.join("\n") + JSON.stringify(db.tables), /SECRET/);
  assert.equal(fake.posts().length, 0);
});

console.log(`\ntest:ravelry-2b: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
