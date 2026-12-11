// Offline tests for the launch metrics clients, sync, alerts, page model and
// seed import (src/lib/launch-metrics/*). No network: every outbound call goes
// to a fake fetch that records what it was sent. No database.
//
//   npm run test:launch-metrics

import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { readFileSync } from "node:fs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/launch-metrics/${name}`, import.meta.url), "utf8"));

const http = await import("../src/lib/launch-metrics/http.ts");
const appDb = await import("../src/lib/launch-metrics/app-db.ts");
const web = await import("../src/lib/launch-metrics/vercel-analytics.ts");
const gsc = await import("../src/lib/launch-metrics/search-console.ts");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}`);
    console.log(String(error?.stack ?? error).split("\n").slice(0, 6).map((l) => `    ${l}`).join("\n"));
  }
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** routes: [{ match: (url, init) => bool, reply: (url, init) => Response | throws }] */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    for (const route of routes) {
      if (route.match(url, init)) return route.reply(url, init);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  fn.calls = calls;
  return fn;
}

async function rejectsWithCode(promiseOrFn, code) {
  try {
    await (typeof promiseOrFn === "function" ? promiseOrFn() : promiseOrFn);
  } catch (error) {
    assert.equal(error?.name, "LaunchSourceError", `expected LaunchSourceError, got ${error}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected code ${code}, nothing thrown`);
}

const NOW = new Date("2026-10-27T19:30:00Z"); // 3:30 PM ET Tue 10/27
const APP_DB_URL = "https://abcdefghijklmnopqrst.supabase.co/functions/v1/launch-metrics";
const APP_DB_TOKEN = "t".repeat(48);

// ─── http helper ──────────────────────────────────────────────────────────

await test("http: refuses non-https, other hosts, ports and userinfo before any call", async () => {
  const fetchImpl = fakeFetch([]);
  for (const url of [
    "http://api.vercel.com/x",
    "https://api.vercel.com.evil.test/x",
    "https://evil.test/api.vercel.com",
    "https://api.vercel.com:8443/x",
    "https://user:pw@api.vercel.com/x",
    "not a url",
  ]) {
    await rejectsWithCode(http.fetchJson(fetchImpl, { url, allowedHosts: ["api.vercel.com"] }), url === "not a url" ? "bad_url" : "host_not_allowed");
  }
  assert.equal(fetchImpl.calls.length, 0);
});

await test("http: refuses redirects, sets no-store and a timeout signal", async () => {
  const fetchImpl = fakeFetch([{ match: () => true, reply: () => jsonResponse({ ok: 1 }) }]);
  await http.fetchJson(fetchImpl, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"] });
  const init = fetchImpl.calls[0].init;
  assert.equal(init.redirect, "error");
  assert.equal(init.cache, "no-store");
  assert.ok(init.signal instanceof AbortSignal);
  const redirecting = fakeFetch([{ match: () => true, reply: () => new Response(null, { status: 302, headers: { location: "https://evil.test/" } }) }]);
  await rejectsWithCode(http.fetchJson(redirecting, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"] }), "redirect_refused");
});

await test("http: errors carry a code only, never the body or the token", async () => {
  const secretBody = "SECRET-BODY Bearer abc123 user@example.com";
  const fetchImpl = fakeFetch([{ match: () => true, reply: () => new Response(secretBody, { status: 401 }) }]);
  const error = await rejectsWithCode(
    http.fetchJson(fetchImpl, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"], headers: { Authorization: "Bearer abc123" } }),
    "http_401"
  );
  assert.equal(error.message, "http_401");
  assert.ok(!JSON.stringify({ m: error.message, s: String(error.stack) }).includes("SECRET-BODY"));
  assert.ok(!String(error.stack).includes("abc123"));
});

await test("http: network error, timeout, bad JSON and oversize bodies map to codes", async () => {
  const network = fakeFetch([{ match: () => true, reply: () => { throw new TypeError("fetch failed: connect ECONNREFUSED secret-host"); } }]);
  await rejectsWithCode(http.fetchJson(network, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"] }), "network");
  const timeout = fakeFetch([{ match: () => true, reply: () => { throw new DOMException("timed out", "TimeoutError"); } }]);
  await rejectsWithCode(http.fetchJson(timeout, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"] }), "timeout");
  const badJson = fakeFetch([{ match: () => true, reply: () => new Response("<html>", { status: 200 }) }]);
  await rejectsWithCode(http.fetchJson(badJson, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"] }), "bad_json");
  const big = fakeFetch([{ match: () => true, reply: () => new Response("x".repeat(5000), { status: 200 }) }]);
  await rejectsWithCode(http.fetchJson(big, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"], maxBytes: 1000 }), "too_large");
  const declared = fakeFetch([{ match: () => true, reply: () => new Response("{}", { status: 200, headers: { "content-length": "99999999" } }) }]);
  await rejectsWithCode(http.fetchJson(declared, { url: "https://api.vercel.com/x", allowedHosts: ["api.vercel.com"], maxBytes: 1000 }), "too_large");
});

await test("http: an odd code is normalised, and errorCode() never echoes a foreign message", () => {
  assert.equal(new http.LaunchSourceError("Bearer abc 123").code, "error");
  assert.equal(http.errorCode(new Error("db password=hunter2")), "error");
  assert.equal(http.errorCode(new http.LaunchSourceError("http_500")), "http_500");
});

// ─── app database (Grocery launch-metrics function) ───────────────────────

await test("app db: the REAL Grocery reply (schema_version 1) validates and every count it sends is kept", () => {
  const raw = fixture("app-db-summary.json");
  const summary = appDb.validateAppDbSummary(raw, NOW);
  assert.equal(summary.schema_version, 1);
  assert.equal(summary.release_at, "2026-10-21T17:42:00.000Z");
  assert.equal(summary.as_of_date_et, "2026-10-27");
  assert.equal(summary.generated_at, "2026-10-27T19:00:00.123Z");
  // Every count key the Grocery function sends survives (nothing silently dropped).
  assert.deepEqual(Object.keys(summary.totals).sort(), Object.keys(raw.totals).sort());
  assert.deepEqual(summary.totals, raw.totals);
  assert.equal(summary.daily.length, 7);
  for (const [index, day] of summary.daily.entries()) assert.deepEqual(day, raw.daily[index]);
  assert.deepEqual(Object.keys(summary).sort(), ["as_of_date_et", "daily", "generated_at", "release_at", "schema_version", "totals"]);
});

await test("app db: the contract key lists match the Grocery contract exactly", () => {
  // The newest Grocery reply (with the household activity keys of migration 20261102120000).
  const raw = fixture("app-db-summary-activity.json");
  // The 1.0.3 reminder keys come on top (their own fixture, below), so they are left out of this comparison.
  const reminderTotals = new Set(appDb.APP_DB_REMINDER_TOTALS);
  const reminderDaily = new Set(appDb.APP_DB_REMINDER_DAILY);
  assert.deepEqual([...appDb.APP_DB_TOTAL_REQUIRED, ...appDb.APP_DB_TOTAL_OPTIONAL].filter((k) => !reminderTotals.has(k)).sort(), Object.keys(raw.totals).sort());
  assert.deepEqual([...appDb.APP_DB_DAILY_REQUIRED, ...appDb.APP_DB_DAILY_OPTIONAL].filter((k) => !reminderDaily.has(k)).sort(), Object.keys(raw.daily[0]).filter((k) => k !== "date").sort());
  // The older reply's keys are all still accepted (the function before that migration).
  const older = fixture("app-db-summary.json");
  for (const key of Object.keys(older.totals)) assert.ok([...appDb.APP_DB_TOTAL_REQUIRED, ...appDb.APP_DB_TOTAL_OPTIONAL].includes(key), key);
});

await test("app db: an accounts list, an id, an email or a name anywhere refuses the whole reply", () => {
  const base = fixture("app-db-summary.json");
  const cases = [
    { ...base, accounts: [{ short_id: "0a1b2c3d", sign_in: "Apple" }] },
    { ...base, accounts: [] },
    { ...base, totals: { ...base.totals, user_ids: ["0a1b2c3d"] } },
    { ...base, daily: [{ ...base.daily[0], id: "0a1b2c3d" }] },
    { ...base, daily: [{ ...base.daily[0], note: "someone@example.com" }] },
    { ...base, totals: { ...base.totals, latest_signup: "0a1b2c3d" } },
    { ...base, extra: "0a1b2c3d" },
    { ...base, display_name: "Pat" },
    { ...base, name: 3 },
    { ...base, daily: [{ ...base.daily[0], email: "a@b.c" }] },
    // The two strings the contract allows carry only a timestamp / an ET date.
    { ...base, release_at: "0a1b2c3d" },
    { ...base, release_at: "someone@example.com" },
    { ...base, release_at: "2026-10-21T17:42:00+00:00 0a1b2c3d" },
    { ...base, as_of_date_et: "0a1b2c3d" },
    { ...base, as_of_date_et: "2026-10-27 Pat" },
    { ...base, generated_at: "Pat" },
    { ...base, schema_version: "1" },
  ];
  for (const raw of cases) {
    assert.throws(() => appDb.validateAppDbSummary(raw, NOW), (error) => error.code === "app_db_not_counts", JSON.stringify(raw).slice(0, 160));
  }
});

await test("app db: wrong shapes are refused (version, missing totals, non-integers, negatives, bad or repeated dates)", () => {
  const base = fixture("app-db-summary.json");
  const noRealUsers = { ...base.totals };
  delete noRealUsers.real_users;
  const noVersion = { ...base };
  delete noVersion.schema_version;
  const noRelease = { ...base };
  delete noRelease.release_at;
  const noAsOf = { ...base };
  delete noAsOf.as_of_date_et;
  const cases = [
    null,
    [],
    noVersion,
    { ...base, schema_version: 2 },
    { ...base, schema_version: 0 },
    noRelease,
    noAsOf,
    { ...base, release_at: 5 },
    { ...base, as_of_date_et: "2026-02-30" },
    { ...base, as_of_date_et: "2026-12-01" },
    { ...base, release_at: "2026-13-40T99:00:00Z" },
    { ...base, totals: noRealUsers },
    { ...base, totals: { ...base.totals, real_users: 1.5 } },
    { ...base, totals: { ...base.totals, real_users: -1 } },
    { ...base, totals: { ...base.totals, deleted_accounts: -1 } },
    { ...base, totals: { ...base.totals, real_users: "2" } },
    { ...base, daily: "none" },
    { ...base, daily: [{ ...base.daily[0], date: "2026-02-30" }] },
    { ...base, daily: [base.daily[0], base.daily[0]] },
    { ...base, daily: [{ ...base.daily[0], date: "2026-12-01" }] },
    { ...base, daily: [{ date: "2026-10-26", signups_real: 1 }] },
  ];
  for (const raw of cases) {
    assert.throws(() => appDb.validateAppDbSummary(raw, NOW), (error) => ["app_db_shape", "app_db_not_counts"].includes(error.code), JSON.stringify(raw)?.slice(0, 160));
  }
  // Wrong version and a missing field are shape errors, not "not counts".
  for (const raw of [noVersion, { ...base, schema_version: 2 }, noRelease, noAsOf]) {
    assert.throws(() => appDb.validateAppDbSummary(raw, NOW), (error) => error.code === "app_db_shape");
  }
});

await test("app db: years of daily rows are fine (no refusals from mid-2029 on)", async () => {
  const { dateRange } = await import("../src/lib/launch-metrics/dates.ts");
  const base = fixture("app-db-summary.json");
  const later = new Date("2031-06-01T16:00:00Z");
  const days = dateRange("2026-10-21", "2031-06-01");
  assert.ok(days.length > 1000);
  const raw = { ...base, as_of_date_et: "2031-06-01", daily: days.map((date) => ({ ...base.daily[0], date })) };
  assert.equal(appDb.validateAppDbSummary(raw, later).daily.length, days.length);
});

await test("app db: unknown count fields are dropped; only `date` is the date key", () => {
  const base = fixture("app-db-summary.json");
  const summary = appDb.validateAppDbSummary(
    { ...base, totals: { ...base.totals, households_total: 7 }, daily: [{ ...base.daily[5], future_count: 3 }] },
    NOW
  );
  assert.equal("households_total" in summary.totals, false);
  assert.deepEqual(summary.daily, [base.daily[5]]);
  assert.throws(() => appDb.validateAppDbSummary({ ...base, daily: [{ ...base.daily[5], date: undefined, day: "2026-10-26" }] }, NOW), (error) => error.code === "app_db_shape");
});

await test("app db: `date` is allowed only in daily rows; a `date` (or any other string) in totals is refused", () => {
  const base = fixture("app-db-summary.json");
  for (const value of ["synthetic-person@example.test", "0a1b2c3d", "2026-10-26", ""]) {
    assert.throws(
      () => appDb.validateAppDbSummary({ ...base, totals: { ...base.totals, date: value } }, NOW),
      (error) => error.code === "app_db_not_counts",
      `totals.date = ${JSON.stringify(value)}`
    );
  }
  for (const key of ["Date", "day", "note"]) {
    assert.throws(() => appDb.validateAppDbSummary({ ...base, totals: { ...base.totals, [key]: "2026-10-26" } }, NOW), (error) => error.code === "app_db_not_counts", key);
    assert.throws(() => appDb.validateAppDbSummary({ ...base, daily: [{ ...base.daily[5], [key]: "2026-10-26" }] }, NOW), (error) => error.code === "app_db_not_counts", key);
  }
  // Each daily row's own `date` still works, and null under an unknown key is still just dropped.
  const summary = appDb.validateAppDbSummary({ ...base, totals: { ...base.totals, date: null } }, NOW);
  assert.equal("date" in summary.totals, false);
  assert.deepEqual(summary.daily, base.daily);
});

await test("app db: one count ceiling, 10,000,000 (APP_DB_MAX_COUNT, paired with Grocery MAX_COUNT), inclusive", () => {
  const base = fixture("app-db-summary.json");
  assert.equal(appDb.APP_DB_MAX_COUNT, 10_000_000);
  const atCeiling = appDb.validateAppDbSummary(
    { ...base, totals: { ...base.totals, real_users: 10_000_000, deleted_accounts: 10_000_000 }, daily: [{ ...base.daily[5], signups_real: 10_000_000, signups_family: 10_000_000 }] },
    NOW
  );
  assert.equal(atCeiling.totals.real_users, 10_000_000);
  assert.equal(atCeiling.daily[0].signups_real, 10_000_000);
  for (const raw of [
    { ...base, totals: { ...base.totals, real_users: 10_000_001 } },
    { ...base, totals: { ...base.totals, deleted_accounts: 10_000_001 } },
    { ...base, totals: { ...base.totals, plus_paid: Number.MAX_SAFE_INTEGER } },
    { ...base, daily: [{ ...base.daily[5], signups_real: 10_000_001 }] },
    { ...base, daily: [{ ...base.daily[5], signups_internal: 10_000_001 }] },
  ]) {
    assert.throws(() => appDb.validateAppDbSummary(raw, NOW), (error) => error.code === "app_db_shape");
  }
});

await test("app db: rows are daily sign-ups (ET days, deleted and internal too) plus as-of totals", () => {
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary.json"), NOW);
  const rows = appDb.appDbDailyRows(summary, "2026-10-27");
  const find = (date, metric) => rows.find((r) => r.metric_date === date && r.metric === metric)?.value;
  assert.equal(find("2026-10-26", "signups_real"), 2);
  assert.equal(find("2026-10-26", "signups_unconfirmed"), 1);
  assert.equal(find("2026-10-23", "signups_family"), 2);
  assert.equal(find("2026-10-25", "signups_deleted"), 1);
  assert.equal(find("2026-10-25", "signups_internal"), 0);
  assert.equal(find("2026-10-27", "total_real_users"), 2);
  assert.equal(find("2026-10-27", "total_deleted_accounts"), 1);
  assert.equal(find("2026-10-27", "total_real_households"), 2);
  assert.equal(find("2026-10-27", "total_internal_accounts"), 0);
  assert.equal(find("2026-10-27", "total_plus_comp"), 3);
  assert.ok(rows.every((r) => r.source === "app_db" && r.dimension === "" && /^[a-z][a-z0-9_]{0,59}$/.test(r.metric)));
});

await test("app db: fetch sends the bearer token to the one function URL only", async () => {
  const fetchImpl = fakeFetch([{ match: (url) => url === APP_DB_URL, reply: () => jsonResponse(fixture("app-db-summary.json")) }]);
  const summary = await appDb.fetchAppDbSummary({ url: APP_DB_URL, token: APP_DB_TOKEN }, fetchImpl, NOW);
  assert.equal(summary.totals.real_users, 2);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].init.method, "GET");
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${APP_DB_TOKEN}`);
});

await test("app db: any other URL or a weak token is refused before a call", async () => {
  const fetchImpl = fakeFetch([]);
  for (const url of [
    "http://abcdefghijklmnopqrst.supabase.co/functions/v1/launch-metrics",
    "https://abcdefghijklmnopqrst.supabase.co/functions/v1/other",
    "https://abcdefghijklmnopqrst.supabase.co/functions/v1/launch-metrics?x=1",
    "https://evil.test/functions/v1/launch-metrics",
    "https://abcdefghijklmnopqrst.supabase.co.evil.test/functions/v1/launch-metrics",
    "https://abcdefghijklmnopqrst.supabase.co:444/functions/v1/launch-metrics",
    "https://u:p@abcdefghijklmnopqrst.supabase.co/functions/v1/launch-metrics",
  ]) {
    await rejectsWithCode(appDb.fetchAppDbSummary({ url, token: APP_DB_TOKEN }, fetchImpl, NOW), "app_db_bad_url");
  }
  await rejectsWithCode(appDb.fetchAppDbSummary({ url: APP_DB_URL, token: "short" }, fetchImpl, NOW), "app_db_bad_token");
  assert.equal(fetchImpl.calls.length, 0);
});

await test("app db: a 401 from the function is http_401", async () => {
  const fetchImpl = fakeFetch([{ match: () => true, reply: () => jsonResponse({ error: "unauthorized" }, 401) }]);
  await rejectsWithCode(appDb.fetchAppDbSummary({ url: APP_DB_URL, token: APP_DB_TOKEN }, fetchImpl, NOW), "http_401");
});

// ─── website (Vercel Web Analytics) ───────────────────────────────────────

const WEB_CONFIG = { token: "vercel_token_fixture_0123456789", projectId: "prj_menuandmarket", teamId: "team_brent", tokenExpires: "2027-10-27" };

