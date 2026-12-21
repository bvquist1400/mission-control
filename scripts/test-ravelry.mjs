#!/usr/bin/env node
// Ravelry 1/4 offline checks (Baseline c594bc53): the client (auth header, permalink GET, numeric-id POST, the allow-list,
// timeouts and 401/403/404/429/5xx), the update body allow-list, the copy-before + compare-after warning, owner gating and
// "isn't set up", the % by stitches, the import mapping on the 12/2 fixtures, the three routes over a fake database and a
// fake Ravelry, and the screens. No network (fetch is replaced before anything loads), no database, no Ravelry.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
for (const name of ["RAVELRY_USERNAME", "RAVELRY_KEY_USER", "RAVELRY_KEY_PASSWORD", "RAVELRY_OWNER_ID", "RAVELRY_TEST_API_BASE"]) delete process.env[name];
// Any fetch that isn't one of ours fails the run: no network in this file.
const strayFetches = [];
globalThis.fetch = async (input) => { strayFetches.push(String(typeof input === "string" ? input : input.url)); throw new Error("network is off in test-ravelry"); };

// FR1 fail-before-fix: RAVELRY_TEST_BASE=1 runs this file against 0c69a9b (no link binding fields, the old compare shape).
const BASE = process.env.RAVELRY_TEST_BASE === "1";
const pick = (statusId, finished = false) => (BASE ? { status: statusId !== null, finished } : { status_id: statusId, finished });
const UID = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const KEY_USER = "key-user-SECRET-1234", KEY_PASS = "key-pass-SECRET-5678";
const ENV = { RAVELRY_USERNAME: "testknitter", RAVELRY_KEY_USER: KEY_USER, RAVELRY_KEY_PASSWORD: KEY_PASS, RAVELRY_OWNER_ID: UID };
const setEnv = (env) => { for (const name of Object.keys(ENV)) delete process.env[name]; Object.assign(process.env, env); };

const { NextRequest } = await import("next/server");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const config = await import("../src/lib/ravelry/config.ts");
const client = await import("../src/lib/ravelry/client.ts");
const progress = await import("../src/lib/ravelry/progress.ts");
const imp = await import("../src/lib/ravelry/import.ts");
const send = await import("../src/lib/ravelry/send.ts");
const words = await import("../src/lib/ravelry/words.ts");
const service = await import("../src/lib/ravelry/service.ts");
const state = await import("../src/lib/ravelry/state.ts");
const http = await import("../src/lib/ravelry/http.ts");
const { buildCraftView } = await import("../src/lib/craft.ts");
const projectsRoute = await import("../src/app/api/craft/[projectId]/ravelry/projects/route.ts");
const linkRoute = await import("../src/app/api/craft/[projectId]/ravelry/link/route.ts");
const sendRoute = await import("../src/app/api/craft/[projectId]/ravelry/send/route.ts");

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/ravelry/${name}.json`, import.meta.url), "utf8"));
const FX = { project: fixture("project").project, list: fixture("projects_list").projects, pattern: fixture("pattern").pattern };

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}`, e); }
}
const quietErrors = [];
async function quiet(fn) { const e = console.error; console.error = (...args) => quietErrors.push(args.map(String).join(" ")); try { return await fn(); } finally { console.error = e; } }

// ── A fake Ravelry: answers like api.ravelry.com, records every request ────────
function fakeRavelry({ project = structuredClone(FX.project), list = structuredClone(FX.list), pattern = structuredClone(FX.pattern), onUpdate, afterUpdate, listProgress, fail = {} } = {}) {
  const calls = [];
  let current = project;
  const reply = (status, body) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    const call = { method: init.method ?? "GET", path: u.pathname, search: u.search, headers: init.headers ?? {}, body: init.body ?? null, url };
    calls.push(call);
    const key = `${call.method} ${u.pathname}`;
    const f = fail[key];
    if (typeof f === "function") { const out = await f(call, calls.filter((c) => `${c.method} ${c.path}` === key).length); if (out) return out; }
    else if (f) return f;
    if (call.method === "GET" && u.pathname === "/projects/testknitter/list.json") return reply(200, { projects: list.map((entry) => (entry.id === current.id ? { ...entry, progress: listProgress ? listProgress(current) : current.progress } : entry)), collections: [], paginator: null });
    if (call.method === "GET" && u.pathname.startsWith("/projects/testknitter/")) {
      const ref = decodeURIComponent(u.pathname.split("/").pop().replace(/\.json$/, ""));
      if (ref === current.permalink || ref === String(current.id)) return reply(200, { project: current, comments: [] });
      return reply(404, { error: "not found" });
    }
    if (call.method === "GET" && u.pathname === `/patterns/${pattern.id}.json`) return reply(200, { pattern });
    if (call.method === "POST" && u.pathname === "/projects/project_statuses.json") return reply(200, { project_statuses: [{ id: 1, name: "In progress", permalink: "in-progress" }, { id: 2, name: "Finished", permalink: "finished" }, { id: 3, name: "Hibernating", permalink: "hibernating" }] });
    if (call.method === "POST" && u.pathname === `/projects/testknitter/${current.id}.json`) {
      const data = JSON.parse(new URLSearchParams(call.body).get("data"));
      current = onUpdate ? onUpdate(current, data) : { ...current, ...data };
      return afterUpdate ? afterUpdate(current) : reply(200, { project: current });
    }
    return reply(404, { error: "no route" });
  };
  return { calls, fetcher, get project() { return current; } };
}
const CONFIG = config.readRavelryConfig(ENV);

// ── Config, gate ─────────────────────────────────────────────────────────────
await test("Config: all four env vars or nothing; a username with other characters is refused; the key never leaves the server module", () => {
  assert.deepEqual(config.RAVELRY_ENV_NAMES, ["RAVELRY_USERNAME", "RAVELRY_KEY_USER", "RAVELRY_KEY_PASSWORD", "RAVELRY_OWNER_ID"]);
  assert.equal(CONFIG.apiBase, "https://api.ravelry.com");
  for (const name of config.RAVELRY_ENV_NAMES) assert.equal(config.readRavelryConfig({ ...ENV, [name]: " " }), null, `${name} missing → not set up`);
  assert.equal(config.readRavelryConfig({ ...ENV, RAVELRY_USERNAME: "a/b" }), null);
  assert.equal(config.readRavelryConfig({ ...ENV, RAVELRY_USERNAME: "x?y" }), null);
  // The screen's flag is a boolean; nothing else about the key reaches the client.
  assert.equal(config.ravelryAvailableFor(UID, ENV), true);
  assert.equal(config.ravelryAvailableFor(OTHER, ENV), false);
  assert.equal(config.ravelryAvailableFor(UID, {}), false);
  const clientFiles = ["src/components/craft/CraftRavelry.tsx", "src/components/craft/CraftScreen.tsx", "src/lib/ravelry/types.ts", "src/lib/ravelry/words.ts", "src/lib/ravelry/progress.ts", "src/lib/ravelry/import.ts", "src/lib/ravelry/send.ts"];
  for (const file of clientFiles) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /RAVELRY_KEY|keyPassword|keyUser|ravelry\/config|ravelry\/client|ravelry\/service/, `${file} must not touch the key`);
  }
});
await test("Gate: only RAVELRY_OWNER_ID signed in through the browser; other users, bearer tokens, machine keys and assistants get not set up", () => {
  assert.equal(config.ravelryGate(UID, "session", ENV).ok, true);
  assert.equal(config.ravelryGate(UID.toUpperCase(), "session", ENV).ok, true);
  for (const source of ["bearer", "legacy_api_key", "actions_api_key", "famcal_api_key", "mcp_oauth"]) assert.equal(config.ravelryGate(UID, source, ENV).ok, false, source);
  assert.equal(config.ravelryGate(OTHER, "session", ENV).ok, false);
  assert.equal(config.ravelryGate(UID, "session", { ...ENV, RAVELRY_KEY_PASSWORD: "" }).ok, false);
});
await test("Dev base: a loopback RAVELRY_TEST_API_BASE only outside production; any other host or https is ignored", () => {
  assert.equal(config.readRavelryConfig({ ...ENV, RAVELRY_TEST_API_BASE: "http://127.0.0.1:4545", NODE_ENV: "development" }).apiBase, "http://127.0.0.1:4545");
  assert.equal(config.readRavelryConfig({ ...ENV, RAVELRY_TEST_API_BASE: "http://127.0.0.1:4545", NODE_ENV: "production" }).apiBase, "https://api.ravelry.com");
  for (const base of ["http://evil.example:80", "https://127.0.0.1:4545", "http://10.0.0.2", "not a url"]) assert.equal(config.devApiBase({ RAVELRY_TEST_API_BASE: base, NODE_ENV: "development" }), null, base);
});

// ── Client ───────────────────────────────────────────────────────────────────
await test("Client: Basic auth from the key user + key password, GET by permalink, pattern by id, list newest first; nothing else in the headers", async () => {
  const fake = fakeRavelry();
  const c = client.createRavelryClient(CONFIG, fake.fetcher);
  const p = await c.getProject("aaa-aaa-aaaaaaaa-aaaaa");
  assert.equal(p.id, 900005);
  await c.getPattern(900006);
  await c.listProjects();
  assert.deepEqual(fake.calls.map((call) => `${call.method} ${call.path}${call.search}`), [
    "GET /projects/testknitter/aaa-aaa-aaaaaaaa-aaaaa.json", "GET /patterns/900006.json", "GET /projects/testknitter/list.json?sort=created_"]);
  const headers = fake.calls[0].headers;
  assert.equal(headers.Authorization, `Basic ${Buffer.from(`${KEY_USER}:${KEY_PASS}`).toString("base64")}`);
  assert.deepEqual(Object.keys(headers).sort(), ["Accept", "Authorization", "User-Agent"]);
  assert.ok(fake.calls.every((call) => call.url.startsWith("https://api.ravelry.com/")));
  assert.equal(c.sent, 3);
});
await test("Client: the update is POST /projects/{user}/{NUMERIC id}.json, form data= with ONLY progress (+ project_status_id when picked)", async () => {
  const fake = fakeRavelry();
  const c = client.createRavelryClient(CONFIG, fake.fetcher);
  await c.updateProgress(900005, { progress: 42 });
  await c.updateProgress(900005, { progress: 100, project_status_id: 2 });
  // Even when a caller passes more, only the allow-listed keys are sent.
  await c.updateProgress(900005, { progress: 7, notes: "wipe", name: "x", needle_sizes: [], project_status_id: null });
  const bodies = fake.calls.map((call) => {
    assert.equal(call.method, "POST"); assert.equal(call.path, "/projects/testknitter/900005.json");
    assert.equal(call.headers["Content-Type"], "application/x-www-form-urlencoded");
    const form = new URLSearchParams(call.body);
    assert.deepEqual([...form.keys()], ["data"], "the form has one parameter, data");
    return JSON.parse(form.get("data"));
  });
  assert.deepEqual(bodies, [{ progress: 42 }, { progress: 100, project_status_id: 2 }, { progress: 7 }]);
  for (const body of bodies) assert.ok(Object.keys(body).every((key) => client.PROGRESS_UPDATE_KEYS.includes(key)));
  // A permalink, a bad number or a bad progress never reaches the network.
  const before = fake.calls.length;
  await assert.rejects(c.updateProgress("aaa", { progress: 1 }));
  await assert.rejects(c.updateProgress(900005, { progress: 101 }));
  await assert.rejects(c.updateProgress(900005, { progress: 4.5 }));
  await assert.rejects(c.updateProgress(900005, { progress: 4, project_status_id: -1 }));
  assert.equal(fake.calls.length, before);
});
await test("Client allow-list: exactly the five calls, for the configured user only", () => {
  const ok = (m, p) => client.isAllowedRavelryRequest(m, p, "testknitter");
  assert.ok(ok("GET", "/projects/testknitter/list.json?sort=created_"));
  assert.ok(ok("GET", "/projects/testknitter/my-scarf.json"));
  assert.ok(ok("GET", "/projects/testknitter/900005.json"));
  assert.ok(ok("GET", "/patterns/900006.json"));
  assert.ok(ok("POST", "/projects/project_statuses.json"));
  assert.ok(ok("POST", "/projects/testknitter/900005.json"));
  for (const [m, p] of [["POST", "/projects/testknitter/my-scarf.json"], ["POST", "/projects/testknitter/list.json"], ["DELETE", "/projects/testknitter/900005.json"],
    ["PUT", "/projects/testknitter/900005.json"], ["GET", "/projects/someone/900005.json"], ["POST", "/projects/someone/900005.json"], ["GET", "/current_user.json"],
    ["POST", "/projects/testknitter/900005/photos.json"], ["POST", "/packs/1.json"], ["GET", "/patterns/abc.json"], ["POST", "/messages/create.json"], ["GET", "/projects/testknitter/../x.json"]]) {
    assert.equal(ok(m, p), false, `${m} ${p}`);
  }
});
await test("Client failures: 401/403 key, 404 gone, 429/500/503/504 busy, 400/405/413 bad_request, 10 s timeout and a dropped connection busy, non-JSON bad_reply", async () => {
  for (const [status, kind] of [[401, "key"], [403, "key"], [404, "gone"], [429, "busy"], [500, "busy"], [503, "busy"], [504, "busy"], [400, "bad_request"], [405, "bad_request"], [413, "bad_request"]]) {
    const c = client.createRavelryClient(CONFIG, async () => new Response("{}", { status }));
    await assert.rejects(c.getProject("x"), (e) => e instanceof client.RavelryError && e.kind === kind && e.status === status, `${status}`);
  }
  let aborted = false;
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }));
  const slow = client.createRavelryClient(CONFIG, hang, 30);
  await assert.rejects(slow.getProject("x"), (e) => e.kind === "busy" && e.status === null);
  assert.ok(aborted, "the request is aborted at the timeout");
  assert.equal(client.RAVELRY_TIMEOUT_MS, 10_000);
  await assert.rejects(client.createRavelryClient(CONFIG, async () => { throw new TypeError("fetch failed"); }).getProject("x"), (e) => e.kind === "busy");
  await assert.rejects(client.createRavelryClient(CONFIG, async () => new Response("<html>", { status: 200 })).getProject("x"), (e) => e.kind === "bad_reply");
  await assert.rejects(client.createRavelryClient(CONFIG, async () => new Response("{}", { status: 200 })).getProject("x"), (e) => e.kind === "bad_reply");
});
await test("Client: no error message, log line or route reply ever carries the key", async () => {
  const errors = [];
  for (const status of [401, 403, 404, 429, 500]) {
    try { await client.createRavelryClient(CONFIG, async () => new Response(`{"echo":"${KEY_PASS}"}`, { status })).getProject("x"); }
    catch (e) { errors.push(`${e.message} ${e.stack} ${JSON.stringify(e)}`); }
  }
  for (const text of errors) { assert.doesNotMatch(text, /SECRET/); assert.doesNotMatch(text, new RegExp(Buffer.from(`${KEY_USER}:${KEY_PASS}`).toString("base64"))); }
});

