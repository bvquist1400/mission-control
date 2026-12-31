// Craft slice 4, Part 1: the harness of test:craft-kinds and test:craft-kinds-db. Every test and every helper has a time
// limit, and one failure or hang never hides another: each test runs on its own, a timeout is reported and the next
// test starts, and the run ends with its own count whatever is still pending.
//
// A FINDING is a rule of ship/craft-rules-draft.md (or the slice 4 brief) that the app does not meet yet. Its test
// asserts the rule, exactly as written, and is expected to fail in one known way (`shows` must match the failure).
// The suite prints it plainly and counts it apart. It FAILS the run when it starts passing (remove the marker) and
// when it fails some other way (a timeout, a broken helper, a different answer). CRAFT_KINDS_STRICT=1 makes every open
// finding fail the run.
import assert from "node:assert/strict";

export const LIMITS = { call: Number(process.env.CRAFT_KINDS_CALL_MS) || 20_000, test: Number(process.env.CRAFT_KINDS_TEST_MS) || 90_000 };

export class Timeout extends Error {
  constructor(label, ms) { super(`timed out after ${ms} ms: ${label}`); this.name = "Timeout"; }
}
/** `promise` with a time limit. */
export function within(label, ms, promise) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Timeout(label, ms)), ms); }),
  ]).finally(() => clearTimeout(timer));
}
/** fetch with a time limit, for the Supabase clients (every request they make). */
export const limitedFetch = (input, init = {}) => fetch(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(LIMITS.call)]) : AbortSignal.timeout(LIMITS.call) });

const results = [];
const only = process.env.CRAFT_KINDS_ONLY ? new RegExp(process.env.CRAFT_KINDS_ONLY) : null;
const oneLine = (e) => String(e?.message ?? e).split("\n").filter(Boolean).slice(0, 14).join(" | ").slice(0, 900);

async function run(name, fn, ms) {
  const started = Date.now();
  try { await within(name, ms, Promise.resolve().then(fn)); return { ms: Date.now() - started }; }
  catch (error) { return { ms: Date.now() - started, error }; }
}

/** One rule that holds today. */
export async function test(name, fn, ms = LIMITS.test) {
  if (only && !only.test(name)) return;
  const { error } = await run(name, fn, ms);
  results.push({ name, state: error ? "fail" : "ok" });
  if (!error) console.log(`ok - ${name}`);
  else console.error(`FAIL - ${name}\n       ${oneLine(error)}${process.env.CRAFT_KINDS_STACK ? `\n${error.stack}` : ""}`);
}

/** One rule the app does not meet yet (see the header). `id` = F1…, `severity` = P1 | P2 | P3, `shows` = how it fails today. */
export async function finding(id, severity, name, shows, fn, ms = LIMITS.test) {
  if (only && !only.test(name) && !only.test(id)) return;
  const { error } = await run(name, fn, ms);
  const known = error && error.name === "AssertionError" && shows.test(oneLine(error));
  if (known) {
    results.push({ name, state: "finding", id, severity });
    console.log(`FINDING ${id} (${severity}) - rule not met: ${name}\n       ${oneLine(error)}`);
    return;
  }
  results.push({ name, state: "fail" });
  console.error(error ? `FAIL - ${id} ${name}: failed another way than the known finding\n       ${oneLine(error)}`
    : `FAIL - ${id} ${name}: this finding no longer reproduces. Make it a plain test.`);
}

export function summary(label) {
  const count = (state) => results.filter((entry) => entry.state === state).length;
  const open = results.filter((entry) => entry.state === "finding");
  console.log(`\n${label}: ${count("ok")} passed, ${count("fail")} failed, ${open.length} findings (rules not met yet)`);
  if (count("fail")) process.exitCode = 1;
  for (const id of [...new Set(open.map((entry) => entry.id))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    const mine = open.filter((entry) => entry.id === id);
    console.log(`  ${id} ${mine[0].severity}: ${mine.length} ${mine.length === 1 ? "test" : "tests"}`);
  }
  return count("fail") || (process.env.CRAFT_KINDS_STRICT === "1" && open.length) ? 1 : 0;
}

export { assert };