function vercelFetch() {
  return fakeFetch([
    {
      match: (url) => url.includes("/visits/aggregate") && url.includes("referrerHostname"),
      reply: () => jsonResponse(fixture("vercel-visits-by-referrer.json")),
    },
    { match: (url) => url.includes("/visits/aggregate"), reply: () => jsonResponse(fixture("vercel-visits-by-day.json")) },
    { match: (url) => url.includes("/events/aggregate"), reply: () => jsonResponse(fixture("vercel-events-placement.json")) },
  ]);
}

await test("web: three GETs to api.vercel.com with the documented parameters", async () => {
  const fetchImpl = vercelFetch();
  const result = await web.fetchWebMetrics(WEB_CONFIG, fetchImpl, "2026-10-27");
  assert.equal(fetchImpl.calls.length, 3);
  const urls = fetchImpl.calls.map((c) => new URL(c.url));
  assert.ok(urls.every((u) => u.hostname === "api.vercel.com" && u.protocol === "https:"));
  assert.deepEqual(urls.map((u) => u.pathname), [
    "/v1/query/web-analytics/visits/aggregate",
    "/v1/query/web-analytics/visits/aggregate",
    "/v1/query/web-analytics/events/aggregate",
  ]);
  assert.deepEqual(urls[0].searchParams.getAll("by"), ["day"]);
  assert.deepEqual(urls[1].searchParams.getAll("by"), ["day", "referrerHostname"]);
  assert.deepEqual(urls[2].searchParams.getAll("by"), ["day", "eventData/placement"]);
  assert.equal(urls[2].searchParams.get("filter"), "eventName eq 'App Store tap'");
  assert.ok(urls.every((u) => u.searchParams.get("projectId") === "prj_menuandmarket" && u.searchParams.get("teamId") === "team_brent"));
  assert.equal(urls[0].searchParams.get("since"), "2026-10-21");
  assert.equal(urls[0].searchParams.get("until"), "2026-10-27");
  assert.equal(urls[1].searchParams.get("since"), "2026-10-21");
  assert.ok(fetchImpl.calls.every((c) => c.init.headers.Authorization === `Bearer ${WEB_CONFIG.token}`));
  assert.equal(result.since, "2026-10-21");
});

await test("web: windows roll forward (45 days of totals, 7 days of breakdowns), never before release", async () => {
  const fetchImpl = vercelFetch();
  await web.fetchWebMetrics(WEB_CONFIG, fetchImpl, "2027-01-15");
  const urls = fetchImpl.calls.map((c) => new URL(c.url));
  assert.equal(urls[0].searchParams.get("since"), "2026-12-01");
  assert.equal(urls[1].searchParams.get("since"), "2027-01-08");
  assert.equal(urls[2].searchParams.get("since"), "2027-01-08");
});

await test("web: rows are UTC days; visitor and user ids in a row are never read", async () => {
  const { rows } = await web.fetchWebMetrics(WEB_CONFIG, vercelFetch(), "2026-10-27");
  const get = (date, metric, dimension) => rows.find((r) => r.metric_date === date && r.metric === metric && r.dimension === dimension)?.value;
  assert.equal(get("2026-10-26", "pageviews", ""), 58);
  assert.equal(get("2026-10-26", "visitors", ""), 31);
  assert.equal(get("2026-10-26", "pageviews", "referrer:www.reddit.com"), 30);
  assert.equal(get("2026-10-26", "pageviews", "referrer:(direct)"), 20);
  assert.equal(get("2026-10-26", "pageviews", "referrer:others"), 8);
  assert.equal(get("2026-10-27", "pageviews", "referrer:www.google.com"), 12);
  assert.equal(get("2026-10-26", "app_store_taps", "placement:site-hero"), 4);
  assert.equal(get("2026-10-26", "app_store_taps", ""), 5);
  assert.equal(get("2026-10-27", "app_store_taps", ""), 2);
  const text = JSON.stringify(rows);
  assert.ok(!text.includes("should-never-be-read"));
});

await test("web: malformed replies are web_shape; an expired token is http_403", async () => {
  for (const body of [{}, { data: "x" }, { data: [{ pageviews: 1 }] }, { data: [{ timestamp: "nope", pageviews: 1 }] }, { data: [{ timestamp: "2026-10-26T00:00:00Z", pageviews: -1 }] }]) {
    const fetchImpl = fakeFetch([{ match: () => true, reply: () => jsonResponse(body) }]);
    await rejectsWithCode(web.fetchWebMetrics(WEB_CONFIG, fetchImpl, "2026-10-27"), "web_shape");
  }
  const expired = fakeFetch([{ match: () => true, reply: () => jsonResponse({ error: { code: "forbidden" } }, 403) }]);
  await rejectsWithCode(web.fetchWebMetrics(WEB_CONFIG, expired, "2026-10-27"), "http_403");
});

await test("web: a project or team id that could change the query is refused before a call", async () => {
  const fetchImpl = fakeFetch([]);
  await rejectsWithCode(web.fetchWebMetrics({ ...WEB_CONFIG, projectId: "prj&teamId=other" }, fetchImpl, "2026-10-27"), "web_bad_config");
  await rejectsWithCode(web.fetchWebMetrics({ ...WEB_CONFIG, teamId: "../x" }, fetchImpl, "2026-10-27"), "web_bad_config");
  await rejectsWithCode(web.fetchWebMetrics({ ...WEB_CONFIG, token: "short" }, fetchImpl, "2026-10-27"), "web_bad_token");
  assert.equal(fetchImpl.calls.length, 0);
});

await test("web: dimension values are cleaned (control characters, length)", () => {
  assert.equal(web.cleanDimensionValue("a\u0000b\nc", "x"), "abc");
  assert.equal(web.cleanDimensionValue("   ", "(direct)"), "(direct)");
  assert.equal(web.cleanDimensionValue(42, "(none)"), "(none)");
  assert.equal(web.cleanDimensionValue("y".repeat(500), "x").length, 120);
});

await test("web: config reads env names and ignores a malformed expiry date", () => {
  assert.equal(web.readVercelAnalyticsConfig({}), null);
  const config = web.readVercelAnalyticsConfig({ VERCEL_ANALYTICS_TOKEN: " tok ", VERCEL_ANALYTICS_PROJECT_ID: "prj_1", VERCEL_ANALYTICS_TOKEN_EXPIRES: "next year" });
  assert.deepEqual(config, { token: "tok", projectId: "prj_1", teamId: null, tokenExpires: null });
});

// ─── Search Console ───────────────────────────────────────────────────────

const { privateKey: RSA_PRIVATE, publicKey: RSA_PUBLIC } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const RSA_PEM = RSA_PRIVATE.export({ type: "pkcs8", format: "pem" });
const GSC_CONFIG = {
  clientEmail: "launch-metrics@menuandmarket-123456.iam.gserviceaccount.com",
  privateKeyPem: RSA_PEM,
  siteUrl: "sc-domain:menuandmarket.com",
};

function gscFetch(overrides = {}) {
  return fakeFetch([
    { match: (url) => url === "https://oauth2.googleapis.com/token", reply: overrides.token ?? (() => jsonResponse(fixture("gsc-token.json"))) },
    {
      match: (url) => url.startsWith("https://searchconsole.googleapis.com/"),
      reply: (url, init) => {
        const dims = JSON.parse(init.body).dimensions[0];
        if (overrides[dims]) return overrides[dims](url, init);
        return jsonResponse(fixture(`gsc-query-${dims}.json`));
      },
    },
  ]);
}

function decodeJwt(jwt) {
  const [h, c, s] = jwt.split(".");
  return { header: JSON.parse(Buffer.from(h, "base64url")), claims: JSON.parse(Buffer.from(c, "base64url")), signingInput: `${h}.${c}`, signature: Buffer.from(s, "base64url") };
}

await test("gsc: the assertion is RS256, read-only scope, Google's audience, 10-minute life, and verifies", () => {
  const jwt = gsc.signServiceAccountJwt(GSC_CONFIG, 1_800_000_000);
  const { header, claims, signingInput, signature } = decodeJwt(jwt);
  assert.deepEqual(header, { alg: "RS256", typ: "JWT" });
  assert.deepEqual(claims, {
    iss: GSC_CONFIG.clientEmail,
    scope: "https://www.googleapis.com/auth/webmasters.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: 1_800_000_000,
    exp: 1_800_000_600,
  });
  const verifier = createVerify("RSA-SHA256");
  verifier.update(signingInput);
  assert.ok(verifier.verify(RSA_PUBLIC, signature));
});

await test("gsc: a key pasted with literal \\n works; a non-RSA or broken key is gsc_bad_key; a non-service-account email is refused", () => {
  const escaped = RSA_PEM.replace(/\n/g, "\\n");
  assert.ok(gsc.signServiceAccountJwt({ ...GSC_CONFIG, privateKeyPem: escaped }, 1).split(".").length === 3);
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  assert.throws(() => gsc.signServiceAccountJwt({ ...GSC_CONFIG, privateKeyPem: ec }, 1), (e) => e.code === "gsc_bad_key");
  assert.throws(() => gsc.signServiceAccountJwt({ ...GSC_CONFIG, privateKeyPem: "-----BEGIN PRIVATE KEY-----\nnope\n-----END PRIVATE KEY-----" }, 1), (e) => e.code === "gsc_bad_key");
  assert.throws(() => gsc.signServiceAccountJwt({ ...GSC_CONFIG, clientEmail: "brent@gmail.com" }, 1), (e) => e.code === "gsc_bad_email");
});

await test("gsc: token exchange then three queries, only to Google's two hosts, token never in a URL", async () => {
  const fetchImpl = gscFetch();
  const result = await gsc.fetchSearchConsoleMetrics(GSC_CONFIG, fetchImpl, NOW);
  assert.equal(fetchImpl.calls.length, 4);
  const [tokenCall, ...queryCalls] = fetchImpl.calls;
  assert.equal(tokenCall.init.method, "POST");
  const form = new URLSearchParams(tokenCall.init.body);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  assert.equal(decodeJwt(form.get("assertion")).claims.iss, GSC_CONFIG.clientEmail);
  for (const call of queryCalls) {
    assert.equal(call.url, "https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Amenuandmarket.com/searchAnalytics/query");
    assert.equal(call.init.headers.Authorization, "Bearer ya29.fixture-access-token-not-real");
    assert.equal(call.init.redirect, "error");
  }
  assert.deepEqual(queryCalls.map((c) => JSON.parse(c.init.body).dimensions), [["date"], ["query"], ["page"]]);
  const body = JSON.parse(queryCalls[0].init.body);
  assert.equal(body.startDate, "2026-10-21");
  assert.equal(body.endDate, "2026-10-27");
  assert.equal(body.type, "web");
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes("ya29")));
  assert.ok(!JSON.stringify(result).includes("ya29"));
  assert.ok(!JSON.stringify(result).includes("PRIVATE KEY"));
});

await test("gsc: daily clicks/impressions/position rows and aggregated top lists (own site paths only)", async () => {
  const result = await gsc.fetchSearchConsoleMetrics(GSC_CONFIG, gscFetch(), NOW);
  const get = (date, metric) => result.rows.find((r) => r.metric_date === date && r.metric === metric)?.value;
  assert.equal(get("2026-10-26", "clicks"), 5);
  assert.equal(get("2026-10-26", "impressions"), 61);
  assert.equal(get("2026-10-25", "position"), 12.25);
  assert.equal(result.topLists.top_queries[0].label, "menu and market app");
  assert.deepEqual(result.topLists.top_pages.map((p) => p.label), ["/", "/privacy"]);
  assert.ok(result.topLists.top_queries.length <= 10);
});

await test("gsc: the token step names itself on failure; odd replies are gsc_shape", async () => {
  await rejectsWithCode(gsc.fetchSearchConsoleMetrics(GSC_CONFIG, gscFetch({ token: () => jsonResponse({ error: "invalid_grant" }, 400) }), NOW), "gsc_token_http_400");
  await rejectsWithCode(gsc.fetchSearchConsoleMetrics(GSC_CONFIG, gscFetch({ token: () => jsonResponse({ access_token: "has spaces in it ok?" }) }), NOW), "gsc_token_shape");
  await rejectsWithCode(gsc.fetchSearchConsoleMetrics(GSC_CONFIG, gscFetch({ date: () => jsonResponse({ rows: [{ keys: ["2026-10-26", "x"], clicks: 1 }] }) }), NOW), "gsc_shape");
  await rejectsWithCode(gsc.fetchSearchConsoleMetrics(GSC_CONFIG, gscFetch({ date: () => jsonResponse({ rows: [{ keys: ["2025-01-01"], clicks: 1 }] }) }), NOW), "gsc_shape");
  await rejectsWithCode(gsc.fetchSearchConsoleMetrics(GSC_CONFIG, gscFetch({ query: () => jsonResponse({ error: { code: 403 } }, 403) }), NOW), "http_403");
  const quiet = await gsc.fetchSearchConsoleMetrics(GSC_CONFIG, gscFetch({ date: () => jsonResponse({ responseAggregationType: "byProperty" }) }), NOW);
  assert.deepEqual(quiet.rows, []);
});

await test("gsc: site property must be sc-domain:<host> or https://<host>/", () => {
  assert.equal(gsc.siteHost("sc-domain:menuandmarket.com"), "menuandmarket.com");
  assert.equal(gsc.siteHost("https://menuandmarket.com/"), "menuandmarket.com");
  for (const bad of ["menuandmarket.com", "http://menuandmarket.com/", "https://menuandmarket.com/path/", "sc-domain:", "sc-domain:../x"]) {
    assert.throws(() => gsc.siteHost(bad), (e) => e.code === "gsc_bad_site");
  }
});

await test("gsc: config needs all three env values", () => {
  assert.equal(gsc.readSearchConsoleConfig({ GSC_CLIENT_EMAIL: "a", GSC_SITE_URL: "b" }), null);
  assert.ok(gsc.readSearchConsoleConfig({ GSC_CLIENT_EMAIL: "a", GSC_PRIVATE_KEY: "k", GSC_SITE_URL: "b" }));
});

// ─── sync run, run log, alerts (decision 6), stale rules, route guards ────

const sync = await import("../src/lib/launch-metrics/sync.ts");
const alerts = await import("../src/lib/launch-metrics/alerts.ts");
const stale = await import("../src/lib/launch-metrics/stale.ts");
const guards = await import("../src/lib/launch-metrics/route-guards.ts");
const storeLib = await import("../src/lib/launch-metrics/store.ts");

function memoryStore() {
  const state = { runs: [], daily: new Map(), snapshots: new Map(), tasks: [], comments: [], seq: 0, failUpsert: false };
  const store = {
    state,
    async recentRuns(limit) {
      return [...state.runs].sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, limit).map((r) => ({ ...r, sources: { ...r.sources } }));
    },
    async insertRun(run) {
      const id = `run-${++state.seq}`;
      state.runs.push({ id, ...run, finished_at: null, status: "running", sources: {} });
      return id;
    },
    async finishRun(id, result) {
      Object.assign(state.runs.find((r) => r.id === id), result);
    },
    async upsertDaily(rows) {
      if (state.failUpsert) throw new http.LaunchSourceError("db_write");
      for (const row of rows) state.daily.set(`${row.metric_date}|${row.source}|${row.metric}|${row.dimension}`, row.value);
    },
    async upsertSnapshot(source, asOf, capturedAt, payload) {
      state.snapshots.set(`${source}|${asOf}`, payload);
    },
    async findAlertTask(ext) {
      const t = state.tasks.find((task) => task.external_source_id === ext);
      return t ? { id: t.id, status: t.status } : null;
    },
    async createAlertTask(task) {
      if (state.tasks.some((t) => t.external_source_id === task.external_source_id)) return null;
      const row = { id: `task-${++state.seq}`, status: "Planned", owner: "brent", ...task };
      state.tasks.push(row);
      return { id: row.id, status: row.status };
    },
    async updateAlertTask(id, patch) {
      Object.assign(state.tasks.find((t) => t.id === id), patch);
    },
    async addTaskComment(taskId, content) {
      state.comments.push({ taskId, content });
    },
  };
  return store;
}

const FULL_ENV = {
  appDb: { url: APP_DB_URL, token: APP_DB_TOKEN },
  web: WEB_CONFIG,
  searchConsole: GSC_CONFIG,
  alertProjectId: null,
};

function allSourcesFetch(overrides = {}) {
  const gscRoutes = gscFetch();
  const vercelRoutes = vercelFetch();
  return fakeFetch([
    { match: (url) => url === APP_DB_URL, reply: overrides.appDb ?? (() => jsonResponse(fixture("app-db-summary.json"))) },
    { match: (url) => url.startsWith("https://api.vercel.com/"), reply: overrides.web ?? ((url, init) => vercelRoutes(url, init)) },
    { match: (url) => url.includes("googleapis.com"), reply: overrides.gsc ?? ((url, init) => gscRoutes(url, init)) },
  ]);
}

let clock = Date.parse("2026-10-27T19:30:00Z");
const tick = (minutes = 60) => { clock += minutes * 60_000; };
const deps = (store, fetchImpl, env = FULL_ENV) => ({ store, env, fetchImpl, now: () => new Date(clock) });

await test("sync: a full run writes all three sources, logs codes only, Apple is not connected", async () => {
  const store = memoryStore();
  const fetchImpl = allSourcesFetch();
  const result = await sync.runLaunchSync(deps(store, fetchImpl), { trigger: "cron", kind: "full" });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.sources, { app_db: "ok", web: "ok", search_console: "ok", apple: "not_connected" });
  const run = store.state.runs[0];
  assert.equal(run.status, "ok");
  assert.ok(run.finished_at);
  assert.equal(store.state.daily.get("2026-10-26|app_db|signups_real|"), 2);
  assert.equal(store.state.daily.get("2026-10-27|app_db|total_real_users|"), 2);
  assert.equal(store.state.daily.get("2026-10-26|web|pageviews|"), 58);
  assert.equal(store.state.daily.get("2026-10-26|search_console|clicks|"), 5);
  assert.ok(store.state.snapshots.has("app_db|2026-10-27"));
  assert.ok(store.state.snapshots.has("search_console|2026-10-27"));
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes("appstoreconnect")));
});