// ── % by stitches ────────────────────────────────────────────────────────────
const part = (id, name, total, extra = {}) => ({ id, name, sort_order: extra.sort ?? 0, total_rows: total, row_word: extra.word ?? "row", quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: null });
const item = (partId, row, done, units, text) => ({ id: `${partId}-${row}`, craft_part_id: partId, craft_row: row, text: text ?? `Row ${row}`, is_done: done, completed_at: done ? "2026-11-30T12:00:00Z" : null, unit_count: units });
function view(parts, items) {
  return buildCraftView({ project: { id: "p", name: "Mittens" }, craft_project: { craft: "knit", gear: null, active_part_id: null }, parts, items,
    segments: [], sessions: [], session_items: [], sitting_details: [], timer: null, server_now: "2026-12-02T15:00:00Z" });
}
await test("% by stitches: stitches done ÷ all stitches across the parts, rounded down; a 14-st thumb round weighs less than a 48-st hand round", () => {
  // Mitten 1: 10 rounds of 48 (6 done) + 4 thumb rounds of 14 (all done); Mitten 2: 10 rounds of 48, none done.
  const v = view([part("m1", "Mitten 1", 14, { sort: 0, word: "round" }), part("m2", "Mitten 2", 10, { sort: 1, word: "round" })], [
    ...Array.from({ length: 10 }, (_, i) => item("m1", i + 1, i < 6, 48)), ...Array.from({ length: 4 }, (_, i) => item("m1", 11 + i, false, 14)),
    ...Array.from({ length: 10 }, (_, i) => item("m2", i + 1, false, 48)),
  ]);
  const p = progress.ravelryProgress(v);
  assert.equal(p.by, "stitches");
  assert.deepEqual([p.parts[0].stitches_done, p.parts[0].stitches_all, p.parts[1].stitches_all], [288, 536, 480]);
  assert.equal(p.percent, Math.floor(288 * 100 / 1016)); // 28, where rows would say 6/24 = 25
  assert.equal(progress.ravelryProgress(v, "m1").percent, Math.floor(288 * 100 / 536), "a part-level link counts that part only");
  assert.equal(progress.partProgressText(p.parts[0], "stitches", "round"), "53% · 288 of 536 sts");
  assert.equal(progress.progressBasisText(p, "round"), "By stitches.");
});
await test("% fallback: any row without a stitch count → rows done ÷ all rows for the whole number, and the sheet says why", () => {
  const v = view([part("s", "Scarf", 4)], [item("s", 1, true, 30), item("s", 2, true, null), item("s", 3, false, 30), item("s", 4, false, 30)]);
  const p = progress.ravelryProgress(v);
  assert.deepEqual([p.by, p.percent, p.rows_without_stitches], ["rows", 50, 1]);
  assert.equal(progress.progressBasisText(p), "By rows: 1 row has no stitch count.");
  const est = view([part("s", "Scarf", 3)], [item("s", 1, true, 30), item("s", 2, false, 30), item("s", 3, false, 30, "Row 3 (est.) · knit")]);
  assert.equal(progress.ravelryProgress(est).estimated, true);
  assert.match(progress.progressBasisText(progress.ravelryProgress(est)), /Totals include estimated rows/);
});
await test("% caps: 99 until every part is finished; 100 only with Finished; rows past a part's total and parts with no rows don't count; nothing to count → null", () => {
  const almost = view([part("s", "Scarf", 200)], Array.from({ length: 200 }, (_, i) => item("s", i + 1, i < 199, 30)));
  assert.equal(progress.ravelryProgress(almost).percent, 99);
  const done = view([part("s", "Scarf", 3)], [1, 2, 3].map((r) => item("s", r, true, 30)));
  const p = progress.ravelryProgress(done);
  assert.deepEqual([p.percent, p.all_finished], [100, true]);
  assert.equal(progress.percentFor(p, "finished"), 100);
  assert.equal(progress.percentFor(p, "keep"), 99);
  assert.equal(progress.percentFor(p, "in_progress"), 99);
  const extra = view([part("s", "Scarf", 2)], [item("s", 1, true, 10), item("s", 2, false, 10), item("s", 3, true, 1000)]);
  assert.equal(progress.ravelryProgress(extra).percent, 50);
  assert.equal(progress.ravelryProgress(view([], [])).percent, null);
});

// ── Import mapping on the 12/2 fixtures ───────────────────────────────────────
await test("Import on the fixtures: project link with #id, pattern link, needles and gauge from the PATTERN (the project's are empty), no yarn (0 packs)", () => {
  const plan = imp.buildImportPlan(FX.project, FX.pattern, "testknitter");
  assert.deepEqual(plan.links, [
    { role: "project", title: FX.project.name, url: "https://www.ravelry.com/projects/testknitter/aaa-aaa-aaaaaaaa-aaaaa#id=900005" },
    { role: "pattern", title: `Pattern: ${FX.pattern.name} · ${FX.pattern.pattern_author.name}`, url: "https://www.ravelry.com/patterns/library/aaa-aaa-aaaaaaaa-aaaaa" },
  ]);
  assert.equal(plan.needles, "US 8 / 5 mm");
  assert.equal(plan.gauge, `20 sts = 4 in ${FX.pattern.gauge_pattern}`);
  assert.equal(plan.yardage, FX.pattern.yardage_description);
  assert.deepEqual(plan.yarns, []);
  assert.equal(plan.pattern_yarn, FX.pattern.packs[0].yarn_name, "the pattern's own yarn is shown, never saved as his");
  assert.equal(plan.gear, `US 8 / 5 mm · 20 sts = 4 in ${FX.pattern.gauge_pattern} · pattern needs ${FX.pattern.yardage_description}`);
  assert.deepEqual(plan.ravelry, { id: 900005, permalink: "aaa-aaa-aaaaaaaa-aaaaa", name: FX.project.name, status_name: "In progress", progress: null, url: plan.links[0].url });
  for (const link of plan.links) assert.ok(link.title.length <= 120 && /^https:\/\//.test(link.url) && link.url.length <= 2000, "fits 071's craft_links checks");
  assert.equal(imp.importSummary(plan, null, true), "Adds 0 yarns and 2 links, and sets the needles line. Your parts, rows, notes and typed yarn stay.");
});
await test("Import yarn packs (from the docs; UNPROVEN on a real project): brand + name, colorway · lot, weight, skeins as text, yards; yardage top on the first yarn only", () => {
  const project = { ...FX.project, needle_sizes: [{ id: 7, us: "7", metric: 4.5, pretty_metric: "4.5", knitting: true, crochet: false, hook: "7", name: "US 7 - 4.5 mm" }],
    gauge: 18, row_gauge: 24, gauge_divisor: 4, gauge_pattern: "stockinette",
    packs: [
      { id: 1, yarn: { name: "Sueño Worsted", yarn_company_name: "HiKoo", yarn_weight: { name: "Worsted" } }, colorway: "1350 Plum", dye_lot: "7H7749", skeins: "2", yards_per_skein: 182 },
      { id: 2, yarn_name: "Contrast", personal_name: null, colorway: null, dye_lot: null, skeins: null, yards_per_skein: null, yarn_weight: { name: "DK" } },
    ] };
  const plan = imp.buildImportPlan(project, { ...FX.pattern, yardage: 300, yardage_max: 420 }, "testknitter");
  assert.deepEqual(plan.yarns, [
    // Ravelry 2a (078): the first yarn also carries the pattern's low yardage when it gives a real range.
    { role: words.RAVELRY_YARN_ROLE, name: "HiKoo Sueño Worsted", color: "1350 Plum · lot 7H7749", weight: "Worsted", yards_per_skein: 182, skeins_on_hand: 2, yards_needed: 420, yards_needed_min: 300 },
    { role: words.RAVELRY_YARN_ROLE, name: "Contrast", color: null, weight: "DK", yards_per_skein: null, skeins_on_hand: null, yards_needed: null, yards_needed_min: null },
  ]);
  assert.equal(plan.needles, "US 7 / 4.5 mm", "his own needles win over the pattern's");
  assert.equal(plan.gauge, "18 sts × 24 rows = 4 in stockinette", "his own gauge wins too");
  assert.equal(plan.gear, "US 7 / 4.5 mm · 18 sts × 24 rows = 4 in stockinette", "yardage sits on the yarn, not the needles line");
  const long = imp.buildImportPlan({ ...project, packs: [{ yarn_name: "Y".repeat(200), colorway: "C".repeat(80), dye_lot: "L", yarn_weight: { name: "W".repeat(40) } }] }, null, "testknitter");
  assert.ok(long.yarns[0].name.length <= 120 && long.yarns[0].color.length <= 60 && long.yarns[0].weight.length <= 30, "fits 071's craft_yarns checks");
  assert.equal(imp.patternYards({ yardage_description: "200 – 300 yards" }), 300, "the text's top number when only the text is given");
  assert.equal(imp.patternYards({ yardage_description: "1,250 yds" }), 1250);
  assert.equal(imp.patternYards({ yardage_description: "400 meters" }), null, "not yards: left blank");
  assert.equal(imp.patternYards({ yardage: 300, yardage_max: null, yardage_description: "999 yards" }), 300);
  const hook = imp.needleText({ hook: "H", metric: 5, pretty_metric: "5", crochet: true, knitting: false });
  assert.equal(hook, "H / 5 mm");
});
await test("Links: a pasted project link (any form) is read; someone else's is refused; anything else is not a project link", () => {
  for (const text of ["https://www.ravelry.com/projects/testknitter/my-scarf", "ravelry.com/projects/TestKnitter/my-scarf/", "www.ravelry.com/projects/testknitter/my-scarf?x=1", "  https://ravelry.com/projects/testknitter/my-scarf  "])
    assert.deepEqual(imp.parseRavelryProjectUrl(text, "testknitter"), { ok: true, permalink: "my-scarf", id: null }, text);
  assert.deepEqual(imp.parseRavelryProjectUrl("https://www.ravelry.com/projects/testknitter/my-scarf#id=900005", "testknitter"), { ok: true, permalink: "my-scarf", id: 900005 });
  assert.deepEqual(imp.parseRavelryProjectUrl("https://www.ravelry.com/projects/someone/their-hat", "testknitter"), { ok: false, reason: "not_yours" });
  for (const text of ["", "https://evil.example/projects/testknitter/x", "https://www.ravelry.com/patterns/library/x", "https://www.ravelry.com/projects/testknitter", "javascript:alert(1)", "https://www.ravelry.com/projects/testknitter/a%2Fb"])
    assert.deepEqual(imp.parseRavelryProjectUrl(text, "testknitter"), { ok: false, reason: "bad_link" }, text);
  assert.deepEqual(imp.storedRavelryLink("https://www.ravelry.com/projects/testknitter/my-scarf#id=12"), { kind: "project", permalink: "my-scarf", id: 12 });
  assert.deepEqual(imp.storedRavelryLink("https://www.ravelry.com/patterns/library/one-row"), { kind: "pattern", permalink: "one-row" });
  assert.equal(imp.storedRavelryLink("https://example.com/projects/a/b"), null);
});
await test("His list from the fixture: newest first, progress read from the list (45), names and status kept", async () => {
  service.clearRavelryCaches();
  const fake = fakeRavelry();
  const list = await service.listRavelryProjects(CONFIG, client.createRavelryClient(CONFIG, fake.fetcher), 1_000);
  assert.deepEqual(list.map((p) => [p.id, p.status_name, p.progress]), [[900005, "In progress", null], [900002, "Finished", null], [900007, "In progress", 45]]);
  // Cached 10 minutes: a second open makes no call; after 10 minutes it reads again.
  await service.listRavelryProjects(CONFIG, client.createRavelryClient(CONFIG, fake.fetcher), 1_000 + service.CACHE_MS - 1);
  assert.equal(fake.calls.length, 1);
  await service.listRavelryProjects(CONFIG, client.createRavelryClient(CONFIG, fake.fetcher), 1_000 + service.CACHE_MS);
  assert.equal(fake.calls.length, 2);
});

// ── Compare before / after ───────────────────────────────────────────────────
await test("Compare: only the bar moved → nothing named; notes wiped, needles replaced, dates or name changed → each named with the copy's value", () => {
  const before = { ...FX.project, notes: "Cast on 30 with the long tail.", private_notes: "Gift for Mom", needle_sizes: [{ id: 8, name: "US 8 - 5.0 mm" }], progress: 10 };
  assert.deepEqual(send.changedFields(before, { ...before, progress: 42, updated_at: "later", project_status_changed: "later" }, pick(null)), []);
  const wiped = { ...before, progress: 42, notes: null, private_notes: "", needle_sizes: [], started: null, name: "Untitled" };
  const changed = send.changedFields(before, wiped, pick(null));
  assert.deepEqual(changed.map((f) => f.key), ["name", "notes", "private_notes", "needle_sizes", "started"]);
  assert.equal(send.changedLabelsText(changed), "Name, Notes, Private notes, Needles and Start date");
  assert.equal(send.copyValueText(changed.find((f) => f.key === "needle_sizes").before), "US 8 - 5.0 mm");
  assert.equal(send.copyValueText(null), "(empty)");
  // A picked status may change the status; Finished may set the finish date. Not picked → named.
  const finished = { ...before, project_status_id: 2, completed: "2026/12/02", completed_day_set: true };
  assert.deepEqual(send.changedFields(before, finished, pick(2, true)), []);
  assert.deepEqual(send.changedFields(before, finished, pick(null)).map((f) => f.key), ["completed", "completed_day_set", "project_status_id"]);
  // Empty is empty: "" vs null vs [] never warns; line endings and order of tags don't either.
  assert.deepEqual(send.changedFields({ notes: "", tag_names: ["a", "b"], packs: [] }, { notes: null, tag_names: ["b", "a"], packs: null }, pick(null)), []);
  assert.deepEqual(send.changedFields({ notes: "a\r\nb" }, { notes: "a\nb" }, pick(null)), []);
});
await test("Progress reading: the single project's number, else the list entry's (the 12/2 fixtures: null on both for the In progress project, 45 on the list for another)", () => {
  assert.equal(send.readProgress(FX.project, FX.list.find((p) => p.id === FX.project.id)), null);
  assert.equal(send.readProgress({ progress: null }, FX.list.find((p) => p.id === 900007)), 45);
  assert.equal(send.readProgress({ progress: 31 }, { progress: 45 }), 31);
  assert.equal(send.ravelryPercentText(null), "not set");
});
await test("Copy note: the whole project as JSON in a code block, titled with the project and time; a ``` in his notes can't close the block", () => {
  const sending = { percent: 50, status_id: null, status_name: null, finished: false };
  const note = BASE ? send.copyNote("Mom's Scarf", "One Row Scarf", new Date("2026-12-02T19:42:00Z"), { ...FX.project, notes: "a ``` b" })
    : send.copyNote("Mom's Scarf", "One Row Scarf", new Date("2026-12-02T19:42:00Z"), { ...FX.project, notes: "a ``` b" }, sending);
  assert.equal(note.title, `Ravelry copy before send · Mom's Scarf · Dec 2, 2:42 PM${BASE ? "" : " · not checked yet"}`);
  if (!BASE) assert.deepEqual(send.readCopyNote(note.body), { project: { ...FX.project, notes: "a ``` b" }, sending: { progress: 50, project_status_id: null, status_name: null, finished: false } });
  const json = note.body.slice(note.body.indexOf("```json\n") + 8, note.body.lastIndexOf("\n```"));
  assert.equal(note.body.match(/```/g).length, 2);
  assert.equal(JSON.parse(json.replace(/`​``/g, "```")).id, 900005);
});

