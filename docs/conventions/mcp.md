# MCP server

> Detail behind `CLAUDE.md`, moved word for word from it at 47f04c1.
>
> Read this when: you add or change an MCP tool, the proxy or OAuth.

## MCP Server

- Stateless per-request transports with `enableJsonResponse: true`
- Tools call the HTTP API internally via fetch
- Responses wrapped with `toMcpResponse()` which adds `current_time_et`
- Tool surface is a live contract: `npm run test:mcp-contract` diffs tool names + input schemas against `scripts/fixtures/mcp-tools.snapshot.json`; rerun with `--update` and commit when a change is intentional
- Shared input rules (`src/lib/mcp/input-schemas.ts`; MCP task edits S1, Baseline task 19dd1b36): every boolean param is `mcpBoolean()` (a real boolean or the text "true"/"false", any case, trimmed; anything else refused; the advertised schema stays `boolean`), never a plain `z.boolean()` (`npm run test:mcp-task-edits` walks every tool's schema, registered with `mcp.tool` or `mcp.registerTool`, fails on one, and fails when `tools/list` shows a tool the walk never saw). `installPlainInputErrors(mcp)` turns a failed input check into one plain line per bad param (`owner: expected "brent" or "agent", got "Brent"`), same isError reply; a regex or format failure names the format (`planned_start: expected a date YYYY-MM-DD, got "tomorrow"`, `expected a UUID`; another pattern is shown as it is, a schema's own message is used). `list_tasks` takes `compact` (short rows: `COMPACT_TASK_FIELDS`; default unchanged). Tool descriptions carry the words an AI assistant searches for (reschedule, move, shift, rename, reassign …) and never name a vendor.
- Proxy deployment (`DEPLOYMENT_ROLE=mcp`) at `mission-control-mcp.vercel.app`
- Proxy must: strip `content-encoding`/`transfer-encoding`/`content-length` from upstream headers, add CORS headers explicitly, use `sessionIdGenerator` (clients require `mcp-session-id`)
- OAuth: RFC 8414/9728 flow with PKCE, dynamic client registration, token rotation
- OAuth redirects must use status 302 (not Next.js default 307)