await test("sync: two light runs with the real Grocery reply store every count and raise no app alert", async () => {
  const store = memoryStore();
  const fetchImpl = allSourcesFetch();
  for (let i = 0; i < 2; i += 1) {
    tick();
    const result = await sync.runLaunchSync(deps(store, fetchImpl), { trigger: "cron", kind: "light" });
    assert.equal(result.sources.app_db, "ok");
    assert.ok(!result.alerts.some((a) => a.source === "app_db" && a.action !== "none"), JSON.stringify(result.alerts));
  }
  assert.equal(store.state.tasks.length, 0);
  assert.equal(store.state.daily.get("2026-10-25|app_db|signups_deleted|"), 1);
  assert.equal(store.state.daily.get("2026-10-27|app_db|total_deleted_accounts|"), 1);
  assert.equal(store.state.daily.get("2026-10-27|app_db|total_real_households|"), 2);
  const snapshot = JSON.stringify([...store.state.snapshots.values()]);
  assert.ok(!/@|"accounts"|short_id|\b[0-9a-f]{8}\b/.test(snapshot));
});

await test("sync: a light run skips Search Console", async () => {
  const store = memoryStore();
  const fetchImpl = allSourcesFetch();
  const result = await sync.runLaunchSync(deps(store, fetchImpl), { trigger: "cron", kind: "light" });
  assert.deepEqual(result.sources, { app_db: "ok", web: "ok", search_console: "skipped", apple: "skipped" });
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes("googleapis.com")));
});

await test("sync: one source failing never stops the others; the run is partial with the code", async () => {
  const store = memoryStore();
  const fetchImpl = allSourcesFetch({ appDb: () => jsonResponse({ error: "secret detail" }, 401) });
  const result = await sync.runLaunchSync(deps(store, fetchImpl), { trigger: "cron", kind: "full" });
  assert.equal(result.status, "partial");
  assert.equal(result.sources.app_db, "http_401");
  assert.equal(result.sources.web, "ok");
  assert.equal(result.sources.search_console, "ok");
  assert.ok(!JSON.stringify(store.state.runs).includes("secret detail"));
});

await test("sync: a reply with account ids is refused and nothing from it is stored", async () => {
  const store = memoryStore();
  const leaky = { ...fixture("app-db-summary.json"), accounts: [{ short_id: "5ee0000e" }] };
  const result = await sync.runLaunchSync(deps(store, allSourcesFetch({ appDb: () => jsonResponse(leaky) })), { trigger: "cron", kind: "light" });
  assert.equal(result.sources.app_db, "app_db_not_counts");
  assert.ok(![...store.state.daily.keys()].some((k) => k.includes("|app_db|")));
  assert.equal(store.state.snapshots.size, 0);
  assert.ok(!JSON.stringify([...store.state.daily.entries()]).includes("5ee0000e"));
});

await test("sync: missing keys are not_configured (status failed, no network call, no alert)", async () => {
  const store = memoryStore();
  const fetchImpl = fakeFetch([]);
  const env = { appDb: null, web: null, searchConsole: null, alertProjectId: null };
  for (let i = 0; i < 3; i += 1) {
    tick();
    const result = await sync.runLaunchSync(deps(store, fetchImpl, env), { trigger: "cron", kind: "full" });
    assert.equal(result.status, "failed");
    assert.deepEqual(result.sources, { app_db: "not_configured", web: "not_configured", search_console: "not_configured", apple: "not_connected" });
  }
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(store.state.tasks.length, 0);
});

await test("sync: a database write failure is db_write for that source only", async () => {
  const store = memoryStore();
  store.state.failUpsert = true;
  const result = await sync.runLaunchSync(deps(store, allSourcesFetch()), { trigger: "cron", kind: "light" });
  assert.deepEqual([result.sources.app_db, result.sources.web], ["db_write", "db_write"]);
  assert.equal(result.status, "failed");
});

await test("sync: a run already in progress (under 5 minutes) makes the next one 'busy' with no new row", async () => {
  const store = memoryStore();
  store.state.runs.push({ id: "r0", trigger: "cron", kind: "full", started_at: new Date(clock - 60_000).toISOString(), finished_at: null, status: "running", sources: {} });
  const result = await sync.runLaunchSync(deps(store, allSourcesFetch()), { trigger: "manual", kind: "full" });
  assert.equal(result.status, "busy");
  assert.equal(store.state.runs.length, 1);
  store.state.runs[0].started_at = new Date(clock - 20 * 60_000).toISOString(); // stuck: ignored
  const later = await sync.runLaunchSync(deps(store, allSourcesFetch()), { trigger: "manual", kind: "full" });
  assert.equal(later.status, "ok");
});

await test("alerts: two failed runs in a row create ONE task for Brent; more failures don't add another", async () => {
  const store = memoryStore();
  const failing = allSourcesFetch({ web: () => jsonResponse({}, 403) });
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  assert.equal(store.state.tasks.length, 0, "one failure is not enough");
  tick(); const second = await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  assert.deepEqual(second.alerts.find((a) => a.source === "web"), { source: "web", action: "created" });
  assert.equal(store.state.tasks.length, 1);
  const task = store.state.tasks[0];
  assert.equal(task.external_source_id, "source:web");
  assert.equal(task.owner, "brent");
  assert.equal(task.title, "Launch numbers: website visits stopped updating");
  assert.ok(task.status_line.length <= 280);
  assert.match(task.status_line, /key was refused or has expired/);
  assert.ok(!/claude|anthropic/i.test(JSON.stringify(store.state.tasks) + JSON.stringify(store.state.comments)));
  for (let i = 0; i < 3; i += 1) {
    tick(); const again = await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
    assert.equal(again.alerts.find((a) => a.source === "web").action, "already_open");
  }
  assert.equal(store.state.tasks.length, 1);
  assert.equal(store.state.comments.length, 1);
});

await test("alerts: recovery closes the task with a note; a new outage reopens the same task", async () => {
  const store = memoryStore();
  const failing = allSourcesFetch({ appDb: () => { throw new TypeError("down"); } });
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  assert.equal(store.state.tasks.length, 1);
  tick(); const ok = await sync.runLaunchSync(deps(store, allSourcesFetch()), { trigger: "cron", kind: "light" });
  assert.equal(ok.alerts.find((a) => a.source === "app_db").action, "resolved");
  assert.equal(store.state.tasks[0].status, "Done");
  assert.equal(store.state.tasks[0].owner, "agent");
  assert.match(store.state.comments.at(-1).content, /^Recovered: the app sign-ups numbers updated again/);
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  assert.equal(store.state.tasks[0].status, "Done", "one failure after recovery: still closed");
  tick(); const reopened = await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  assert.equal(reopened.alerts.find((a) => a.source === "app_db").action, "reopened");
  assert.equal(store.state.tasks.length, 1);
  assert.equal(store.state.tasks[0].status, "Planned");
  assert.equal(store.state.tasks[0].owner, "brent");
});

await test("alerts: a task Brent closes during a long outage stays closed until the next outage", async () => {
  const store = memoryStore();
  const failing = allSourcesFetch({ web: () => jsonResponse({}, 500) });
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  store.state.tasks[0].status = "Done";
  tick(); const third = await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  assert.equal(third.alerts.find((a) => a.source === "web").action, "left_closed");
  assert.equal(store.state.tasks[0].status, "Done");
});

await test("alerts: light runs don't count for Search Console; a skipped run between two failures still alerts", async () => {
  const store = memoryStore();
  const failing = allSourcesFetch({ gsc: () => jsonResponse({}, 400) });
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "full" });
  for (let i = 0; i < 5; i += 1) {
    tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  }
  assert.equal(store.state.tasks.length, 0);
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "full" });
  assert.equal(store.state.tasks.length, 1);
  assert.equal(store.state.tasks[0].external_source_id, "source:search_console");
  assert.match(store.state.tasks[0].status_line, /Google refused the service account key/);
});

await test("alerts: two runs racing to create the task leave one (unique external id)", async () => {
  const store = memoryStore();
  const runs = [
    { id: "a", started_at: "2026-10-27T10:00:00Z", finished_at: "2026-10-27T10:01:00Z", status: "failed", sources: { web: "http_500" } },
    { id: "b", started_at: "2026-10-27T11:00:00Z", finished_at: "2026-10-27T11:01:00Z", status: "failed", sources: { web: "http_500" } },
  ];
  const [first, second] = await Promise.all([
    alerts.evaluateAlerts(store, runs, new Date(clock), null),
    alerts.evaluateAlerts(store, runs, new Date(clock), null),
  ]);
  const actions = [first, second].map((o) => o.find((a) => a.source === "web").action).sort();
  assert.deepEqual(actions, ["already_open", "created"]);
  assert.equal(store.state.tasks.length, 1);
});

await test("alerts: decideAlert and plainReason", () => {
  assert.deepEqual(alerts.decideAlert([]), { action: "none" });
  assert.deepEqual(alerts.decideAlert(["http_500"]), { action: "none" });
  assert.deepEqual(alerts.decideAlert(["http_500", "timeout", "ok"]), { action: "raise", code: "http_500", streak: 2 });
  assert.deepEqual(alerts.decideAlert(["ok", "http_500"]), { action: "recover" });
  assert.equal(alerts.plainReason("timeout"), "the service did not answer");
  assert.equal(alerts.plainReason("app_db_not_counts"), "the reply was not in the expected shape, so nothing was saved");
  assert.equal(alerts.plainReason("weird_code"), "error code weird_code");
});

await test("alerts: a failing alert write never fails the run", async () => {
  const store = memoryStore();
  store.createAlertTask = async () => { throw new http.LaunchSourceError("db_write"); };
  const failing = allSourcesFetch({ web: () => jsonResponse({}, 500) });
  tick(); await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  tick(); const result = await sync.runLaunchSync(deps(store, failing), { trigger: "cron", kind: "light" });
  assert.equal(result.alerts.find((a) => a.source === "web").action, "error");
  assert.equal(result.status, "partial");
});

await test("run log: sources read back are codes only; anything else becomes 'error'", () => {
  assert.deepEqual(storeLib.readRunSources({ web: "ok", app_db: "Bearer abc", "bad key": "ok", search_console: 5 }), { web: "ok", app_db: "error", search_console: "error" });
  assert.deepEqual(storeLib.readRunSources(["x"]), {});
  assert.equal(sync.runStatus({ app_db: "ok", web: "ok", search_console: "skipped", apple: "not_connected" }), "ok");
  assert.equal(sync.runStatus({ app_db: "ok", web: "http_500", apple: "not_connected" }), "partial");
  assert.equal(sync.runStatus({ app_db: "timeout", web: "http_500", apple: "not_connected" }), "failed");
});

await test("stale: 2 hours for app db and website, 36 for Search Console, Apple not connected", () => {
  const now = new Date("2026-10-27T20:00:00Z");
  const run = (startedAt, sources) => ({ id: startedAt, trigger: "cron", kind: "full", started_at: startedAt, finished_at: startedAt, status: "ok", sources });
  const runs = [
    run("2026-10-27T19:15:00Z", { app_db: "ok", web: "http_403", search_console: "skipped", apple: "not_connected" }),
    run("2026-10-27T17:15:00Z", { app_db: "ok", web: "ok", search_console: "skipped", apple: "not_connected" }),
    run("2026-10-26T11:30:00Z", { app_db: "ok", web: "ok", search_console: "ok", apple: "not_connected" }),
  ];
  const health = Object.fromEntries(stale.sourceHealth(runs, now).map((h) => [h.source, h]));
  assert.equal(health.app_db.state, "fresh");
  assert.equal(health.web.state, "failing");
  assert.equal(health.web.lastOkAt, "2026-10-27T17:15:00Z");
  assert.equal(health.search_console.state, "fresh");
  assert.equal(health.apple.state, "not_connected");
  const at = (iso) => Object.fromEntries(stale.sourceHealth(runs, new Date(iso)).map((h) => [h.source, h.state]));
  assert.equal(at("2026-10-27T21:14:00Z").app_db, "fresh");
  assert.equal(at("2026-10-27T21:16:00Z").app_db, "stale"); // > 2 h since 19:15
  assert.equal(at("2026-10-27T23:29:00Z").search_console, "fresh");
  assert.equal(at("2026-10-27T23:31:00Z").search_console, "stale"); // > 36 h since 10-26 11:30
  assert.equal(stale.sourceHealth([], now).find((h) => h.source === "web").state, "never");
  const unconfigured = [run("2026-10-27T19:15:00Z", { web: "not_configured" })];
  assert.equal(stale.sourceHealth(unconfigured, now).find((h) => h.source === "web").state, "not_configured");
});

await test("stale: token warning from 30 days out; unfinished runs after 10 minutes", () => {
  assert.equal(stale.tokenDaysLeft("2027-10-27", "2026-10-27"), null);
  assert.equal(stale.tokenDaysLeft("2027-10-27", "2027-09-27"), 30);
  assert.equal(stale.tokenDaysLeft("2027-10-27", "2027-10-30"), -3);
  assert.equal(stale.tokenDaysLeft(null, "2027-10-30"), null);
  const now = new Date("2026-10-27T20:00:00Z");
  assert.equal(stale.isRunUnfinished({ started_at: "2026-10-27T19:49:00Z", finished_at: null }, now), true);
  assert.equal(stale.isRunUnfinished({ started_at: "2026-10-27T19:55:00Z", finished_at: null }, now), false);
});

await test("guards: cron secret (bearer, constant-time), same-origin writes, owner only", () => {
  assert.equal(guards.hasCronAccess("Bearer s3cret-value", "s3cret-value"), true);
  assert.equal(guards.hasCronAccess("bearer s3cret-value", "s3cret-value"), true);
  assert.equal(guards.hasCronAccess("Bearer wrong", "s3cret-value"), false);
  assert.equal(guards.hasCronAccess("s3cret-value", "s3cret-value"), false);
  assert.equal(guards.hasCronAccess(null, "s3cret-value"), false);
  assert.equal(guards.hasCronAccess("Bearer ", ""), false);
  assert.equal(guards.hasCronAccess("Bearer x", undefined), false);
  assert.equal(guards.isSameOriginWrite("https://baseline.example", "baseline.example"), true);
  assert.equal(guards.isSameOriginWrite("https://evil.example", "baseline.example"), false);
  assert.equal(guards.isSameOriginWrite(null, "baseline.example"), false);
  assert.equal(guards.isSameOriginWrite("null", "baseline.example"), false);
  assert.equal(guards.isLaunchOwner("u1", "u1"), true);
  assert.equal(guards.isLaunchOwner("u1", "u2"), false);
  assert.equal(guards.isLaunchOwner("u1", undefined), false);
  assert.equal(guards.isLaunchOwner("u1", "  "), false);
});

await test("env: LAUNCH_METRICS_ALERT_PROJECT_ID must be a uuid", () => {
  assert.equal(sync.readLaunchEnv({ LAUNCH_METRICS_ALERT_PROJECT_ID: "drop table" }).alertProjectId, null);
  assert.equal(sync.readLaunchEnv({ LAUNCH_METRICS_ALERT_PROJECT_ID: "4c2fa95a-a60e-4cec-b0d8-8c6fb62e0a8e" }).alertProjectId, "4c2fa95a-a60e-4cec-b0d8-8c6fb62e0a8e");
});

await test("crons: vercel.json runs the full sync daily and the light sync hourly, with time to finish", () => {
  const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const crons = vercel.crons.filter((c) => c.path.startsWith("/api/launch-metrics/sync"));
  assert.deepEqual(crons, [
    { path: "/api/launch-metrics/sync?kind=full", schedule: "30 11 * * *" },
    { path: "/api/launch-metrics/sync?kind=light", schedule: "15 * * * *" },
  ]);
  assert.equal(vercel.functions["src/app/api/launch-metrics/sync/route.ts"].maxDuration, 120);
});

// ─── page model, manual entries, dates, words ─────────────────────────────

const pageData = await import("../src/lib/launch-metrics/page-data.ts");
const manual = await import("../src/lib/launch-metrics/manual.ts");
const dates = await import("../src/lib/launch-metrics/dates.ts");
const format = await import("../src/lib/launch-metrics/format.ts");

function pageInput(overrides = {}) {
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary.json"), NOW);
  const daily = [
    ...appDb.appDbDailyRows(summary, "2026-10-26").map((r) => (r.metric.startsWith("total_") ? { ...r, value: r.metric === "total_real_users" ? 1 : r.value } : r)),
    ...appDb.appDbDailyRows(summary, "2026-10-27"),
    ...web.parseVisitsByDay(fixture("vercel-visits-by-day.json")),
    ...web.parseVisitsByReferrer(fixture("vercel-visits-by-referrer.json")),
    ...web.parseAppStoreTaps(fixture("vercel-events-placement.json")),
    ...gsc.dailyRowsFromQuery(gsc.parseQueryRows(fixture("gsc-query-date.json")), "2026-10-21", "2026-10-27"),
  ];
  return {
    daily,
    searchTop: { since: "2026-10-21", until: "2026-10-27", top_queries: [{ label: "menu and market app", clicks: 4, impressions: 9, position: 1.2 }], top_pages: [] },
    runs: [{ id: "r1", trigger: "cron", kind: "full", started_at: "2026-10-27T19:15:00Z", finished_at: "2026-10-27T19:15:20Z", status: "ok", sources: { app_db: "ok", web: "ok", search_console: "ok", apple: "not_connected" } }],
    reddit: [],
    milestones: [{ id: "m1", user_id: "u", happened_at: "2026-10-26T14:30:00Z", label: "First real user", kind: "Users", created_at: "", updated_at: "" }],
    manualReads: [],
    tokenExpires: "2027-10-27",
    ...overrides,
  };
}

await test("page: headline totals come from the newest as-of day; Plus by household; family not counted", () => {
  const view = pageData.buildLaunchView(pageInput(), NOW);
  assert.equal(view.today, "2026-10-27");
  assert.deepEqual(
    { asOf: view.totals.asOfDate, real: view.totals.realUsers, unconfirmed: view.totals.unconfirmed, family: view.totals.familyAccounts, paid: view.totals.plusPaid, trial: view.totals.plusTrial, comp: view.totals.plusComp },
    { asOf: "2026-10-27", real: 2, unconfirmed: 1, family: 2, paid: 0, trial: 1, comp: 3 }
  );
});

await test("page: sign-up days run release → today (ET), with unconfirmed separate and the total line from as-of rows", () => {
  const view = pageData.buildLaunchView(pageInput(), NOW);
  const days = view.signups.days;
  assert.equal(days[0].date, "2026-10-21");
  assert.equal(days.at(-1).date, "2026-10-27");
  const oct26 = days.find((d) => d.date === "2026-10-26");
  assert.deepEqual([oct26.real, oct26.apple, oct26.unconfirmed, oct26.totalReal], [2, 2, 1, 1]);
  assert.equal(days.find((d) => d.date === "2026-10-23").family, 2);
  assert.equal(days.find((d) => d.date === "2026-10-24").totalReal, null);
  assert.deepEqual(view.markers, [{ date: "2026-10-26", label: "First real user", kind: "Users", happenedAt: "2026-10-26T14:30:00Z" }]);
});