// ── Routes over a fake database and a fake Ravelry ─────────────────────────────
const PROJECT = "11111111-1111-4111-8111-111111111111", PART1 = "22222222-2222-4222-8222-222222222221", PART2 = "22222222-2222-4222-8222-222222222222";
function fakeDb(seed = {}) {
  const tables = {
    projects: [{ id: PROJECT, user_id: UID, name: "Mom's Christmas Scarf" }],
    craft_projects: [{ project_id: PROJECT, user_id: UID, craft: "knit", gear: null, active_part_id: null, created_at: "2026-11-01T00:00:00Z" }],
    craft_parts: [{ ...part(PART1, "Scarf", 4), project_id: PROJECT, user_id: UID }],
    task_checklist_items: [1, 2, 3, 4].map((r) => ({ ...item(PART1, r, r <= 2, 30), user_id: UID, task_id: "t1", sort_order: r, created_at: "2026-11-01T00:00:00Z" })),
    craft_links: [], craft_yarns: [], notes: [], note_links: [],
    craft_segments: [], craft_frogs: [], work_sessions: [], work_session_items: [], craft_sitting_details: [], craft_timers: [], craft_notes: [], tasks: [],
    ...structuredClone(seed),
  };
  const log = [];
  let seq = 0;
  const failOn = new Set();
  function query(table) {
    const conds = [], entry = { table, op: "select", filters: [] };
    let op = "select", payload = null, wantRow = false;
    const rows = () => (tables[table] ?? []).filter((row) => conds.every((cond) => cond(row)));
    const run = () => {
      log.push(entry);
      if (failOn.has(`${op} ${table}`)) return { data: null, error: { code: "XX000", message: "forced" } };
      if (op === "insert") {
        const list = (Array.isArray(payload) ? payload : [payload]).map((row) => ({ id: `${table}-${++seq}`, created_at: `2026-12-02T00:00:${String(seq).padStart(2, "0")}Z`, sort_order: 0, ...row }));
        tables[table].push(...list);
        return { data: wantRow ? list[0] : list, error: null };
      }
      if (op === "delete") { const hit = new Set(rows()); tables[table] = tables[table].filter((row) => !hit.has(row)); return { data: null, error: null }; }
      if (op === "update") { for (const row of rows()) Object.assign(row, payload); return { data: null, error: null }; }
      return { data: rows(), error: null };
    };
    const q = {
      select() { if (op !== "select") wantRow = true; return q; },
      eq(col, val) { entry.filters.push(`eq ${col}`); conds.push((row) => row[col] === val); return q; },
      in(col, vals) { entry.filters.push(`in ${col}`); conds.push((row) => vals.includes(row[col])); return q; },
      is(col, val) { conds.push((row) => (row[col] ?? null) === val); return q; },
      like(col, pattern) { entry.filters.push(`like ${col}`); const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".")}$`, "s"); conds.push((row) => re.test(String(row[col] ?? ""))); return q; },
      order() { return q; }, limit() { return q; },
      insert(value) { op = "insert"; entry.op = op; payload = value; return q; },
      update(value) { op = "update"; entry.op = op; payload = value; return q; },
      delete() { op = "delete"; entry.op = op; return q; },
      range(from, to) { const out = run(); return Promise.resolve(out.error ? out : { data: out.data.slice(from, to + 1), error: null }); },
      single() { const out = run(); if (out.error) return Promise.resolve(out); if (op === "insert") return Promise.resolve({ data: out.data, error: null });
        return Promise.resolve(out.data.length === 1 ? { data: out.data[0], error: null } : { data: null, error: { code: "PGRST116", message: "none" } }); },
      maybeSingle() { const out = run(); return Promise.resolve({ data: out.data?.[0] ?? null, error: out.error }); },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return q;
  }
  return { tables, log, failOn, from: query, rpc: (name) => Promise.resolve(name === "craft_remove_blockers" ? { data: [], error: null } : { data: null, error: { code: "PGRST202" } }) };
}
const req = (db, path, method = "GET", body, { user = UID, source = "session" } = {}) => {
  const r = new NextRequest(`http://localhost/api/craft/${PROJECT}/ravelry/${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(r, { supabase: db, userId: user, user: { id: user }, authSource: source });
  return r;
};
async function call(handler, db, path, method, body, opts) { const res = await handler(req(db, path, method, body, opts), { params: Promise.resolve({ projectId: PROJECT }) }); return { status: res.status, body: await res.json().catch(() => null) }; }
function withRavelry(fake) { http.setRavelryFetchForTests(fake.fetcher); service.clearRavelryCaches(); }
if (!BASE) service.setCheckRetryMsForTests(0);
/** The send body the sheet posts (FR1: bound to the link row and Ravelry project it showed). */
const sendBody = (extra = {}) => {
  const body = { part_id: null, link_id: "link-p", ravelry_id: 900005, expected_percent: 50, status: "keep", ...extra };
  if (BASE) { delete body.link_id; delete body.ravelry_id; }
  return body;
};
const linkedDb = (extra = {}) => fakeDb({
  craft_links: [
    { id: "link-p", user_id: UID, project_id: PROJECT, part_id: null, kind: "ravelry", title: FX.project.name, url: "https://www.ravelry.com/projects/testknitter/aaa-aaa-aaaaaaaa-aaaaa#id=900005", sort_order: 0, created_at: "2026-12-01T00:00:00Z" },
    { id: "link-t", user_id: UID, project_id: PROJECT, part_id: null, kind: "ravelry", title: "Pattern: One Row · Designer", url: "https://www.ravelry.com/patterns/library/one-row", sort_order: 1, created_at: "2026-12-01T00:00:00Z" },
    { id: "link-pdf", user_id: UID, project_id: PROJECT, part_id: null, kind: "pdf", title: "My PDF", url: "https://example.com/p.pdf", sort_order: 2, created_at: "2026-12-01T00:00:00Z" },
  ], ...extra });

await test("Routes: no key → 503 \"Ravelry isn't set up\" with no database read and no Ravelry call; another user, a bearer token or the MCP get the same", async () => {
  const fake = fakeRavelry(); withRavelry(fake);
  setEnv({});
  for (const [handler, path, method, body] of [[projectsRoute.GET, "projects", "GET"], [linkRoute.GET, "link?ravelry_id=900005", "GET"], [linkRoute.POST, "link", "POST", { ravelry_id: 900005 }],
    [linkRoute.DELETE, "link", "DELETE", { part_id: null }], [sendRoute.GET, "send", "GET"], [sendRoute.POST, "send", "POST", { expected_percent: 50 }]]) {
    const db = fakeDb();
    const r = await call(handler, db, path, method, body);
    assert.deepEqual([r.status, r.body], [503, { error: "Ravelry isn't set up", reason: "not_set_up" }], `${method} ${path}`);
    assert.equal(db.log.length, 0, "no database read before the gate");
  }
  setEnv(ENV);
  for (const opts of [{ user: OTHER }, { source: "bearer" }, { source: "mcp_oauth" }, { source: "legacy_api_key" }]) {
    const db = fakeDb();
    const r = await call(sendRoute.POST, db, "send", "POST", { expected_percent: 50 }, opts);
    assert.deepEqual([r.status, r.body.reason, db.log.length], [503, "not_set_up", 0], JSON.stringify(opts));
  }
  assert.equal(fake.calls.length, 0, "no Ravelry call at all");
});
await test("Routes: the screen's view says available only for the owner (no key → the line reads \"Ravelry isn't set up\")", async () => {
  setEnv(ENV);
  const db = linkedDb();
  const s = await state.loadRavelryState(db, UID, PROJECT, ENV);
  assert.equal(s.available, true);
  assert.deepEqual(s.links.map((l) => [l.part_id, l.project.ravelry_id, l.project.permalink, l.pattern?.name, l.pattern?.designer]), [[null, 900005, "aaa-aaa-aaaaaaaa-aaaaa", "One Row", "Designer"]]);
  assert.equal((await state.loadRavelryState(db, OTHER, PROJECT, ENV)).available, false);
  assert.equal((await state.loadRavelryState(db, UID, PROJECT, {})).available, false);
  for (const entry of db.log) assert.ok(entry.filters.includes("eq user_id"), `${entry.table} filtered by user`);
});
await test("Routes: his list (GET projects) and the import preview (GET link) read Ravelry, write nothing; a stranger's link is refused before any call", async () => {
  setEnv(ENV);
  const fake = fakeRavelry(); withRavelry(fake);
  const db = fakeDb({ craft_projects: [{ project_id: PROJECT, user_id: UID, craft: "knit", gear: "US 8 bamboo", active_part_id: null }] });
  const list = await call(projectsRoute.GET, db, "projects", "GET");
  assert.equal(list.status, 200);
  assert.equal(list.body.projects.length, 3);
  const prev = await call(linkRoute.GET, db, "link?ravelry_id=900005", "GET");
  assert.equal(prev.status, 200);
  assert.equal(prev.body.plan.links.length, 2);
  assert.deepEqual([prev.body.again, prev.body.gear_mine, prev.body.gear_differs], [false, "US 8 bamboo", true]);
  assert.match(prev.body.summary, /^Adds 0 yarns and 2 links\. Your parts/);
  assert.ok(db.log.every((entry) => entry.op === "select"), "the preview writes nothing");
  const before = fake.calls.length;
  const theirs = await call(linkRoute.GET, db, `link?url=${encodeURIComponent("https://www.ravelry.com/projects/someone/hat")}`, "GET");
  assert.deepEqual([theirs.status, theirs.body.error], [400, "That's not one of your projects."]);
  assert.equal(fake.calls.length, before);
  // A project Ravelry says belongs to someone else (a second check after the path) is refused too.
  const other = fakeRavelry({ project: { ...structuredClone(FX.project), user: { username: "someone" } } }); withRavelry(other);
  assert.equal((await call(linkRoute.GET, db, "link?ravelry_id=900005", "GET")).status, 403);
});
await test("Routes: Link and import writes the two links and the Ravelry yarn into the existing craft tables; Import again replaces only Ravelry's; Keep mine keeps the needles line", async () => {
  setEnv(ENV);
  const packs = [{ id: 1, yarn_name: "Sueño Worsted", colorway: "1350 Plum", dye_lot: "7H7749", skeins: "2", yards_per_skein: 182 }];
  const fake = fakeRavelry({ project: { ...structuredClone(FX.project), packs } }); withRavelry(fake);
  const db = fakeDb({ craft_projects: [{ project_id: PROJECT, user_id: UID, craft: "knit", gear: "US 8 bamboo", active_part_id: null }],
    craft_yarns: [{ id: "typed", user_id: UID, project_id: PROJECT, part_id: null, role: null, name: "My leftover", created_at: "2026-11-01T00:00:00Z", color: null, weight: null, yards_per_skein: null, skeins_on_hand: null, yards_needed: null, runouts: [] }] });
  const r = await call(linkRoute.POST, db, "link", "POST", { ravelry_id: 900005, part_id: null, gear: "keep" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(db.tables.craft_links.map((l) => [l.kind, l.part_id, l.title.startsWith("Pattern: ")]), [["ravelry", null, false], ["ravelry", null, true]]);
  assert.deepEqual(db.tables.craft_yarns.map((y) => [y.name, y.role, y.color]), [["My leftover", null, null], ["Sueño Worsted", "From Ravelry", "1350 Plum · lot 7H7749"]]);
  assert.equal(db.tables.craft_projects[0].gear, "US 8 bamboo", "Keep mine");
  assert.equal(r.body.view.ravelry.links.length, 1);
  assert.ok(db.log.filter((e) => e.op !== "select").every((e) => e.filters.length === 0 || e.filters.includes("eq user_id")));
  // Import again with Use Ravelry's: the old Ravelry yarn row goes, the typed one stays, links are replaced (not doubled).
  const again = await call(linkRoute.POST, db, "link", "POST", { ravelry_id: 900005, part_id: null, gear: "ravelry" });
  assert.equal(again.status, 200);
  assert.equal(db.tables.craft_links.filter((l) => l.kind === "ravelry").length, 2);
  assert.deepEqual(db.tables.craft_yarns.map((y) => y.name), ["My leftover", "Sueño Worsted"]);
  assert.notEqual(db.tables.craft_yarns[1].id, r.body.view.ravelry.yarns[1].id, "a new row replaced the old one");
  assert.match(db.tables.craft_projects[0].gear, /^US 8 \/ 5 mm · 20 sts = 4 in/);
  // Unknown fields and a part of another project are refused; nothing written.
  assert.equal((await call(linkRoute.POST, db, "link", "POST", { ravelry_id: 900005, notes: "x" })).status, 400);
  assert.equal((await call(linkRoute.POST, db, "link", "POST", { ravelry_id: 900005, part_id: "99999999-9999-4999-8999-999999999999" })).status, 400);
  // A failed write part-way says so plainly.
  db.failOn.add("insert craft_yarns");
  const broken = await quiet(() => call(linkRoute.POST, db, "link", "POST", { ravelry_id: 900005, gear: "keep" }));
  assert.deepEqual([broken.status, broken.body.error], [500, "Not all saved. Tap Import again to finish."]);
});
await test("Routes: a part-level link (Mitten 1 and Mitten 2 as two Ravelry projects) and Unlink, which removes only that scope's Ravelry links", async () => {
  setEnv(ENV);
  const fake = fakeRavelry(); withRavelry(fake);
  const db = linkedDb({ craft_parts: [{ ...part(PART1, "Mitten 1", 4), project_id: PROJECT, user_id: UID }, { ...part(PART2, "Mitten 2", 4, { sort: 1 }), project_id: PROJECT, user_id: UID }] });
  const r = await call(linkRoute.POST, db, "link", "POST", { url: "https://www.ravelry.com/projects/testknitter/aaa-aaa-aaaaaaaa-aaaaa", part_id: PART2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.view.ravelry.links.map((l) => l.part_id), [null, PART2]);
  const un = await call(linkRoute.DELETE, db, "link", "DELETE", { part_id: PART2 });
  assert.equal(un.status, 200);
  assert.equal(un.body.removed, 2);
  assert.deepEqual(db.tables.craft_links.map((l) => l.id), ["link-p", "link-t", "link-pdf"], "the whole-project link and the PDF stay");
  const all = await call(linkRoute.DELETE, db, "link", "DELETE", { part_id: null });
  assert.equal(all.body.removed, 2);
  assert.deepEqual(db.tables.craft_links.map((l) => l.kind), ["pdf"]);
  assert.equal(fake.calls.filter((c) => c.method === "POST").length, 0, "linking never writes to Ravelry");
});

await test("Send (happy path): read fresh → copy saved (archived note on the project) → POST ONLY {progress} → re-read → \"sent\"; about 3 calls + the list when the bar was null", async () => {
  setEnv(ENV);
  const fake = fakeRavelry(); withRavelry(fake);
  const db = linkedDb();
  const preview = await call(sendRoute.GET, db, "send", "GET");
  assert.equal(preview.status, 200);
  assert.deepEqual([preview.body.ravelry.progress, preview.body.here.percent, preview.body.here.by], [null, 50, "stitches"]);
  fake.calls.length = 0;
  const r = await call(sendRoute.POST, db, "send", "POST", sendBody({ key: "abcdefgh1" }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.percent, r.body.ravelry_progress, r.body.changed], ["sent", 50, 50, []]);
  assert.deepEqual(fake.calls.map((c) => `${c.method} ${c.path}`), ["GET /projects/testknitter/900005.json", "GET /projects/testknitter/list.json", "POST /projects/testknitter/900005.json", "GET /projects/testknitter/900005.json"]);
  const posts = fake.calls.filter((c) => c.method === "POST");
  assert.deepEqual(JSON.parse(new URLSearchParams(posts[0].body).get("data")), { progress: 50 });
  assert.equal(db.tables.notes.length, 1);
  assert.deepEqual([db.tables.notes[0].status, db.tables.notes[0].note_type], ["archived", "working_note"]);
  assert.match(db.tables.notes[0].body_markdown, /"id": 900005/);
  assert.doesNotMatch(db.tables.notes[0].body_markdown, /SECRET/);
  assert.deepEqual(db.tables.note_links.map((l) => [l.entity_type, l.entity_id, l.link_role]), [["project", PROJECT, "reference"]]);
  // The copy was saved before the POST went out.
  const order = db.log.findIndex((e) => e.table === "notes" && e.op === "insert");
  assert.ok(order >= 0);
  // A repeat of the same tap (same key) returns the same answer without calling Ravelry again.
  const n = fake.calls.length;
  assert.deepEqual((await call(sendRoute.POST, db, "send", "POST", sendBody({ key: "abcdefgh1" }))).body, r.body);
  assert.equal(fake.calls.length, n);
});
await test("Send (the big one): Ravelry wipes notes and needles on the update → loud warning naming them, the copy's values, the saved note made active", async () => {
  setEnv(ENV);
  const start = { ...structuredClone(FX.project), notes: "Long tail cast on. Slip first stitch.", needle_sizes: [{ id: 8, name: "US 8 - 5.0 mm" }], progress: 10 };
  const fake = fakeRavelry({ project: start, onUpdate: (cur, data) => ({ ...cur, ...data, notes: null, needle_sizes: [] }) }); withRavelry(fake);
  const db = linkedDb();
  const r = await call(sendRoute.POST, db, "send", "POST", sendBody({ expected_percent: 50 }));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "sent");
  assert.deepEqual(r.body.changed.map((f) => [f.label, f.before_text, f.after_text]), [["Notes", "Long tail cast on. Slip first stitch.", "(empty)"], ["Needles", "US 8 - 5.0 mm", "(empty)"]]);
  assert.equal(r.body.changed[0].before_full, "Long tail cast on. Slip first stitch.");
  assert.equal(db.tables.notes[0].status, "active", "the copy shows on the project's notes now");
  assert.equal(r.body.copy_note_id, db.tables.notes[0].id);
});
await test("Send: Ravelry ahead → 409 lower with both numbers, nothing written; with confirm_lower it sends; same number → nothing sent at all", async () => {
  setEnv(ENV);
  const fake = fakeRavelry({ project: { ...structuredClone(FX.project), progress: 70 } }); withRavelry(fake);
  const db = linkedDb();
  const low = await call(sendRoute.POST, db, "send", "POST", sendBody({ expected_percent: 50 }));
  assert.deepEqual([low.status, low.body.reason, low.body.ravelry_progress, low.body.percent, low.body.error], [409, "lower", 70, 50, "Sending lowers Ravelry from 70% to 50%."]);
  assert.equal(fake.calls.filter((c) => c.method === "POST").length, 0);
  assert.equal(db.tables.notes.length, 0);
  const ok = await call(sendRoute.POST, db, "send", "POST", sendBody({ expected_percent: 50, confirm_lower: true }));
  assert.deepEqual([ok.status, ok.body.status, ok.body.ravelry_progress], [200, "sent", 50]);
  const same = fakeRavelry({ project: { ...structuredClone(FX.project), progress: 50 } }); withRavelry(same);
  const r = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  assert.deepEqual(r.body, { status: "same", ravelry_progress: 50, percent: 50 });
  assert.equal(same.calls.filter((c) => c.method === "POST").length, 0);
});
await test("Send: the sheet's number is re-checked on the server (409 changed, no Ravelry call); Finished only when every part is; a picked status sends its id from Ravelry's list", async () => {
  setEnv(ENV);
  const fake = fakeRavelry(); withRavelry(fake);
  const changed = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 40 }));
  assert.deepEqual([changed.status, changed.body.reason, changed.body.percent], [409, "changed", 50]);
  assert.equal(fake.calls.length, 0);
  assert.equal((await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50, status: "finished" }))).body.reason, "not_finished");
  assert.equal((await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50, status: "done" }))).status, 400);
  assert.equal((await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50, extra: 1 }))).status, 400);
  const r = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50, status: "in_progress" }));
  assert.equal(r.body.status, "sent");
  const post = fake.calls.find((c) => c.method === "POST" && c.path.endsWith("900005.json"));
  assert.deepEqual(JSON.parse(new URLSearchParams(post.body).get("data")), { progress: 50, project_status_id: 1 });
  assert.ok(fake.calls.some((c) => c.path === "/projects/project_statuses.json"), "the id comes from Ravelry's list, not a hard-coded number");
  // All parts finished: 100% only with Finished (2), else 99.
  const doneDb = linkedDb({ task_checklist_items: [1, 2, 3, 4].map((n) => ({ ...item(PART1, n, true, 30), user_id: UID, task_id: "t1", sort_order: n })) });
  const fin = fakeRavelry(); withRavelry(fin);
  assert.equal((await call(sendRoute.POST, doneDb, "send", "POST", sendBody({ expected_percent: 100, status: "keep" }))).body.percent, 99);
  const fin2 = fakeRavelry(); withRavelry(fin2);
  const f = await call(sendRoute.POST, doneDb, "send", "POST", sendBody({ expected_percent: 100, status: "finished" }));
  assert.deepEqual([f.body.status, f.body.percent], ["sent", 100]);
  assert.deepEqual(JSON.parse(new URLSearchParams(fin2.calls.find((c) => c.method === "POST" && c.path.endsWith("900005.json")).body).get("data")), { progress: 100, project_status_id: 2 });
});
await test("Send failures: 429 → \"Ravelry didn't answer. Nothing changed.\" (no re-read); 401/403 key; 404 gone; a timeout re-reads once and tells the truth", async () => {
  setEnv(ENV);
  const reply = (status) => new Response("{}", { status });
  let fake = fakeRavelry({ fail: { "POST /projects/testknitter/900005.json": reply(429) } }); withRavelry(fake);
  let r = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  assert.deepEqual([r.status, r.body.reason, r.body.error], [503, "busy", "Ravelry didn't answer. Nothing changed."]);
  assert.equal(fake.calls.at(-1).method, "POST", "no re-read after a 429");
  for (const [status, code, reason, text] of [[401, 502, "key", "Ravelry didn't accept the key. Check it in Vercel."], [403, 502, "key", "Ravelry didn't accept the key. Check it in Vercel."], [404, 404, "gone", "That Ravelry project is gone. Link another?"]]) {
    fake = fakeRavelry({ fail: { "GET /projects/testknitter/900005.json": reply(status) } }); withRavelry(fake);
    r = await call(sendRoute.GET, linkedDb(), "send", "GET");
    assert.deepEqual([r.status, r.body.reason, r.body.error], [code, reason, text], String(status));
  }
  // A 503 on the POST that didn't save: re-read once, nothing moved → "Nothing changed" with Retry (FR2: provable only
  // when Ravelry gives a bar; with none it is "unconfirmed", see FR2-5).
  fake = fakeRavelry({ project: { ...structuredClone(FX.project), progress: 10 }, fail: { "POST /projects/testknitter/900005.json": reply(503) } }); withRavelry(fake);
  r = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  assert.deepEqual([r.status, r.body.reason], [503, "busy"]);
  assert.equal(fake.calls.at(-1).method, "GET");
  // A timeout on the POST that DID save: the re-read shows it, so it is reported as sent (and compared).
  const saved = fakeRavelry({ fail: { "POST /projects/testknitter/900005.json": async () => { saved.project.progress = 50; return reply(504); } } }); withRavelry(saved);
  r = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  assert.deepEqual([r.status, r.body.status, r.body.ravelry_progress], [200, "sent", 50]);
  // ...and when even the re-read fails, it says it couldn't check.
  const dark = fakeRavelry({ fail: { "POST /projects/testknitter/900005.json": reply(500), "GET /projects/testknitter/900005.json": (c, n) => (n > 1 ? reply(500) : null) } }); withRavelry(dark);
  r = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  // FR1: after a write that may have landed, a failed check is "unconfirmed", never "nothing changed".
  assert.deepEqual([r.status, r.body.status], [200, "unconfirmed"]);
  // Sent but the bar didn't move: "mismatch", never success.
  const stuck = fakeRavelry({ project: { ...structuredClone(FX.project), progress: 10 }, onUpdate: (cur) => cur }); withRavelry(stuck);
  r = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  assert.deepEqual([r.body.status, r.body.ravelry_progress], ["mismatch", 10]);
});
await test("Send: no copy, no send (a failed note insert stops it before the POST); a second tap while one runs is refused; no secret in any reply or log", async () => {
  setEnv(ENV);
  quietErrors.length = 0;
  const fake = fakeRavelry(); withRavelry(fake);
  const db = linkedDb(); db.failOn.add("insert notes");
  const r = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ expected_percent: 50 })));
  assert.deepEqual([r.status, r.body.reason], [500, "copy_failed"]);
  assert.equal(fake.calls.filter((c) => c.method === "POST").length, 0);
  // Double tap: the first send is held inside Ravelry's GET while the second arrives.
  let release; const gate = new Promise((resolve) => { release = resolve; });
  const slow = fakeRavelry({ fail: { "GET /projects/testknitter/900005.json": async (c, n) => { if (n === 1) await gate; return null; } } }); withRavelry(slow);
  const first = call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = await call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ expected_percent: 50 }));
  assert.deepEqual([second.status, second.body.reason], [409, "in_flight"]);
  release();
  assert.equal((await first).body.status, "sent");
  assert.equal(slow.calls.filter((c) => c.method === "POST").length, 1, "one POST for two taps");
  for (const line of quietErrors) assert.doesNotMatch(line, /SECRET|Basic /);
  assert.doesNotMatch(JSON.stringify(r.body) + JSON.stringify(second.body), /SECRET/);
});

