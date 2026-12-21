#!/usr/bin/env node
// Ravelry 2a offline checks (Baseline d16f4a06): the AI assistant's read gate (MCP sign-in, the owner only; never the
// legacy key), the client allow-list (five new GETs, no write), the read routes and their compact outputs on fixtures,
// input checks, the brief cache and the 429 words, the eleven MCP tools (legacy path refused before any call; the OAuth
// path through the real tool code), the needles/yarn preview → commit tokens (stale, replayed, another project's, a
// race at the write), Import again keeping typed rows, the yardage range, and the screens. No network (fetch is
// replaced before anything loads), no database, no Ravelry. RAVELRY_2A_BASE=1 runs only the checks that make sense on
// the base commit (fail-before proof).
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.MISSION_CONTROL_API_KEY = "legacy-test-key";
process.env.MISSION_CONTROL_USER_ID = "00000000-0000-4000-8000-0000000000aa";
process.env.DEPLOYMENT_ROLE = "main";
for (const name of ["RAVELRY_USERNAME", "RAVELRY_KEY_USER", "RAVELRY_KEY_PASSWORD", "RAVELRY_OWNER_ID", "RAVELRY_TEST_API_BASE"]) delete process.env[name];
// Every fetch goes through `network`; unless a test sets a handler, a fetch fails the run (no network here).
const strayFetches = [];
let network = null;
globalThis.fetch = async (input, init) => {
  const url = String(typeof input === "string" ? input : input.url);
  if (network) return network(url, init ?? {});
  strayFetches.push(url);
  throw new Error("network is off in test-ravelry-2a");
};

const UID = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const KEY_USER = "key-user-SECRET-1234", KEY_PASS = "key-pass-SECRET-5678";
const ENV = { RAVELRY_USERNAME: "testknitter", RAVELRY_KEY_USER: KEY_USER, RAVELRY_KEY_PASSWORD: KEY_PASS, RAVELRY_OWNER_ID: UID };
const setEnv = (env) => { for (const name of Object.keys(ENV)) delete process.env[name]; Object.assign(process.env, env); };

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}`, e); }
}
const quietErrors = [];
async function quiet(fn) { const e = console.error; console.error = (...args) => quietErrors.push(args.map(String).join(" ")); try { return await fn(); } finally { console.error = e; } }

const { NextRequest } = await import("next/server");
const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
const config = await import("../src/lib/ravelry/config.ts");
const client = await import("../src/lib/ravelry/client.ts");
const imp = await import("../src/lib/ravelry/import.ts");
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/ravelry/${name}.json`, import.meta.url), "utf8"));
const FX = { project: fixture("project").project, list: fixture("projects_list").projects, pattern: fixture("pattern").pattern };
const FX2 = Object.fromEntries(["pattern_search", "stash_list", "stash_one", "needles", "queue", "favorites", "write_endpoints"].map((name) => [name, fixture(`2a/${name}`)]));
const CONFIG = config.readRavelryConfig(ENV);
const has = (file) => existsSync(new URL(`../${file}`, import.meta.url));

// ── A fake Ravelry for the reads ─────────────────────────────────────────────
function fakeRavelry({ fail = {}, pattern = structuredClone(FX.pattern), project = structuredClone(FX.project) } = {}) {
  const calls = [];
  const reply = (status, body) => new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    const call = { method: init.method ?? "GET", path: u.pathname, search: u.search, query: u.searchParams, headers: init.headers ?? {}, url };
    calls.push(call);
    const f = fail[`${call.method} ${u.pathname}`];
    if (f) return typeof f === "function" ? f(call) : f;
    if (call.method !== "GET") return reply(405, {});
    const p = u.pathname;
    if (p === "/patterns/search.json") return reply(200, FX2.pattern_search);
    if (p === `/patterns/${pattern.id}.json`) return reply(200, { pattern });
    if (p === "/projects/testknitter/list.json") return reply(200, { projects: FX.list, collections: [], paginator: null });
    if (p === `/projects/testknitter/${project.id}.json` || p === `/projects/testknitter/${project.permalink}.json`) return reply(200, { project });
    if (p === "/people/testknitter/stash/list.json") return reply(200, FX2.stash_list);
    if (p === "/people/testknitter/stash/810001.json" || p === "/people/testknitter/stash/rios-teal.json") return reply(200, FX2.stash_one);
    if (p === "/people/testknitter/needles/list.json") return reply(200, FX2.needles);
    if (p === "/people/testknitter/queue/list.json") return reply(200, FX2.queue);
    if (p === "/people/testknitter/favorites/list.json") return reply(200, FX2.favorites);
    return reply(404, { error: "no route" });
  };
  return { calls, fetcher };
}

// ── 1. The gate ──────────────────────────────────────────────────────────────
await test("Read gate: open only for the MCP's signed-in path (mcp_oauth) and RAVELRY_OWNER_ID with the key set; the legacy key and every other source are refused", () => {
  assert.equal(typeof config.ravelryReadGate, "function", "ravelryReadGate exists");
  assert.equal(config.ravelryReadGate(UID, "mcp_oauth", ENV).ok, true);
  assert.equal(config.ravelryReadGate(UID.toUpperCase(), "mcp_oauth", ENV).ok, true);
  for (const source of ["legacy_api_key", "actions_api_key", "famcal_api_key", "bearer", "session", "", null, undefined, "MCP_OAUTH"]) assert.equal(config.ravelryReadGate(UID, source, ENV).ok, false, String(source));
  assert.equal(config.ravelryReadGate(OTHER, "mcp_oauth", ENV).ok, false, "another user's OAuth token");
  assert.equal(config.ravelryReadGate(null, "mcp_oauth", ENV).ok, false);
  for (const name of config.RAVELRY_ENV_NAMES) assert.equal(config.ravelryReadGate(UID, "mcp_oauth", { ...ENV, [name]: "" }).ok, false, `not set up without ${name}`);
  // 1/4's gate stays session-only: the assistant's path still can't reach the link / send routes.
  assert.equal(config.ravelryGate(UID, "session", ENV).ok, true);
  assert.equal(config.ravelryGate(UID, "mcp_oauth", ENV).ok, false);
});