await test("page: website sums, top referrers (last 7 UTC days) and App Store taps by button", () => {
  const view = pageData.buildLaunchView(pageInput(), NOW);
  assert.equal(view.website.visitorsSum, 40);
  assert.equal(view.website.pageviewsSum, 70);
  assert.equal(view.website.tapsSum, 7);
  assert.deepEqual(view.website.referrers.map((r) => [r.label, r.value, r.secondary]), [
    ["www.reddit.com", 30, 18],
    ["(direct)", 20, 10],
    ["www.google.com", 12, 9],
    ["others", 8, 3],
  ]);
  assert.deepEqual(view.website.placements.map((p) => [p.label, p.value]), [["site-hero", 6], ["site-footer", 1]]);
});

await test("page: Search Console totals, impression-weighted position, click rate and data-through date", () => {
  const view = pageData.buildLaunchView(pageInput(), NOW);
  assert.equal(view.search.clicks, 7);
  assert.equal(view.search.impressions, 104);
  assert.equal(view.search.dataThrough, "2026-10-26");
  assert.ok(Math.abs(view.search.ctr - 7 / 104) < 1e-9);
  const expected = (41.3 * 3 + 12.25 * 40 + 8.4 * 61) / 104;
  assert.ok(Math.abs(view.search.position - expected) < 1e-6);
  assert.equal(view.search.days.find((d) => d.date === "2026-10-23").position, null);
  assert.equal(view.search.topQueries[0].label, "menu and market app");
});

await test("page: an empty database shows waiting states, not zeros as facts", () => {
  const view = pageData.buildLaunchView(pageInput({ daily: [], runs: [], searchTop: null, milestones: [] }), NOW);
  assert.equal(view.totals, null);
  assert.equal(view.signups.hasData, false);
  assert.equal(view.website.hasData, false);
  assert.equal(view.search.hasData, false);
  assert.equal(view.lastRun, null);
  assert.deepEqual(view.health.map((h) => h.state), ["never", "never", "never", "never"]);
  assert.equal(view.appStore.hasData, false);
  assert.deepEqual(view.appStore.days, []);
});

await test("page: the website token warning shows from 30 days out", () => {
  assert.equal(pageData.buildLaunchView(pageInput(), NOW).tokenDaysLeft, null);
  assert.equal(pageData.buildLaunchView(pageInput({ tokenExpires: "2026-11-10" }), NOW).tokenDaysLeft, 14);
});

await test("page: the page model carries no account id, email or name from any source", () => {
  const text = JSON.stringify(pageData.buildLaunchView(pageInput(), NOW));
  assert.ok(!/@|\b[0-9a-f]{8}\b|should-never-be-read/.test(text));
});

await test("manual: Reddit posts take only the allowlisted fields; New York times; stats stamp stats_as_of", () => {
  const ok = manual.parseRedditInput({ label: " r/apps  launch ", subreddit: "apps", posted_at: "2026-10-26T14:40", views: "1600", upvotes: -2, comments: 0 }, NOW, false);
  assert.ok(ok.ok);
  assert.deepEqual(ok.value, {
    label: "r/apps launch",
    subreddit: "r/apps",
    posted_at: "2026-10-26T18:40:00.000Z",
    views: 1600,
    upvotes: -2,
    comments: 0,
    stats_as_of: NOW.toISOString(),
  });
  const noStats = manual.parseRedditInput({ label: "x", subreddit: "r/apps", posted_at: "2026-10-26T14:40:00Z" }, NOW, false);
  assert.equal(noStats.value.stats_as_of, undefined);
  for (const bad of [
    { label: "x", subreddit: "r/apps", posted_at: "2026-10-26T14:40", user_id: "someone-else" },
    { label: "x", subreddit: "r/apps", posted_at: "2026-10-26T14:40", id: "x" },
    { label: "", subreddit: "r/apps", posted_at: "2026-10-26T14:40" },
    { label: "x", subreddit: "r/a b", posted_at: "2026-10-26T14:40" },
    { label: "x", subreddit: "r/apps", posted_at: "yesterday" },
    { label: "x", subreddit: "r/apps", posted_at: "2031-01-01T00:00" },
    { label: "x", subreddit: "r/apps", posted_at: "2026-10-26T14:40", views: -1 },
    { label: "x", subreddit: "r/apps", posted_at: "2026-10-26T14:40", views: 1.5 },
    { label: "x".repeat(201), subreddit: "r/apps", posted_at: "2026-10-26T14:40" },
    [],
    null,
  ]) {
    assert.equal(manual.parseRedditInput(bad, NOW, false).ok, false, JSON.stringify(bad));
  }
  assert.equal(manual.parseRedditInput({}, NOW, true).ok, false);
  assert.deepEqual(manual.parseRedditInput({ views: "" }, NOW, true).value, { views: null, stats_as_of: NOW.toISOString() });
});

await test("manual: milestones take happened_at, label and kind only", () => {
  const ok = manual.parseMilestoneInput({ happened_at: "2026-10-26 13:56", label: "First feature request", kind: "Feedback" }, NOW, false);
  assert.deepEqual(ok.value, { happened_at: "2026-10-26T17:56:00.000Z", label: "First feature request", kind: "Feedback" });
  assert.equal(manual.parseMilestoneInput({ happened_at: "2026-10-26T13:56", label: "x", kind: "Party" }, NOW, false).ok, false);
  assert.equal(manual.parseMilestoneInput({ happened_at: "2026-10-26T13:56", label: "x", kind: "Users", user_id: "u" }, NOW, false).ok, false);
  assert.deepEqual(manual.parseMilestoneInput({ kind: "Other" }, NOW, true).value, { kind: "Other" });
});

