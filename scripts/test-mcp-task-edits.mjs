// Tests for MCP task edits, slice 1 (Baseline task 19dd1b36; plan
// baseline-plans/mcp-task-edits/PM-REVIEW.md), offline:
//
// - Text booleans: every boolean MCP param takes a real boolean or the text
//   "true"/"false" (any case, trimmed); anything else is still refused;
//   update_task's cascade keeps its "preview" value. A walk over every tool's
//   input schema fails on any plain z.boolean(), so a new one can't slip in.
// - One-line input errors: a bad param comes back as one plain line naming the
//   param, what it takes and what was sent; the reply is still isError.
// - list_tasks compact: opt-in short rows; the default reply is unchanged.
// - Findability: update_task / create_task / list_tasks / get_task / search
//   descriptions carry the words an AI assistant searches for; no vendor names.
//
// No database and no network: fetch is stubbed before the route loads.
//
//   npm run test:mcp-task-edits

import assert from "node:assert/strict";

const LEGACY_KEY = "test-legacy-key-mcp-edits-s1-xxxx";
const API_USER_ID = "00000000-0000-4000-8000-000000000001";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.MISSION_CONTROL_API_KEY = LEGACY_KEY;
process.env.MISSION_CONTROL_USER_ID = API_USER_ID;
process.env.DEPLOYMENT_ROLE = "main";

const fetchCalls = [];
let responder = () => new Response(JSON.stringify({ error: "no responder" }), { status: 500 });
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  const call = { url, method: (init.method || "GET").toUpperCase(), body: init.body ? JSON.parse(init.body) : undefined };
  fetchCalls.push(call);
  return responder(call);
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Record every tool's zod shape as the route registers it (same module instance
// the route imports), so the schema walk sees the real zod types, not JSON.
// Both ways to register a tool are recorded (mcp.tool and mcp.registerTool,
// slice 1 review L2), and a test below fails when tools/list shows a tool the
// walk never saw, so a third way can't slip past either.
const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const registeredShapes = new Map();
const originalTool = McpServer.prototype.tool;
McpServer.prototype.tool = function patchedTool(name, ...rest) {
  const shape = rest.find((value) => value && typeof value === "object" && !Array.isArray(value) && typeof value !== "function");
  if (!registeredShapes.has(name)) registeredShapes.set(name, shape ?? null);
  return originalTool.call(this, name, ...rest);
};
const originalRegisterTool = McpServer.prototype.registerTool;
McpServer.prototype.registerTool = function patchedRegisterTool(name, config, ...rest) {
  if (!registeredShapes.has(name)) registeredShapes.set(name, config?.inputSchema ?? null);
  return originalRegisterTool.call(this, name, config, ...rest);
};