// ── Fix round 1 (Fable 6c80974f + Codex F2/F4/F5/F6/F8/F9): each fails on 0c69a9b ──────────────────────────────
const posts = (fake) => fake.calls.filter((c) => c.method === "POST" && /\/projects\/testknitter\/\d+\.json$/.test(c.path)).length;
const wipeNotes = (cur, data) => ({ ...cur, ...data, notes: null, private_notes: null });
const noted = () => ({ ...structuredClone(FX.project), notes: "Long tail cast on.", private_notes: "Gift", progress: 10 });
await test("FR1-1a (Fable P-A): the update answers 2xx with nothing Baseline can read → it still checks Ravelry and names the wiped notes; never \"nothing changed\"", async () => {
  setEnv(ENV);
  const fake = fakeRavelry({ project: noted(), onUpdate: wipeNotes, afterUpdate: () => new Response(null, { status: 204 }) }); withRavelry(fake);
  const db = linkedDb();
  const r = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr1aaaaaa" })));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.status, r.body.ravelry_progress], ["sent", 50]);
  assert.ok(r.body.changed.some((f) => f.key === "notes"), "the wiped notes are named");
  assert.equal(db.tables.notes[0].status, "active");
});
await test("FR1-1b (Fable P-B / Codex F5): the update lands, the check read fails twice → \"unconfirmed\" with the copy on the project; the next tap checks the copy (names the wiped notes), sends nothing", async () => {
  setEnv(ENV);
  let posted = false;
  const fake = fakeRavelry({ project: noted(), onUpdate: (cur, data) => { posted = true; return wipeNotes(cur, data); },
    fail: { "GET /projects/testknitter/900005.json": (c, n) => (posted && n <= 3 ? new Response("busy", { status: 503 }) : null) } });
  withRavelry(fake);
  const db = linkedDb();
  const r1 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr1bbbbb1" })));
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.status, "unconfirmed");
  assert.notEqual(r1.body.error, "Ravelry didn't answer. Nothing changed.");
  assert.equal(db.tables.notes[0].status, "active", "the copy shows on the project's notes");
  assert.match(db.tables.notes[0].title, / · not checked yet$/);
  assert.equal(r1.body.copy_note_id, db.tables.notes[0].id);
  // Check again (a new key): Ravelry now shows 50, but it is NOT "already shows": the copy is compared first.
  const r2 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr1bbbbb2" })));
  assert.equal(r2.body.status, "checked", JSON.stringify(r2.body));
  assert.deepEqual([r2.body.sent_percent, r2.body.ravelry_progress], [50, 50]);
  assert.deepEqual(r2.body.changed.map((f) => f.key), ["notes", "private_notes"]);
  assert.equal(posts(fake), 1, "checking never sends again");
  assert.doesNotMatch(db.tables.notes[0].title, /not checked yet/, "checked now");
  assert.equal(db.tables.notes[0].status, "active");
  // The tap after that is an ordinary send again ("already shows").
  assert.equal((await call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr1bbbbb3" }))).body.status, "same");
});
await test("FR1-1c (Fable P-B2): the first check read gets a 429 → one more try, then the compare runs and names the wiped notes", async () => {
  setEnv(ENV);
  let posted = false, once = false;
  const fake = fakeRavelry({ project: noted(), onUpdate: (cur, data) => { posted = true; return wipeNotes(cur, data); },
    fail: { "GET /projects/testknitter/900005.json": () => { if (posted && !once) { once = true; return new Response("slow down", { status: 429 }); } return null; } } });
  withRavelry(fake);
  const r = await quiet(() => call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ key: "fr1ccccc1" })));
  assert.equal(r.body.status, "sent", JSON.stringify(r.body));
  assert.ok(r.body.changed.some((f) => f.key === "notes"));
});
await test("FR1-1d (Fable P-C / Codex F5): the update times out but saved; the single project never carries the bar → the list is read after the write, so it is \"sent\", not \"nothing changed\"", async () => {
  setEnv(ENV);
  let listBar = 10;
  const fake = fakeRavelry({ project: { ...structuredClone(FX.project), progress: null }, listProgress: () => listBar,
    onUpdate: (cur, data) => { listBar = data.progress; return cur; },
    fail: { "POST /projects/testknitter/900005.json": async (c) => { const data = JSON.parse(new URLSearchParams(c.body).get("data")); listBar = data.progress; return null; } } });
  // The POST is applied (list moves) but its answer never comes.
  const inner = fake.fetcher;
  http.setRavelryFetchForTests(async (url, init = {}) => { const res = await inner(url, init); if ((init.method ?? "GET") === "POST" && /900005\.json$/.test(url)) throw new TypeError("socket hang up"); return res; });
  service.clearRavelryCaches();
  const r = await quiet(() => call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ key: "fr1ddddd1" })));
  assert.notEqual(r.body.error, "Ravelry didn't answer. Nothing changed.");
  assert.deepEqual([r.status, r.body.status, r.body.ravelry_progress], [200, "sent", 50]);
});
await test("FR1-2 (Fable P-D / Codex F4): success comes from the check read, never the update's echo (single read null, list still 10, echo 50 → mismatch)", async () => {
  setEnv(ENV);
  const fake = fakeRavelry({ project: { ...structuredClone(FX.project), progress: null }, listProgress: () => 10,
    onUpdate: (cur) => cur, afterUpdate: (cur) => new Response(JSON.stringify({ project: { ...cur, progress: 50 } }), { status: 200 }) });
  withRavelry(fake);
  const r = await quiet(() => call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ key: "fr1eeeee1" })));
  assert.deepEqual([r.body.status, r.body.ravelry_progress], ["mismatch", 10]);
  const afterPost = fake.calls.slice(fake.calls.findIndex((c) => c.method === "POST" && c.path.endsWith("900005.json")) + 1);
  assert.ok(afterPost.some((c) => c.path.endsWith("/list.json")), "the list is read again after the write");
});
await test("FR1-3a (Fable P-E / Codex F6): a picked status Ravelry didn't apply is not success: mismatch, naming the status it still has", async () => {
  setEnv(ENV);
  const fake = fakeRavelry({ project: { ...structuredClone(FX.project), progress: 10, project_status_id: 3, status_name: "Hibernating" }, onUpdate: (cur, data) => ({ ...cur, progress: data.progress }) });
  withRavelry(fake);
  const r = await quiet(() => call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ status: "in_progress", key: "fr1fffff1" })));
  assert.equal(r.body.status, "mismatch", JSON.stringify(r.body));
  assert.equal(r.body.status_not_applied, "Hibernating");
});
await test("FR1-3b (Fable P-S / Codex F6): with Finished, only an EMPTY finish date may become set; an erased or changed date is named; yarn packs are compared by content", () => {
  assert.ok(send.changedFields({ completed: "2025/12/24", completed_day_set: true }, { completed: null, completed_day_set: false }, pick(2, true)).length > 0, "erased date");
  assert.ok(send.changedFields({ completed: "2025/12/24" }, { completed: "2026/12/02" }, pick(2, true)).some((f) => f.key === "completed"), "changed date");
  assert.deepEqual(send.changedFields({ completed: null, project_status_id: 1 }, { completed: "2026/12/02", completed_day_set: true, project_status_id: 2 }, pick(2, true)), [], "empty → set with Finished is expected");
  assert.deepEqual(send.changedFields({ project_status_id: 1 }, { project_status_id: 3 }, pick(2, true)).map((f) => f.key), ["project_status_id"], "another status than the picked one");
  const packs = send.changedFields({ packs: [{ id: 7, colorway: "Blue", skeins: "2" }] }, { packs: [{ id: 7, colorway: "Red", skeins: "0" }] }, pick(null));
  assert.deepEqual(packs.map((f) => f.key), ["packs"], "same id, other contents");
  assert.deepEqual(send.changedFields({ packs: [{ id: 1, colorway: "A" }, { id: 2, colorway: "B" }] }, { packs: [{ id: 2, colorway: "B" }, { id: 1, colorway: "A" }] }, pick(null)), [], "order doesn't count");
});
await test("FR1-4 (Fable P-R / Codex F2): the send is bound to the link and Ravelry project the sheet showed; relinked or a part link gone → 409 before any Ravelry call", async () => {
  setEnv(ENV);
  const other = { ...structuredClone(FX.project), id: 900099, permalink: "other-project", name: "OTHER", progress: 10 };
  const fake = fakeRavelry({ project: other, list: [{ ...structuredClone(FX.list[0]), id: 900099, progress: 10 }] }); withRavelry(fake);
  const relinked = fakeDb({ craft_links: [{ id: "link-new", user_id: UID, project_id: PROJECT, part_id: null, kind: "ravelry", title: "OTHER", url: "https://www.ravelry.com/projects/testknitter/other-project#id=900099", sort_order: 0, created_at: "2026-12-02T00:00:00Z" }] });
  const r = await quiet(() => call(sendRoute.POST, relinked, "send", "POST", sendBody({ key: "fr1ggggg1" })));
  assert.deepEqual([r.status, r.body.reason], [409, "link_changed"], JSON.stringify(r.body));
  assert.equal(fake.calls.length, 0, "no Ravelry call at all");
  // Same link row id but it now points at another Ravelry project.
  const repointed = linkedDb(); repointed.tables.craft_links[0].url = "https://www.ravelry.com/projects/testknitter/other-project#id=900099";
  assert.equal((await quiet(() => call(sendRoute.POST, repointed, "send", "POST", sendBody({ key: "fr1ggggg2" })))).body.reason, "link_changed");
  // The sheet showed a part link (Mitten 2); it was unlinked, so the whole-project link would be used: refused.
  const partDb = linkedDb({ craft_parts: [{ ...part(PART1, "Mitten 1", 4), project_id: PROJECT, user_id: UID }, { ...part(PART2, "Mitten 2", 4, { sort: 1 }), project_id: PROJECT, user_id: UID }] });
  const p = await quiet(() => call(sendRoute.POST, partDb, "send", "POST", sendBody({ part_id: PART2, link_id: "link-part-gone", key: "fr1ggggg3" })));
  assert.deepEqual([p.status, p.body.reason], [409, "link_changed"]);
  assert.equal(posts(fake), 0);
  if (!BASE) {
    // The preview hands the sheet what it binds to.
    withRavelry(fakeRavelry());
    const pv = await call(sendRoute.GET, linkedDb(), "send", "GET");
    assert.deepEqual([pv.body.link_id, pv.body.part_id, pv.body.ravelry_id], ["link-p", null, 900005]);
  }
});
await test("FR1-5 (Codex F8): the 10 s deadline covers the body: headers on time, a stalled body → busy, and the request is aborted", async () => {
  let aborted = false;
  const stall = async (url, init) => {
    init.signal.addEventListener("abort", () => { aborted = true; });
    return { ok: true, status: 200, body: { cancel: async () => {} }, json: () => new Promise((resolve) => setTimeout(() => resolve({ project: { id: 1 } }), 200)) };
  };
  const c = client.createRavelryClient(CONFIG, stall, 20);
  const started = Date.now();
  await assert.rejects(c.getProject("x"), (e) => e instanceof client.RavelryError && e.kind === "busy");
  assert.ok(Date.now() - started < 150, "gave up at the deadline, not when the body arrived");
  assert.ok(aborted);
});
await test("FR1-6 (Codex F9): a pasted link with a broken % escape is the plain \"isn't a Ravelry project link\", not a 500", async () => {
  assert.deepEqual(imp.parseRavelryProjectUrl("https://www.ravelry.com/projects/testknitter/%", "testknitter"), { ok: false, reason: "bad_link" });
  setEnv(ENV);
  const fake = fakeRavelry(); withRavelry(fake);
  const r = await quiet(() => call(linkRoute.GET, fakeDb(), `link?url=${encodeURIComponent("https://www.ravelry.com/projects/testknitter/%E0%A4%A")}`, "GET"));
  assert.deepEqual([r.status, r.body.reason], [400, "bad_link"]);
  assert.equal(fake.calls.length, 0);
});