await test("dates: New York wall-clock ↔ UTC across both DST changes", () => {
  assert.equal(dates.etLocalToIso("2026-10-21T13:42"), "2026-10-21T17:42:00.000Z");
  assert.equal(dates.etLocalToIso("2026-12-01T09:00"), "2026-12-01T14:00:00.000Z");
  assert.equal(dates.etLocalToIso("2027-03-14T02:30"), null); // skipped hour
  assert.equal(dates.etLocalToIso("2026-11-01T01:30"), "2026-11-01T05:30:00.000Z"); // repeated hour: daylight
  assert.equal(dates.etLocalToIso("2026-02-30T10:00"), null);
  assert.equal(dates.etLocalToIso("2026-10-21T24:00"), null);
  assert.equal(dates.isoToEtLocal("2026-10-21T17:42:00Z"), "2026-10-21T13:42");
  assert.equal(dates.etDate(new Date("2026-10-27T03:59:00Z")), "2026-10-26");
  assert.equal(dates.etDate(new Date("2026-10-27T04:00:00Z")), "2026-10-27");
  assert.deepEqual(dates.dateRange("2026-10-30", "2026-11-02"), ["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
});

await test("words: footer lines per source state; no product copy names an assistant", () => {
  assert.equal(format.healthLine({ source: "apple", state: "not_connected" }).text, "App Store: not connected yet (the App Store keys aren't set up)");
  assert.equal(format.healthLine({ source: "web", state: "failing", lastCode: "http_403", lastOkAt: null }).tone, "danger");
  assert.match(format.healthLine({ source: "app_db", state: "fresh", lastOkAt: "2026-10-27T19:15:20Z" }).text, /^App sign-ups: updated Oct 27, 3:15 PM$/);
  assert.equal(format.formatPercent(7 / 104), "6.7%");
  assert.equal(format.plural(1, "day", "days"), "1 day");
  for (const file of [
    "../src/components/launch/LaunchPage.tsx",
    "../src/components/launch/LaunchManualPanels.tsx",
    "../src/components/launch/DailyChart.tsx",
    "../src/app/launch/page.tsx",
    "../src/lib/launch-metrics/alerts.ts",
    "../src/lib/launch-metrics/format.ts",
  ]) {
    assert.ok(!/claude|anthropic/i.test(readFileSync(new URL(file, import.meta.url), "utf8")), file);
  }
});

await test("nav: the Launch page is in NAV_GROUPS", () => {
  const nav = readFileSync(new URL("../src/components/layout/nav-items.tsx", import.meta.url), "utf8");
  assert.match(nav, /href: "\/launch",\s+label: "Launch"/);
});

// ─── seed import (piece 9) ────────────────────────────────────────────────

const seed = await import("../src/lib/launch-metrics/seed.ts");
const { spawnSync } = await import("node:child_process");
const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const pathMod = await import("node:path");

const SEED_FILES = {
  "signups.csv": "account,signed_up_et,sign_in,who,household\naaaa1111,2026-10-23 07:08,Apple,Family,Own\nbbbb2222,2026-10-23 07:09,Apple,Family,Own\ncccc3333,2026-10-26 07:10,Apple,Real user,Own\ndddd4444,2026-10-26 07:11,Email,Real user,Own\neeee5555,2026-10-26 14:23,Apple,Internal,Own\n",
  "plus.csv": "as_of,trial,paid,comp\n2026-10-26,0,0,3\n2026-10-27,1,0,3\n",
  "reddit.csv": "post,subreddit,posted_et,views,upvotes,comments,stats_as_of\nr/iPhoneduoapp Oct 26 09:23,r/iPhoneduoapp,2026-10-26 09:23,1600,1,2,2026-10-26 20:03\nr/apps Oct 26 14:40,r/apps,2026-10-26 14:40,,1,0,2026-10-26 15:18\n",
  "milestones.csv": 'when_et,event,kind\n2026-10-21 13:42,Menu & Market 1.0 released,Release\n2026-10-26 11:37,"First Plus free trial (auto-renew off, ends 11/26)",Users\n2026-10-26 13:56,First feature request: dinner suggestions,Feedback\n2026-10-27 08:00,Something new,Party\n',
  "app_store.csv": "read_on,data_through,window,impressions,product_page_views,first_downloads,conversion\n2026-10-26,2026-10-24,Last 30 days,41,16,4,0.286\n",
};

await test("seed: CSV parsing handles quotes, escaped quotes, commas and CRLF", () => {
  assert.deepEqual(seed.parseCsv('a,b\r\n"x, y","he said ""hi"""\r\n'), [["a", "b"], ["x, y", 'he said "hi"']]);
  assert.throws(() => seed.parseCsv('a\n"open'), /unclosed quote/);
});

await test("seed: signups.csv becomes counts per New York day; no account id survives anywhere", () => {
  const plan = seed.buildSeedPlan(SEED_FILES);
  assert.deepEqual(plan.signupDays, [
    { date: "2026-10-23", real: 0, apple: 0, email: 0, family: 2 },
    { date: "2026-10-26", real: 2, apple: 1, email: 1, family: 0 },
  ]);
  assert.equal(plan.skippedInternal, 1);
  const get = (date, metric) => plan.daily.find((r) => r.metric_date === date && r.metric === metric)?.value;
  assert.equal(get("2026-10-21", "total_real_users"), 0);
  assert.equal(get("2026-10-26", "total_real_users"), 2);
  assert.equal(get("2026-10-26", "total_family_accounts"), 2);
  assert.equal(get("2026-10-27", "total_plus_trial"), 1);
  assert.ok(plan.daily.every((r) => r.source === "app_db" && r.variant === "seed"));
  const text = JSON.stringify(plan);
  for (const id of ["aaaa1111", "bbbb2222", "cccc3333", "dddd4444", "eeee5555"]) assert.ok(!text.includes(id), id);
});

await test("seed: Reddit, timeline and App Store hand reads", () => {
  const plan = seed.buildSeedPlan(SEED_FILES);
  assert.deepEqual(plan.reddit[1], { label: "r/apps Oct 26 14:40", subreddit: "r/apps", posted_at: "2026-10-26T18:40:00.000Z", views: null, upvotes: 1, comments: 0, stats_as_of: "2026-10-26T19:18:00.000Z" });
  assert.deepEqual(plan.milestones.map((m) => m.kind), ["Release", "Users", "Feedback", "Other"]);
  assert.equal(plan.milestones[1].label, "First Plus free trial (auto-renew off, ends 11/26)");
  assert.equal(plan.milestones[0].happened_at, "2026-10-21T17:42:00.000Z");
  assert.deepEqual(plan.manualReads, [{ read_on: "2026-10-26", data_through: "2026-10-24", window_label: "Last 30 days", impressions: 41, product_page_views: 16, first_downloads: 4 }]);
});

await test("seed: bad files are refused with the file and row named", () => {
  assert.throws(() => seed.buildSeedPlan({ "signups.csv": "account,signed_up_et,sign_in\nx,2026-10-26 07:10,Apple\n" }), /signups\.csv: missing column who/);
  assert.throws(() => seed.buildSeedPlan({ "signups.csv": "account,signed_up_et,sign_in,who\nx,yesterday,Apple,Real user\n" }), /signups\.csv: row 2/);
  assert.throws(() => seed.buildSeedPlan({ "signups.csv": "account,signed_up_et,sign_in,who\nx,2026-10-26 07:10,Google,Real user\n" }), /sign_in must be Apple or Email/);
  assert.throws(() => seed.buildSeedPlan({ "plus.csv": "as_of,trial,paid,comp\n2026-10-26,1,x,0\n" }), /plus\.csv: row 2: paid/);
  assert.throws(() => seed.buildSeedPlan({ "reddit.csv": "post,subreddit,posted_et,views,upvotes,comments,stats_as_of\na,apps,2026-10-26 09:23,1,1,1,\n" }), /subreddit/);
  assert.throws(() => seed.buildSeedPlan({ "app_store.csv": "read_on,data_through,window,impressions,product_page_views,first_downloads\n2026-10-26,2026-10-24,30d,41,16\n" }), /row 2 has 5 cells/);
});

await test("page: a seeded Plus row for a later day doesn't hide the sign-up totals of the day before", () => {
  const plan = seed.buildSeedPlan(SEED_FILES);
  const view = pageData.buildLaunchView(pageInput({ daily: plan.daily }), NOW);
  assert.deepEqual(
    [view.totals.asOfDate, view.totals.realUsers, view.totals.familyAccounts, view.totals.plusTrial, view.totals.plusComp],
    ["2026-10-26", 2, 2, 1, 3]
  );
});

await test("seed CLI: dry run prints counts only and writes nothing; --apply refuses without a target or a host confirmation", async () => {
  const dir = mkdtempSync(pathMod.join(tmpdir(), "launch-seed-"));
  try {
    for (const [name, text] of Object.entries(SEED_FILES)) writeFileSync(pathMod.join(dir, name), text);
    const cwd = (await import("node:url")).fileURLToPath(new URL("..", import.meta.url));
    const run = (args, env = {}) => spawnSync("npm", ["run", "-s", "launch-metrics:seed", "--", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, LAUNCH_SEED_SUPABASE_URL: "", LAUNCH_SEED_SERVICE_ROLE_KEY: "", LAUNCH_SEED_USER_ID: "", ...env },
    });
    const dry = run(["--dir", dir]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /2026-10-26: real 2 \(Apple 1, email 1\), family 0/);
    assert.match(dry.stdout, /Dry run: nothing written/);
    for (const id of ["aaaa1111", "cccc3333", "eeee5555"]) assert.ok(!dry.stdout.includes(id) && !dry.stderr.includes(id), id);
    assert.equal(run(["--dir", dir, "--apply"]).status, 2);
    const remote = run(["--dir", dir, "--apply"], {
      LAUNCH_SEED_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co",
      LAUNCH_SEED_SERVICE_ROLE_KEY: "service-key-must-not-print",
      LAUNCH_SEED_USER_ID: "0000beef-0000-4000-8000-00000000c0de",
    });
    assert.equal(remote.status, 2);
    assert.match(remote.stderr, /needs --confirm-host abcdefghijklmnopqrst\.supabase\.co/);
    assert.ok(!(remote.stdout + remote.stderr).includes("service-key-must-not-print"));
    assert.equal(run(["--dir", dir, "--bogus"]).status, 2);
    assert.equal(run([]).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── fix round 1: contract on the page, phone layout, small fixes ─────────

const launchSource = (file) => readFileSync(new URL(`../src/components/launch/${file}`, import.meta.url), "utf8");

await test("page: a deleted account still counts on its sign-up day; deleted and household counts are carried", () => {
  const view = pageData.buildLaunchView(pageInput(), NOW);
  const oct25 = view.signups.days.find((d) => d.date === "2026-10-25");
  assert.deepEqual([oct25.real, oct25.apple, oct25.email, oct25.deleted], [1, 0, 0, 1]);
  assert.equal(view.totals.deletedAccounts, 1);
  assert.equal(view.totals.realHouseholds, 2);
  // own/joined count USERS by how they belong to a household (Grocery contract).
  assert.equal(view.totals.usersInOwnHousehold, 2);
  assert.equal(view.totals.usersJoinedHousehold, 0);
  assert.equal("householdsOwn" in view.totals, false);
});

await test("page: without unconfirmed data (seed only) unconfirmed is unknown, not 0", () => {
  const plan = seed.buildSeedPlan(SEED_FILES);
  const view = pageData.buildLaunchView(pageInput({ daily: plan.daily }), NOW);
  assert.equal(view.totals.unconfirmed, null);
  assert.equal(view.signups.days.find((d) => d.date === "2026-10-26").unconfirmed, null);
  const live = pageData.buildLaunchView(pageInput(), NOW);
  assert.equal(live.totals.unconfirmed, 1);
  assert.equal(live.signups.days.find((d) => d.date === "2026-10-24").unconfirmed, 0);
});

await test("page: the 'No data yet' badge shows only when the source has no rows", () => {
  const never = { source: "app_db", state: "never", lastOkAt: null, lastCode: null };
  assert.equal(format.sourceBadge(never, true), null);
  assert.deepEqual(format.sourceBadge(never, false), { label: "No data yet", tone: "neutral" });
  assert.deepEqual(format.sourceBadge({ ...never, state: "failing", lastCode: "http_500" }, true), { label: "Update failing", tone: "danger" });
  assert.deepEqual(format.sourceBadge({ ...never, state: "stale" }, true), { label: "Out of date", tone: "warning" });
  assert.equal(format.sourceBadge({ ...never, state: "fresh", lastOkAt: "2026-10-27T19:00:00Z" }, true), null);
  assert.equal(format.sourceBadge(undefined, false), null);
});

await test("page: Plus says its own as-of day when it differs from the sign-up totals", () => {
  const plan = seed.buildSeedPlan(SEED_FILES);
  const seeded = pageData.buildLaunchView(pageInput({ daily: plan.daily }), NOW);
  assert.deepEqual([seeded.totals.asOfDate, seeded.totals.plusAsOfDate], ["2026-10-26", "2026-10-27"]);
  const live = pageData.buildLaunchView(pageInput(), NOW);
  assert.equal(live.totals.plusAsOfDate, live.totals.asOfDate);
});

// ─── "still using it": household activity (Grocery migration 20261102120000) ─

const activity = await import("../src/lib/launch-metrics/activity.ts");
const ACT_NOW = new Date("2026-11-02T21:00:00Z"); // 4 PM ET Mon 11/2 (the fixture's day)
const ACTIVITY_TOTAL_KEYS = ["active_households_7d", "still_using_eligible", "still_using_households", "multi_member_households", "shared_households_30d", "shopping_households_7d"];
const ACTIVITY_DAILY_KEYS = ["real_households_to_date", "active_households_7d", "still_using_eligible", "still_using_households"];

function activityInput(rows) {
  return { ...pageInput(), daily: rows, runs: [], milestones: [] };
}

await test("app db: the REAL reply with household activity validates, and every activity count is kept and stored", () => {
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary-activity.json"), ACT_NOW);
  assert.equal(summary.schema_version, 1);
  assert.deepEqual(
    Object.fromEntries(ACTIVITY_TOTAL_KEYS.map((key) => [key, summary.totals[key]])),
    { active_households_7d: 13, still_using_eligible: 13, still_using_households: 11, multi_member_households: 5, shared_households_30d: 2, shopping_households_7d: 3 }
  );
  const nov1 = summary.daily.find((day) => day.date === "2026-11-01");
  assert.deepEqual(ACTIVITY_DAILY_KEYS.map((key) => nov1[key]), [16, 14, 12, 11]);
  const rows = appDb.appDbDailyRows(summary, "2026-11-02");
  const value = (date, metric) => rows.find((row) => row.metric_date === date && row.metric === metric)?.value;
  for (const key of ACTIVITY_TOTAL_KEYS) assert.equal(value("2026-11-02", `total_${key}`), summary.totals[key], key);
  assert.equal(value("2026-10-25", "active_households_7d"), 3);
  assert.equal(value("2026-11-01", "still_using_households"), 11);
  assert.equal(rows.filter((row) => row.metric === "real_households_to_date").length, summary.daily.length);
  // Every stored name passes migration 065's CHECK on launch_metric_daily.metric.
  for (const row of rows) assert.match(row.metric, /^[a-z][a-z0-9_]{0,59}$/, row.metric);
});

await test("app db: an older reply without activity keys still validates and stores no activity row", () => {
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary.json"), NOW);
  for (const key of ACTIVITY_TOTAL_KEYS) assert.equal(key in summary.totals, false, key);
  const rows = appDb.appDbDailyRows(summary, "2026-10-27");
  assert.equal(rows.some((row) => [...ACTIVITY_DAILY_KEYS, ...ACTIVITY_TOTAL_KEYS.map((key) => `total_${key}`)].includes(row.metric)), false);
});

await test("app db: an activity count that is negative, fractional or text is refused (nothing saved)", () => {
  const base = fixture("app-db-summary-activity.json");
  for (const bad of [-1, 1.5, "6", "5ee0000e-0000-4000-8000-000000000000", [1], { n: 1 }]) {
    assert.throws(
      () => appDb.validateAppDbSummary({ ...base, totals: { ...base.totals, still_using_households: bad } }, ACT_NOW),
      (error) => ["app_db_shape", "app_db_not_counts"].includes(error.code),
      JSON.stringify(bad)
    );
    assert.throws(
      () => appDb.validateAppDbSummary({ ...base, daily: [{ ...base.daily[3], active_households_7d: bad }] }, ACT_NOW),
      (error) => ["app_db_shape", "app_db_not_counts"].includes(error.code),
      JSON.stringify(bad)
    );
  }
});

await test("page: still using it shows N of M from the as-of day", () => {
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary-activity.json"), ACT_NOW);
  const view = pageData.buildLaunchView(activityInput(appDb.appDbDailyRows(summary, "2026-11-02")), ACT_NOW);
  assert.deepEqual(view.totals.activity, {
    activeHouseholds: 13,
    realHouseholds: 16,
    stillUsing: 11,
    stillUsingEligible: 13,
    sharedHouseholds: 2,
    multiMemberHouseholds: 5,
    shoppingHouseholds: 3,
  });
  assert.equal(activity.formatShare(view.totals.activity.stillUsing, view.totals.activity.stillUsingEligible), "11 of 13");
});

await test("page: with an older Grocery function every activity number is unknown (not available yet), never 0", () => {
  const view = pageData.buildLaunchView(pageInput(), NOW);
  const { realHouseholds, ...activityOnly } = view.totals.activity;
  assert.equal(realHouseholds, 2, "the denominator is the ordinary real-households total");
  assert.deepEqual(Object.values(activityOnly), [null, null, null, null, null, null]);
  assert.deepEqual(view.activity.weeks, []);
});

await test("page: an activity total from an older day than the sign-up totals is not shown (a function rolled back)", () => {
  const withActivity = appDb.validateAppDbSummary(fixture("app-db-summary-activity.json"), ACT_NOW);
  const older = appDb.appDbDailyRows(withActivity, "2026-11-01").filter((row) => row.metric.startsWith("total_"));
  const { totals } = withActivity;
  const plain = { ...withActivity, totals: Object.fromEntries(Object.entries(totals).filter(([key]) => !ACTIVITY_TOTAL_KEYS.includes(key))), daily: [] };
  const today = appDb.appDbDailyRows(plain, "2026-11-02");
  const view = pageData.buildLaunchView(activityInput([...older, ...today]), ACT_NOW);
  assert.equal(view.totals.asOfDate, "2026-11-02");
  const { realHouseholds, ...activityOnly } = view.totals.activity;
  assert.equal(realHouseholds, 16);
  assert.deepEqual(Object.values(activityOnly), [null, null, null, null, null, null]);
});

await test("page: the weekly trend reads each finished week's Sunday (Mon–Sun, from launch) and today for the last 7 days", () => {
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary-activity.json"), ACT_NOW);
  const view = pageData.buildLaunchView(activityInput(appDb.appDbDailyRows(summary, "2026-11-02")), ACT_NOW);
  assert.deepEqual(view.activity.weeks, [
    { since: "2026-10-27", until: "2026-11-02", current: true, activeHouseholds: 13, realHouseholds: 16, stillUsing: 11, stillUsingEligible: 13 },
    { since: "2026-10-26", until: "2026-11-01", current: false, activeHouseholds: 14, realHouseholds: 16, stillUsing: 11, stillUsingEligible: 12 },
    { since: "2026-10-21", until: "2026-10-25", current: false, activeHouseholds: 3, realHouseholds: 12, stillUsing: 0, stillUsingEligible: 0 },
  ]);
  // A week whose Sunday row is missing shows unknown (a dash), never 0.
  const gap = appDb.appDbDailyRows(summary, "2026-11-02").filter((row) => !(row.metric_date === "2026-10-25" && ACTIVITY_DAILY_KEYS.includes(row.metric)));
  const week = pageData.buildLaunchView(activityInput(gap), ACT_NOW).activity.weeks.at(-1);
  assert.deepEqual([week.activeHouseholds, week.realHouseholds, week.stillUsing, week.stillUsingEligible], [null, null, null, null]);
  // On a Sunday the week isn't finished yet: the top row is the last 7 days (= that week).
  const sunday = activity.activityTrend(appDb.appDbDailyRows(summary, "2026-11-02"), "2026-11-01");
  assert.deepEqual(sunday.map((w) => [w.since, w.until, w.current]), [["2026-10-26", "2026-11-01", true], ["2026-10-21", "2026-10-25", false]]);
  // Launch week itself: only the last-7-days row, starting on the release day.
  assert.deepEqual(activity.activityTrend(appDb.appDbDailyRows(summary, "2026-11-02"), "2026-10-23").map((w) => [w.since, w.until, w.current]), [["2026-10-21", "2026-10-23", true]]);
  assert.equal(activity.weekStart("2026-10-21"), "2026-10-19");
  assert.equal(activity.weekStart("2026-11-01"), "2026-10-26");
  assert.equal(activity.weekStart("2026-11-02"), "2026-11-02");
});

await test("page: the weekly table's 'Last 7 days' row reads the same as-of day as the tiles, not today", () => {
  // The last good sync was yesterday (Sun 11/1, ET): nothing is stored for today yet.
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary-activity.json"), ACT_NOW);
  const yesterday = appDb.appDbDailyRows({ ...summary, daily: summary.daily.filter((day) => day.date <= "2026-11-01") }, "2026-11-01");
  const view = pageData.buildLaunchView(activityInput(yesterday), ACT_NOW);
  assert.equal(view.today, "2026-11-02");
  assert.equal(view.totals.asOfDate, "2026-11-01");
  const top = view.activity.weeks[0];
  assert.deepEqual([top.since, top.until, top.current], ["2026-10-26", "2026-11-01", true]);
  // Numbers from that day's stored row, never a dash or a 0 for a day with no row.
  assert.deepEqual([top.activeHouseholds, top.realHouseholds, top.stillUsing, top.stillUsingEligible], [14, 16, 11, 12]);
  // The finished weeks stop before the as-of day's week.
  assert.deepEqual(view.activity.weeks.map((week) => week.until), ["2026-11-01", "2026-10-25"]);
});

await test("words: shares are 'N of M'; a percentage only from 20 households up; a dash when unknown", () => {
  assert.equal(activity.PERCENT_MIN_HOUSEHOLDS, 20);
  assert.equal(activity.formatShare(6, 11), "6 of 11");
  assert.equal(activity.formatShare(19, 19), "19 of 19");
  assert.equal(activity.formatShare(13, 20), "13 of 20 (65%)");
  assert.equal(activity.formatShare(1200, 2000), "1,200 of 2,000 (60%)");
  assert.equal(activity.formatShare(0, 0), "0 of 0");
  assert.equal(activity.formatShare(null, 11), "–");
  assert.equal(activity.formatShare(3, null), "–");
  assert.deepEqual(activity.shareParts(6, 11), { text: "6 of 11", percent: null });
  assert.deepEqual(activity.shareParts(13, 20), { text: "13 of 20", percent: "65%" });
});

await test("page markup: a 'Still using it' section with four N-of-M tiles, a 3-column weekly table and a not-available state", () => {
  const page = launchSource("LaunchPage.tsx");
  assert.match(page, /title="Still using it"/);
  for (const label of ["Used it in the last 7 days", "Still using it a week later", "Used together", "Shopped with the list"]) {
    assert.ok(page.includes(`label="${label}"`), label);
  }
  assert.match(page, /households that signed up 7\+ days ago used it in the last 7 days/);
  assert.doesNotMatch(page, /used it again/);
  // The "Used together" caveat names exactly the actions the SQL records no person for.
  assert.match(page, /checking items off, checking the pantry, marking a planned meal done and adding a recipe don't record who did them, so they aren't seen here/);
  assert.match(page, /head=\{\["Week", "Used it that week", "Still using it a week later"\]\}/);
  assert.match(page, /Not available yet\. These numbers start once the app&apos;s database update for them is live\./);
  // The section sits above the sign-ups, right under the headline tiles.
  assert.ok(page.indexOf("<ActivitySection") < page.indexOf('<Section id="signups"'));
  // No percentage is built in the component itself: shareParts decides (20+ households only).
  const section = page.slice(page.indexOf("function ShareCell"), page.indexOf("function rangeText"));
  assert.doesNotMatch(section, /\* 100|toFixed|Math\.round/);
});

await test("page: the activity part of the page model carries counts only", () => {
  const summary = appDb.validateAppDbSummary(fixture("app-db-summary-activity.json"), ACT_NOW);
  const view = pageData.buildLaunchView(activityInput(appDb.appDbDailyRows(summary, "2026-11-02")), ACT_NOW);
  const text = JSON.stringify({ totals: view.totals.activity, weeks: view.activity.weeks });
  assert.doesNotMatch(text, /@|[0-9a-f]{8}-[0-9a-f]{4}|secret|household_id|user_id/i);
  for (const week of view.activity.weeks) {
    for (const [key, value] of Object.entries(week)) {
      if (!["since", "until", "current"].includes(key)) assert.ok(value === null || Number.isInteger(value), key);
    }
  }
});

await test("words: Reddit stats use singular and plural correctly", () => {
  assert.equal(format.redditStats(1600, 1, 1), "1,600 views · 1 upvote · 1 comment");
  assert.equal(format.redditStats(null, 2, 0), "views – · 2 upvotes · 0 comments");
  assert.equal(format.redditStats(1, null, null), "1 view · – upvotes · – comments");
});

await test("layout: every grid on the Launch page has explicit shrinkable base columns, and the two-up children can shrink", () => {
  for (const file of ["LaunchPage.tsx", "LaunchManualPanels.tsx", "DailyChart.tsx"]) {
    const text = launchSource(file);
    const classNames = [...text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)].map((m) => m[1] ?? m[2]);
    for (const cls of classNames.filter((c) => /(^|\s)grid(\s|$)/.test(c))) {
      // An unprefixed grid-cols-N is repeat(N, minmax(0, 1fr)): a wide child can't widen the page.
      assert.match(cls, /(^|\s)grid-cols-\d+(\s|$)/, `${file}: "${cls}" needs an unprefixed grid-cols-N so a wide child can't widen the page`);
    }
  }
  const page = launchSource("LaunchPage.tsx");
  const twoUp = [...page.matchAll(/<div className="mt-6 grid[^"]*">\s*<div className="([^"]*)">/g)];
  assert.ok(twoUp.length >= 2, "both two-up table grids found");
  for (const match of twoUp) assert.match(match[1], /(^|\s)min-w-0(\s|$)/);
});

await test("layout: tables with more than three columns become label/value cards when their own box is narrow", () => {
  const page = launchSource("LaunchPage.tsx");
  const table = page.slice(page.indexOf("const STACK_CLASSES"), page.indexOf("function rangeText"));
  // Container queries on the table's own box (a half-width column stacks too), not the window.
  assert.match(table, /className="@container min-w-0"/);
  // 5+ columns (App Store hand reads, accounts by day) stack below 36rem; 4 columns below 20rem.
  assert.match(table, /wide: \{ cards: "space-y-2 @min-\[36rem\]:hidden", table: "hidden overflow-x-auto @min-\[36rem\]:block" \}/);
  assert.match(table, /medium: \{ cards: "space-y-2 @min-\[20rem\]:hidden", table: "hidden overflow-x-auto @min-\[20rem\]:block" \}/);
  assert.match(table, /head\.length >= 5 \? STACK_CLASSES\.wide : head\.length > 3 \? STACK_CLASSES\.medium : null/);
  // The label column wraps; only the number columns stay on one line. Headers may wrap (no nowrap on th).
  assert.match(table, /index > 0 \? "whitespace-nowrap text-right tabular-nums" : "[^"]*\[overflow-wrap:anywhere\]/);
  const th = table.match(/<th [^>]*className=\{`([^`]*)`\}/)?.[1] ?? "";
  assert.ok(th && !/whitespace-nowrap/.test(th), "table headers may wrap");
  assert.match(page, /"Family"/);
  // The App Store table has 6 columns and the accounts table 7, so both stack.
  assert.match(page, /head=\{\["Read on", "Window", "Impressions", "Page views", "First downloads", "Page view → download"\]\}/);
  assert.match(page, /head=\{\["Day", "Real", "Apple", "Email", "Deleted later", "Not confirmed", "Family"\]\}/);
});

await test("layout: 2–3 column tables fit a 274 px phone card (no fixed table width; label column min ≤ 6rem)", () => {
  const page = launchSource("LaunchPage.tsx");
  const table = page.slice(page.indexOf("function Table("), page.indexOf("export function LaunchPageBody"));
  const tableClass = table.match(/<table className="([^"]*)"/)?.[1];
  assert.ok(tableClass, "table class found");
  // A fixed min width wider than the card (18rem = 288 px > 274 px at 390) cut the last column's digits.
  assert.doesNotMatch(tableClass, /min-w-\[/, "the table must not set a fixed min width");
  assert.match(tableClass, /(^|\s)w-full(\s|$)/);
  for (const [, rem] of table.matchAll(/min-w-\[(\d+(?:\.\d+)?)rem\]/g)) {
    assert.ok(Number(rem) <= 6, `a ${rem}rem column minimum leaves too little room for the numbers on a phone`);
  }
  // Number cells and their headers stay on one line, so a value is never broken across lines.
  assert.match(table, /index > 0 \? "whitespace-nowrap text-right tabular-nums"/);
});

// ─── chart model (Option A, Brent 10/28) ──────────────────────────────────

const chart = await import("../src/lib/launch-metrics/chart-model.ts");

await test("chart: y-axis ticks are clean numbers from 0, 2 to 6 of them, at or above the peak", () => {
  assert.deepEqual(chart.axisScale(0), { max: 1, ticks: [0, 1] });
  assert.deepEqual(chart.axisScale(1), { max: 2, ticks: [0, 1, 2] });
  assert.deepEqual(chart.axisScale(2), { max: 2, ticks: [0, 1, 2] });
  assert.deepEqual(chart.axisScale(3), { max: 3, ticks: [0, 1, 2, 3] });
  assert.deepEqual(chart.axisScale(5), { max: 5, ticks: [0, 1, 2, 3, 4, 5] });
  assert.deepEqual(chart.axisScale(7), { max: 8, ticks: [0, 2, 4, 6, 8] });
  assert.deepEqual(chart.axisScale(12), { max: 15, ticks: [0, 5, 10, 15] });
  assert.deepEqual(chart.axisScale(100), { max: 100, ticks: [0, 25, 50, 75, 100] });
  assert.deepEqual(chart.axisScale(1234), { max: 1500, ticks: [0, 500, 1000, 1500] });
  assert.deepEqual(chart.axisScale(-4), { max: 1, ticks: [0, 1] });
  assert.deepEqual(chart.axisScale(Number.NaN), { max: 1, ticks: [0, 1] });
  for (let peak = 0; peak <= 5000; peak += 37) {
    const { max, ticks } = chart.axisScale(peak);
    assert.ok(max >= peak, `max ${max} >= peak ${peak}`);
    assert.ok(ticks.length >= 2 && ticks.length <= 6, `${ticks.length} ticks for ${peak}`);
    assert.equal(ticks[0], 0);
    assert.equal(ticks.at(-1), max);
    assert.ok(ticks.every((t) => Number.isInteger(t)), `whole ticks for ${peak}`);
    const steps = new Set(ticks.slice(1).map((t, i) => t - ticks[i]));
    assert.equal(steps.size, 1, `even steps for ${peak}`);
  }
  assert.deepEqual([0, 25, 999, 1000, 1500, 2_000_000].map(chart.formatTick), ["0", "25", "999", "1K", "1.5K", "2M"]);
});

const week = dates.dateRange("2026-10-21", "2026-10-28");

await test("chart: every day gets a full date when the slot is wide (desktop)", () => {
  const labels = chart.xLabels(week, 80);
  assert.deepEqual(labels.map((l) => l.index), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(labels.map((l) => l.text), ["Oct 21", "Oct 22", "Oct 23", "Oct 24", "Oct 25", "Oct 26", "Oct 27", "Oct 28"]);
});

await test("chart: a phone-width slot keeps every day but writes the month only once", () => {
  const labels = chart.xLabels(week, 38);
  assert.deepEqual(labels.map((l) => l.index), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(labels.map((l) => l.text), ["Oct 21", "22", "23", "24", "25", "26", "27", "28"]);
});

await test("chart: crowded days thin to every 2nd (then 3rd, 4th, 7th) day; the last day is always labelled; no two labels collide", () => {
  const month = dates.dateRange("2026-10-21", "2026-11-19");
  const every2 = chart.xLabels(month, 14);
  assert.equal(every2[0].index, 0);
  assert.equal(every2.at(-1).index, month.length - 1);
  assert.ok(every2.slice(1, -1).every((l) => l.index % 2 === 0), "every other day");
  // The month is written where it changes.
  const novFirst = every2.findIndex((l) => l.index >= month.indexOf("2026-11-01"));
  assert.match(every2[novFirst].text, /^Nov \d+$/, every2.map((l) => l.text).join(","));
  assert.ok(every2.slice(novFirst + 1).every((l) => /^\d+$/.test(l.text)), "month only where it changes");
  for (const slot of [4, 7, 10, 14, 20, 30, 45]) {
    const labels = chart.xLabels(month, slot);
    assert.equal(labels.at(-1).index, month.length - 1, `last day labelled at slot ${slot}`);
    for (let i = 1; i < labels.length; i += 1) {
      const gap = (labels[i].index - labels[i - 1].index) * slot;
      assert.ok(gap >= (chart.labelWidth(labels[i].text) + chart.labelWidth(labels[i - 1].text)) / 2, `labels ${i - 1}/${i} collide at slot ${slot}`);
    }
  }
  const sparse = chart.xLabels(month, 4);
  assert.ok(sparse.length >= 3 && sparse.length < 12, `${sparse.length} labels at 4px a day`);
  assert.deepEqual(chart.xLabels([], 50), []);
});

await test("chart: event markers are one per day, numbered 1.. in date order; days outside the chart are left out", () => {
  const markers = chart.markerDays(week, [
    { date: "2026-10-21", label: "Release", kind: "Release", timeLabel: "9:00 AM" },
    { date: "2026-10-26", label: "Second thing", kind: "Users", timeLabel: "1:00 PM" },
    { date: "2026-10-23", label: "Family joins", kind: "Users" },
    { date: "2026-10-26", label: "Third thing", kind: "Marketing", timeLabel: "2:00 PM" },
    { date: "2026-10-12", label: "Before the chart", kind: "Other" },
    { date: "2026-11-02", label: "After the chart", kind: "Other" },
  ]);
  assert.deepEqual(markers.map((m) => [m.date, m.index, m.number, m.events.length]), [
    ["2026-10-21", 0, 1, 1],
    ["2026-10-23", 2, 2, 1],
    ["2026-10-26", 5, 3, 2],
  ]);
  assert.deepEqual(markers[2].events.map((e) => e.label), ["Second thing", "Third thing"]);
  assert.equal(markers[1].events[0].timeLabel, null);
  assert.deepEqual(chart.markerDays(week, []), []);
});

await test("chart: markers that would overlap go to a second (third) row; spaced markers stay in one", () => {
  assert.deepEqual(chart.markerRows([10, 60, 110], 24), [0, 0, 0]);
  assert.deepEqual(chart.markerRows([10, 20, 30, 80], 24), [0, 1, 2, 0]);
  assert.deepEqual(chart.markerRows([10, 12, 14, 16], 24, 3).slice(0, 3), [0, 1, 2]);
});

await test("chart: the running total carries a stored total over gaps, and draws nothing before the first or after the last stored day", () => {
  assert.deepEqual(chart.runningTotal([null, null, 0, null, 2, null, 3, null]), [null, null, 0, 0, 2, 2, 3, null]);
  assert.deepEqual(chart.runningTotal([null, null]), [null, null]);
  assert.deepEqual(chart.runningTotal([]), []);
  // A total can go down (an account deleted later): it is shown as stored, never recomputed.
  assert.deepEqual(chart.runningTotal([2, null, 1]), [2, 2, 1]);
  // From the page model: Oct 26 has total 1 and Oct 27 the summary total.
  const view = pageData.buildLaunchView(pageInput(), NOW);
  const line = chart.runningTotal(view.signups.days.map((d) => d.totalReal));
  assert.deepEqual(line.slice(0, 5), [null, null, null, null, null]);
  assert.equal(line[5], 1);
  assert.equal(line.at(-1), view.totals.realUsers);
});

await test("chart: website days before tracking began are a 'not tracked' span, not zeros", () => {
  assert.deepEqual(chart.notTrackedSpan(week, "2026-10-26"), { from: 0, to: 4 });
  assert.equal(chart.notTrackedSpan(week, "2026-10-21"), null);
  assert.equal(chart.notTrackedSpan(week, "2026-10-01"), null);
  assert.deepEqual(chart.notTrackedSpan(week, "2026-11-30"), { from: 0, to: 7 });
  assert.equal(chart.notTrackedSpan(week, null), null);
  assert.equal(chart.notTrackedSpan([], "2026-10-26"), null);
  assert.equal(dates.WEBSITE_TRACKING_START_DATE, "2026-10-26");
  // The page model passes the start; a stored number on an earlier day moves it earlier (real data is never hidden).
  const view = pageData.buildLaunchView(pageInput(), NOW);
  const firstWithData = view.website.days.find((d) => d.visitors > 0 || d.pageviews > 0 || d.taps > 0)?.date;
  assert.equal(view.website.trackingSince, firstWithData < "2026-10-26" ? firstWithData : "2026-10-26");
  const early = pageData.buildLaunchView(pageInput({ daily: [{ metric_date: "2026-10-22", source: "web", metric: "visitors", dimension: "", value: 4 }] }), NOW);
  assert.equal(early.website.trackingSince, "2026-10-22");
  const empty = pageData.buildLaunchView(pageInput({ daily: [] }), NOW);
  assert.equal(empty.website.trackingSince, "2026-10-26");
});

await test("chart: no-data states (all zero or all missing) are detected; columns never wider than 24px", () => {
  assert.equal(chart.isAllEmpty([[0, 0], [null, 0]]), true);
  assert.equal(chart.isAllEmpty([[]]), true);
  assert.equal(chart.isAllEmpty([[0, 1]]), false);
  assert.equal(chart.columnWidth(200), 24);
  assert.equal(chart.columnWidth(20), 11);
  assert.equal(chart.columnWidth(2), 2);
  assert.ok(chart.columnWidth(200, 2) <= 24);
  assert.ok(chart.columnWidth(30, 2) > 2);
});

await test("charts: one scale per chart (no own-scale line), no red on data, colour tokens defined, markers instead of dashed lines", () => {
  const charts = launchSource("DailyChart.tsx");
  const page = launchSource("LaunchPage.tsx");
  assert.match(charts, /^"use client";/);
  assert.doesNotMatch(charts, /own scale/);
  assert.doesNotMatch(charts, /strokeDasharray/);
  assert.doesNotMatch(charts, /preserveAspectRatio="none"/, "drawn at real width, not stretched");
  assert.doesNotMatch(page, /\bline=\{/, "no second-scale line prop");
  assert.doesNotMatch(page + charts, /fill-accent|bg-accent|var\(--accent\)|fill-danger|var\(--danger\)/, "data never wears the alarm red");
  assert.doesNotMatch(page, /dashed lines/);
  assert.match(page, /numbered markers/);
  // Tooltips work on hover, tap and keyboard focus.
  for (const handler of ["onPointerMove", "onPointerDown", "onKeyDown", "onFocus", "ArrowRight", "ArrowLeft", 'role="status"']) {
    assert.ok(charts.includes(handler), handler);
  }
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  for (const token of ["--chart-1", "--chart-2", "--chart-3", "--chart-neutral", "--chart-grid", "--chart-axis", "--chart-hatch", "--chart-hover", "--chart-text-2", "--chart-1-wash"]) {
    // A colour, or (redesign S1) one value per theme / an alias of another token.
    assert.match(css, new RegExp(`${token}:\\s*(#|rgba?\\(|light-dark\\(|var\\(--)`), token);
    for (const use of [...(page + charts).matchAll(/var\((--chart-[a-z0-9-]+)\)/g)].map((m) => m[1])) {
      assert.match(css, new RegExp(`${use}:`), `${use} is defined`);
    }
  }
  // Sign-ups: real users blue, not confirmed orange, family grey and not counted.
  assert.match(page, /label: "Real users", color: "var\(--chart-1\)"/);
  assert.match(page, /label: "Started, not confirmed", color: "var\(--chart-2\)"/);
  assert.match(page, /label: "Family \(not counted\)", color: "var\(--chart-neutral\)", values: [^\n]*counted: false/);
});

await test("tiles: short sentence-case labels that wrap; the status pill sits beside the number, not on the label", () => {
  const page = launchSource("LaunchPage.tsx");
  const tile = page.slice(page.indexOf("function Tile("), page.indexOf("function ChartTitle("));
  assert.doesNotMatch(tile, /uppercase/);
  assert.match(tile, /\[overflow-wrap:anywhere\]">\{label\}/);
  // The badge is rendered in the number's row.
  assert.match(tile, /\{value\}<\/p>\s*\{badge\}/);
  // The headline tiles of the page body (the Reminders section's own "Turned off" tile is checked with its section).
  const labels = [...page.slice(page.indexOf("export function LaunchPageBody")).matchAll(/<Tile\s+label="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Real users", "Not confirmed", "Paying Plus", "App downloads", "Website visitors", "Google search clicks"]);
  for (const label of labels) {
    assert.ok(label.length <= 20, label);
    assert.equal(label[0], label[0].toUpperCase());
    // Sentence case; "Plus" is the product's name.
    assert.equal(label.slice(1).replace(/\bPlus\b/, "plus"), label.slice(1).toLowerCase(), `${label} is sentence case`);
  }
});

await test("words: chart-key and tooltip dates and New York clock times", () => {
  assert.equal(format.formatWeekdayDay("2026-10-26"), "Mon Oct 26");
  assert.equal(format.formatEtClock("2026-10-26T18:05:00Z"), "2:05 PM");
  assert.equal(format.formatEtClock("2026-11-02T18:05:00Z"), "1:05 PM");
});

await test("manual: Remove asks first (two-step inline confirm, no browser dialog)", () => {
  const panels = launchSource("LaunchManualPanels.tsx");
  assert.ok(!/window\.confirm|\bconfirm\(/.test(panels));
  assert.ok(!/onClick=\{\(\) => remove\(/.test(panels), "Remove must not delete on the first click");
  assert.match(panels, /Yes, remove/);
  assert.equal((panels.match(/<ConfirmRemove\b/g) ?? []).length, 2);
});

await test("refresh: a network error ends in a message, not a silent failure", () => {
  const panels = launchSource("LaunchManualPanels.tsx");
  const refresh = panels.slice(panels.indexOf("async function refresh()"), panels.indexOf("return (", panels.indexOf("async function refresh()")));
  assert.match(refresh, /catch\s*\{[\s\S]*toast\(/);
});

// ─── manual-entry routes: the launch owner's session only (review L2) ──────
// The real route handlers and route-auth run; only the Supabase client is a
// fake that records writes. Synthetic ids only.

{
  const { registerHooks } = await import("node:module");
  const OWNER = "00000000-0000-4000-8000-0000000000a1";
  const OTHER = "00000000-0000-4000-8000-0000000000b2";
  const ROW = "00000000-0000-4000-8000-0000000000c3";
  const routeState = { sessionUser: null, writes: [] };
  globalThis.__launchRouteTestDb = {
    auth: {
      getUser: async () => ({ data: { user: routeState.sessionUser ? { id: routeState.sessionUser, email: "synthetic-person@example.test" } : null }, error: null }),
      admin: { getUserById: async (id) => ({ data: { user: { id } }, error: null }) },
    },
    from(table) {
      const q = { table, op: "select", filters: [], payload: null };
      const done = (single) => {
        if (q.op !== "select") routeState.writes.push(q);
        const row = { id: ROW, ...(q.payload ?? {}) };
        return { data: single ? row : [row], error: null };
      };
      const b = {
        select: () => b, order: () => b, limit: () => b,
        eq: (k, v) => { q.filters.push([k, v]); return b; },
        insert: (v) => { q.op = "insert"; q.payload = v; return b; },
        update: (v) => { q.op = "update"; q.payload = v; return b; },
        delete: () => { q.op = "delete"; return b; },
        single: async () => done(true),
        maybeSingle: async () => done(true),
        then: (resolve, reject) => Promise.resolve(done(false)).then(resolve, reject),
      };
      return b;
    },
  };
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@/lib/supabase/server") {
        return {
          shortCircuit: true,
          url: "data:text/javascript," + encodeURIComponent("export const createSupabaseServerClient = async () => globalThis.__launchRouteTestDb; export const createSupabaseAdminClient = () => globalThis.__launchRouteTestDb;"),
        };
      }
      return next(specifier, context);
    },
  });
  const savedEnv = { ...process.env };
  for (const key of ["MISSION_CONTROL_API_KEY", "MISSION_CONTROL_ACTIONS_API_KEY", "MISSION_CONTROL_FAMCAL_API_KEY"]) delete process.env[key];
  const { NextRequest } = await import("next/server");
  const reddit = await import("../src/app/api/launch-metrics/reddit/route.ts");
  const redditItem = await import("../src/app/api/launch-metrics/reddit/[id]/route.ts");
  const milestones = await import("../src/app/api/launch-metrics/milestones/route.ts");
  const milestoneItem = await import("../src/app/api/launch-metrics/milestones/[id]/route.ts");
  const ctx = () => ({ params: Promise.resolve({ id: ROW }) });
  const call = (handler, path, method, body) =>
    handler(
      new NextRequest(`https://baseline.example/api/launch-metrics/${path}`, {
        method,
        headers: { host: "baseline.example", origin: "https://baseline.example", "content-type": "application/json" },
        ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }),
      }),
      ctx()
    );
  const post = { label: "Synthetic post", subreddit: "r/apps", posted_at: "2026-10-26T14:40:00Z" };
  const event = { label: "Synthetic event", kind: "Other", happened_at: "2026-10-26T14:40:00Z" };
  const routes = [
    ["reddit POST", () => call(reddit.POST, "reddit", "POST", post), 201],
    ["reddit PATCH", () => call(redditItem.PATCH, `reddit/${ROW}`, "PATCH", { label: "Synthetic change" }), 200],
    ["reddit DELETE", () => call(redditItem.DELETE, `reddit/${ROW}`, "DELETE"), 200],
    ["milestones POST", () => call(milestones.POST, "milestones", "POST", event), 201],
    ["milestones PATCH", () => call(milestoneItem.PATCH, `milestones/${ROW}`, "PATCH", { label: "Synthetic change" }), 200],
    ["milestones DELETE", () => call(milestoneItem.DELETE, `milestones/${ROW}`, "DELETE"), 200],
  ];

  try {
    await test("routes: every manual-entry write refuses a signed-in session that is not the launch owner (403, zero writes)", async () => {
      process.env.MISSION_CONTROL_USER_ID = OWNER;
      routeState.sessionUser = OTHER;
      for (const [label, run] of routes) {
        routeState.writes = [];
        const response = await run();
        assert.equal(response.status, 403, label);
        assert.deepEqual(await response.json(), { error: "Forbidden" }, label);
        assert.equal(routeState.writes.length, 0, `${label} wrote`);
      }
    });

    await test("routes: with no owner configured, nobody can write (fails closed, zero writes)", async () => {
      routeState.sessionUser = OWNER;
      for (const unset of [undefined, "", "   "]) {
        if (unset === undefined) delete process.env.MISSION_CONTROL_USER_ID;
        else process.env.MISSION_CONTROL_USER_ID = unset;
        for (const [label, run] of routes) {
          routeState.writes = [];
          assert.equal((await run()).status, 403, `${label} owner=${JSON.stringify(unset)}`);
          assert.equal(routeState.writes.length, 0);
        }
      }
    });

    await test("routes: the launch owner's session still writes, bound to the owner's id", async () => {
      process.env.MISSION_CONTROL_USER_ID = OWNER;
      routeState.sessionUser = OWNER;
      for (const [label, run, status] of routes) {
        routeState.writes = [];
        assert.equal((await run()).status, status, label);
        assert.equal(routeState.writes.length, 1, label);
        const [write] = routeState.writes;
        if (write.op === "insert") assert.equal(write.payload.user_id, OWNER, label);
        else assert.ok(write.filters.some(([k, v]) => k === "user_id" && v === OWNER), label);
      }
    });

    await test("routes: no session is still 401, before the owner check", async () => {
      process.env.MISSION_CONTROL_USER_ID = OWNER;
      routeState.sessionUser = null;
      for (const [label, run] of routes) {
        routeState.writes = [];
        assert.equal((await run()).status, 401, label);
        assert.equal(routeState.writes.length, 0);
      }
    });
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }
}

// ─── get_launch_metrics MCP tool (Brent 12/10): read-only, counts only ─────
// Synthetic fixture only (no real number, id or name). The ratings lookup is a
// fake fetch; nothing leaves the machine. The real MCP route runs with the
// Supabase client swapped for a fake that records every call.

{
  const mcpSummary = await import("../src/lib/launch-metrics/mcp-summary.ts").catch(() => null);
  const pageData = await import("../src/lib/launch-metrics/page-data.ts");
  const OWNER = "00000000-0000-4000-8000-0000000000a1";
  const OTHER = "00000000-0000-4000-8000-0000000000b2";
  const RUN_ID = "00000000-0000-4000-8000-0000000000d4";
  const APP_ID = "1234567890";
  const NOW = new Date("2026-11-12T15:00:00Z"); // Thursday; New York 10:00
  const needSummary = () => assert.ok(mcpSummary, "src/lib/launch-metrics/mcp-summary.ts is missing");

  const day = (date, source, metric, value, dimension = "") => ({ metric_date: date, source, metric, dimension, value });
  const datesBetween = (from, to) => {
    const out = [];
    for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) out.push(d);
    return out;
  };
  function launchFixtureDaily() {
    const rows = [];
    // App database (New York days): sign-ups every day from Mon 10-19, except Wed 11-04.
    for (const date of datesBetween("2026-10-19", "2026-11-12")) {
      if (date === "2026-11-04") continue;
      const n = Number(date.slice(8));
      rows.push(day(date, "app_db", "signups_real", n % 5), day(date, "app_db", "signups_apple", n % 3), day(date, "app_db", "signups_email", (n % 5) - (n % 3) > 0 ? (n % 5) - (n % 3) : 0));
    }
    // A Sunday late-evening sign-up stays on its New York Sunday (11-01), so in the week of 10-26.
    rows.push(day("2026-11-01", "app_db", "signups_unconfirmed", 1));
    for (const [metric, value] of Object.entries({
      total_real_users: 40, total_real_apple: 25, total_real_email: 15, total_real_unconfirmed: 3, total_family_accounts: 2, total_deleted_accounts: 1,
      total_real_households: 30, total_plus_paid: 4, total_plus_trial: 6, total_plus_comp: 2, total_active_households_7d: 12, total_still_using_households: 8,
      total_still_using_eligible: 20, total_shared_households_30d: 3, total_multi_member_households: 5, total_shopping_households_7d: 9,
      total_second_day_households: 7, total_second_day_eligible: 18,
    })) rows.push(day("2026-11-12", "app_db", metric, value));
    rows.push(day("2026-11-11", "app_db", "total_real_users", 38));
    // Website (UTC days) from 10-26; a referrer row is free text and must never come out.
    for (const date of datesBetween("2026-10-26", "2026-11-12")) {
      const n = Number(date.slice(8));
      rows.push(day(date, "web", "visitors", 10 + n), day(date, "web", "pageviews", 20 + n), day(date, "web", "app_store_taps", n % 4));
    }
    rows.push(day("2026-11-08", "web", "pageviews", 99, "referrer:synthetic-referrer.example"));
    // Search Console (Pacific days), lags to 11-09.
    for (const date of datesBetween("2026-10-21", "2026-11-09")) {
      const n = Number(date.slice(8));
      rows.push(day(date, "search_console", "clicks", n % 3), day(date, "search_console", "impressions", 30 + n), day(date, "search_console", "position", 7.5));
    }
    // Apple report days: engagement to 11-09, downloads to 11-08.
    for (const date of datesBetween("2026-10-21", "2026-11-09")) {
      const n = Number(date.slice(8));
      rows.push(
        day(date, "apple", "impressions", 100 + n), day(date, "apple", "impressions_unique", 80 + n),
        day(date, "apple", "product_page_views", 20 + n), day(date, "apple", "product_page_views_unique", 15 + (n % 7))
      );
      if (date <= "2026-11-08") rows.push(day(date, "apple", "first_downloads", n % 6), day(date, "apple", "redownloads", n % 2));
      rows.push(day(date, "apple", "first_downloads", 1, "source_type:App Store search"));
    }
    return rows.sort((a, b) => a.metric_date.localeCompare(b.metric_date) || a.source.localeCompare(b.source) || a.metric.localeCompare(b.metric) || a.dimension.localeCompare(b.dimension));
  }

  const TABLES = () => ({
    launch_metric_daily: launchFixtureDaily(),
    launch_source_snapshots: [{ payload: { since: "2026-11-01", until: "2026-11-09", top_queries: [{ label: "synthetic secret search", clicks: 2, impressions: 9, position: 3 }], top_pages: [{ label: "https://synthetic.example/page", clicks: 1, impressions: 4, position: 2 }] } }],
    launch_metric_runs: [
      { id: RUN_ID, trigger: "cron", kind: "light", started_at: "2026-11-12T14:15:00Z", finished_at: "2026-11-12T14:15:20Z", status: "ok", sources: { app_db: "ok", web: "ok", search_console: "skipped", apple: "skipped" } },
      { id: "00000000-0000-4000-8000-0000000000d5", trigger: "manual", kind: "full", started_at: "2026-11-12T11:30:00Z", finished_at: "2026-11-12T11:31:00Z", status: "ok", sources: { app_db: "ok", web: "ok", search_console: "ok", apple: "ok" } },
    ],
    launch_reddit_posts: [{ id: "00000000-0000-4000-8000-0000000000e6", user_id: OWNER, label: "Synthetic reddit title", subreddit: "r/synthetic", posted_at: "2026-10-26T14:40:00Z", views: 5, upvotes: 1, comments: 0, stats_as_of: null }],
    launch_milestones: [{ id: "00000000-0000-4000-8000-0000000000f7", user_id: OWNER, label: "Synthetic milestone", kind: "Other", happened_at: "2026-10-26T14:40:00Z" }],
    launch_app_store_manual_reads: [{ id: "00000000-0000-4000-8000-000000000108", user_id: OWNER, read_on: "2026-10-30", contact_email: "synthetic-person@example.test" }],
  });

  /** A Supabase client that answers SELECTs from the fixture and records every call, writes included. */
  function recordingSupabase() {
    const tables = TABLES();
    const log = { queries: [], writes: [], rpcs: [] };
    const client = {
      auth: {
        getUser: async () => ({ data: { user: { id: OWNER, email: "synthetic-person@example.test" } }, error: null }),
        admin: { getUserById: async (id) => ({ data: { user: { id } }, error: null }) },
      },
      rpc: (name) => { log.rpcs.push(name); return Promise.resolve({ data: null, error: null }); },
      from(table) {
        const q = { table, calls: [], filters: [] };
        log.queries.push(q);
        let range = null;
        let limit = null;
        const result = () => {
          let rows = tables[table] ?? [];
          for (const [op, key, value] of q.filters) {
            rows = rows.filter((row) => (op === "eq" ? (key in row ? row[key] === value : key === "user_id" ? value === OWNER : true) : String(row[key]) >= value));
          }
          if (range) rows = rows.slice(range[0], range[1] + 1);
          if (limit !== null) rows = rows.slice(0, limit);
          return { data: rows.map((row) => { const { user_id, ...rest } = row; return table === "launch_metric_daily" ? rest : { ...rest, ...(user_id ? { user_id } : {}) }; }), error: null };
        };
        const builder = new Proxy({}, {
          get(_target, prop) {
            if (prop === "then") return (resolve, reject) => Promise.resolve(result()).then(resolve, reject);
            return (...args) => {
              q.calls.push(prop);
              if (["insert", "update", "upsert", "delete"].includes(prop)) log.writes.push({ table, op: prop });
              if (prop === "eq") q.filters.push(["eq", args[0], args[1]]);
              if (prop === "gte") q.filters.push(["gte", args[0], args[1]]);
              if (prop === "range") range = args;
              if (prop === "limit") limit = args[0];
              if (prop === "single" || prop === "maybeSingle") return Promise.resolve({ data: result().data[0] ?? null, error: null });
              return builder;
            };
          },
        });
        return builder;
      },
    };
    return { client, log };
  }

  function ratingsFetch(reply) {
    const calls = [];
    const fn = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return reply(String(url), init);
    };
    fn.calls = calls;
    return fn;
  }
  const okRatings = () => ratingsFetch(() => jsonResponse({ resultCount: 1, results: [{ trackId: 1234567890, sellerName: "Synthetic Seller", averageUserRating: 4.66667, userRatingCount: 12 }] }, 200, { "content-type": "text/javascript; charset=utf-8" }));

  const UUID_SHAPE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const EMAIL_SHAPE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
  /** Walk every key and value: no uuid, email, id-ish/user/token/secret key, app id or free text from the fixture. */
  function assertNoLeaks(value, path = "$") {
    if (Array.isArray(value)) return value.forEach((item, i) => assertNoLeaks(item, `${path}[${i}]`));
    if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) {
        const k = key.toLowerCase();
        assert.ok(!k.includes("id") && !k.startsWith("user") && !k.includes("token") && !k.includes("secret"), `key ${path}.${key}`);
        assertNoLeaks(inner, `${path}.${key}`);
      }
      return;
    }
    if (typeof value === "string") {
      assert.doesNotMatch(value, UUID_SHAPE, `uuid at ${path}`);
      assert.doesNotMatch(value, EMAIL_SHAPE, `email at ${path}`);
      for (const banned of [APP_ID, "synthetic secret search", "synthetic.example", "synthetic-referrer", "Synthetic reddit", "Synthetic milestone", "Synthetic Seller", "r/synthetic"]) {
        assert.ok(!value.includes(banned), `${banned} at ${path}`);
      }
    }
    if (typeof value === "number") assert.notEqual(String(value), APP_ID, `app id at ${path}`);
  }

  const deps = (overrides = {}) => {
    const db = recordingSupabase();
    return { db, deps: { supabase: db.client, userId: OWNER, tokenExpires: "2026-12-01", appId: APP_ID, fetchImpl: okRatings(), now: NOW, ...overrides } };
  };

  await test("launch mcp: weekly rows run Monday to Sunday, newest first, from each row's metric_date", () => {
    needSummary();
    const rows = mcpSummary.weeklyRows(launchFixtureDaily(), NOW, 8);
    // Release (Wed 10-21) is in the week of Mon 10-19; nothing older is listed even when 8 are asked for.
    assert.deepEqual(rows.map((r) => [r.week_start, r.week_end]), [["2026-11-09", "2026-11-15"], ["2026-11-02", "2026-11-08"], ["2026-10-26", "2026-11-01"], ["2026-10-19", "2026-10-25"]]);
    const [current, lastWeek, twoBack] = rows;
    // Monday 11-02 belongs to its own week, Sunday 11-01 to the week before.
    const expectSum = (from, to, source, metric) => launchFixtureDaily().filter((r) => r.source === source && r.metric === metric && r.dimension === "" && r.metric_date >= from && r.metric_date <= to).reduce((s, r) => s + r.value, 0);
    assert.equal(lastWeek.app.signups_real, expectSum("2026-11-02", "2026-11-08", "app_db", "signups_real"));
    assert.equal(twoBack.app.signups_real, expectSum("2026-10-26", "2026-11-01", "app_db", "signups_real"));
    assert.equal(twoBack.web.pageviews, expectSum("2026-10-26", "2026-11-01", "web", "pageviews"));
    // The referrer row (a dimension) is not in the day totals.
    assert.equal(lastWeek.web.pageviews, expectSum("2026-11-02", "2026-11-08", "web", "pageviews"));
    assert.equal(lastWeek.apple.impressions_unique, expectSum("2026-11-02", "2026-11-08", "apple", "impressions_unique"));
    assert.equal(lastWeek.apple.first_downloads, expectSum("2026-11-02", "2026-11-08", "apple", "first_downloads"));
    assert.equal(lastWeek.search_console.clicks, expectSum("2026-11-02", "2026-11-08", "search_console", "clicks"));
    assert.deepEqual(Object.keys(current.apple), ["impressions", "impressions_unique", "product_page_views", "product_page_views_unique", "first_downloads", "redownloads"]);
    assert.deepEqual(Object.keys(current.app), ["signups_real", "signups_apple", "signups_email"]);
    assert.deepEqual(Object.keys(current.search_console), ["clicks", "impressions"]);
    assert.deepEqual(Object.keys(current.web), ["visitors", "pageviews", "app_store_taps"]);
    assert.deepEqual(current.day_basis, mcpSummary.LAUNCH_DAY_BASIS);
    assert.match(current.day_basis.app_db, /New York/);
    assert.match(current.day_basis.web, /UTC/);
    assert.match(current.day_basis.search_console, /Pacific/);
    assert.match(current.day_basis.apple, /Apple's report day/);
  });

  await test("launch mcp: a Sunday-night row stays in its week (the stored day decides, not the UTC instant)", () => {
    needSummary();
    const daily = [day("2026-11-01", "app_db", "signups_real", 5), day("2026-11-02", "app_db", "signups_real", 7)];
    const rows = mcpSummary.weeklyRows(daily, NOW, 4);
    const week = (start) => rows.find((r) => r.week_start === start);
    assert.equal(week("2026-10-26").app.signups_real, 5);
    assert.equal(week("2026-11-02").app.signups_real, 7);
    // Sunday 23:30 New York is Monday 04:30 UTC: still the Sunday's week once now is past it.
    const sundayNight = mcpSummary.weeklyRows(daily, new Date("2026-11-02T04:30:00Z"), 2);
    assert.equal(sundayNight.find((r) => r.week_start === "2026-10-26").current, true, "New York is still on Sunday");
    assert.equal(sundayNight.find((r) => r.week_start === "2026-10-26").app.signups_real, 5);
  });

  await test("launch mcp: the current week is partial; missing days make a past week partial; a full past week is not", () => {
    needSummary();
    const rows = mcpSummary.weeklyRows(launchFixtureDaily(), NOW, 4);
    assert.equal(rows[0].current, true);
    assert.equal(rows[0].partial, true);
    assert.equal(rows.filter((r) => r.current).length, 1);
    // Week of 11-02: app_db has no 11-04 → 6 days → partial.
    assert.equal(rows[1].current, false);
    assert.equal(rows[1].days_covered.app_db, 6);
    assert.equal(rows[1].partial, true);
    // Missing numbers are null, not 0: no website row before 10-26.
    assert.equal(rows[3].days_covered.web, 0);
    assert.equal(rows[3].web.visitors, null);
    // A finished week with all seven days for every source is not partial.
    const full = [];
    for (const date of datesBetween("2026-10-26", "2026-11-01")) {
      for (const [source, metrics] of Object.entries(mcpSummary.WEEKLY_METRICS)) for (const metric of metrics) full.push(day(date, source, metric, 1));
    }
    const fullRows = mcpSummary.weeklyRows(full, NOW, 4);
    const fullWeek = fullRows.find((r) => r.week_start === "2026-10-26");
    assert.deepEqual(fullWeek.days_covered, { apple: 7, app_db: 7, search_console: 7, web: 7 });
    assert.equal(fullWeek.partial, false);
    assert.equal(fullWeek.apple.redownloads, 7);
    // Drop one Apple download day → partial again.
    const gap = full.filter((r) => !(r.source === "apple" && r.metric_date === "2026-10-29"));
    assert.equal(mcpSummary.weeklyRows(gap, NOW, 4).find((r) => r.week_start === "2026-10-26").partial, true);
    // A week whose Sunday is not over on the Pacific clock yet is partial even with 7 stored days.
    const lateSunday = mcpSummary.weeklyRows(full, new Date("2026-11-02T06:00:00Z"), 2); // Sun 23:00 Pacific
    assert.equal(lateSunday.find((r) => r.week_start === "2026-10-26").partial, true);
  });

  await test("launch mcp: weeks clamp to 1..26 (default 8)", () => {
    needSummary();
    assert.equal(mcpSummary.clampWeeks(0), 1);
    assert.equal(mcpSummary.clampWeeks(-5), 1);
    assert.equal(mcpSummary.clampWeeks(27), 26);
    assert.equal(mcpSummary.clampWeeks(1000), 26);
    assert.equal(mcpSummary.clampWeeks(3.7), 3);
    assert.equal(mcpSummary.clampWeeks(undefined), 8);
    assert.equal(mcpSummary.clampWeeks(Number.NaN), 8);
    const later = new Date("2027-09-01T15:00:00Z");
    assert.equal(mcpSummary.weeklyRows([], later, 100).length, 26);
    assert.equal(mcpSummary.weeklyRows([], later, 0).length, 1);
    assert.equal(mcpSummary.weeklyRows([], later, 8).length, 8);
    assert.equal(mcpSummary.weeklyRows([], later, 1)[0].week_start, "2027-08-30");
  });

  await test("launch mcp: totals and windows are the page's own numbers (same loader, same buildLaunchView)", async () => {
    needSummary();
    const { deps: d } = deps();
    const out = await mcpSummary.getLaunchMetrics(d, { weeks: 8, includeRatings: false });
    const page = pageData.buildLaunchView(await pageData.loadLaunchPageInput(recordingSupabase().client, OWNER, "2026-12-01"), NOW);
    const t = page.totals;
    assert.deepEqual(out.totals.app, {
      as_of: t.asOfDate, day_basis: mcpSummary.LAUNCH_DAY_BASIS.app_db, real_users: t.realUsers, real_apple: t.realApple, real_email: t.realEmail,
      unconfirmed: t.unconfirmed, family_accounts_not_counted: t.familyAccounts, deleted_accounts: t.deletedAccounts, households: t.realHouseholds,
      multi_member_households: t.activity.multiMemberHouseholds,
    });
    assert.equal(out.totals.app.real_users, 40);
    assert.equal(out.totals.app.as_of, "2026-11-12");
    assert.deepEqual(out.totals.plus, { as_of: t.plusAsOfDate, counted_by: "household", trial: t.plusTrial, paying: t.plusPaid, comp: t.plusComp });
    assert.deepEqual(out.totals.activity.still_using_a_week_later, { count: t.activity.stillUsing, of: t.activity.stillUsingEligible });
    assert.deepEqual(out.totals.activity.came_back_on_a_second_day, { count: t.reminders.secondDay, of: t.reminders.secondDayEligible });
    assert.deepEqual(out.totals.activity.active_households_7d, { count: t.activity.activeHouseholds, of: t.activity.realHouseholds });
    assert.deepEqual(out.totals.activity.shopping_households_7d, { count: t.activity.shoppingHouseholds, of: t.activity.realHouseholds });
    const a = page.appStore;
    const win = (w) => ({ since: w.since, until: w.until, days_covered: w.days, span_days: w.spanDays });
    assert.deepEqual(out.totals.app_store.engagement_window, win(a.engagementWindow));
    assert.deepEqual(out.totals.app_store.downloads_window, win(a.downloadsWindow));
    assert.deepEqual(out.totals.app_store.conversion, { rate: a.conversion, window: win(a.conversionWindow) });
    assert.equal(out.totals.app_store.downloads_window.until, "2026-11-08");
    assert.equal(out.totals.app_store.engagement_window.until, "2026-11-09");
    assert.equal(out.totals.app_store.impressions, a.impressions);
    assert.equal(out.totals.app_store.product_page_views, a.pageViews);
    assert.equal(out.totals.app_store.product_page_views_unique, a.pageViewsUnique);
    assert.equal(out.totals.app_store.first_downloads, a.firstDownloads);
    assert.equal(out.totals.app_store.redownloads, a.redownloads);
    // Unique impressions: the page doesn't show it; same covered days as the impressions headline.
    const engagementDates = new Set(a.days.filter((d) => d.date >= a.engagementWindow.since && d.date <= a.engagementWindow.until && (d.impressions !== null || d.pageViews !== null)).map((d) => d.date));
    assert.equal(out.totals.app_store.impressions_unique, launchFixtureDaily().filter((r) => r.source === "apple" && r.metric === "impressions_unique" && engagementDates.has(r.metric_date)).reduce((s, r) => s + r.value, 0));
    // "First downloads since launch": the page's chart sum.
    assert.equal(out.totals.app_store.first_downloads_since_launch.count, a.days.reduce((s, d) => s + (d.firstDownloads ?? 0), 0));
    assert.equal(out.totals.app_store.first_downloads_since_launch.since, "2026-10-21");
    assert.deepEqual(
      { clicks: out.totals.search_console.clicks, impressions: out.totals.search_console.impressions, ctr: out.totals.search_console.ctr, position: out.totals.search_console.position, until: out.totals.search_console.until },
      { clicks: page.search.clicks, impressions: page.search.impressions, ctr: page.search.ctr, position: page.search.position, until: page.search.dataThrough }
    );
    assert.equal(out.totals.search_console.since, "2026-10-21");
    assert.deepEqual(
      { since: out.totals.website.since, visitors: out.totals.website.visitors, pageviews: out.totals.website.pageviews, taps: out.totals.website.app_store_taps },
      { since: page.website.trackingSince, visitors: page.website.visitorsSum, pageviews: page.website.pageviewsSum, taps: page.website.tapsSum }
    );
    // Health: the page's states, and the last full and light runs apart.
    assert.deepEqual(out.health.sources.map((h) => [h.source, h.state]), page.health.map((h) => [h.source, h.state]));
    assert.deepEqual(out.health.last_full_run, { started_at: "2026-11-12T11:30:00Z", finished_at: "2026-11-12T11:31:00Z", status: "ok", trigger: "refresh_now", unfinished: false });
    assert.equal(out.health.last_light_run.started_at, "2026-11-12T14:15:00Z");
    assert.equal(out.health.last_run.started_at, page.lastRun.started_at);
    assert.deepEqual(out.health.website_access_warning, { days_left: page.tokenDaysLeft, expired: false });
    assert.equal(out.health.website_access_warning.days_left, 19);
    assert.equal(out.as_of.newest_stored_day.web, "2026-11-12");
    assert.equal(out.as_of.newest_stored_day.search_console, "2026-11-09");
    assert.equal(out.as_of.newest_stored_day.apple, "2026-11-09");
    assert.equal(out.as_of.apple_downloads_through, "2026-11-08");
    assert.equal(out.read_only, true);
    assert.equal("ratings" in out, false);
  });

  await test("launch mcp: no ids, emails, keys, app id or free text anywhere in the answer", async () => {
    needSummary();
    const { deps: d } = deps();
    const out = await mcpSummary.getLaunchMetrics(d, { weeks: 26 });
    assert.equal(out.ratings.available, true);
    assertNoLeaks(out);
    // The walker itself catches each kind of leak.
    for (const bad of [{ run_id: 1 }, { user: 1 }, { tokenExpires: "x" }, { secret: 1 }, { x: RUN_ID }, { x: "a@b.co" }, { x: "synthetic secret search" }, { x: Number(APP_ID) }]) {
      assert.throws(() => assertNoLeaks(bad), JSON.stringify(bad));
    }
  });

  await test("launch mcp: read-only: SELECTs on the launch tables only, each scoped to the owner; no write, no rpc, no launch route", async () => {
    needSummary();
    const { db, deps: d } = deps();
    await mcpSummary.getLaunchMetrics(d, { weeks: 26 });
    assert.deepEqual(db.log.writes, []);
    assert.deepEqual(db.log.rpcs, []);
    assert.ok(db.log.queries.length >= 6);
    for (const q of db.log.queries) {
      assert.ok(q.table.startsWith("launch_"), q.table);
      assert.ok(q.calls.includes("select"), `${q.table} select`);
      assert.deepEqual(q.calls.filter((c) => !["select", "eq", "gte", "order", "range", "limit"].includes(c)), [], `${q.table}: ${q.calls}`);
      assert.ok(q.filters.some(([op, k, v]) => op === "eq" && k === "user_id" && v === OWNER), `${q.table} scoped to the owner`);
    }
    assert.ok(!db.log.queries.some((q) => q.table === "launch_metric_runs" && q.calls.includes("insert")));
    // The only outside call is the ratings GET.
    assert.equal(d.fetchImpl.calls.length, 1);
    assert.ok(!d.fetchImpl.calls.some((c) => c.url.includes("/api/launch-metrics")));
    // Source check: the module only reads (the loader it calls is the page's).
    const source = readFileSync(new URL("../src/lib/launch-metrics/mcp-summary.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /\.(insert|update|upsert|delete|rpc)\(|runLaunchSync|createSupabaseLaunchStore|\/api\/launch-metrics|\bconsole\./);
  });

  await test("launch mcp ratings: success reads only the average and count; GET, no credentials, US storefront", async () => {
    needSummary();
    const fetchImpl = okRatings();
    const result = await mcpSummary.fetchAppStoreRating(APP_ID, fetchImpl);
    assert.deepEqual(result, { available: true, storefront: "us", average_rating: 4.67, rating_count: 12, source: "App Store public lookup (US storefront)" });
    assert.equal(fetchImpl.calls.length, 1);
    const { url, init } = fetchImpl.calls[0];
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, "https://itunes.apple.com/lookup");
    assert.equal(parsed.searchParams.get("country"), "us");
    assert.equal(parsed.searchParams.get("id"), APP_ID);
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "omit");
    assert.equal(init.body, undefined);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), null);
    assert.equal(headers.get("x-mission-control-key"), null);
    assert.equal(headers.get("cookie"), null);
    // No ratings yet → 0 of 0; not configured / not found / http errors are reasons, never throws.
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, ratingsFetch(() => jsonResponse({ resultCount: 1, results: [{ userRatingCount: 0 }] }))), { available: true, storefront: "us", average_rating: 0, rating_count: 0, source: "App Store public lookup (US storefront)" });
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(undefined, okRatings()), { available: false, reason: "not_configured" });
    assert.deepEqual(await mcpSummary.fetchAppStoreRating("12ab", okRatings()), { available: false, reason: "not_configured" });
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, ratingsFetch(() => jsonResponse({ resultCount: 0, results: [] }))), { available: false, reason: "not_found" });
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, ratingsFetch(() => jsonResponse({ results: [{}] }))), { available: false, reason: "no_ratings_yet" });
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, ratingsFetch(() => jsonResponse({}, 503))), { available: false, reason: "http_503" });
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, ratingsFetch(() => { throw new TypeError("fetch failed"); })), { available: false, reason: "network" });
  });

  await test("launch mcp ratings: bad JSON and a timeout return { available: false } and never throw", async () => {
    needSummary();
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, ratingsFetch(() => new Response("<html>not json", { status: 200 }))), { available: false, reason: "bad_json" });
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, ratingsFetch(() => jsonResponse({ results: "nope" }))), { available: false, reason: "bad_json" });
    // Hangs until aborted: the 3 s limit (shortened here) wins and the fetch is aborted.
    let aborted = false;
    const hang = ratingsFetch((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => { aborted = true; reject(new DOMException("aborted", "AbortError")); });
    }));
    const started = Date.now();
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, hang, 50), { available: false, reason: "timeout" });
    assert.ok(Date.now() - started < 1000);
    assert.equal(aborted, true);
    // A fetch that ignores the abort still can't hold the answer past the limit.
    const deaf = ratingsFetch(() => new Promise(() => {}));
    assert.deepEqual(await mcpSummary.fetchAppStoreRating(APP_ID, deaf, 50), { available: false, reason: "timeout" });
    assert.equal(mcpSummary.RATINGS_TIMEOUT_MS, 3000);
  });

  await test("launch mcp ratings: include_ratings false fetches nothing", async () => {
    needSummary();
    const { deps: d } = deps();
    const out = await mcpSummary.getLaunchMetrics(d, { includeRatings: false });
    assert.equal(d.fetchImpl.calls.length, 0);
    assert.equal(out.ratings, undefined);
    // A failed lookup never stops the numbers.
    const { deps: d2 } = deps({ fetchImpl: ratingsFetch(() => { throw new TypeError("fetch failed"); }) });
    const out2 = await mcpSummary.getLaunchMetrics(d2, {});
    assert.deepEqual(out2.ratings, { available: false, reason: "network" });
    assert.equal(out2.totals.app.real_users, 40);
    assert.equal(out2.weekly.length, 4);
  });

  // ── through the real /api/mcp route ─────────────────────────────────────
  const savedEnv = { ...process.env };
  const savedFetch = globalThis.fetch;
  const savedDb = globalThis.__launchRouteTestDb;
  const outbound = [];
  let outboundReply = () => jsonResponse({ resultCount: 1, results: [{ trackId: 1234567890, averageUserRating: 4.5, userRatingCount: 2 }] });
  // The route keeps the fetch it finds at import time (nativeFetch): record every call.
  globalThis.fetch = async (input, init = {}) => {
    outbound.push({ url: String(input), headers: new Headers(init.headers) });
    return outboundReply(String(input), init);
  };
  const MCP_KEY = "synthetic-mcp-contract-key";
  Object.assign(process.env, { MISSION_CONTROL_API_KEY: MCP_KEY, MISSION_CONTROL_USER_ID: OWNER, DEPLOYMENT_ROLE: "main", ASC_APP_ID: APP_ID });
  delete process.env.MISSION_CONTROL_ACTIONS_API_KEY;
  delete process.env.MISSION_CONTROL_FAMCAL_API_KEY;
  let mcpRoute = null;
  try {
    mcpRoute = await import("../src/app/api/mcp/route.ts");
  } catch (error) {
    console.log(`    (mcp route import failed: ${String(error).slice(0, 200)})`);
  }
  async function rpc(body) {
    const response = await mcpRoute.POST(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-mission-control-key": MCP_KEY, "mcp-session-id": "stateless", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify(body),
    }));
    const text = await response.text();
    const payload = text.startsWith("event:") || text.startsWith("data:") ? text.split("\n").find((l) => l.startsWith("data:")).slice(5).trim() : text;
    return JSON.parse(payload);
  }
  const callTool = async (args) => {
    const reply = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_launch_metrics", arguments: args } });
    const text = reply.result?.content?.[0]?.text;
    return { reply, body: text && !reply.result.isError ? JSON.parse(text) : null };
  };

  try {
    await test("launch mcp route: get_launch_metrics is registered with weeks (integer) and include_ratings (boolean), nothing required", async () => {
      assert.ok(mcpRoute, "route imported");
      const list = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      const tool = list.result.tools.find((t) => t.name === "get_launch_metrics");
      assert.ok(tool, "get_launch_metrics in tools/list");
      assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["include_ratings", "weeks"]);
      assert.equal(tool.inputSchema.properties.weeks.type, "integer");
      assert.equal(tool.inputSchema.properties.include_ratings.type, "boolean");
      assert.equal(tool.inputSchema.required, undefined);
      assert.match(tool.description, /^Read-only/);
      assert.match(tool.description, /Refresh now" stays on the Launch page/);
      assert.match(tool.description, /30 Apple report days/);
      assert.doesNotMatch(tool.description, /Claude/);
      const snapshot = JSON.parse(readFileSync(new URL("./fixtures/mcp-tools.snapshot.json", import.meta.url), "utf8"));
      assert.deepEqual(snapshot.find((t) => t.name === "get_launch_metrics")?.inputSchema, tool.inputSchema);
    });

    await test("launch mcp route: the owner gets counts only; every read is the owner's; no write; the only outside call is the bare ratings GET", async () => {
      assert.ok(mcpRoute, "route imported");
      const db = recordingSupabase();
      globalThis.__launchRouteTestDb = db.client;
      outbound.length = 0;
      const { reply, body } = await callTool({ weeks: 26 });
      assert.equal(reply.result.isError, undefined, JSON.stringify(reply).slice(0, 300));
      const data = body.data;
      assert.equal(data.read_only, true);
      assert.equal(data.totals.app.real_users, 40);
      assert.ok(data.weekly.length >= 1 && data.weekly.length <= 26);
      assert.deepEqual(data.ratings, { available: true, storefront: "us", average_rating: 4.5, rating_count: 2, source: "App Store public lookup (US storefront)" });
      assertNoLeaks(data);
      assert.deepEqual(db.log.writes, []);
      assert.deepEqual(db.log.rpcs, []);
      for (const q of db.log.queries) assert.ok(q.filters.some(([op, k, v]) => op === "eq" && k === "user_id" && v === OWNER), q.table);
      assert.equal(outbound.length, 1);
      assert.ok(outbound[0].url.startsWith("https://itunes.apple.com/lookup?"));
      // The route's own fetch wrapper adds the caller's key; the ratings call must not carry it.
      assert.equal(outbound[0].headers.get("x-mission-control-key"), null);
      assert.equal(outbound[0].headers.get("authorization"), null);
    });

    await test("launch mcp route: include_ratings false (also as text) makes no outside call; weeks out of range is clamped", async () => {
      assert.ok(mcpRoute, "route imported");
      globalThis.__launchRouteTestDb = recordingSupabase().client;
      outbound.length = 0;
      const { body } = await callTool({ include_ratings: false, weeks: 0 });
      assert.equal(outbound.length, 0);
      assert.equal(body.data.ratings, undefined);
      assert.equal(body.data.weekly.length, 1);
      const { body: text } = await callTool({ include_ratings: "false", weeks: 500 });
      assert.equal(outbound.length, 0);
      assert.ok(text.data.weekly.length <= 26);
      const { reply: bad } = await callTool({ weeks: 2.5 });
      assert.equal(bad.result.isError, true);
      assert.match(bad.result.content[0].text, /weeks/);
      assert.equal(outbound.length, 0);
    });

    await test("launch mcp route: only the launch owner: another user or no owner configured gets an error and no read", async () => {
      assert.ok(mcpRoute, "route imported");
      const db = recordingSupabase();
      globalThis.__launchRouteTestDb = db.client;
      outbound.length = 0;
      // OAuth path with another user's token context.
      const oauth = await mcpRoute.handleMcpUpstreamRequest(
        new Request("http://localhost/api/mcp-upstream", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-session-id": "stateless", "mcp-protocol-version": "2025-06-18" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_launch_metrics", arguments: {} } }),
        }),
        { bearerToken: "synthetic-bearer", userId: OTHER }
      );
      const oauthBody = JSON.parse(JSON.parse(await oauth.text()).result.content[0].text);
      assert.deepEqual(oauthBody.data, { error: "Launch numbers are only available to the launch owner" });
      assert.equal(db.log.queries.length, 0);
      assert.equal(outbound.length, 0);
      // A loader failure is a plain message, not a stack.
      const failing = new Proxy({}, { get: (_t, prop) => (prop === "then" ? (resolve) => resolve({ data: null, error: { message: "synthetic db down" } }) : () => failing) });
      globalThis.__launchRouteTestDb = { from: () => failing };
      const { body } = await callTool({ include_ratings: false });
      assert.deepEqual(body.data, { error: "The launch numbers could not be read from Baseline right now. Try again in a minute." });
    });

    await test("launch guard unchanged: the sync route (cron GET and Refresh now POST) still refuses machine keys, bearer tokens and MCP", async () => {
      const db = recordingSupabase();
      globalThis.__launchRouteTestDb = db.client;
      outbound.length = 0;
      process.env.CRON_SECRET = "synthetic-cron-secret";
      const { NextRequest } = await import("next/server");
      const { writeInternalAuthContext } = await import("../src/lib/supabase/internal-auth.ts");
      const sync = await import("../src/app/api/launch-metrics/sync/route.ts");
      const base = "https://baseline.example/api/launch-metrics/sync";
      const same = { host: "baseline.example", origin: "https://baseline.example" };
      for (const kind of ["full", "light"]) {
        for (const headers of [{ "x-mission-control-key": MCP_KEY }, { authorization: `Bearer ${MCP_KEY}` }, { authorization: "Bearer synthetic-bearer" }]) {
          assert.equal((await sync.GET(new NextRequest(`${base}?kind=${kind}`, { headers }))).status, 401, `GET ${kind} ${Object.keys(headers)}`);
        }
      }
      // POST (Refresh now): the legacy MCP key, a bearer token, and an MCP OAuth context are all 403 even from this site.
      assert.equal((await sync.POST(new NextRequest(base, { method: "POST", headers: { ...same, "x-mission-control-key": MCP_KEY } }))).status, 403);
      assert.equal((await sync.POST(new NextRequest(base, { method: "POST", headers: { ...same, authorization: "Bearer synthetic-bearer" } }))).status, 403);
      const viaMcp = writeInternalAuthContext(new NextRequest(base, { method: "POST", headers: same }), { supabase: db.client, user: { id: OWNER }, userId: OWNER, authSource: "mcp_oauth" });
      assert.equal((await sync.POST(viaMcp)).status, 403);
      assert.equal((await sync.POST(new NextRequest(base, { method: "POST", headers: { host: "baseline.example", "x-mission-control-key": MCP_KEY } }))).status, 403);
      // Nothing ran: no run row, no read of the run log, no outside call.
      assert.deepEqual(db.log.writes, []);
      assert.equal(db.log.queries.length, 0);
      assert.equal(outbound.length, 0);
      // The guard and the MCP OAuth upstream are untouched: no launch route is reachable through MCP.
      const guards = readFileSync(new URL("../src/lib/launch-metrics/route-guards.ts", import.meta.url), "utf8");
      assert.match(guards, /Machine keys \(legacy, actions, FamCal\), bearer\n \* {3}tokens and MCP don't reach these routes/);
      const upstream = readFileSync(new URL("../src/app/api/mcp-upstream/[...path]/route.ts", import.meta.url), "utf8");
      assert.doesNotMatch(upstream, /launch-metrics/);
      const route = readFileSync(new URL("../src/app/api/mcp/route.ts", import.meta.url), "utf8");
      assert.doesNotMatch(route, /\/api\/launch-metrics/);
    });
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.__launchRouteTestDb = savedDb;
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }
}

// @@MORE_TESTS@@

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