// ── 2. The allow-list ────────────────────────────────────────────────────────
await test("Allow-list: the five new reads are GET only; every documented Ravelry write (92 from the docs) stays refused except 1/4's two POSTs", () => {
  const ok = (m, p) => client.isAllowedRavelryRequest(m, p, "testknitter");
  for (const p of ["/patterns/search.json?query=cowl&page=1", "/people/testknitter/stash/list.json", "/people/testknitter/stash/810001.json", "/people/testknitter/stash/rios-teal.json",
    "/people/testknitter/needles/list.json", "/people/testknitter/queue/list.json", "/people/testknitter/favorites/list.json"]) {
    assert.ok(ok("GET", p), `GET ${p}`);
    for (const m of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal(ok(m, p), false, `${m} ${p}`);
  }
  for (const p of ["/people/someone/stash/list.json", "/people/testknitter/stash/unified/list.json", "/people/testknitter/stash/810001/comments.json", "/people/testknitter/queue/1.json",
    "/people/testknitter/fiber/1.json", "/people/testknitter/library/search.json", "/patterns/search.json/x", "/people/testknitter/stash/../x.json", "/messages/list.json", "/current_user.json"]) assert.equal(ok("GET", p), false, `GET ${p}`);
  const writes = FX2.write_endpoints;
  assert.equal(writes.length, 92);
  const allowed = writes.map((line) => {
    const [method, raw] = line.split(" ");
    const path = raw.replace(/#\{id\}/g, "1").replace(/\{username\}/g, "testknitter").replace(/\/username\//g, "/testknitter/").replace(/\{[a-z_]+\}/g, "900005");
    return [line, ok(method, path)];
  }).filter(([, yes]) => yes).map(([line]) => line);
  assert.deepEqual(allowed, ["POST /projects/project_statuses.json", "POST /projects/{username}/{id}.json"], "only 1/4's status list and progress update");
});
await test("Client: the reads send GET to the exact path with only the query the read service built; 429 is busy with status 429; a stash ref can't be \"list\"", async () => {
  if (!client.createRavelryClient(CONFIG, async () => new Response("{}")).searchPatterns) throw new Error("no read methods on the client");
  const fake = fakeRavelry();
  const c = client.createRavelryClient(CONFIG, fake.fetcher);
  await c.searchPatterns(new URLSearchParams({ query: "cowl", page: "1", page_size: "5" }));
  await c.listStash(new URLSearchParams({ page: "2" }));
  await c.getStash("rios-teal");
  await c.listNeedles();
  await c.listQueue(new URLSearchParams());
  await c.listFavorites(new URLSearchParams({ types: "pattern" }));
  assert.deepEqual(fake.calls.map((call) => `${call.method} ${call.path}${call.search}`), [
    "GET /patterns/search.json?query=cowl&page=1&page_size=5", "GET /people/testknitter/stash/list.json?page=2", "GET /people/testknitter/stash/rios-teal.json",
    "GET /people/testknitter/needles/list.json", "GET /people/testknitter/queue/list.json", "GET /people/testknitter/favorites/list.json?types=pattern"]);
  assert.deepEqual(Object.keys(fake.calls[0].headers).sort(), ["Accept", "Authorization", "User-Agent"]);
  await assert.rejects(c.getStash("list"), (e) => e.kind === "bad_request");
  await assert.rejects(c.getStash("../x"), (e) => e.kind === "bad_request");
  const limited = client.createRavelryClient(CONFIG, async () => new Response("{}", { status: 429 }));
  await assert.rejects(limited.searchPatterns(new URLSearchParams({ query: "x" })), (e) => e.kind === "busy" && e.status === 429);
});

// ── 3. The read routes ───────────────────────────────────────────────────────
const http = await import("../src/lib/ravelry/http.ts");
const read = has("src/lib/ravelry/read.ts") ? await import("../src/lib/ravelry/read.ts") : null;
const fmt = has("src/lib/ravelry/read-format.ts") ? await import("../src/lib/ravelry/read-format.ts") : null;
const readRoute = has("src/app/api/ravelry/[...path]/route.ts") ? await import("../src/app/api/ravelry/[...path]/route.ts") : null;
const readReq = (path, { user = UID, source = "mcp_oauth" } = {}) => {
  const r = new NextRequest(`http://localhost/api/ravelry/${path}`);
  writeInternalAuthContext(r, { supabase: { from() { throw new Error("the read routes read no Baseline table"); } }, userId: user, user: { id: user }, authSource: source });
  return r;
};
async function readCall(path, opts) {
  const segments = path.split("?")[0].split("/");
  const res = await readRoute.GET(readReq(path, opts), { params: Promise.resolve({ path: segments }) });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}
function withFake(fake) { http.setRavelryFetchForTests(fake.fetcher); read?.clearRavelryReadCache(); }

await test("Read routes: the legacy key, a browser session, a bearer token, another user or no key → the same 503 \"isn't set up\", with no Ravelry call", async () => {
  assert.ok(readRoute, "the read route exists");
  const fake = fakeRavelry(); withFake(fake);
  setEnv(ENV);
  for (const opts of [{ source: "legacy_api_key" }, { source: "session" }, { source: "bearer" }, { source: "actions_api_key" }, { source: "famcal_api_key" }, { user: OTHER }]) {
    for (const path of ["patterns?query=cowl", "patterns/900006", "projects", "stash/810001", "needles", "queue", "favorites"]) {
      const r = await readCall(path, opts);
      assert.deepEqual([r.status, r.body], [503, { error: "Ravelry isn't set up", reason: "not_set_up" }], `${JSON.stringify(opts)} ${path}`);
    }
  }
  setEnv({});
  assert.equal((await readCall("needles")).status, 503, "not set up");
  assert.equal(fake.calls.length, 0, "no Ravelry call at all");
  setEnv(ENV);
});
await test("Read routes (owner, MCP path): pattern search → small page with id, name, designer, free, link; the filters reach Ravelry by name; no-store", async () => {
  setEnv(ENV); const fake = fakeRavelry(); withFake(fake);
  const r = await readCall("patterns?query=raglan&craft=knitting&weight=worsted&designer=Tin%20Can%20Knits&fit=child&availability=free&page_size=2");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(r.body, { patterns: [
    { id: 700101, name: "Flax", designer: "Tin Can Knits", free: true, link: "https://www.ravelry.com/patterns/library/flax" },
    { id: 700102, name: "Ranunculus", designer: "Midori Hirose", free: false, link: "https://www.ravelry.com/patterns/library/ranunculus-7" }], page: 1, pages: 37, total: 74, more: true });
  assert.equal(fake.calls[0].search, "?query=raglan&craft=knitting&weight=worsted&designs-by=Tin+Can+Knits&fit=child&availability=free&page=1&page_size=2");
  assert.doesNotMatch(JSON.stringify(r.body), /images\.example|photo/);
});
await test("Read routes: pattern details → yardage low/top/as written, sizes, weight, needles, gauge, suggested yarns, notebook flags, link; never the PDF, download link, notes or photos", async () => {
  setEnv(ENV);
  const pattern = { ...structuredClone(FX.pattern), name: "Hitchhiker", yardage: 437, yardage_max: 722, yardage_description: "437 - 722 yards", sizes_available: "S (M, L)",
    pdf_url: "https://files.example/secret.pdf", download_location: { type: "external", free: true, url: "https://shop.example/download/123.pdf" }, notes: "Row 1: k2, p2 …", notes_html: "<p>Row 1</p>",
    photos: [{ medium_url: "https://images.example/p.jpg" }], url: "https://designer.example/hitchhiker.pdf", pattern_author: { name: "Martina Behm" },
    packs: [{ yarn: { name: "Wollmeise Pure", yarn_company_name: "Wollmeise" } }, { yarn_name: "Any fingering" }] };
  const fake = fakeRavelry({ pattern }); withFake(fake);
  const r = await readCall("patterns/900006");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.pattern, {
    id: 900006, name: "Hitchhiker", designer: "Martina Behm", craft: "Knitting", free: true,
    yardage: { low: 437, top: 722, text: "437–722 yd", as_written: "437 - 722 yards" }, sizes: "S (M, L)", yarn_weight: "Worsted",
    needles: ["US 8 / 5 mm"], gauge: "20 sts = 4 in <text: 7 chars>", suggested_yarns: ["Wollmeise Pure", "Any fingering"],
    in_your_notebook: { favorited: false, queued: false, in_library: false }, link: "https://www.ravelry.com/patterns/library/aaa-aaa-aaaaaaaa-aaaaa" });
  const text = JSON.stringify(r.body);
  for (const banned of [/\.pdf/i, /files\.example/, /shop\.example/, /designer\.example/, /images\.example/, /Row 1/, /pdf_url|download_location|notes|photos/]) assert.doesNotMatch(text, banned);
});
await test("Read routes: his projects (paged locally) and one project (needles, gauge, yarn with colour and lot, notes cut); someone else's project is refused", async () => {
  setEnv(ENV);
  const project = { ...structuredClone(FX.project), name: "Mom's scarf", notes: "N".repeat(900), tag_names: ["gift"], needle_sizes: [{ us: "7", metric: 4.5, pretty_metric: "4.5", knitting: true }],
    packs: [{ yarn: { name: "Rios", yarn_company_name: "Malabrigo Yarn" }, colorway: "Teal Feather", dye_lot: "A12", skeins: "3", yards_per_skein: 210, total_yards: 630 }] };
  const fake = fakeRavelry({ project }); withFake(fake);
  const list = await readCall("projects?page_size=2&page=2");
  assert.equal(list.status, 200);
  assert.equal(list.body.projects.length, 1);
  assert.deepEqual([list.body.page, list.body.pages, list.body.total], [2, 2, 3]);
  assert.ok(list.body.projects.every((p) => p.link === null || /^https:\/\/www\.ravelry\.com\/projects\/testknitter\/[A-Za-z0-9_-]+$/.test(p.link)));
  const one = await readCall("projects/900005");
  assert.equal(one.status, 200, JSON.stringify(one.body));
  assert.deepEqual(one.body.project.yarn, [{ name: "Malabrigo Yarn Rios", colour: "Teal Feather", lot: "A12", weight: null, skeins: 3, yards_per_skein: 210, total_yards: 630 }]);
  assert.deepEqual([one.body.project.needles, one.body.project.notes.length, one.body.project.tags], [["US 7 / 4.5 mm"], 400, ["gift"]]);
  const theirs = fakeRavelry({ project: { ...project, user: { username: "someone" } } }); withFake(theirs);
  assert.equal((await readCall("projects/900005")).status, 403);
});
await test("Read routes: stash list and one entry (yarn, colour, lot, skeins, yards, location), needles, queue and favourites, all compact", async () => {
  setEnv(ENV); const fake = fakeRavelry(); withFake(fake);
  const stash = await readCall("stash");
  assert.deepEqual(stash.body.stash[0], { id: 810001, name: "Malabrigo Yarn Rios", colour: "Teal Feather", lot: "A12", weight: "Worsted", skeins: 3, yards: 630, location: "Bin 2", status: "In stash", link: "https://www.ravelry.com/people/testknitter/stash/rios-teal" });
  assert.deepEqual(stash.body.stash[1], { id: 810002, name: "Mystery DK", colour: null, lot: null, weight: null, skeins: null, yards: null, location: null, status: null, link: "https://www.ravelry.com/people/testknitter/stash/mystery-dk" });
  assert.equal(fake.calls.at(-1).search, "?page=1&page_size=10&sort=recent");
  const one = await readCall("stash/rios-teal");
  assert.deepEqual({ ...one.body.stash, packs: one.body.stash.packs.length }, { id: 810001, name: "Malabrigo Yarn Rios", colour: "Teal Feather", lot: "A12", weight: "Worsted", skeins: 3, yards: 630,
    yards_per_skein: 210, grams_per_skein: 100, location: "Bin 2", status: "In stash", packs: 2, notes: "Bought at the fall fair. Enough for a hat and mitts, maybe a cowl if the gauge is loose.", link: "https://www.ravelry.com/people/testknitter/stash/rios-teal" });
  assert.doesNotMatch(JSON.stringify(one.body), /<p>|images\.example/);
  const needles = await readCall("needles");
  assert.deepEqual(needles.body.needles, [
    { id: 61, needle: "US 7 - 4.5 mm circular 32\"", kind: "circular", size: "4.5 mm", length: "32\"", comment: "ChiaoGoo red, tips a bit scratched" },
    { id: 62, needle: "H-8 - 5.0 mm", kind: "hook", size: "5.0 mm", length: null, comment: null }]);
  const queue = await readCall("queue");
  assert.deepEqual(queue.body.queue, [{ id: 920001, position: 1, name: "Flax for Sam", pattern: "Flax", pattern_id: 700101, designer: "Tin Can Knits", yarn: "Malabrigo Rios", skeins: 3, notes: "Size 4, start after the mittens." }]);
  const faves = await readCall("favorites?type=pattern");
  assert.equal(fake.calls.at(-1).search, "?types=pattern&page=1&page_size=10");
  assert.deepEqual(faves.body.favorites[0], { id: 1101, type: "pattern", item_id: 700102, name: "Ranunculus", designer: "Midori Hirose", comment: "for the blue yarn", link: "https://www.ravelry.com/patterns/library/ranunculus-7" });
  await readCall("favorites");
  assert.equal(fake.calls.at(-1).query.get("types"), "pattern project yarn stash designer");
});
await test("Read input checks: bad filters, page_size over 20, unknown or repeated parameters, an empty search, bad refs → 400 in plain words, before any Ravelry call", async () => {
  setEnv(ENV); const fake = fakeRavelry(); withFake(fake);
  const bad = [["patterns?craft=weaving", /craft must be one of: knitting, crochet/], ["patterns?query=x&page_size=21", /page_size must be a whole number from 1 to 20/],
    ["patterns?query=x&pdf=1", /Unknown parameter: pdf/], ["patterns?query=a&query=b", /query may be given once/], ["patterns", /Give a search word or at least one filter/],
    ["patterns?query=" + "x".repeat(201), /longer than 200/], ["patterns/abc", /pattern id is a number/], ["patterns/0", /Give a Ravelry id/], ["projects/list", /Give a Ravelry id/],
    ["stash/a.b", /Give a Ravelry id/], ["needles?page=0", /page must be/], ["favorites?type=forumpost", /type must be one of/], ["queue?page_size=abc", /page_size/]];
  for (const [path, words] of bad) {
    const r = await readCall(path);
    assert.equal(r.status, 400, path);
    assert.equal(r.body.reason, "bad_input");
    assert.match(r.body.error, words, path);
  }
  for (const path of ["needles/1", "nothing", "stash/1/2"]) assert.equal((await readCall(path)).status, 404, path);
  assert.equal(fake.calls.length, 0);
});
await test("Rate and cache: the same read twice in 5 minutes is one Ravelry call, after that a fresh one; a 429 says so plainly once (no retry); a 404 is \"nothing at that id\"", async () => {
  setEnv(ENV); const fake = fakeRavelry(); withFake(fake);
  const c = client.createRavelryClient(CONFIG, fake.fetcher);
  const t0 = 1_000_000;
  await read.ravelryRead(CONFIG, c, ["needles"], new URLSearchParams(), t0);
  await read.ravelryRead(CONFIG, c, ["needles"], new URLSearchParams("page=1"), t0 + read.READ_CACHE_MS - 1);
  assert.equal(fake.calls.length, 1, "cached");
  await read.ravelryRead(CONFIG, c, ["needles"], new URLSearchParams(), t0 + read.READ_CACHE_MS);
  assert.equal(fake.calls.length, 2, "fresh after the window");
  await read.ravelryRead(CONFIG, c, ["patterns"], new URLSearchParams("query=a"), t0);
  await read.ravelryRead(CONFIG, c, ["patterns"], new URLSearchParams("query=b"), t0);
  assert.equal(fake.calls.length, 4, "another query is another read");
  assert.equal(read.READ_CACHE_MS, 5 * 60 * 1000);
  const limited = fakeRavelry({ fail: { "GET /people/testknitter/queue/list.json": () => new Response("{}", { status: 429 }) } }); withFake(limited);
  const r = await readCall("queue");
  assert.deepEqual([r.status, r.body.reason, r.body.error], [503, "rate_limited", "Ravelry says too many requests right now. Wait a minute and ask again; nothing was retried."]);
  assert.equal(limited.calls.length, 1, "no retry");
  const gone = await readCall("stash/999");
  assert.deepEqual([gone.status, gone.body.reason], [404, "gone"]);
  const down = fakeRavelry({ fail: { "GET /people/testknitter/needles/list.json": () => new Response("{}", { status: 503 }) } }); withFake(down);
  assert.deepEqual([(await readCall("needles")).body.reason], ["busy"]);
});
await test("Read routes: no reply, error or log line carries the key", async () => {
  setEnv(ENV);
  const echo = fakeRavelry({ fail: { "GET /people/testknitter/needles/list.json": () => new Response(`{"echo":"${KEY_PASS}"}`, { status: 500 }) } }); withFake(echo);
  const r = await quiet(() => readCall("needles"));
  assert.doesNotMatch(JSON.stringify(r.body), /SECRET/);
  assert.doesNotMatch(quietErrors.join("\n"), /SECRET/);
});

// ── 4. MCP tools ─────────────────────────────────────────────────────────────
const mcp = await import("../src/app/api/mcp/route.ts");
const scopes = await import("../src/lib/mcp/upstream-scopes.ts");
async function rpc(handler, body) {
  const res = await handler(new Request("http://localhost/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-mission-control-key": "legacy-test-key", "mcp-session-id": "stateless", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify(body) }));
  const text = await res.text();
  return JSON.parse(text.startsWith("event:") || text.startsWith("data:") ? text.split("\n").find((l) => l.startsWith("data:")).slice(5) : text);
}
const legacyCall = (name, args) => rpc(mcp.POST, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const oauthCall = (name, args) => rpc((request) => mcp.handleMcpUpstreamRequest(new Request("http://localhost/api/mcp-upstream", { method: "POST", headers: request.headers, body: request.body, duplex: "half" }), { bearerToken: "mcp_at_test", userId: UID }),
  { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const toolData = (reply) => JSON.parse(reply.result.content[0].text).data;
const NEW_TOOLS = ["craft_gear_edit", "get_craft_gear", "ravelry_get_pattern", "ravelry_get_project", "ravelry_get_stash", "ravelry_list_favorites", "ravelry_list_needles", "ravelry_list_projects", "ravelry_list_queue", "ravelry_list_stash", "ravelry_search_patterns"];

await test("MCP: the eleven new tools are listed, read-only Ravelry tools say so, no vendor name, and the contract snapshot has them (same tool list as tools/list)", async () => {
  const list = await rpc(mcp.POST, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const tools = list.result.tools;
  for (const name of NEW_TOOLS) assert.ok(tools.some((t) => t.name === name), name);
  for (const t of tools.filter((t) => t.name.startsWith("ravelry_"))) { assert.match(t.description, /Read only\./, t.name); assert.doesNotMatch(t.description, /Claude|Anthropic|ChatGPT|OpenAI/); }
  const snap = JSON.parse(readFileSync(new URL("./fixtures/mcp-tools.snapshot.json", import.meta.url), "utf8"));
  // The whole surface is pinned by test:mcp-contract; here the snapshot must name exactly the listed tools (no fixed count to bump per new tool).
  assert.deepEqual(snap.map((t) => t.name).sort(), tools.map((t) => t.name).sort());
  for (const name of NEW_TOOLS) assert.ok(snap.some((t) => t.name === name), `snapshot: ${name}`);
});
await test("MCP: on the legacy key path every Ravelry tool is refused before any call (not set up); bad input is refused by the schema", async () => {
  network = async (url) => { throw new Error(`no call expected: ${url}`); };
  try {
    for (const [name, args] of [["ravelry_search_patterns", { query: "cowl" }], ["ravelry_get_pattern", { pattern_id: 1 }], ["ravelry_list_projects", {}], ["ravelry_get_project", { project: "x" }],
      ["ravelry_list_stash", {}], ["ravelry_get_stash", { stash: 1 }], ["ravelry_list_needles", {}], ["ravelry_list_queue", {}], ["ravelry_list_favorites", {}]]) {
      const reply = await legacyCall(name, args);
      assert.equal(reply.result.isError, true, name);
      assert.equal(toolData(reply).reason, "not_set_up", name);
    }
    const bad = await oauthCall("ravelry_search_patterns", { query: "x", page_size: 21 });
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /page_size/);
    const badCraft = await oauthCall("ravelry_search_patterns", { craft: "weaving" });
    assert.equal(badCraft.result.isError, true);
  } finally { network = null; }
});
await test("MCP: on the OAuth path the tools call /api/mcp-upstream/ravelry/… with the bearer token only (never the legacy key) and pass the route's compact answer on", async () => {
  setEnv(ENV); const fake = fakeRavelry(); withFake(fake);
  const seen = [];
  network = async (url, init) => {
    const u = new URL(url);
    const headers = new Headers(init.headers);
    seen.push({ path: u.pathname + u.search, auth: headers.get("authorization"), key: headers.get("x-mission-control-key"), method: init.method ?? "GET" });
    assert.ok(u.pathname.startsWith("/api/mcp-upstream/ravelry/"));
    const segments = u.pathname.replace("/api/mcp-upstream/", "").split("/");
    assert.equal(scopes.getRequiredScopesForPath(segments, init.method ?? "GET")[0], "mcp.read");
    const r = new NextRequest(`http://localhost/api/${segments.join("/")}${u.search}`);
    writeInternalAuthContext(r, { supabase: {}, userId: UID, user: { id: UID }, authSource: "mcp_oauth" });
    return readRoute.GET(r, { params: Promise.resolve({ path: segments.slice(1) }) });
  };
  try {
    const search = await oauthCall("ravelry_search_patterns", { query: "flax", craft: "knitting", page_size: 2 });
    assert.equal(search.result.isError, undefined, search.result.content[0].text);
    assert.deepEqual(toolData(search).patterns.map((p) => p.name), ["Flax", "Ranunculus"]);
    const stash = await oauthCall("ravelry_get_stash", { stash: 810001 });
    assert.equal(toolData(stash).stash.lot, "A12");
    const proj = await oauthCall("ravelry_get_project", { project: "aaa-aaa-aaaaaaaa-aaaaa" });
    assert.equal(toolData(proj).project.id, 900005);
    for (const [name, args] of [["ravelry_list_projects", {}], ["ravelry_list_stash", {}], ["ravelry_list_needles", {}], ["ravelry_list_queue", {}], ["ravelry_list_favorites", { type: "yarn" }], ["ravelry_get_pattern", { pattern_id: 900006 }]]) {
      const reply = await oauthCall(name, args);
      assert.equal(reply.result.isError, undefined, `${name}: ${reply.result.content[0].text.slice(0, 200)}`);
    }
    assert.ok(seen.every((s) => s.auth === "Bearer mcp_at_test" && s.key === null && s.method === "GET"), JSON.stringify(seen[0]));
    assert.deepEqual(seen.slice(0, 3).map((s) => s.path), ["/api/mcp-upstream/ravelry/patterns?query=flax&craft=knitting&page_size=2", "/api/mcp-upstream/ravelry/stash/810001", "/api/mcp-upstream/ravelry/projects/aaa-aaa-aaaaaaaa-aaaaa"]);
    // A refusal from the route (e.g. 429) comes back as an error reply with its plain words.
    withFake(fakeRavelry({ fail: { "GET /people/testknitter/needles/list.json": () => new Response("{}", { status: 429 }) } }));
    const limited = await oauthCall("ravelry_list_needles", {});
    assert.equal(limited.result.isError, true);
    assert.equal(toolData(limited).reason, "rate_limited");
  } finally { network = null; }
});
await test("Upstream router and scopes: ravelry reads are GET only (mcp.read); a gear preview needs mcp.read, the commit mcp.write", () => {
  assert.deepEqual(scopes.getRequiredScopesForPath(["ravelry", "patterns"], "GET"), ["mcp.read"]);
  assert.deepEqual(scopes.getRequiredScopesForPath(["craft", "p", "gear", "preview"], "POST"), ["mcp.read"]);
  assert.deepEqual(scopes.getRequiredScopesForPath(["craft", "p", "gear"], "POST"), ["mcp.write"]);
  assert.deepEqual(scopes.getRequiredScopesForPath(["craft", "p", "gear"], "GET"), ["mcp.read"]);
  assert.deepEqual(scopes.getRequiredScopesForPath(["ravelry", "patterns"], "POST"), ["mcp.write"], "not a read, and the router answers 405 anyway");
  const router = readFileSync(new URL("../src/app/api/mcp-upstream/[...path]/route.ts", import.meta.url), "utf8");
  const block = router.slice(router.indexOf("if (segments[0] === 'ravelry'"), router.indexOf("if (segments[0] === 'pace-rates'"));
  assert.match(block, /if \(request\.method === 'GET'\) return ravelryReadRoute\.GET\(/);
  assert.match(block, /return methodNotAllowed\(\);/);
  assert.doesNotMatch(block, /POST|PATCH|DELETE/);
});

// ── 5. Needles and yarn: preview → commit ────────────────────────────────────
const gear = has("src/lib/craft/gear.ts") ? await import("../src/lib/craft/gear.ts") : null;
const gearRoute = has("src/app/api/craft/[projectId]/gear/route.ts") ? await import("../src/app/api/craft/[projectId]/gear/route.ts") : null;
const gearPreviewRoute = has("src/app/api/craft/[projectId]/gear/preview/route.ts") ? await import("../src/app/api/craft/[projectId]/gear/preview/route.ts") : null;
const linkRoute = await import("../src/app/api/craft/[projectId]/ravelry/link/route.ts");
const service = await import("../src/lib/ravelry/service.ts");
const PROJECT = "11111111-1111-4111-8111-111111111111", PROJECT2 = "33333333-3333-4333-8333-333333333333", PART1 = "22222222-2222-4222-8222-222222222221";
const Y1 = "44444444-4444-4444-8444-444444444441", Y2 = "44444444-4444-4444-8444-444444444442";
const partRow = (id, name, total, project = PROJECT) => ({ id, name, sort_order: 0, total_rows: total, row_word: "row", quarters: false, quarter: 0, quarter_row: null, ridges: false, stitch_count: null, project_id: project, user_id: UID });
const itemRow = (partId, row, done) => ({ id: `${partId}-${row}`, craft_part_id: partId, craft_row: row, text: `Row ${row}`, is_done: done, completed_at: done ? "2026-11-30T12:00:00Z" : null, unit_count: 30, user_id: UID, task_id: "t1", sort_order: row, created_at: "2026-11-01T00:00:00Z" });
const yarnRow = (id, extra = {}) => ({ id, user_id: UID, project_id: PROJECT, part_id: null, role: null, name: "My leftover", color: null, weight: null, yards_per_skein: null, skeins_on_hand: null, yards_needed: null, yards_needed_min: null, runouts: [], created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00.000001+00:00", ...extra });
/** A fake database: eq / in / is filters, select after a write returns the rows written. `beforeWrite` runs just before an update or delete (a race). */
function fakeDb(seed = {}) {
  const tables = {
    projects: [{ id: PROJECT, user_id: UID, name: "Mom's Christmas Scarf" }, { id: PROJECT2, user_id: UID, name: "Hat" }],
    craft_projects: [{ project_id: PROJECT, user_id: UID, craft: "knit", gear: "US 8 bamboo", active_part_id: null, created_at: "2026-11-01T00:00:00Z" },
      { project_id: PROJECT2, user_id: UID, craft: "knit", gear: "US 8 bamboo", active_part_id: null, created_at: "2026-11-01T00:00:00Z" }],
    craft_parts: [partRow(PART1, "Scarf", 4)],
    task_checklist_items: [1, 2, 3, 4].map((r) => itemRow(PART1, r, r <= 2)),
    craft_links: [], craft_yarns: [yarnRow(Y1), yarnRow(Y2, { role: "From Ravelry", name: "Sueño Worsted", color: "1350 Plum · lot 7H7749", weight: "Worsted", skeins_on_hand: 2, yards_per_skein: 182, yards_needed: 722, yards_needed_min: 437 })],
    notes: [], note_links: [], craft_segments: [], craft_frogs: [], work_sessions: [], work_session_items: [], craft_sitting_details: [], craft_timers: [], craft_notes: [], tasks: [],
    craft_gear_commits: [],
    ...structuredClone(seed),
  };
  const log = [];
  let seq = 0, stamp = 0, commitId = 0;
  // 078's unique keys on craft_gear_commits, as Postgres would enforce them (23505).
  const UNIQUE = { craft_gear_commits: [["user_id", "token"], ["user_id", "project_id", "base_rev"]] };
  const hooks = { beforeWrite: null };
  function query(table) {
    const conds = [], entry = { table, op: "select", filters: [] };
    let op = "select", payload = null, returning = false;
    let sortDesc = null, cap = null;
    const rows = () => {
      let out = (tables[table] ?? []).filter((row) => conds.every((cond) => cond(row)));
      if (sortDesc) out = [...out].sort((a, b) => (a[sortDesc] < b[sortDesc] ? 1 : a[sortDesc] > b[sortDesc] ? -1 : 0));
      return cap === null ? out : out.slice(0, cap);
    };
    const run = () => {
      log.push(entry);
      if (op === "insert") {
        const incoming = Array.isArray(payload) ? payload : [payload];
        for (const keys of UNIQUE[table] ?? []) for (const row of incoming) if (tables[table].some((t) => keys.every((k) => t[k] === row[k]))) return { data: null, error: { code: "23505", message: "duplicate key" } };
        if (table === "craft_gear_commits") { const list = incoming.map((row) => ({ id: ++commitId, created_at: "2026-12-05T00:00:00Z", ...row })); tables[table].push(...list); return { data: list, error: null }; }
        const list = incoming.map((row) => ({ id: table === "craft_yarns" ? (++seq, randomUUID()) : `${table}-${++seq}`, created_at: `2026-12-04T00:00:${String(seq).padStart(2, "0")}Z`, updated_at: `2026-12-04T00:00:${String(seq).padStart(2, "0")}.000001+00:00`, sort_order: 0, runouts: [], ...row }));
        tables[table].push(...list);
        return { data: list, error: null };
      }
      if (op === "update" || op === "delete") hooks.beforeWrite?.(table, op);
      if (op === "delete") { const hit = rows(); tables[table] = tables[table].filter((row) => !hit.includes(row)); return { data: returning ? hit : null, error: null }; }
      if (op === "update") { const hit = rows(); for (const row of hit) Object.assign(row, payload, table === "craft_yarns" ? { updated_at: `2026-12-05T00:00:00.${String(++stamp).padStart(6, "0")}+00:00` } : {}); return { data: returning ? hit : null, error: null }; }
      return { data: rows(), error: null };
    };
    const q = {
      select() { if (op !== "select") returning = true; return q; },
      eq(col, val) { entry.filters.push(`eq ${col}`); conds.push((row) => row[col] === val); return q; },
      in(col, vals) { entry.filters.push(`in ${col}`); conds.push((row) => vals.includes(row[col])); return q; },
      is(col, val) { entry.filters.push(`is ${col}`); conds.push((row) => (row[col] ?? null) === val); return q; },
      like() { return q; },
      order(col, opts) { if (opts?.ascending === false) sortDesc = col; return q; },
      limit(n) { cap = n; return q; },
      insert(value) { op = "insert"; entry.op = op; payload = value; return q; },
      update(value) { op = "update"; entry.op = op; payload = value; return q; },
      delete() { op = "delete"; entry.op = op; return q; },
      range(from, to) { const out = run(); return Promise.resolve(out.error ? out : { data: out.data.slice(from, to + 1), error: null }); },
      single() { const out = run(); if (out.error) return Promise.resolve(out); return Promise.resolve(out.data?.length === 1 ? { data: out.data[0], error: null } : { data: null, error: { code: "PGRST116", message: "none" } }); },
      maybeSingle() { const out = run(); return Promise.resolve({ data: out.data?.[0] ?? null, error: out.error }); },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return q;
  }
  return { tables, log, hooks, from: query, rpc: (name) => Promise.resolve(name === "craft_remove_blockers" ? { data: [], error: null } : { data: null, error: { code: "PGRST202" } }) };
}
const gearReq = (db, project, path, method, body, { user = UID, source = "session" } = {}) => {
  const r = new NextRequest(`http://localhost/api/craft/${project}/${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  writeInternalAuthContext(r, { supabase: db, userId: user, user: { id: user }, authSource: source });
  return r;
};
async function gearCall(db, action, body, { project = PROJECT, ...opts } = {}) {
  const handler = action === "read" ? gearRoute.GET : action === "preview" ? gearPreviewRoute.POST : gearRoute.POST;
  const res = await handler(gearReq(db, project, action === "preview" ? "gear/preview" : "gear", action === "read" ? "GET" : "POST", body, opts), { params: Promise.resolve({ projectId: project }) });
  return { status: res.status, body: await res.json().catch(() => null) };
}

await test("Gear change checks: one change of four kinds; names, lengths, numbers, ids and unknown fields refused in plain words", () => {
  assert.ok(gear, "src/lib/craft/gear.ts exists");
  assert.deepEqual(gear.parseGearChange({ kind: "needles", needles: "  US 7  / 4.5 mm " }), { kind: "needles", needles: "US 7 / 4.5 mm" });
  assert.deepEqual(gear.parseGearChange({ kind: "needles", needles: "" }), { kind: "needles", needles: null });
  assert.deepEqual(gear.parseGearChange({ kind: "yarn_add", yarn: { name: "Rios", colour: "Teal", lot: "A12", weight: "worsted", skeins: "3", yards_per_skein: 210 } }),
    { kind: "yarn_add", part_id: null, yarn: { name: "Rios", colour: "Teal", lot: "A12", weight: "worsted", skeins: 3, yards_per_skein: 210 } });
  assert.deepEqual(gear.parseGearChange({ kind: "yarn_edit", yarn_id: Y1.toUpperCase(), yarn: { skeins: 2.5 } }), { kind: "yarn_edit", yarn_id: Y1, yarn: { skeins: 2.5 } });
  for (const [raw, words] of [[{ kind: "needles" }, /needles is required/], [{ kind: "needles", needles: "x".repeat(501) }, /longer than 500/], [{ kind: "yarn_add", yarn: { colour: "x" } }, /name is required/],
    [{ kind: "yarn_add", yarn: { name: "  " } }, /name is required/], [{ kind: "yarn_add", yarn: { name: "a", skeins: -1 } }, /skeins must be a number/], [{ kind: "yarn_add", yarn: { name: "a", skeins: "2 skeins" } }, /skeins must be a number/],
    [{ kind: "yarn_add", yarn: { name: "a", colour: "c".repeat(50), lot: "l".repeat(10) } }, /colour and lot together are longer than 60/], [{ kind: "yarn_add", yarn: { name: "a", notes: "x" } }, /Unknown field in yarn: notes/],
    [{ kind: "yarn_edit", yarn_id: "nope", yarn: { name: "a" } }, /yarn_id must be/], [{ kind: "yarn_edit", yarn_id: Y1, yarn: {} }, /Say which yarn fields change/], [{ kind: "yarn_remove", yarn_id: Y1, yarn: {} }, /Unknown field in change: yarn/],
    [{ kind: "rename" }, /change.kind must be/], [{ kind: "yarn_add", part_id: "x", yarn: { name: "a" } }, /part_id must be/], [null, /change must be an object/]]) {
    assert.throws(() => gear.parseGearChange(raw), (e) => e instanceof gear.GearInputError && words.test(e.message), JSON.stringify(raw));
  }
  assert.deepEqual(gear.splitYarnColor("1350 Plum · lot 7H7749"), { colour: "1350 Plum", lot: "7H7749" });
  assert.deepEqual(gear.splitYarnColor("lot 9"), { colour: null, lot: "9" });
  assert.deepEqual(gear.splitYarnColor("Slate"), { colour: "Slate", lot: null });
  assert.equal(gear.yarnColorText("Plum", "7H"), "Plum · lot 7H");
  assert.equal(gear.yarnColorText(null, null), null);
});
await test("Gear read (GET, and MCP get_craft_gear): the needles line and every yarn row with colour and lot apart, the pattern's range, typed or from Ravelry", async () => {
  assert.ok(gearRoute && gearPreviewRoute, "the gear routes exist");
  const db = fakeDb();
  const r = await gearCall(db, "read");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.needles, "US 8 bamboo");
  assert.deepEqual(r.body.yarns.find((y) => y.id === Y2), { id: Y2, part_id: null, part: null, name: "Sueño Worsted", colour: "1350 Plum", lot: "7H7749", weight: "Worsted", skeins: 2, yards_per_skein: 182,
    yards_needed: 722, yards_needed_min: 437, pattern_needs: "pattern needs 437–722 yd", from_ravelry: true });
  assert.ok(db.log.every((e) => e.filters.includes("eq user_id")), "every read filtered by user");
  assert.deepEqual((await gearCall(fakeDb({ craft_projects: [] }), "read")).status, 404);
  const other = await gearCall(db, "read", undefined, { user: OTHER });
  assert.equal(other.status, 404, "another user sees nothing (user filter)");
});
await test("Gear preview writes nothing; commit with its token saves; a change that changes nothing is refused", async () => {
  const db = fakeDb();
  const change = { kind: "needles", needles: "US 7 / 4.5 mm · 18 sts = 4 in" };
  const p = await gearCall(db, "preview", { change });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.match(p.body.token, /^[0-9a-f]{64}$/);
  assert.equal(p.body.summary, "Sets the needles line to “US 7 / 4.5 mm · 18 sts = 4 in” (was “US 8 bamboo”).");
  assert.ok(db.log.every((e) => e.op === "select"), "the preview writes nothing");
  const c = await gearCall(db, "commit", { change, token: p.body.token });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(db.tables.craft_projects[0].gear, "US 7 / 4.5 mm · 18 sts = 4 in");
  assert.equal(db.tables.craft_projects[1].gear, "US 8 bamboo", "the other project's line is untouched");
  assert.equal(c.body.view.gear, "US 7 / 4.5 mm · 18 sts = 4 in", "the reply carries the fresh craft view for the screen");
  const same = await gearCall(db, "preview", { change });
  assert.deepEqual([same.status, same.body.reason, same.body.error], [400, "nothing", "That changes nothing."]);
  assert.equal((await gearCall(db, "preview", { change: { kind: "yarn_edit", yarn_id: Y1, yarn: { name: "My leftover" } } })).body.reason, "nothing");
});
await test("Gear tokens: stale (the state changed after the preview), replayed (used twice), another project's, or a different change → 409 changed, nothing written", async () => {
  const db = fakeDb();
  const change = { kind: "yarn_edit", yarn_id: Y1, yarn: { skeins: 3 } };
  const p = await gearCall(db, "preview", { change });
  // Stale: someone renames the row after the preview.
  const stale = fakeDb(); const sp = await gearCall(stale, "preview", { change });
  stale.tables.craft_yarns[0].name = "Renamed elsewhere"; stale.tables.craft_yarns[0].updated_at = "2026-12-04T09:00:00+00:00";
  const s = await gearCall(stale, "commit", { change, token: sp.body.token });
  assert.deepEqual([s.status, s.body.reason], [409, "changed"]);
  assert.equal(stale.tables.craft_yarns[0].skeins_on_hand, null, "nothing written");
  // Replayed: the first commit works, the same token again is refused.
  assert.equal((await gearCall(db, "commit", { change, token: p.body.token })).status, 200);
  assert.equal(db.tables.craft_yarns[0].skeins_on_hand, 3);
  const again = await gearCall(db, "commit", { change, token: p.body.token });
  assert.deepEqual([again.status, again.body.reason], [409, "changed"]);
  // A needles token replayed after the line went back to its old value is still refused (the yarn rows' updated_at moved).
  // Another project's: a preview on project 1 used on project 2 (same needles text, same change).
  const two = fakeDb();
  const needles = { kind: "needles", needles: "US 6" };
  const p1 = await gearCall(two, "preview", { change: needles });
  const cross = await gearCall(two, "commit", { change: needles, token: p1.body.token }, { project: PROJECT2 });
  assert.deepEqual([cross.status, cross.body.reason], [409, "changed"]);
  assert.equal(two.tables.craft_projects[1].gear, "US 8 bamboo");
  // A different change than the one previewed.
  const swapped = await gearCall(two, "commit", { change: { kind: "needles", needles: "US 10" }, token: p1.body.token });
  assert.equal(swapped.status, 409);
  // A missing or malformed token, an unknown field.
  assert.equal((await gearCall(two, "commit", { change: needles })).body.reason, "bad_input");
  assert.equal((await gearCall(two, "commit", { change: needles, token: "abc" })).body.reason, "bad_input");
  assert.equal((await gearCall(two, "commit", { change: needles, token: p1.body.token, force: true })).body.reason, "bad_body");
  assert.equal(two.tables.craft_projects[0].gear, "US 8 bamboo", "nothing written by any of these");
});
await test("Gear race: an edit landing between the token check and the write is refused (compare-and-set on the old line / the row's updated_at), never overwritten", async () => {
  for (const [change, mutate, check] of [
    [{ kind: "needles", needles: "US 6" }, (db) => { db.tables.craft_projects[0].gear = "typed elsewhere"; }, (db) => db.tables.craft_projects[0].gear === "typed elsewhere"],
    [{ kind: "yarn_edit", yarn_id: Y1, yarn: { weight: "dk" } }, (db) => { db.tables.craft_yarns[0].updated_at = "2026-12-04T10:00:00+00:00"; db.tables.craft_yarns[0].weight = "aran"; }, (db) => db.tables.craft_yarns[0].weight === "aran"],
    [{ kind: "yarn_remove", yarn_id: Y1 }, (db) => { db.tables.craft_yarns[0].updated_at = "2026-12-04T10:00:00+00:00"; }, (db) => db.tables.craft_yarns.some((y) => y.id === Y1)],
  ]) {
    const db = fakeDb();
    const p = await gearCall(db, "preview", { change });
    db.hooks.beforeWrite = (table) => { if (table === "craft_projects" || table === "craft_yarns") { mutate(db); db.hooks.beforeWrite = null; } };
    const c = await gearCall(db, "commit", { change, token: p.body.token });
    assert.deepEqual([c.status, c.body.reason], [409, "changed"], change.kind);
    assert.ok(check(db), `${change.kind}: the other edit stays`);
  }
});
await test("Gear: add a typed yarn row (part optional), edit only the named fields (lot kept apart from colour), remove; editing a From Ravelry row keeps its role and says Import again replaces it", async () => {
  const db = fakeDb();
  const add = { kind: "yarn_add", part_id: PART1, yarn: { name: "Rios", colour: "Teal Feather", lot: "A12", weight: "worsted", skeins: 3, yards_per_skein: 210 } };
  const p = await gearCall(db, "preview", { change: add });
  assert.equal(p.body.summary, "Adds yarn “Rios” (Teal Feather · lot A12 · worsted · 3 skeins · 210 yd each). Typed yarn stays when you Import again.");
  assert.equal((await gearCall(db, "commit", { change: add, token: p.body.token })).status, 200);
  const added = db.tables.craft_yarns.at(-1);
  assert.deepEqual([added.role, added.part_id, added.color, added.skeins_on_hand, added.user_id], [null, PART1, "Teal Feather · lot A12", 3, UID]);
  assert.equal((await gearCall(db, "preview", { change: { ...add, part_id: "99999999-9999-4999-8999-999999999999" } })).body.reason, "no_part");
  const edit = { kind: "yarn_edit", yarn_id: Y2, yarn: { lot: "8J1100" } };
  const ep = await gearCall(db, "preview", { change: edit });
  assert.equal(ep.body.summary, "Changes yarn “Sueño Worsted”: colour and lot “1350 Plum · lot 7H7749” → “1350 Plum · lot 8J1100”. This row came from Ravelry: Import again will replace it.");
  assert.equal((await gearCall(db, "commit", { change: edit, token: ep.body.token })).status, 200);
  const y2 = db.tables.craft_yarns.find((y) => y.id === Y2);
  assert.deepEqual([y2.role, y2.color, y2.name, y2.yards_needed, y2.yards_needed_min], ["From Ravelry", "1350 Plum · lot 8J1100", "Sueño Worsted", 722, 437], "role and the pattern's yardage stay");
  const rm = { kind: "yarn_remove", yarn_id: Y1 };
  const rp = await gearCall(db, "preview", { change: rm });
  assert.equal(rp.body.summary, "Removes yarn “My leftover”.");
  assert.equal((await gearCall(db, "commit", { change: rm, token: rp.body.token })).status, 200);
  assert.ok(!db.tables.craft_yarns.some((y) => y.id === Y1));
  assert.equal((await gearCall(db, "preview", { change: rm })).body.reason, "no_yarn");
  assert.ok(db.log.filter((e) => e.op !== "select").every((e) => e.op === "insert" || (e.filters.includes("eq user_id") && e.filters.includes("eq project_id"))), "every write filtered by user and project");
});
await test("Import again after hand edits: typed rows added through the gear tools stay; only From Ravelry rows of that scope are replaced (with the yardage range filled)", async () => {
  setEnv(ENV);
  const db = fakeDb({ craft_yarns: [] });
  const add = { kind: "yarn_add", yarn: { name: "Leftover grey", colour: null, lot: null, weight: null, skeins: 1, yards_per_skein: null } };
  const p = await gearCall(db, "preview", { change: add });
  await gearCall(db, "commit", { change: add, token: p.body.token });
  const packs = [{ id: 1, yarn_name: "Sueño Worsted", colorway: "1350 Plum", dye_lot: "7H7749", skeins: "2", yards_per_skein: 182 }];
  const pattern = { ...structuredClone(FX.pattern), yardage: 437, yardage_max: 722 };
  const calls = [];
  http.setRavelryFetchForTests(async (url, init = {}) => {
    const u = new URL(url); calls.push(u.pathname);
    if (u.pathname.startsWith("/projects/testknitter/")) return new Response(JSON.stringify({ project: { ...structuredClone(FX.project), packs } }), { status: 200 });
    if (u.pathname === `/patterns/${FX.pattern.id}.json`) return new Response(JSON.stringify({ pattern }), { status: 200 });
    return new Response("{}", { status: 404 });
  });
  service.clearRavelryCaches();
  const linkReq = (body) => { const r = new NextRequest(`http://localhost/api/craft/${PROJECT}/ravelry/link`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }); writeInternalAuthContext(r, { supabase: db, userId: UID, user: { id: UID }, authSource: "session" }); return r; };
  for (let i = 0; i < 2; i++) {
    const res = await linkRoute.POST(linkReq({ ravelry_id: 900005, part_id: null, gear: "keep" }), { params: Promise.resolve({ projectId: PROJECT }) });
    assert.equal(res.status, 200, await res.clone().text());
  }
  assert.deepEqual(db.tables.craft_yarns.map((y) => [y.name, y.role, y.yards_needed ?? null, y.yards_needed_min ?? null]), [["Leftover grey", null, null, null], ["Sueño Worsted", "From Ravelry", 722, 437]]);
  // And the hand edit of a From Ravelry row is replaced by the next Import again, as the sheet warned.
  const ravelryRow = db.tables.craft_yarns[1];
  const edit = { kind: "yarn_edit", yarn_id: ravelryRow.id, yarn: { colour: "Mine" } };
  const ep = await gearCall(db, "preview", { change: edit });
  await gearCall(db, "commit", { change: edit, token: ep.body.token });
  await linkRoute.POST(linkReq({ ravelry_id: 900005, part_id: null, gear: "keep" }), { params: Promise.resolve({ projectId: PROJECT }) });
  assert.deepEqual(db.tables.craft_yarns.map((y) => y.color), [null, "1350 Plum · lot 7H7749"]);
});
await test("MCP gear tools: get_craft_gear reads; craft_gear_edit previews (token, summary, before) then commits with the same change; commit without a token is refused; the reply has no craft view", async () => {
  const db = fakeDb();
  const seen = [];
  network = async (url, init) => {
    const u = new URL(url);
    const headers = new Headers(init.headers);
    seen.push({ path: u.pathname, method: init.method ?? "GET", auth: headers.get("authorization"), key: headers.get("x-mission-control-key") });
    const segments = u.pathname.replace(/^\/api\/mcp-upstream\//, "").split("/");
    const action = (init.method ?? "GET") === "GET" ? "read" : segments[3] === "preview" ? "preview" : "commit";
    return (await import("../src/lib/craft/http.ts")).craftGearRoute(gearReq(db, PROJECT, segments.slice(2).join("/"), init.method ?? "GET", init.body ? JSON.parse(init.body) : undefined, { source: "mcp_oauth" }), action, segments[1]);
  };
  try {
    const read1 = await oauthCall("get_craft_gear", { project_id: PROJECT });
    assert.equal(toolData(read1).needles, "US 8 bamboo");
    const change = { kind: "yarn_add", yarn: { name: "Rios", colour: "Teal", lot: "A12", skeins: 3 } };
    const prev = await oauthCall("craft_gear_edit", { project_id: PROJECT, action: "preview", change });
    const data = toolData(prev);
    assert.deepEqual(Object.keys(data).sort(), ["before", "summary", "token"]);
    assert.equal(db.tables.craft_yarns.length, 2, "preview wrote nothing");
    const noToken = await oauthCall("craft_gear_edit", { project_id: PROJECT, action: "commit", change });
    assert.equal(noToken.result.isError, true);
    const done = await oauthCall("craft_gear_edit", { project_id: PROJECT, action: "commit", change, token: data.token });
    assert.equal(done.result.isError, undefined, done.result.content[0].text);
    assert.deepEqual(Object.keys(toolData(done)).sort(), ["gear", "saved", "summary"]);
    assert.equal(db.tables.craft_yarns.length, 3);
    const replay = await oauthCall("craft_gear_edit", { project_id: PROJECT, action: "commit", change, token: data.token });
    assert.equal(replay.result.isError, true);
    assert.equal(toolData(replay).reason, "changed");
    assert.deepEqual(seen.map((s) => `${s.method} ${s.path}`), [`GET /api/mcp-upstream/craft/${PROJECT}/gear`, `POST /api/mcp-upstream/craft/${PROJECT}/gear/preview`, `POST /api/mcp-upstream/craft/${PROJECT}/gear`, `POST /api/mcp-upstream/craft/${PROJECT}/gear`]);
    assert.ok(seen.every((s) => s.auth === "Bearer mcp_at_test" && s.key === null));
  } finally { network = null; }
});

// ── 6. Yardage range ─────────────────────────────────────────────────────────
const yardage = has("src/lib/ravelry/yardage.ts") ? await import("../src/lib/ravelry/yardage.ts") : null;
await test("Yardage range: \"437–722 yd\" when both exist and differ, one number otherwise; the low end only from a real range (numbers or a \"200 – 300 yards\" text)", () => {
  assert.ok(yardage, "src/lib/ravelry/yardage.ts exists");
  assert.equal(yardage.yardageRangeText(437, 722), "437–722 yd");
  assert.equal(yardage.yardageRangeText(1250, 2400), "1,250–2,400 yd");
  assert.equal(yardage.yardageRangeText(null, 722), "722 yd");
  assert.equal(yardage.yardageRangeText(722, 722), "722 yd");
  assert.equal(yardage.yardageRangeText(500, null), "500 yd");
  assert.equal(yardage.yardageRangeText(null, null), null);
  assert.equal(yardage.patternNeedsText(437, 722), "pattern needs 437–722 yd");
  assert.equal(yardage.patternYardsMin({ yardage: 437, yardage_max: 722 }), 437);
  assert.equal(yardage.patternYardsMin({ yardage: 722, yardage_max: 722 }), null);
  assert.equal(yardage.patternYardsMin({ yardage: 300, yardage_max: null }), null);
  assert.equal(yardage.patternYardsMin({ yardage_description: "200 – 300 yards" }), 200);
  assert.equal(yardage.patternYardsMin({ yardage_description: "1,200 to 1,800 yds" }), 1200);
  assert.equal(yardage.patternYardsMin({ yardage_description: "1 skein, 437 yards" }), null, "a lone number is not a range");
  assert.equal(yardage.patternYardsMin({ yardage_description: "400 - 600 meters" }), null);
  const plan = imp.buildImportPlan({ ...FX.project, packs: [{ yarn_name: "A" }, { yarn_name: "B" }] }, { ...FX.pattern, yardage: 437, yardage_max: 722 }, "testknitter");
  assert.deepEqual(plan.yarns.map((y) => [y.yards_needed, y.yards_needed_min]), [[722, 437], [null, null]]);
  const one = imp.buildImportPlan({ ...FX.project, packs: [{ yarn_name: "A" }] }, { ...FX.pattern, yardage: 437, yardage_max: null }, "testknitter");
  assert.deepEqual([one.yarns[0].yards_needed, one.yarns[0].yards_needed_min], [437, null]);
});
await test("Migration 078: additive only (one nullable column + CHECK), with a matching down; the generated types carry it", () => {
  const up = readFileSync(new URL("../supabase/migrations/078_craft_yarn_yards_min.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../supabase/rollbacks/078_craft_yarn_yards_min.down.sql", import.meta.url), "utf8");
  const sql = up.replace(/--[^\n]*/g, "");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS yards_needed_min NUMERIC\s+CONSTRAINT craft_yarns_yards_needed_min_check CHECK \(yards_needed_min IS NULL OR yards_needed_min >= 0\);/);
  // Fix round 1: plus one new table (single-use commits); still nothing dropped, updated or rewritten.
  const outsideTable = sql.slice(0, sql.indexOf("CREATE TABLE IF NOT EXISTS craft_gear_commits"));
  assert.doesNotMatch(outsideTable, /\bDROP\b|\bUPDATE\b|\bDELETE\b|NOT NULL|DEFAULT|CREATE (OR REPLACE )?FUNCTION|TRIGGER|POLICY|GRANT|REVOKE/i);
  assert.doesNotMatch(sql, /CREATE (OR REPLACE )?FUNCTION|CREATE TRIGGER|\bUPDATE craft|\bDELETE FROM|DROP TABLE|DROP COLUMN|ALTER COLUMN/i);
  assert.match(sql, /CONSTRAINT craft_gear_commits_token_key UNIQUE \(user_id, token\)/);
  assert.match(sql, /CONSTRAINT craft_gear_commits_rev_key UNIQUE \(user_id, project_id, base_rev\)/);
  assert.equal((sql.match(/CREATE POLICY "Users can (view|insert|update|delete) own craft_gear_commits"/g) ?? []).length, 4, "4-policy pattern");
  assert.match(sql, /GRANT SELECT, INSERT, DELETE ON craft_gear_commits TO authenticated, service_role;/);
  assert.match(down, /DROP TABLE IF EXISTS craft_gear_commits;/);
  assert.match(down, /DROP CONSTRAINT IF EXISTS craft_yarns_yards_needed_min_check/);
  assert.match(down, /DROP COLUMN IF EXISTS yards_needed_min/);
  const types = readFileSync(new URL("../src/types/supabase.generated.ts", import.meta.url), "utf8");
  const block = types.slice(types.indexOf("      craft_yarns: {"), types.indexOf("      focus_directives: {"));
  assert.equal((block.match(/yards_needed_min\??: number \| null/g) ?? []).length, 3, "Row, Insert, Update");
});

// ── 7. Screens ───────────────────────────────────────────────────────────────
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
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
const gearUi = has("src/components/craft/CraftGear.tsx") ? await import("../src/components/craft/CraftGear.tsx") : null;
const { buildCraftView } = await import("../src/lib/craft.ts");
await test("Card: \"pattern needs 437–722 yd\" with both numbers, one number otherwise; Edit on each yarn row and on the needles line, Add yarn", async () => {
  const facts = (extra) => ui.yarnFacts({ color: null, weight: null, skeins_on_hand: null, yards_per_skein: null, yards_needed: 722, ...extra });
  assert.equal(facts({ yards_needed_min: 437 }), "pattern needs 437–722 yd");
  assert.equal(facts({ yards_needed_min: null }), "pattern needs 722 yd");
  assert.equal(facts({}), "pattern needs 722 yd");
  const db = fakeDb({ craft_links: [{ id: "link-p", user_id: UID, project_id: PROJECT, part_id: null, kind: "ravelry", title: "Scarf", url: "https://www.ravelry.com/projects/testknitter/aaa-aaa-aaaaaaaa-aaaaa#id=900005", sort_order: 0, created_at: "2026-12-01T00:00:00Z" }] });
  const { loadCraftView } = await import("../src/lib/craft/loader.ts");
  setEnv(ENV);
  const view = await loadCraftView(db, UID, PROJECT);
  const link = view.ravelry.links[0];
  const html = renderToStaticMarkup(createElement(ui.RavelryCard, { state: view.ravelry, view, link, onImportAgain() {}, onUnlink() {}, onLink() {}, onEditGear() {} }));
  assert.match(html, /1350 Plum · lot 7H7749 · 2 skeins · 182 yd each · Worsted · pattern needs 437–722 yd/);
  assert.match(html, /aria-label="Edit yarn Sueño Worsted">Edit<\/button>/);
  assert.match(html, />Add yarn<\/button>/);
  assert.match(html, /aria-label="Edit the needles line">Edit<\/button>/);
  const without = renderToStaticMarkup(createElement(ui.RavelryCard, { state: view.ravelry, view, link, onImportAgain() {}, onUnlink() {}, onLink() {} }));
  assert.doesNotMatch(without, /Edit<\/button>/, "no Edit when the screen gives no handler");
  const { CraftScreen } = await import("../src/components/craft/CraftScreen.tsx");
  const screen = renderToStaticMarkup(createElement(CraftScreen, { view: { ...view, projects: [] } }));
  assert.match(screen, /<p>US 8 bamboo <button type="button" class="rv-go" aria-label="Edit the needles line">Edit<\/button><\/p>/, "the needles line under the name has Edit");
  const src = readFileSync(new URL("../src/components/craft/CraftScreen.tsx", import.meta.url), "utf8");
  assert.match(src, /label: "Yarn & tools", icon: "needle", onSelect: \(\) => showTab\("gear", true\)/, "the ⋯ menu opens the Yarn & tools tab on every craft screen (slice 2 Part C), where every Edit is");
});
await test("Needles & yarn sheet: the craft sheets' look, each row with Edit / Remove, what Save does before saving; Save is preview → commit with the preview's token", async () => {
  assert.ok(gearUi, "CraftGear.tsx exists");
  const initial = { project_id: PROJECT, project: "Scarf", needles: "US 8 bamboo", yarns: [
    { id: Y1, part_id: null, part: null, name: "My leftover", colour: null, lot: null, weight: null, skeins: null, yards_per_skein: null, yards_needed: null, yards_needed_min: null, pattern_needs: null, from_ravelry: false },
    { id: Y2, part_id: null, part: null, name: "Sueño Worsted", colour: "1350 Plum", lot: "7H7749", weight: "Worsted", skeins: 2, yards_per_skein: 182, yards_needed: 722, yards_needed_min: 437, pattern_needs: "pattern needs 437–722 yd", from_ravelry: true }] };
  const html = renderToStaticMarkup(createElement(gearUi.GearSheet, { projectId: PROJECT, focus: "yarn", initial, onClose() {}, onSaved() {} }));
  assert.match(html, /role="dialog" aria-label="Needles &amp; yarn"><div class="craft-sheet rv-sheet">/);
  assert.match(html, /id="gear-needles"[^>]*value="US 8 bamboo"/);
  assert.match(html, /Sueño Worsted<small class="rv-typed"> · from Ravelry<\/small>/);
  assert.match(html, /My leftover<small class="rv-typed"> · typed<\/small>/);
  assert.match(html, /1350 Plum · lot 7H7749 · Worsted · 2 skeins · 182 yd each · pattern needs 437–722 yd/);
  assert.match(html, /aria-label="Remove yarn My leftover">Remove<\/button>/);
  assert.doesNotMatch(html, /Claude|Anthropic/);
  // The words before Save are the server's own.
  assert.equal(gearUi.gearDraftSummary(initial, gearUi.yarnChange({ name: "Sueño Worsted", colour: "1350 Plum", lot: "7H7749", weight: "Worsted", skeins: "3", yards_per_skein: "182" }, initial.yarns[1])).text,
    "Changes yarn “Sueño Worsted”: skeins 2 → 3. This row came from Ravelry: Import again will replace it.");
  assert.deepEqual(gearUi.yarnChange({ name: "My leftover", colour: "", lot: "", weight: "dk", skeins: "", yards_per_skein: "" }, initial.yarns[0]), { kind: "yarn_edit", yarn_id: Y1, yarn: { weight: "dk" } });
  assert.equal(gearUi.gearDraftSummary(initial, { kind: "needles", needles: "US 8 bamboo" }).change, null, "no change: nothing to save");
  const posts = [];
  const fetcher = async (url, init) => { posts.push([url, JSON.parse(init.body)]); return new Response(JSON.stringify(url.endsWith("/preview") ? { token: "t".repeat(64) } : { saved: true, summary: "Done.", gear: initial, view: { project: { id: PROJECT } } }), { status: 200 }); };
  const out = await gearUi.saveGearChange(PROJECT, { kind: "needles", needles: "US 6" }, fetcher);
  assert.equal(out.ok, true);
  assert.deepEqual(posts.map(([u, b]) => [u, Object.keys(b).sort()]), [[`/api/craft/${PROJECT}/gear/preview`, ["change"]], [`/api/craft/${PROJECT}/gear`, ["change", "token"]]]);
  const refused = await gearUi.saveGearChange(PROJECT, { kind: "needles", needles: "US 6" }, async (url) => new Response(JSON.stringify(url.endsWith("/preview") ? { token: "x" } : { error: "The needles or yarn changed since the preview (or that preview was already used). Preview again.", reason: "changed" }), { status: url.endsWith("/preview") ? 200 : 409 }));
  assert.deepEqual(refused, { ok: false, error: "The needles or yarn changed since the preview (or that preview was already used). Preview again." });
  const dropped = await gearUi.saveGearChange(PROJECT, { kind: "needles", needles: "US 6" }, async () => { throw new TypeError("fetch failed"); });
  assert.deepEqual(dropped, { ok: false, error: "Not saved: the connection dropped. Try again." });
});
// ── 8. Fix round 1 (Fable P2-1/P2-2, Codex F1–F4, the small items) ──────────
await test("FR1-1 (Fable P2-1 / Codex F1): four commits of one yarn_add token at once → one 200, three 409 changed, exactly one new row", async () => {
  const db = fakeDb();
  const change = { kind: "yarn_add", yarn: { name: "Rios", skeins: 3 } };
  const p = await gearCall(db, "preview", { change });
  const replies = await Promise.all([1, 2, 3, 4].map(() => gearCall(db, "commit", { change, token: p.body.token })));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409, 409, 409]);
  assert.ok(replies.filter((r) => r.status === 409).every((r) => r.body.reason === "changed"));
  assert.equal(db.tables.craft_yarns.filter((y) => y.name === "Rios").length, 1);
  // Two different changes previewed from the same state and committed together: only one goes in (one per revision).
  const a = { kind: "yarn_add", yarn: { name: "A" } }, b = { kind: "yarn_add", yarn: { name: "B" } };
  const [pa, pb] = await Promise.all([gearCall(db, "preview", { change: a }), gearCall(db, "preview", { change: b })]);
  const both = await Promise.all([gearCall(db, "commit", { change: a, token: pa.body.token }), gearCall(db, "commit", { change: b, token: pb.body.token })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
});
await test("FR1-2 (Codex F2): a used token stays used when the state comes back (ABA): needles US 6 → back to the old line → replay refused; an add → remove → replay refused; a new preview of the same change still works", async () => {
  const db = fakeDb();
  const six = { kind: "needles", needles: "US 6" };
  const p1 = await gearCall(db, "preview", { change: six });
  assert.equal((await gearCall(db, "commit", { change: six, token: p1.body.token })).status, 200);
  const back = { kind: "needles", needles: "US 8 bamboo" };
  const p2 = await gearCall(db, "preview", { change: back });
  assert.equal((await gearCall(db, "commit", { change: back, token: p2.body.token })).status, 200);
  const replay = await gearCall(db, "commit", { change: six, token: p1.body.token });
  assert.deepEqual([replay.status, replay.body.reason, db.tables.craft_projects[0].gear], [409, "changed", "US 8 bamboo"]);
  const again = await gearCall(db, "preview", { change: six });
  assert.notEqual(again.body.token, p1.body.token, "the revision moved, so the same change has a new token");
  assert.equal((await gearCall(db, "commit", { change: six, token: again.body.token })).status, 200);
  const add = { kind: "yarn_add", yarn: { name: "Rios" } };
  const pa = await gearCall(db, "preview", { change: add });
  await gearCall(db, "commit", { change: add, token: pa.body.token });
  const rid = db.tables.craft_yarns.find((y) => y.name === "Rios").id;
  const pr = await gearCall(db, "preview", { change: { kind: "yarn_remove", yarn_id: rid } });
  const removed = await gearCall(db, "commit", { change: { kind: "yarn_remove", yarn_id: rid }, token: pr.body.token });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal((await gearCall(db, "commit", { change: add, token: pa.body.token })).status, 409);
  assert.equal(db.tables.craft_yarns.filter((y) => y.name === "Rios").length, 0);
});
await test("FR1-2b: a commit whose write is refused (compare-and-set lost) takes its record back, so nothing is left half-used", async () => {
  const db = fakeDb();
  const change = { kind: "needles", needles: "US 5" };
  const p = await gearCall(db, "preview", { change });
  db.hooks.beforeWrite = (table) => { if (table === "craft_projects") { db.tables.craft_projects[0].gear = "typed elsewhere"; db.hooks.beforeWrite = null; } };
  assert.equal((await gearCall(db, "commit", { change, token: p.body.token })).status, 409);
  assert.equal(db.tables.craft_gear_commits.length, 0);
});
await test("FR1-3 (Codex F3): a designer search sends the documented \"designs-by\" parameter (designers/show notes), never \"designer\"", async () => {
  setEnv(ENV); const fake = fakeRavelry(); withFake(fake);
  assert.equal((await readCall("patterns?designer=Tin%20Can%20Knits")).status, 200);
  assert.equal(fake.calls[0].search, "?designs-by=Tin+Can+Knits&page=1&page_size=10");
  assert.equal(fake.calls[0].query.has("designer"), false);
  const docs = "/Users/owner/dev/ravelry-docs/ravelry-api.txt";
  if (existsSync(docs)) assert.match(readFileSync(docs, "utf8"), /set the "designs-by" parameter to the\s+designer's name/);
});
await test("FR1-4 (Codex F4): a stash page with no paginator (as documented) says more is \"unknown\" when full, false when short; never a made-up last page", async () => {
  setEnv(ENV);
  const entries = (n) => Array.from({ length: n }, (_, i) => ({ ...FX2.stash_list.stash[0], id: 811000 + i, permalink: `s-${i}` }));
  for (const [n, size, expected] of [[10, 10, { pages: null, total: null, more: "unknown" }], [4, 10, { pages: null, total: null, more: false }], [2, 2, { pages: null, total: null, more: "unknown" }]]) {
    const fake = fakeRavelry({ fail: { "GET /people/testknitter/stash/list.json": () => new Response(JSON.stringify({ stash: entries(n) }), { status: 200 }) } }); withFake(fake);
    const r = await readCall(`stash?page_size=${size}`);
    assert.equal(r.status, 200);
    assert.deepEqual({ pages: r.body.pages, total: r.body.total, more: r.body.more }, expected, `${n} of ${size}`);
    if (expected.more === "unknown") assert.match(r.body.note, /ask for the next page/);
  }
  const fake = fakeRavelry(); withFake(fake);
  const withPaginator = await readCall("stash");
  assert.deepEqual([withPaginator.body.pages, withPaginator.body.total, withPaginator.body.more], [1, 2, false]);
  assert.equal(fmt.pagingOf({ paginator: { page: 2, page_count: 5, results: 50 } }, 2, 10, 10).more, true);
});
await test("FR1-5 (Fable P2-2): Edit on a row opens its form right under that row, scrolled into view with the cursor in the first field; no red line before Save is tried", async () => {
  const initial = { project_id: PROJECT, project: "Scarf", needles: "US 8 bamboo", yarns: [
    { id: Y1, part_id: null, part: null, name: "My leftover", colour: null, lot: null, weight: null, skeins: null, yards_per_skein: null, yards_needed: null, yards_needed_min: null, pattern_needs: null, from_ravelry: false },
    { id: Y2, part_id: null, part: null, name: "Sueño Worsted", colour: "1350 Plum", lot: "7H7749", weight: "Worsted", skeins: 2, yards_per_skein: 182, yards_needed: 722, yards_needed_min: 437, pattern_needs: "pattern needs 437–722 yd", from_ravelry: true }] };
  const html = renderToStaticMarkup(createElement(gearUi.GearSheet, { projectId: PROJECT, focus: { edit: Y1 }, initial, onClose() {}, onSaved() {} }));
  assert.doesNotMatch(html, /role="alert"/, "no alert before Save");
  assert.doesNotMatch(html, /Say which yarn fields change/);
  assert.match(html, /<p class="craft-sheet-hint">No change yet\.<\/p>/);
  const rowStart = html.indexOf("My leftover<small"), nextRow = html.indexOf("Sueño Worsted<small");
  const form = html.indexOf('<form aria-label="Edit yarn"');
  assert.ok(rowStart >= 0 && form > rowStart && form < nextRow, "the form sits under the row being edited, before the next row");
  assert.match(html, /id="gear-name"[^>]*value="My leftover"/);
  assert.doesNotMatch(html.slice(form, html.indexOf("</form>", form)), /<button type="submit"[^>]* disabled=""/, "Save can be tried (it then says what's wrong)");
  const src = readFileSync(new URL("../src/components/craft/CraftGear.tsx", import.meta.url), "utf8");
  assert.match(src, /formRef\.current\?\.scrollIntoView\?\.\(\{ block: "start", behavior: "smooth" \}\)/);
  assert.match(src, /firstFieldRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(src, /ref=\{key === "name" \? firstFieldRef : undefined\}/);
  assert.match(src, /if \(attempted\) return <p className="craft-sheet-error" role="alert">/);
});
await test("FR1 small: the sheet lists rows like the card (oldest first); a colour starting \"lot \" is refused plainly (never read back as a lot); an edit whose colour + lot run over 60 is a 400, not a 500", async () => {
  const db = fakeDb({ craft_yarns: [yarnRow("ffffffff-4444-4444-8444-444444444441", { name: "Old", created_at: "2026-11-01T00:00:00Z" }), yarnRow("00000000-4444-4444-8444-444444444442", { name: "New", created_at: "2026-12-01T00:00:00Z" })] });
  assert.deepEqual((await gearCall(db, "read")).body.yarns.map((y) => y.name), ["Old", "New"]);
  for (const change of [{ kind: "yarn_add", yarn: { name: "x", colour: "lot 7 red" } }, { kind: "yarn_edit", yarn_id: Y1, yarn: { colour: "Lot 7" } }]) {
    const r = await gearCall(fakeDb(), "preview", { change });
    assert.deepEqual([r.status, r.body.reason], [400, "bad_input"]);
    assert.match(r.body.error, /can't start with "lot "/);
  }
  const long = await gearCall(fakeDb(), "preview", { change: { kind: "yarn_edit", yarn_id: Y2, yarn: { lot: "L".repeat(50) } } });
  assert.deepEqual([long.status, long.body.reason], [400, "bad_input"]);
});
await test("FR1 small: craft_gear_edit takes yarn \"color\" as colour (never silently dropped); both spellings with different values are refused", async () => {
  const db = fakeDb();
  network = async (url, init) => {
    const u = new URL(url);
    const segments = u.pathname.replace(/^\/api\/mcp-upstream\//, "").split("/");
    const action = (init.method ?? "GET") === "GET" ? "read" : segments[3] === "preview" ? "preview" : "commit";
    return (await import("../src/lib/craft/http.ts")).craftGearRoute(gearReq(db, PROJECT, segments.slice(2).join("/"), init.method ?? "GET", init.body ? JSON.parse(init.body) : undefined, { source: "mcp_oauth" }), action, segments[1]);
  };
  try {
    const prev = await oauthCall("craft_gear_edit", { project_id: PROJECT, action: "preview", change: { kind: "yarn_edit", yarn_id: Y1, yarn: { color: "Teal" } } });
    assert.equal(prev.result.isError, undefined, prev.result.content[0].text);
    assert.match(toolData(prev).summary, /colour and lot “Grey”|colour and lot none → “Teal”/);
    const clash = await oauthCall("craft_gear_edit", { project_id: PROJECT, action: "preview", change: { kind: "yarn_edit", yarn_id: Y1, yarn: { color: "Teal", colour: "Red" } } });
    assert.equal(clash.result.isError, true);
    assert.match(clash.result.content[0].text, /colour and yarn\.color differ/);
  } finally { network = null; }
});

await test("Copy: no vendor or assistant product names in any new file; the read tools never name the legacy key", () => {
  for (const file of ["src/lib/ravelry/read.ts", "src/lib/ravelry/read-format.ts", "src/lib/ravelry/yardage.ts", "src/lib/craft/gear.ts", "src/lib/craft/gear-service.ts", "src/components/craft/CraftGear.tsx", "src/app/api/ravelry/[...path]/route.ts", "supabase/migrations/078_craft_yarn_yards_min.sql"]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /Claude|Anthropic|ChatGPT|OpenAI/, file);
  }
  const route = readFileSync(new URL("../src/app/api/mcp/route.ts", import.meta.url), "utf8");
  const block = route.slice(route.indexOf("// ── RAVELRY READS"), route.indexOf("// ── PACE TRACKING"));
  assert.doesNotMatch(block, /MISSION_CONTROL_API_KEY|X-Mission-Control-Key/i);
  assert.equal(strayFetches.length, 0, `stray network calls: ${strayFetches.join(", ")}`);
});

console.log(`Ravelry 2a: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