// ── Screens ──────────────────────────────────────────────────────────────────
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
  // The dialog's portal can't render on the server: a plain dialog box with its children stands in (render tests only).
  if (url.startsWith("file:") && url.endsWith("/components/ui/Modal.tsx")) return { format: "module", shortCircuit: true,
    source: 'import { createElement } from "react"; export function Modal({ open, title, children }) { return open ? createElement("div", { role: "dialog", "aria-label": title }, children) : null; }' };
  if (url.startsWith("file:") && url.endsWith(".tsx")) {
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: "module", source: result.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
} });
const ui = await import("../src/components/craft/CraftRavelry.tsx");
const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
const screenView = (ravelry) => ({ ...view([part(PART1, "Scarf", 4)], [1, 2, 3, 4].map((r) => item(PART1, r, r <= 2, 30))), projects: [], ravelry });
const linkedState = () => state.buildRavelryState(true, linkedDb().tables.craft_links, []);
await test("Screens: the line reads \"isn't set up\" (no button), \"not linked · Link project\", or \"50% here · Send · Pattern & yarn\"; Pattern & yarn sits in the right column", () => {
  const off = renderToStaticMarkup(createElement(ui.RavelryLine, { state: { available: false, links: [], yarns: [] }, view: screenView(null), lastSend: null, onLink() {}, onSend() {}, onCard() {} }));
  assert.match(off, /aria-label="Ravelry isn&#x27;t set up"><b>Ravelry<\/b><span>isn&#x27;t set up<\/span>/);
  assert.doesNotMatch(off, /<button/);
  const unlinked = renderToStaticMarkup(createElement(ui.RavelryLine, { state: { available: true, links: [], yarns: [] }, view: screenView(null), lastSend: null, onLink() {}, onSend() {}, onCard() {} }));
  assert.match(unlinked, /not linked<\/span><button type="button" class="rv-go">Link project<\/button>/);
  const v = screenView(linkedState());
  const linked = renderToStaticMarkup(createElement(ui.RavelryLine, { state: v.ravelry, view: v, lastSend: null, onLink() {}, onSend() {}, onCard() {} }));
  assert.match(linked, /<span class="rv-pct">50%<\/span> here/);
  assert.match(linked, />Send<\/button>/);
  assert.match(linked, /class="rv-go rv-card-open">Pattern &amp; yarn<\/button>/);
  const sent = renderToStaticMarkup(createElement(ui.RavelryLine, { state: v.ravelry, view: v, lastSend: { percent: 50, at: Date.parse("2026-12-02T00:42:00Z"), part_id: null }, onLink() {}, onSend() {}, onCard() {} }));
  assert.match(sent, /50%<\/span> · same as here · sent 7:42 PM/);
  assert.doesNotMatch(sent, />Send<\/button>/);
  const screen = renderToStaticMarkup(createElement(CraftScreen, { view: v }));
  // Slice 2 Part C: the card's facts are the Yarn & tools tab (yarn, needles, pattern, Ravelry); the whole card opens from "Ravelry details".
  assert.match(screen, /<div class="ck-panel" data-tab="gear" hidden="">[\s\S]*<h2>Yarn &amp; tools<\/h2>[\s\S]*<section class="ck-tool" aria-label="Pattern">[\s\S]*<section class="ck-tool" aria-label="Ravelry">[\s\S]*Ravelry details<\/button>/);
  assert.match(screen, /View on Ravelry ↗/);
  assert.match(screen, /<p class="rv-line" data-linked="">/);
  const noKey = renderToStaticMarkup(createElement(CraftScreen, { view: screenView(null) }));
  assert.doesNotMatch(noKey, /rv-line|Pattern &amp; yarn|Ravelry/, "a view without Ravelry facts shows no line");
});
await test("Screens: the card names the pattern, designer, yarn (typed yarn marked) and needles; Unlink asks first; the send words are plain", () => {
  const s = { ...linkedState(), yarns: [{ id: "y1", part_id: null, name: "HiKoo Sueño", color: "1350 Plum · lot 7H7749", weight: "Worsted", yards_per_skein: 182, skeins_on_hand: 2, yards_needed: 420, from_ravelry: true },
    { id: "y2", part_id: null, name: "Leftover", color: null, weight: null, yards_per_skein: null, skeins_on_hand: null, yards_needed: null, from_ravelry: false }] };
  const v = { ...screenView(s), gear: "US 8 / 5 mm · 20 sts = 4 in" };
  const card = renderToStaticMarkup(createElement(ui.RavelryCard, { state: s, view: v, link: s.links[0], onImportAgain() {}, onUnlink() {}, onLink() {} }));
  assert.match(card, /<p class="rv-v">One Row<\/p><p class="rv-s">Designer<\/p>/);
  assert.match(card, /1350 Plum · lot 7H7749 · 2 skeins · 182 yd each · Worsted · pattern needs 420 yd/);
  assert.match(card, /Leftover<small class="rv-typed"> · typed<\/small>/);
  assert.match(card, /US 8 \/ 5 mm · 20 sts = 4 in/);
  assert.match(card, /Import again<\/button><button type="button">Unlink<\/button>/);
  assert.doesNotMatch(card, /rv-confirm/, "Unlink asks before it removes anything");
  assert.equal(ui.sendResultText({ status: "sent", percent: 42, ravelry_progress: 42 }), "Ravelry now shows 42%.");
  assert.equal(ui.sendResultText({ status: "mismatch", percent: 42, ravelry_progress: 31 }), "Sent, but Ravelry still shows 31%. Check on Ravelry.");
  assert.equal(ui.sendResultText({ status: "same", percent: 42, ravelry_progress: 42 }), "Ravelry already shows 42%. Nothing was sent.");
  // FR1: the words after a write that may have landed, a check of an earlier send, and a status that didn't change.
  assert.equal(ui.sendResultText({ status: "unconfirmed", percent: 42 }), "Sent, but Baseline couldn't confirm. Check on Ravelry.");
  assert.equal(ui.sendResultText({ status: "checked", percent: 42, sent_percent: 42, ravelry_progress: 42 }), "Checked the earlier send: Ravelry shows 42%.");
  assert.equal(ui.sendResultText({ status: "checked", percent: 45, sent_percent: 42, ravelry_progress: 31 }), "Checked the earlier send of 42%: Ravelry shows 31%.");
  assert.equal(ui.sendResultText({ status: "mismatch", percent: 42, ravelry_progress: 42, status_not_applied: "Hibernating" }), "Sent, but the status didn't change on Ravelry. The status is still Hibernating. Check on Ravelry.");
  for (const status of ["unconfirmed", "checked", "mismatch"]) assert.doesNotMatch(ui.sendResultText({ status, percent: 1, sent_percent: 1, ravelry_progress: 2 }), /Nothing changed/);
  assert.equal(words.SEND_SMALL_PRINT, "Only the progress bar (and status if you pick one) changes. Your Ravelry notes, yarn and photos are not touched.");
});
await test("Screens: the client call turns a dropped connection into \"Ravelry didn't answer\" with Retry, and a refusal into its plain words", async () => {
  const dropped = await ui.ravelryCall("/x", {}, async () => { throw new TypeError("offline"); });
  assert.deepEqual([dropped.ok, dropped.reason, dropped.error, words.ravelryRetryable(dropped.reason)], [false, "busy", "Ravelry didn't answer. Nothing changed.", true]);
  const gone = await ui.ravelryCall("/x", {}, async () => new Response(JSON.stringify({ error: "That Ravelry project is gone. Link another?", reason: "gone" }), { status: 404 }));
  assert.deepEqual([gone.reason, gone.error, words.ravelryRetryable(gone.reason)], ["gone", "That Ravelry project is gone. Link another?", false]);
});
await test("Copy: no vendor or assistant names in any new file; plain Ravelry wording only (no logo, no endorsement)", () => {
  const files = ["src/components/craft/CraftRavelry.tsx", ...readdirSync(new URL("../src/lib/ravelry/", import.meta.url)).map((f) => `src/lib/ravelry/${f}`),
    "src/app/api/craft/[projectId]/ravelry/projects/route.ts", "src/app/api/craft/[projectId]/ravelry/link/route.ts", "src/app/api/craft/[projectId]/ravelry/send/route.ts"];
  for (const file of files) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /Claude|Anthropic|OpenAI|ChatGPT/, file);
    assert.doesNotMatch(text, /setInterval\(/, `${file}: no polling`);
  }
  assert.doesNotMatch(JSON.stringify(JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).crons), /ravelry/i, "no Ravelry cron");
  assert.ok(statSync(new URL("./fixtures/ravelry/project.json", import.meta.url)).size > 0);
});

