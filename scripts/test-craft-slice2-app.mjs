#!/usr/bin/env node
// Craft slice 2 Part A, offline (no database): the write service refuses the retired part-wide Fix count and bad
// quiet-timer / row-gauge bodies before it reads anything; the two new routes are wired. A client that throws on any
// use proves nothing was read or written. Fails on c97dc8a (no refusal, no writers, no routes).
import assert from "node:assert/strict";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}`, e.message); }
}
const soft = async (path) => { try { return await import(path); } catch (e) { console.error(`(not loaded: ${path}: ${e.message.split("\n")[0]})`); return {}; } };
const W = await import("../src/lib/craft/write-service.ts");
const quietRoute = await soft("../src/app/api/craft/[projectId]/quiet-timer/route.ts");
const gaugeRoute = await soft("../src/app/api/craft/[projectId]/row-gauge/route.ts");

/** A Supabase client that fails the test if anything touches it. */
const untouchable = () => {
  const touched = [];
  const client = new Proxy({}, { get(_t, prop) { touched.push(String(prop)); throw new Error(`the database was used (${String(prop)})`); } });
  return { client, touched };
};
const USER = "00000000-0000-4000-8000-000000000001", PROJECT = "00000000-0000-4000-8000-000000000002", PART = "00000000-0000-4000-8000-000000000003";
const refusal = async (fn) => {
  try { await fn(); } catch (e) { return e; }
  assert.fail("expected a refusal");
};
const FIX_WORDS = "Fix count works on one section now. Use Fix count… in the ⋯ menu. Nothing was changed.";

await test("S2A app 1 the old part-wide Fix count (mode fix) is refused 409 fix_retired with the plain words, before anything is read", async () => {
  for (const body of [
    { part_id: PART, mode: "fix", expected_row: 43, to_row: 46 },
    { part_id: PART, mode: "fix" },
    { mode: "fix", to_row: "x" },
  ]) {
    const { client, touched } = untouchable();
    const e = await refusal(() => W.writeRows(client, USER, PROJECT, body));
    assert.deepEqual([e.status, e.reason, e.message], [409, "fix_retired", FIX_WORDS], JSON.stringify(body));
    assert.deepEqual(touched, []);
  }
  assert.equal(W.FIX_RETIRED_TEXT, FIX_WORDS);
});

await test("S2A app 2 the other row modes still validate as before (a bad mode names the modes left; to_row only for undo and undo_one)", async () => {
  const { client } = untouchable();
  const bad = await refusal(() => W.writeRows(client, USER, PROJECT, { part_id: PART, mode: "sideways", expected_row: 4 }));
  assert.equal(bad.status, 400);
  assert.match(bad.message, /^mode must be next, correct, done, undo, undo_one or close$/);
  const extra = await refusal(() => W.writeRows(client, USER, PROJECT, { part_id: PART, mode: "done", expected_row: 4, to_row: 5 }));
  assert.deepEqual([extra.status, extra.message], [400, "to_row is only for undo and undo_one"]);
});

await test("S2A app 3 the quiet timer refuses a bad action, a missing or long key, a bad part or version, and unknown keys (400) without touching the database", async () => {
  assert.equal(typeof W.writeQuietTimer, "function", "writeQuietTimer exists");
  for (const body of [
    { action: "stop", client_key: "k" },
    { action: "pause" },
    { action: "pause", client_key: "   " },
    { action: "pause", client_key: "x".repeat(181) },
    { action: "start", client_key: "k", part_id: "not-a-uuid" },
    { action: "pause", client_key: "k", expected_version: -1 },
    { action: "pause", client_key: "k", minutes: 5 },
    null,
  ]) {
    const { client, touched } = untouchable();
    const e = await refusal(() => W.writeQuietTimer(client, USER, PROJECT, body));
    assert.equal(e.status, 400, `${JSON.stringify(body)}: ${e.message}`);
    assert.deepEqual(touched, []);
  }
});

await test("S2A app 4 the row gauge takes more than 0 and at most 1000, or null; anything else is 400 without touching the database", async () => {
  assert.equal(typeof W.writeRowGauge, "function", "writeRowGauge exists");
  for (const body of [{}, { rows_per_inch: 0 }, { rows_per_inch: 1001 }, { rows_per_inch: -2 }, { rows_per_inch: "4.7" }, { rows_per_inch: Number.NaN }, { rows_per_inch: 4.7, extra: 1 }]) {
    const { client, touched } = untouchable();
    const e = await refusal(() => W.writeRowGauge(client, USER, PROJECT, body));
    assert.equal(e.status, 400, `${JSON.stringify(body)}: ${e.message}`);
    assert.deepEqual(touched, []);
  }
});

await test("S2A app 5 the routes /api/craft/[id]/quiet-timer and /api/craft/[id]/row-gauge exist (POST)", () => {
  assert.equal(typeof quietRoute.POST, "function");
  assert.equal(typeof gaugeRoute.POST, "function");
});

console.log(`\nCraft slice 2 app: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