// The helper is new in this slice; load it softly so the run on the old code
// shows which checks fail instead of crashing on the import.
const helpers = await import("../src/lib/mcp/input-schemas.ts").catch(() => null);
const mcpRoute = await import("../src/app/api/mcp/route.ts");
const { z } = await import("zod");

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n    ${String(error?.stack ?? error?.message ?? error).split("\n").slice(0, 8).join("\n    ")}`);
  }
}

async function mcpRpc(body) {
  const request = new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-mission-control-key": LEGACY_KEY,
      "mcp-session-id": "stateless",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify(body),
  });
  const response = await mcpRoute.POST(request);
  const raw = await response.text();
  const payload = raw.startsWith("event:") || raw.startsWith("data:") ? raw.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim() ?? "" : raw;
  return JSON.parse(payload);
}
let rpcId = 10;
async function callTool(name, args) {
  const reply = await mcpRpc({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } });
  assert.equal(reply.error, undefined, `JSON-RPC error: ${JSON.stringify(reply.error)}`);
  return reply.result;
}
const textOf = (result) => result.content.map((part) => part.text).join("\n");
const dataOf = (result) => JSON.parse(textOf(result)).data;

await mcpRpc({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-task-edits-s1-test", version: "1" } } });
const toolList = (await mcpRpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })).result.tools;
const toolByName = new Map(toolList.map((tool) => [tool.name, tool]));

// ── 1. Text booleans ───────────────────────────────────────────────────────

await test("helper: real booleans and \"true\"/\"false\" in any case, trimmed; everything else refused", () => {
  assert.ok(helpers, "src/lib/mcp/input-schemas.ts is missing");
  const flag = helpers.mcpBoolean();
  for (const [input, expected] of [[true, true], [false, false], ["true", true], ["false", false], ["FALSE", false], ["True", true], [" true ", true], ["\tfalse\n", false]]) {
    const result = flag.safeParse(input);
    assert.equal(result.success, true, `${JSON.stringify(input)} should parse`);
    assert.equal(result.data, expected, `${JSON.stringify(input)} -> ${expected}`);
  }
  for (const input of ["yes", "no", "1", "0", "", " ", "t", "truee", 1, 0, null, {}, []]) {
    assert.equal(flag.safeParse(input).success, false, `${JSON.stringify(input)} should be refused`);
  }
  assert.equal(flag.optional().safeParse(undefined).success, true);
});

// Walk a zod v4 schema; report every boolean that isn't the shared text-boolean helper.
function walkBooleans(schema, path, out, seen = new Set()) {
  if (!schema || typeof schema !== "object" || !schema._zod || seen.has(schema)) return;
  seen.add(schema);
  const def = schema._zod.def;
  const next = (child, suffix) => walkBooleans(child, `${path}${suffix}`, out, seen);
  switch (def.type) {
    case "boolean":
      out.plain.push(path);
      return;
    case "pipe": {
      const isHelper = helpers
        && def.in?._zod?.def?.type === "transform"
        && def.in._zod.def.transform === helpers.coerceTextBoolean
        && def.out?._zod?.def?.type === "boolean";
      if (isHelper) {
        out.helper.push(path);
        return;
      }
      next(def.in, "");
      next(def.out, "");
      return;
    }
    case "optional": case "nullable": case "default": case "prefault": case "readonly": case "catch": case "nonoptional": case "success":
      next(def.innerType, "");
      return;
    case "union":
      def.options.forEach((option, index) => next(option, `|${index}`));
      return;
    case "intersection":
      next(def.left, "&L");
      next(def.right, "&R");
      return;
    case "object":
      for (const [key, value] of Object.entries(def.shape)) next(value, `.${key}`);
      if (def.catchall) next(def.catchall, ".*");
      return;
    case "array":
      next(def.element, "[]");
      return;
    case "record": case "map":
      next(def.keyType, "{key}");
      next(def.valueType, "{value}");
      return;
    case "tuple":
      def.items.forEach((item, index) => next(item, `[${index}]`));
      if (def.rest) next(def.rest, "[...]");
      return;
    case "set":
      next(def.valueType, "[]");
      return;
    case "lazy":
      next(def.getter(), "");
      return;
    default:
      return;
  }
}

/** Walk recorded tool inputs: a raw shape ({ key: zod }) from mcp.tool, or that or a zod object from registerTool. */
function collectBooleans(shapes) {
  const out = { plain: [], helper: [] };
  for (const [name, shape] of shapes) {
    if (!shape) continue;
    if (shape._zod) walkBooleans(shape, name, out);
    else for (const [key, value] of Object.entries(shape)) walkBooleans(value, `${name}.${key}`, out);
  }
  return out;
}

await test("the walk sees every tool the server lists (however it was registered)", () => {
  const unseen = toolList.map((tool) => tool.name).filter((name) => !registeredShapes.has(name));
  assert.deepEqual(unseen, [], `tools the boolean walk never saw: ${unseen.join(", ")}`);
});

await test("a tool registered with registerTool and a plain z.boolean() is caught (raw shape or z.object)", () => {
  const probe = new McpServer({ name: "probe", version: "1" });
  probe.registerTool("probe_raw_shape", { description: "probe", inputSchema: { flag: z.boolean().optional() } }, async () => ({ content: [] }));
  probe.registerTool("probe_object", { description: "probe", inputSchema: z.object({ rows: z.array(z.object({ done: z.boolean() })) }) }, async () => ({ content: [] }));
  try {
    const out = collectBooleans(new Map([...registeredShapes].filter(([name]) => name.startsWith("probe_"))));
    assert.deepEqual(out.plain.sort(), ["probe_object.rows[].done", "probe_raw_shape.flag"]);
  } finally {
    registeredShapes.delete("probe_raw_shape");
    registeredShapes.delete("probe_object");
  }
});

await test("every boolean param in every MCP tool uses the shared text-boolean helper (a plain z.boolean() fails here)", () => {
  assert.ok(registeredShapes.size >= 80, `expected the full tool set, saw ${registeredShapes.size}`);
  const out = collectBooleans(registeredShapes);
  assert.deepEqual(out.plain, [], `plain booleans left: ${out.plain.join(", ")}`);
  // 41 boolean params + the boolean half of update_task's cascade.
  assert.ok(out.helper.length >= 42, `expected at least 42 helper booleans, found ${out.helper.length}`);
  assert.ok(out.helper.includes("update_task.cascade|0"), "cascade's boolean branch uses the helper");
  assert.ok(out.helper.includes("update_task_checklist.items[].is_done"), "nested booleans are covered");
});

await test("the walk itself catches a plain z.boolean(), nested or not", () => {
  const out = { plain: [], helper: [] };
  walkBooleans(z.object({ a: z.boolean().optional(), b: z.array(z.object({ c: z.boolean() })), d: z.union([z.boolean(), z.literal("x")]) }), "t", out);
  assert.deepEqual(out.plain.sort(), ["t.a", "t.b[].c", "t.d|0"]);
});

await test("the advertised JSON schema still says boolean (no contract change for the flags)", () => {
  const props = toolByName.get("update_task").inputSchema.properties;
  assert.deepEqual(props.blocker, { type: "boolean" });
  assert.deepEqual(props.cascade.anyOf, [{ type: "boolean" }, { type: "string", const: "preview" }]);
  assert.equal(toolByName.get("list_tasks").inputSchema.properties.include_done.type, "boolean");
});

await test("update_task: cascade \"false\" behaves exactly like cascade:false; \" TRUE \" and \"preview\" pass through", async () => {
  responder = () => json({ id: "t1", title: "x" });
  fetchCalls.length = 0;
  const viaText = await callTool("update_task", { task_id: "t1", due_at: "2026-12-04", cascade: "false", blocker: " TRUE ", needs_review: "False" });
  assert.notEqual(viaText.isError, true, textOf(viaText));
  const viaBool = await callTool("update_task", { task_id: "t1", due_at: "2026-12-04", cascade: false, blocker: true, needs_review: false });
  assert.notEqual(viaBool.isError, true, textOf(viaBool));
  assert.equal(fetchCalls.length, 2);
  assert.deepEqual(fetchCalls[0].body, fetchCalls[1].body);
  assert.deepEqual(fetchCalls[0].body, { due_at: "2026-12-04", cascade: false, blocker: true, needs_review: false });
  await callTool("update_task", { task_id: "t1", due_at: "2026-12-04", cascade: "preview", cascade_confirm: "true" });
  assert.deepEqual(fetchCalls[2].body, { due_at: "2026-12-04", cascade: "preview", cascade_confirm: true });
  await callTool("update_task", { task_id: "t1", due_at: "2026-12-04", cascade: "True" });
  assert.equal(fetchCalls[3].body.cascade, true);
});

await test("other tools take text booleans too (list_tasks filters, nested checklist rows, create_task)", async () => {
  responder = () => json([]);
  fetchCalls.length = 0;
  await callTool("list_tasks", { include_done: "true", include_parked: "FALSE", due_soon: "false" });
  const url = new URL(fetchCalls[0].url);
  assert.equal(url.searchParams.get("include_done"), "true");
  assert.equal(url.searchParams.has("include_parked"), false);
  assert.equal(url.searchParams.has("due_soon"), false);

  responder = () => json({ ok: true });
  fetchCalls.length = 0;
  const checklist = await callTool("update_task_checklist", { task_id: "t1", items: [{ id: "i1", is_done: "true" }], add: [{ text: "row", is_done: "false" }], at_start: "false" });
  assert.notEqual(checklist.isError, true, textOf(checklist));
  assert.equal(fetchCalls[0].method, "PATCH");
  assert.equal(fetchCalls[0].body.items[0].is_done, true);
  assert.equal(fetchCalls[1].method, "POST");
  assert.equal(fetchCalls[1].body.items[0].is_done, false);
  assert.equal("at_start" in fetchCalls[1].body, false, "at_start \"false\" is false");

  responder = () => json({ id: "new" }, 201);
  fetchCalls.length = 0;
  const created = await callTool("create_task", { title: "x", blocker: "false", is_sample: "TRUE" });
  assert.notEqual(created.isError, true, textOf(created));
  assert.equal(fetchCalls[0].body.blocker, false);
  assert.equal(fetchCalls[0].body.is_sample, true);
});

// ── 5. One-line input errors ───────────────────────────────────────────────

await test("bad values are refused before any API call, with one plain line per bad param", async () => {
  fetchCalls.length = 0;
  const result = await callTool("update_task", { task_id: "t1", owner: "Brent", blocker: "maybe" });
  assert.equal(result.isError, true);
  assert.equal(fetchCalls.length, 0, "nothing reaches the API");
  const text = textOf(result);
  const lines = text.split("\n");
  assert.match(lines[0], /^MCP error -32602: Input validation error: Invalid arguments for tool update_task:$/);
  assert.ok(lines.includes('owner: expected "brent" or "agent", got "Brent"'), text);
  assert.ok(lines.includes('blocker: expected true or false, got "maybe"'), text);
  assert.equal(lines.length, 3, text);
  assert.doesNotMatch(text, /[{}[\]]/, "no JSON dump in the error text");
});

await test("error lines: cascade union, rejected boolean words, missing required, numbers, lengths, nested paths", async () => {
  const lineFor = async (tool, args) => {
    const result = await callTool(tool, args);
    assert.equal(result.isError, true, `${tool} should refuse ${JSON.stringify(args)}`);
    return textOf(result).split("\n").slice(1);
  };
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", cascade: "maybe" }), ['cascade: expected true, false or "preview", got "maybe"']);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", blocker: "yes" }), ['blocker: expected true or false, got "yes"']);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", blocker: "1" }), ['blocker: expected true or false, got "1"']);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", blocker: 1 }), ["blocker: expected true or false, got 1"]);
  assert.deepEqual(await lineFor("update_task", { title: "x" }), ["task_id: required, expected text"]);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", priority_score: 150 }), ["priority_score: expected a number at most 100, got 150"]);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", priority_score: "high" }), ['priority_score: expected a number, got "high"']);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", status_line: "x".repeat(300) }), ["status_line: expected at most 280 characters, got 300"]);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", status: "done" }), ['status: expected "Backlog", "Planned", "In Progress", "Blocked/Waiting", "Parked", "Missed" or "Done", got "done"']);
  assert.deepEqual(await lineFor("update_task_checklist", { task_id: "t1", items: [{ id: "i1", is_done: "maybe" }] }), ['items[0].is_done: expected true or false, got "maybe"']);
  assert.deepEqual(await lineFor("update_task", { task_id: "t1", tags: "personal" }), ['tags: expected a list, got "personal"']);
});

await test("regex / format errors say the format: a date YYYY-MM-DD, a UUID (slice 1 review L1)", async () => {
  const lineFor = async (tool, args) => {
    const result = await callTool(tool, args);
    assert.equal(result.isError, true, `${tool} should refuse ${JSON.stringify(args)}`);
    return textOf(result).split("\n").slice(1);
  };
  assert.deepEqual(await lineFor("update_project_section", { section_id: "s1", planned_start: "tomorrow" }), ['planned_start: expected a date YYYY-MM-DD, got "tomorrow"']);
  assert.deepEqual(await lineFor("create_project_section", { project_id: "p1", name: "S", planned_end: "12/4" }), ['planned_end: expected a date YYYY-MM-DD, got "12/4"']);
  assert.deepEqual(await lineFor("get_note", { note_id: "nope" }), ['note_id: expected a UUID, got "nope"']);
  // Any other pattern keeps the pattern; a schema's own message is used as it is.
  const { z: zod } = await import("zod");
  const issues = zod.object({ a: zod.string().regex(/^[a-z]+$/), b: zod.string().regex(/^x$/, "use the letter x") }).safeParse({ a: "1", b: "y" }, { reportInput: true }).error.issues;
  assert.deepEqual(helpers.formatMcpInputIssues(issues), ['a: expected text matching /^[a-z]+$/, got "1"', 'b: use the letter x, got "y"']);
});

// ── 4. Compact list_tasks ─────────────────────────────────────────────────

const FULL_TASK = {
  id: "t1", user_id: "u1", title: "Bucket 2 testing 1/6", description: "long text", status: "Planned", due_at: "2026-11-25T22:00:00+00:00", plan_day: "2026-11-24",
  owner: "brent", owner_label: null, priority_score: 62, base_priority: 50, project_id: "p1", section_id: "s1", parent_task_id: "parent-1",
  tags: ["work"], implementation: { id: "a1", name: "App" }, project: { id: "p1", name: "Project" }, section: { id: "s1", name: "S" },
  blocked_by: [], blocks: [],
};

// Step 3 (081): compact rows carry plan_day too (after due_at).
await test("list_tasks compact:true returns only the short fields; compact \"true\" text works too", async () => {
  responder = () => json([FULL_TASK, { ...FULL_TASK, id: "t2", parent_task_id: null, section_id: null }]);
  for (const compact of [true, "true", " TRUE "]) {
    fetchCalls.length = 0;
    const data = dataOf(await callTool("list_tasks", { compact }));
    assert.equal(new URL(fetchCalls[0].url).searchParams.has("compact"), false, "compact is not sent to the API");
    assert.deepEqual(data, [
      { id: "t1", title: "Bucket 2 testing 1/6", status: "Planned", due_at: "2026-11-25T22:00:00+00:00", plan_day: "2026-11-24", owner: "brent", priority_score: 62, project_id: "p1", section_id: "s1", parent_task_id: "parent-1" },
      { id: "t2", title: "Bucket 2 testing 1/6", status: "Planned", due_at: "2026-11-25T22:00:00+00:00", plan_day: "2026-11-24", owner: "brent", priority_score: 62, project_id: "p1", section_id: null, parent_task_id: null },
    ]);
  }
});

await test("list_tasks default (and compact:false) is unchanged: the full rows, parent_task_id included", async () => {
  responder = () => json([FULL_TASK]);
  assert.deepEqual(dataOf(await callTool("list_tasks", {})), [FULL_TASK]);
  assert.deepEqual(dataOf(await callTool("list_tasks", { compact: "false" })), [FULL_TASK]);
  assert.equal(dataOf(await callTool("list_tasks", {}))[0].parent_task_id, "parent-1");
});

await test("list_tasks compact leaves an error reply alone", async () => {
  responder = () => json({ error: "Unauthorized" }, 401);
  assert.deepEqual(dataOf(await callTool("list_tasks", { compact: true })), { error: "Unauthorized" });
});

// ── 3. Findability ────────────────────────────────────────────────────────

await test("descriptions carry the words an assistant searches for", () => {
  const update = toolByName.get("update_task").description;
  for (const word of ["reschedule", "move", "shift", "change due date", "rename", "reassign", "edit"]) {
    assert.match(update, new RegExp(word, "i"), `update_task: ${word}`);
  }
  assert.match(update, /^Update an existing task/, "still starts with the plain verb phrase");
  const create = toolByName.get("create_task").description;
  assert.match(create, /^Create a new task/);
  assert.match(create, /add a task|to-do/i);
  assert.match(toolByName.get("list_tasks").description, /compact/);
  assert.match(toolByName.get("list_tasks").description, /find|look up/i);
  assert.match(toolByName.get("search").description, /task titles/i);
  assert.match(toolByName.get("search").description, /record:task:/);
  assert.match(toolByName.get("get_task").description, /parent_task_id/);
});

await test("no vendor or product-assistant names in any tool or param description", () => {
  const vendor = /claude|anthropic|chatgpt|openai|\bgpt\b|gemini|copilot/i;
  for (const tool of toolList) {
    assert.doesNotMatch(tool.description ?? "", vendor, tool.name);
    assert.doesNotMatch(JSON.stringify(tool.inputSchema), vendor, `${tool.name} params`);
  }
});

await test("list_tasks advertises compact as an optional boolean", () => {
  const schema = toolByName.get("list_tasks").inputSchema;
  assert.equal(schema.properties.compact.type, "boolean");
  assert.ok(!(schema.required ?? []).includes("compact"));
});

// ── Slice 2: child tasks (parent_task_id, migration 077) ────────────────

await test("create_task and update_task advertise parent_task_id (a task id or null), not required", () => {
  for (const tool of ["create_task", "update_task"]) {
    const schema = toolByName.get(tool).inputSchema;
    const prop = schema.properties.parent_task_id;
    assert.ok(prop, `${tool}: parent_task_id is missing`);
    const types = [prop.type, ...(prop.anyOf ?? []).map((part) => part.type)].flat().filter(Boolean);
    assert.ok(types.includes("string") && types.includes("null"), `${tool}: ${JSON.stringify(prop)}`);
    assert.ok(!(schema.required ?? []).includes("parent_task_id"));
    assert.match(prop.description, /child task|subtask/i, tool);
  }
});

await test("create_task / update_task forward parent_task_id (and null) to the API unchanged", async () => {
  responder = () => json({ id: "t9", parent_task_id: "11111111-1111-4111-8111-111111111111" }, 201);
  fetchCalls.length = 0;
  await callTool("create_task", { title: "Child", parent_task_id: "11111111-1111-4111-8111-111111111111" });
  assert.equal(fetchCalls[0].method, "POST");
  assert.equal(fetchCalls[0].body.parent_task_id, "11111111-1111-4111-8111-111111111111");
  assert.equal("owner" in fetchCalls[0].body, false, "no owner is sent, so the API can inherit the parent's");
  responder = () => json({ id: "t9", parent_task_id: null });
  fetchCalls.length = 0;
  await callTool("update_task", { task_id: "t9", parent_task_id: null });
  assert.equal(fetchCalls[0].method, "PATCH");
  assert.deepEqual(fetchCalls[0].body, { parent_task_id: null });
  fetchCalls.length = 0;
  await callTool("update_task", { task_id: "t9", parent_task_id: "22222222-2222-4222-8222-222222222222" });
  assert.deepEqual(fetchCalls[0].body, { parent_task_id: "22222222-2222-4222-8222-222222222222" });
});

await test("a refused parent comes back as an error reply with the API's words", async () => {
  responder = () => json({ error: "That parent is already under this task (its child or further down), so it would make a loop. Pick another parent.", reason: "loop" }, 400);
  const result = await callTool("update_task", { task_id: "t9", parent_task_id: "22222222-2222-4222-8222-222222222222" });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /would make a loop/);
});

await test("descriptions say how to make a child task / subtask and that the owner is inherited", () => {
  const create = toolByName.get("create_task").description;
  assert.match(create, /child task/i);
  assert.match(create, /subtask/i);
  assert.match(create, /parent_task_id/);
  assert.match(create, /parent's owner/);
  assert.match(create, /does not wait on its children/);
  assert.match(create, /no owner and no owner_label/, "fix round 1 LOW-2: the owner rule names owner_label");
  assert.match(create, /owner_label alone means an agent/);
  const update = toolByName.get("update_task").description;
  assert.match(update, /parent_task_id/);
  assert.match(update, /child task \/ subtask/);
  assert.match(update, /null to clear/);
  const get = toolByName.get("get_task").description;
  assert.match(get, /child task \(subtask/i);
  assert.match(get, /part_of/);
  assert.match(get, /count every child/, "fix round 1: get_task's counts cover every child");
  assert.match(get, /list_note/);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const name of failures) console.log(`  FAILED: ${name}`);
  process.exit(1);
}