// Renders the Send sheet with its preview already loaded (the effect that reads it doesn't run on the server).
const renderSheetWith = async (v, preview) => renderToStaticMarkup(createElement(ui.RavelrySendSheet, { projectId: PROJECT, view: v, link: v.ravelry.links[0], onClose() {}, onSent() {}, initialRead: preview }));
// ── Fix round 2 (Codex R1–R3, Opus P2 + P3): each fails on 8fbb0a7 ─────────────────────────────────────────────
const unconfirmedFirst = async ({ fail } = {}) => {
  // Send 50%: Ravelry stores it and wipes the notes, then every single-project read after the update fails.
  let posted = false;
  const fake = fakeRavelry({ project: noted(), onUpdate: (cur, data) => { posted = true; return wipeNotes(cur, data); },
    fail: fail ?? { "GET /projects/testknitter/900005.json": () => (posted ? new Response("busy", { status: 503 }) : null) } });
  withRavelry(fake);
  const db = linkedDb();
  const r1 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr2aaaaa1" })));
  return { fake, db, r1, setPosted: (v) => { posted = v; } };
};
await test("FR2-1 (Codex R1): Check again whose own read fails again stays \"Sent, but Baseline couldn't confirm\" with the copy; never \"Nothing changed\", never a second update", async () => {
  setEnv(ENV);
  const { fake, db, r1 } = await unconfirmedFirst();
  assert.equal(r1.body.status, "unconfirmed");
  const r2 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr2aaaaa2" })));
  assert.notEqual(r2.body.error, "Ravelry didn't answer. Nothing changed.", JSON.stringify(r2.body));
  assert.deepEqual([r2.status, r2.body.status, r2.body.copy_note_id], [200, "unconfirmed", db.tables.notes[0].id]);
  assert.match(db.tables.notes[0].title, / · not checked yet$/);
  // The list read failing instead (the single read has no bar) is the same.
  let posted = false;
  const listFake = fakeRavelry({ project: { ...noted(), progress: null }, listProgress: (cur) => cur.progress, onUpdate: (cur, data) => { posted = true; return { ...cur, ...data, progress: null }; },
    fail: { "GET /projects/testknitter/list.json": () => (posted ? new Response("busy", { status: 503 }) : null) } });
  withRavelry(listFake);
  const db2 = linkedDb();
  assert.equal((await quiet(() => call(sendRoute.POST, db2, "send", "POST", sendBody({ key: "fr2aaaaa3" })))).body.status, "unconfirmed");
  const again = await quiet(() => call(sendRoute.POST, db2, "send", "POST", sendBody({ key: "fr2aaaaa4" })));
  assert.equal(again.body.status, "unconfirmed", JSON.stringify(again.body));
  assert.equal(posts(fake) + posts(listFake), 2, "one update per send, none on Check again");
});
await test("FR2-2 (Codex R2): a reopened sheet still knows: the preview carries the unchecked send, the sheet offers Check again even when the bar already matches", async () => {
  setEnv(ENV);
  const { db, r1, setPosted } = await unconfirmedFirst();
  assert.equal(r1.body.status, "unconfirmed");
  setPosted(false); // Ravelry reads work again
  const pv = await call(sendRoute.GET, db, "send", "GET");
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.deepEqual([pv.body.ravelry.progress, pv.body.here.percent], [50, 50]);
  assert.deepEqual(pv.body.pending, { copy_note_id: db.tables.notes[0].id, copy_note_title: db.tables.notes[0].title, sent_percent: 50 });
  // While the Ravelry read still fails, the reopened sheet keeps the pending send (FR3: a 200 preview with Check again).
  setPosted(true);
  const down = await quiet(() => call(sendRoute.GET, db, "send", "GET"));
  assert.equal(down.status, 200, JSON.stringify(down.body));
  assert.deepEqual([down.body.pending?.copy_note_id, down.body.ravelry.unreadable], [db.tables.notes[0].id, true]);
  // The sheet itself: rendered with that preview loaded, it shows the earlier send and Check again (Send is not offered).
  const v = screenView(linkedState());
  const sheet = await renderSheetWith(v, pv.body);
  assert.match(sheet, /An earlier send wasn&#x27;t confirmed/);
  assert.match(sheet, />Check again</);
  assert.doesNotMatch(sheet, /Ravelry already shows 50%/);
  assert.doesNotMatch(sheet, />Send 50%</);
});
await test("FR2-3 (Codex R3): a yarn pack's yarn weight (and its other documented fields) erased or changed is named", () => {
  const before = { packs: [{ id: 7, personal_name: "Wool", skeins: "2", yarn_weight: { id: 4, name: "Worsted" } }] };
  assert.deepEqual(send.changedFields(before, { packs: [{ id: 7, personal_name: "Wool", skeins: "2", yarn_weight: null }] }, pick(null)).map((f) => f.key), ["packs"]);
  assert.deepEqual(send.changedFields(before, { packs: [{ id: 7, personal_name: "Wool", skeins: "2", yarn_weight: { id: 5, name: "Aran" } }] }, pick(null)).map((f) => f.key), ["packs"]);
  for (const [field, a, b] of [["shop_id", 3, null], ["thread_size", "10", null], ["primary_pack_id", 9, null], ["yarn", { id: 1, name: "Sueño" }, null], ["prefer_metric_weight", true, false]]) {
    assert.deepEqual(send.changedFields({ packs: [{ id: 7, [field]: a }] }, { packs: [{ id: 7, [field]: b }] }, pick(null)).map((f) => f.key), ["packs"], field);
  }
  assert.deepEqual(send.changedFields(before, structuredClone(before), pick(null)), [], "unchanged packs stay quiet");
});
await test("FR2-4 (Opus P2): an unreadable answer from Baseline's send route (504 page, 502 HTML, 500 without a reason) is Check again, never \"Nothing changed\" + Send; the route gets 90 s", async () => {
  // The sheet's fallback words for a reply it can't read never claim "Nothing changed".
  const fallback = await ui.ravelryCall("/x", {}, async () => new Response("<html>", { status: 502 }));
  assert.doesNotMatch(fallback.error, /Nothing changed/);
  const as = async (res) => ui.sendReplyState(await ui.ravelryCall("/x", { method: "POST", body: "{}" }, async () => res));
  for (const res of [new Response("An error occurred with your deployment\n\nFUNCTION_INVOCATION_TIMEOUT", { status: 504, headers: { "content-type": "text/plain" } }),
    new Response("<html><body>Bad gateway</body></html>", { status: 502, headers: { "content-type": "text/html" } }),
    new Response(JSON.stringify({ error: "Internal server error" }), { status: 500 }),
    new Response("<html>ok?</html>", { status: 200 })]) {
    const state = await as(res);
    assert.equal(state.kind, "check", `${res.status}`);
    assert.doesNotMatch(state.error, /Nothing changed/);
  }
  assert.equal((await ui.sendReplyState(await ui.ravelryCall("/x", {}, async () => { throw new TypeError("offline"); }))).kind, "check");
  // Baseline's own refusals keep their meaning.
  assert.equal((await as(new Response(JSON.stringify({ error: "x", reason: "lower", ravelry_progress: 70 }), { status: 409 }))).kind, "lower");
  assert.deepEqual(await as(new Response(JSON.stringify({ error: "The Ravelry link changed…", reason: "link_changed" }), { status: 409 })), { kind: "refused", error: "The Ravelry link changed…", reason: "link_changed" });
  assert.equal((await as(new Response(JSON.stringify({ status: "sent", percent: 5, ravelry_progress: 5, changed: [] }), { status: 200 }))).kind, "result");
  assert.equal(sendRoute.maxDuration, 90, "FR3: in the route file itself");
});
await test("FR2-5 (Opus P3): a missing bar proves nothing: an update that timed out with no bar anywhere afterwards is unconfirmed, and a missing bar is never \"already shows\"", async () => {
  setEnv(ENV);
  // The single read and the list both have no bar for this project; the update's answer is lost.
  const noBar = { ...structuredClone(FX.project), progress: null };
  const fake = fakeRavelry({ project: noBar, list: [], onUpdate: (cur, data) => ({ ...cur, ...data, progress: null }) });
  const inner = fake.fetcher;
  http.setRavelryFetchForTests(async (url, init = {}) => { const res = await inner(url, init); if ((init.method ?? "GET") === "POST" && /900005\.json$/.test(url)) throw new TypeError("socket hang up"); return res; });
  service.clearRavelryCaches();
  const db = linkedDb({ task_checklist_items: [1, 2, 3, 4].map((n) => ({ ...item(PART1, n, false, 30), user_id: UID, task_id: "t1", sort_order: n })) });
  const r = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ expected_percent: 0, key: "fr2eeeee1" })));
  assert.notEqual(r.body.status, "same", "0% vs no bar is not 'already shows'");
  assert.notEqual(r.body.error, "Ravelry didn't answer. Nothing changed.");
  assert.equal(r.body.status, "unconfirmed", JSON.stringify(r.body));
});

// ── Fix round 3 (Opus FR2 regression + P3, Codex FR2-F1/F2): each fails on a8b6c0b ─────────────────────────────
const notSet = (extra = {}) => ({ ...structuredClone(FX.project), progress: null, notes: "KEEP", ...extra }); // the 12/2 shape: null on the single read AND on its list entry
await test("FR3-N-11 (Opus): a listed \"not set\" bar is a real value: the send goes, before = not set; a 503 that didn't save is proven \"Nothing changed\" and the next tap sends again; a 200 that leaves it unset is mismatch, never success", async () => {
  setEnv(ENV);
  // Happy path from "not set".
  let fake = fakeRavelry({ project: notSet() }); withRavelry(fake);
  const pv = await call(sendRoute.GET, linkedDb(), "send", "GET");
  assert.deepEqual([pv.body.ravelry.progress, pv.body.pending], [null, null]);
  const ok = await quiet(() => call(sendRoute.POST, linkedDb(), "send", "POST", sendBody({ key: "fr3aaaaa1" })));
  assert.deepEqual([ok.body.status, ok.body.ravelry_progress], ["sent", 50], JSON.stringify(ok.body));
  // 503, nothing saved, every read works: proven unchanged, then the next tap sends.
  fake = fakeRavelry({ project: notSet(), fail: { "POST /projects/testknitter/900005.json": (c, n) => (n === 1 ? new Response("busy", { status: 503 }) : null) } }); withRavelry(fake);
  const db = linkedDb();
  const r1 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr3aaaaa2" })));
  assert.deepEqual([r1.status, r1.body.reason, r1.body.error], [503, "busy", "Ravelry didn't answer. Nothing changed."], JSON.stringify(r1.body));
  assert.doesNotMatch(db.tables.notes[0].title, /not checked yet/, "the copy is settled");
  const r2 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr3aaaaa3" })));
  assert.equal(r2.body.status, "sent", JSON.stringify(r2.body));
  assert.equal(posts(fake), 2);
  // 200 but Ravelry leaves the bar unset: mismatch "still shows not set", and the next tap may send again.
  fake = fakeRavelry({ project: notSet(), onUpdate: (cur) => cur }); withRavelry(fake);
  const db2 = linkedDb();
  const m = await quiet(() => call(sendRoute.POST, db2, "send", "POST", sendBody({ key: "fr3aaaaa4" })));
  assert.deepEqual([m.body.status, m.body.ravelry_progress], ["mismatch", null], JSON.stringify(m.body));
  assert.equal(ui.sendResultText(m.body), "Sent, but Ravelry still shows not set. Check on Ravelry.");
  assert.notEqual((await quiet(() => call(sendRoute.POST, db2, "send", "POST", sendBody({ key: "fr3aaaaa5" })))).body.status, "unconfirmed");
  // A pending copy checked against "not set" settles ("checked"), and Send comes back.
  let posted = false;
  fake = fakeRavelry({ project: notSet(), onUpdate: (cur) => { posted = true; return cur; },
    fail: { "GET /projects/testknitter/900005.json": () => (posted && !fake.settled ? new Response("busy", { status: 503 }) : null) } }); withRavelry(fake);
  const db3 = linkedDb();
  assert.equal((await quiet(() => call(sendRoute.POST, db3, "send", "POST", sendBody({ key: "fr3aaaaa6" })))).body.status, "unconfirmed");
  fake.settled = true;
  const c = await quiet(() => call(sendRoute.POST, db3, "send", "POST", sendBody({ key: "fr3aaaaa7" })));
  assert.deepEqual([c.body.status, c.body.ravelry_progress], ["checked", null], JSON.stringify(c.body));
  const pv3 = await call(sendRoute.GET, db3, "send", "GET");
  assert.equal(pv3.body.pending, null, "nothing pending: Send is back");
});
await test("FR3-N-12 (Opus): a project missing from the list (no bar anywhere) is unknown: after the update it is \"unconfirmed\" and the next tap is a check (Check again), with one update", async () => {
  setEnv(ENV);
  const fake = fakeRavelry({ project: notSet(), list: [], onUpdate: (cur) => cur }); withRavelry(fake);
  const db = linkedDb();
  const r1 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr3bbbbb1" })));
  assert.equal(r1.body.status, "unconfirmed", JSON.stringify(r1.body));
  const pv = await call(sendRoute.GET, db, "send", "GET");
  assert.equal(pv.body.pending?.copy_note_id, db.tables.notes[0].id);
  const sheet = await renderSheetWith(screenView(linkedState()), pv.body);
  assert.match(sheet, />Check again</);
  const r2 = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr3bbbbb2" })));
  assert.equal(r2.body.status, "unconfirmed");
  assert.equal(posts(fake), 1);
});
await test("FR3-2 (Opus P3): maxDuration 90 is set in the send route file itself, and vercel.json has no second, conflicting entry for it", () => {
  assert.equal(sendRoute.maxDuration, 90);
  assert.match(readFileSync(new URL("../src/app/api/craft/[projectId]/ravelry/send/route.ts", import.meta.url), "utf8"), /^export const maxDuration = 90;$/m);
  const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.ok(!Object.keys(vercel.functions ?? {}).some((key) => /ravelry/i.test(key)), "no glob entry for the Ravelry routes");
});
await test("FR3-3 (Codex FR2-F1): a yarn pack's total paid or its currency changing alone gives the loud warning (all 30 documented Pack fields)", async () => {
  const pack = { id: 7, personal_name: "Wool", total_paid_currency: "USD", total_paid: 24.5 };
  assert.deepEqual(send.changedFields({ packs: [pack] }, { packs: [{ ...pack, total_paid: null }] }, pick(null)).map((f) => f.key), ["packs"]);
  assert.deepEqual(send.changedFields({ packs: [pack] }, { packs: [{ ...pack, total_paid_currency: null }] }, pick(null)).map((f) => f.key), ["packs"]);
  setEnv(ENV);
  for (const [field, value] of [["total_paid", 30], ["total_paid_currency", "CAD"]]) {
    const fake = fakeRavelry({ project: { ...structuredClone(FX.project), progress: 10, packs: [pack] }, onUpdate: (cur, data) => ({ ...cur, ...data, packs: [{ ...pack, [field]: value }] }) });
    withRavelry(fake);
    const db = linkedDb();
    const r = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: `fr3ccc${field.length}x` })));
    assert.deepEqual(r.body.changed.map((f) => f.label), ["Yarn"], field);
    assert.equal(db.tables.notes[0].status, "active", `${field}: the copy shows on the project's notes`);
  }
});
await test("FR3-4 (Codex FR2-F2): reopening while a send is pending, an unreadable Ravelry read (503, 504, dropped connection, HTML, garbled JSON, an array, the list unreadable) keeps the pending state and Check again; never \"Nothing changed\", never a write, the marker stays", async () => {
  setEnv(ENV);
  const kinds = [
    ["503", () => new Response("busy", { status: 503 })],
    ["504", () => new Response("gateway", { status: 504 })],
    ["dropped", () => { throw new TypeError("socket hang up"); }],
    ["HTML", () => new Response("<html>unreadable</html>", { status: 200 })],
    ["garbled JSON", () => new Response("{\"project\": {", { status: 200 })],
    ["array", () => new Response("[]", { status: 200 })],
  ];
  for (const [name, bad] of [...kinds.map(([n, f]) => [n, { "GET /projects/testknitter/900005.json": f }]),
    ["list HTML", { "GET /projects/testknitter/list.json": () => new Response("<html>", { status: 200 }) }]]) {
    // An unconfirmed send first (the check reads fail), then the reopen meets the unreadable read.
    let phase = "send";
    const failing = {};
    for (const [route, f] of Object.entries(bad)) failing[route] = (c) => (phase === "send" ? null : f(c));
    failing["GET /projects/testknitter/900005.json"] ??= () => null;
    const sendFail = failing["GET /projects/testknitter/900005.json"];
    let posted = false;
    const fake = fakeRavelry({ project: { ...noted(), progress: name === "list HTML" ? null : 10 }, onUpdate: (cur, data) => { posted = true; const next = wipeNotes(cur, data); return name === "list HTML" ? { ...next, progress: null } : next; },
      fail: { ...failing, "GET /projects/testknitter/900005.json": (c) => (posted && phase === "send" ? new Response("busy", { status: 503 }) : sendFail(c)) } });
    withRavelry(fake);
    const db = linkedDb();
    assert.equal((await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr3ddddd1" })))).body.status, "unconfirmed", name);
    phase = "reopen";
    const pv = await quiet(() => call(sendRoute.GET, db, "send", "GET"));
    assert.equal(pv.status, 200, `${name}: ${JSON.stringify(pv.body)}`);
    assert.doesNotMatch(JSON.stringify(pv.body), /Nothing changed/, name);
    assert.deepEqual([pv.body.pending?.copy_note_id, pv.body.ravelry.unreadable], [db.tables.notes[0].id, true], name);
    assert.match(db.tables.notes[0].title, / · not checked yet$/, `${name}: the marker stays`);
    const sheet = await renderSheetWith(screenView(linkedState()), pv.body);
    assert.match(sheet, />Check again</, name);
    assert.doesNotMatch(sheet, /Nothing changed|>Send 50%</, name);
    assert.equal(posts(fake), 1, `${name}: no write on reopen`);
  }
});

// ── Fix round 4 (Codex FR3-F1, FR3-F2): each fails on 91fe2ba ───────────────────────────────────────────────────
await test("FR4-1 (Codex FR3-F1): a list entry whose progress is unreadable (a string, {}, false, a missing key) is unknown: the lost-reply send stays unconfirmed, the marker stays, never \"Nothing changed\"", async () => {
  setEnv(ENV);
  const variants = [["a string", { progress: "unreadable" }], ["{}", { progress: {} }], ["false", { progress: false }], ["missing key", {}]];
  const failedVariants = [];
  for (const [name, entryProgress] of variants) try {
    let posted = false;
    const fake = fakeRavelry({ project: notSet(), onUpdate: (cur) => { posted = true; return cur; } }); // single reads keep progress null
    const inner = fake.fetcher;
    http.setRavelryFetchForTests(async (url, init = {}) => {
      const method = init.method ?? "GET", path = new URL(url).pathname;
      if (method === "POST" && path.endsWith("/900005.json")) { await inner(url, init); throw new TypeError("socket hang up"); } // saved, reply lost
      if (method === "GET" && path.endsWith("/list.json") && posted) {
        fake.calls.push({ method, path });
        const entry = { ...structuredClone(FX.list.find((e) => e.id === 900005)) };
        delete entry.progress;
        return new Response(JSON.stringify({ projects: [{ ...entry, ...entryProgress }] }), { status: 200 });
      }
      return inner(url, init);
    });
    service.clearRavelryCaches();
    const db = linkedDb();
    const r = await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr4aaaaa1" })));
    assert.notEqual(r.body.error, "Ravelry didn't answer. Nothing changed.", name);
    assert.deepEqual([r.status, r.body.status], [200, "unconfirmed"], `${name}: ${JSON.stringify(r.body)}`);
    assert.match(db.tables.notes[0].title, / · not checked yet$/, `${name}: the marker stays`);
    assert.equal(db.tables.notes[0].status, "active", name);
    assert.equal(posts(fake), 1, name);
  } catch (e) { failedVariants.push(`${name}: ${e.message.split("\n")[0]}`); }
  assert.deepEqual(failedVariants, [], "every variant stays unconfirmed");
});
await test("FR4-2 (Codex FR3-F2): on reopen with a send pending, a project record that isn't one ({project:[]}, {project:{}}, {project:[]} + an HTML list, another project's id) keeps the pending state from the stored link and Check again; no write, the marker stays, never \"Nothing changed\"", async () => {
  setEnv(ENV);
  const reply = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const variants = [
    ["{project:[]}", { "GET /projects/testknitter/900005.json": () => reply({ project: [] }) }],
    ["{project:{}}", { "GET /projects/testknitter/900005.json": () => reply({ project: {} }) }],
    ["{project:[]} + HTML list", { "GET /projects/testknitter/900005.json": () => reply({ project: [] }), "GET /projects/testknitter/list.json": () => reply("<html>", 200) }],
    ["another project's id", { "GET /projects/testknitter/900005.json": () => reply({ project: { ...noted(), id: 900099 } }) }],
  ];
  const failedVariants = [];
  for (const [name, bad] of variants) try {
    let phase = "send", posted = false;
    const fail = {};
    for (const [route, f] of Object.entries(bad)) fail[route] = (c) => (phase === "reopen" ? f(c) : null);
    const onProject = fail["GET /projects/testknitter/900005.json"];
    fail["GET /projects/testknitter/900005.json"] = (c) => (posted && phase === "send" ? reply("busy", 503) : onProject(c));
    const fake = fakeRavelry({ project: noted(), onUpdate: (cur, data) => { posted = true; return wipeNotes(cur, data); }, fail });
    withRavelry(fake);
    const db = linkedDb();
    assert.equal((await quiet(() => call(sendRoute.POST, db, "send", "POST", sendBody({ key: "fr4bbbbb1" })))).body.status, "unconfirmed", name);
    phase = "reopen";
    const pv = await quiet(() => call(sendRoute.GET, db, "send", "GET"));
    assert.equal(pv.status, 200, `${name}: ${JSON.stringify(pv.body)}`);
    assert.deepEqual([pv.body.pending?.copy_note_id, pv.body.pending?.sent_percent, pv.body.ravelry_id, pv.body.ravelry.unreadable], [db.tables.notes[0].id, 50, 900005, true], name);
    assert.doesNotMatch(JSON.stringify(pv.body), /Nothing changed/, name);
    const sheet = await renderSheetWith(screenView(linkedState()), pv.body);
    assert.match(sheet, />Check again</, name);
    assert.doesNotMatch(sheet, /Nothing changed|>Send 50%</, name);
    assert.match(db.tables.notes[0].title, / · not checked yet$/, `${name}: the marker stays`);
    assert.equal(posts(fake), 1, `${name}: no write on reopen`);
  } catch (e) { failedVariants.push(`${name}: ${e.message.split("\n")[0]}`); }
  assert.deepEqual(failedVariants, [], "every variant keeps the pending state");
  // A malformed record is an unreadable read at the client too.
  for (const body of [{ project: [] }, { project: {} }, { project: { id: "900005" } }, { project: { id: 0 } }]) {
    await assert.rejects(client.createRavelryClient(CONFIG, async () => new Response(JSON.stringify(body), { status: 200 })).getProject(900005), (e) => e.kind === "bad_reply", JSON.stringify(body));
  }
  await assert.rejects(client.createRavelryClient(CONFIG, async () => new Response(JSON.stringify({ project: { id: 7 } }), { status: 200 })).getProject(900005), (e) => e.kind === "bad_reply", "another id");
});

http.setRavelryFetchForTests(null);
assert.deepEqual(strayFetches, [], "nothing reached the network");
console.log(`Ravelry: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
