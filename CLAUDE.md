# Baseline (Mission Control)

> **Maintenance:** Keep this file and `AGENTS.md` in sync. This is a living conventions doc, not a changelog.

Personal productivity and project management platform for tracking implementations, projects, tasks, stakeholders, commitments, and calendar events.

## Stack

- **Framework:** Next.js 16 App Router (Turbopack)
- **Database:** Supabase (PostgreSQL + Auth + RLS)
- **Styling:** Tailwind CSS with custom theme tokens
- **Deployment:** Vercel (two deployments — main app + MCP proxy)
- **MCP:** Model Context Protocol server with OAuth, used by Claude.ai and ChatGPT

## Commands

```bash
npm run dev          # Local dev server
npm run build        # Production build (runs tsc)
npx tsc --noEmit     # Type-check without building
npm run lint         # eslint
npm run gen:types    # Release-kit check only: reads PRODUCTION, overwrites the types file
npm run test:<name>  # One suite; there is no "run everything" script
```

Suites are listed in `package.json`. Names ending in `-db` need the disposable local stack (`docs/conventions/database.md`, "Local DB test stack"); the rest run offline, except `types-drift` (reads production; a release-kit check) and `calendar-api` (reads `.env.local` and calls an app address). By area:

| Area | Suites (`npm run test:…`) |
|---|---|
| API, keys, MCP | `famcal-api-key` `famcal-db` `intake-email` `mcp-contract` `mcp-task-edits` `mcp-oauth` `types-drift` |
| Tasks and dates | `task-dependency-links` `task-date-cascade(-db)` `date-cascade-s2(-db)` `task-range(-db)` `task-plan-day-db` `task-due-moves-db` `task-unblocks(-db)` `task-auto-block-db` `break-into-tasks(-db)` `task-parent-db` `task-recurrence` |
| Screens | `today-board` `today-v2` `today-past-weeks` `today-preview` `multiday-cards` `tasks-list` `task-panel` `task-page` `task-fields` `backlog-speed` `theme` `shell-a11y` `project-colors(-db)` `page-views` `legacy-redirects` |
| Briefs, Portfolio | `briefs*` `work-digest` `capacity` `portfolio(-db)` `task-handoff` `task-owner-db` `personal-work-reviews` |
| Craft, pace, Ravelry | `craft*` `pace(-db)` `ravelry` `ravelry-2b` `ravelry-2a-db` |
| Launch | `launch-metrics*` |
| The rest | `notes` `implementation-notes-ui` `meeting-notes-ui` `task-notes-ui` `intelligence-layer*` `work-intelligence` `mcp-intelligence-artifacts` `project-sections` `task-external-source` `personal-exclusion` `planner-scoring` `date-field` `dependency-picker` `calendar-sanitize` `calendar-api` `sprint-dates` `today-sprint` `week-board` `project-colors-sweep` |

## Data Hierarchy

```
Implementation (Application) -> Project -> Task
```

- DB-enforced (046, project wins): a task in a project takes the project's `implementation_id`, whatever the caller sends; re-pointing a project cascades to its tasks.
- External task identities are the pair `external_source_system` + `external_source_id` (unique per user, 054). Never set the id without its system.
- `tasks.base_priority` (0-100) is the base; `priority_score` is always derived by `recalculateTaskPriority()` in `src/lib/priority.ts`. API `priority_score` inputs set the base. Never feed `priority_score` back in as the base.

## Rules for every change

**Shipping**
- Never push, merge, deploy, apply a production migration or touch production data. Brent ships, through a reviewed release kit (a script and runbook in `/Users/owner/dev/deploy-scripts`).
- Default order: the migration first, then the app. Rolling back: the app first, then the `.down.sql`. Say so in the handoff when a change differs.
- Never commit live machine keys or provider API keys. Never print a key, a token or `.env.local`.

**API and security**
- Auth with `requireAuthenticatedRoute()`; wrap every response with `withCorsHeaders()`; filter every query by `user_id`.
- PATCH uses an explicit `allowedFields` list. Validate timestamps with `validateOptionalTimestamp()`. Only PGRST116 becomes a 404 (`isPostgrestNotFound()`); other errors stay 500.
- Compare secrets with `secureCompare()`, never `===`.
- The FamCal key sees eligible personal tasks only. Nothing it gets back may carry a work name or a work task's id.
- Personal tasks stay out of work reviews and briefs (`src/lib/personal-exclusion.ts`).

**Database**
- Every table: RLS with the 4-policy pattern (SELECT, INSERT, UPDATE, DELETE); explicit `GRANT ... TO authenticated, service_role`; `updated_at` through `set_updated_at()`. An append-only log (080, 081) keeps the four policies with its write policies set to `false`, and a SELECT-only grant.
- Every new function that callers can run: SECURITY INVOKER unless there is a stated reason; `SET search_path = public`; a check that a signed-in caller is `p_user_id`; `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon`; then `GRANT EXECUTE` to authenticated, service_role. Without the revoke, Postgres lets everyone run it.
- Migrations are numbered files in `supabase/migrations/` (the highest number is the latest), each with a rollback in `supabase/rollbacks/`.
- Commit `src/types/supabase.generated.ts` WITH the migration: generate from the test stack, carry over only your changes, keep the file's hosted style (`database.md`). Don't run `gen:types` for this: your migration isn't live in production yet. The release kit runs it and `types-drift` once it is. Keep `src/types/database.ts` in step, or `tsc` fails.
- Many writes are one database function so they stay atomic: work sessions, craft rows, counts, sittings, setup and Reset, brief item states, cascades, `parent_task_id`. Call the function; don't write those directly. Before adding a writer, read that topic's lock order.
- Never re-run an old migration on its own: later ones replace its functions (077 over 066, 079 over 067, 086 over 084).
- Database tests use only `scripts/test-stack/`. Never `--linked`, and never reset or stop another project's stack.

**MCP**
- The tool surface is a live contract: `npm run test:mcp-contract` compares names and schemas with `scripts/fixtures/mcp-tools.snapshot.json` (105 tools at 47f04c1). Use `--update` only for an intended change, and commit it.
- Boolean inputs use `mcpBoolean()`. Tool descriptions never name a vendor. Tools call the HTTP API.

**Dates and time zones**
- Days are New York days (`America/New_York`), never UTC or the server's local midnight. A due date is the END of its ET day.
- Moving `due_at` later also moves the tasks waiting on it. In the app, change dates through `useDateCascade().changeDueDate`; in code that must not cascade, send `cascade: false`.
- `plan_day` is not the due date and never cascades. `start_at` must be on or before `due_at` and never makes a task late.

**UI**
- Use the primitives in `src/components/ui/` and theme tokens; don't hand-style controls. Text on `bg-accent` is `text-on-accent`. No `dark:` variants. `className` on a primitive is for layout only.
- Task edits go through `useTaskMutation()`. Feedback is `useToast()`, never `window.confirm` or `alert`.
- `text-xs` is the smallest type; touch targets are at least 44px on touch screens; keep the global focus ring.
- Nav lives only in `src/components/layout/nav-items.tsx`. A new shortcut goes in the `?` dialog. A new page goes in `PAGES` in `scripts/test-page-views.mjs`.
- `Card` renders an `article` by default. A new overlay must fit the layer order (`tasks-page-and-panel.md`, "Task panel").

**Two rules that tests look for in this file** (keep the words)
- Craft: Undo or Ripped back below a ticked step leaves it ticked, because the screen can't tell whether the step itself was undone.
- The due-date move log `task_due_moves` (080) never fails a task update, and has no foreign key to auth.users. Its lock wait is given up after 50ms: a bulk UPDATE gives up once, never once per task; a ROLLBACK TO a savepoint made before the give-up clears the flag, so each such rollback allows one more 50 ms wait. `task_due_moves_install` marks when it went in.

## Detailed docs: read the one your change touches

All in `docs/conventions/`. Rules come first in each file.

| File | Read it when you touch |
|---|---|
| `api-and-keys.md` | API routes, machine keys, the FamCal key, email intake |
| `database.md` | migrations, priority scores, generated types, the Local DB test stack |
| `mcp.md` | MCP tools, the proxy, OAuth |
| `ui.md` | any screen, theme, navigation, shortcuts, removed pages |
| `tasks-page-and-panel.md` | the Task panel, layer order, `/backlog`, bulk edit |
| `today-board.md` | `/`, the week board, the day list, move log 080 |
| `briefs.md` | briefs, the digest, work digest, routines, reviews |
| `portfolio.md` | task owner, `/portfolio`, `/r/*`, hand-back |
| `pace.md` | work sessions and forecasts |
| `dependencies-and-dates.md` | task links, the cascade, Undo, plan days |
| `multi-day-and-child-tasks.md` | `start_at`, late and overdue rules (`isTaskLate`), Break into tasks, `parent_task_id` |
| `unblock-and-auto-block.md` | what happens when a blocker is done, linked or unlinked |
| `project-colours.md` | colour squares and the editor |
| `craft.md` | `/craft`: setup, counter, sittings, Reset, fold layout |
| `craft-estimates.md` | the Pace section, Today box, shared time |
| `ravelry.md` | Ravelry, needles, gauge and yarn, craft notes and links, edits that go to Ravelry by themselves (088) |
| `launch-metrics.md` | `/launch`, its sync and sources |
| `page-views.md` | analytics, adding a page |
| `environment.md` | environment variables, the calendar feed |
| `key-files.md` | finding a file the map below doesn't name |
| `history.md` | what an earlier slice did |

## Key files

| Purpose | Path |
|---|---|
| Types: domain / generated | `src/types/database.ts` / `supabase.generated.ts` |
| Route auth, CORS, validation | `src/lib/supabase/route-auth.ts`, `src/lib/cors.ts`, `src/lib/validate.ts` |
| MCP tools / OAuth / upstream router | `src/app/api/mcp/route.ts` / `src/lib/mcp/oauth.ts` / `src/app/api/mcp-upstream/[...path]/route.ts` |
| Today | `src/app/page.tsx`, `src/lib/today/`, `src/components/today/` |
| Tasks page, task panel | `src/components/backlog/`, `src/components/tasks/panel/` |
| Dates and links | `src/lib/task-date-cascade.ts`, `task-range.ts`, `task-plan-day.ts`, `task-dependency-links.ts` |
| Briefs | `src/lib/briefs/service.ts`, `src/components/briefs/`, `docs/routines/` |
| Portfolio, record pages | `src/lib/portfolio.ts`, `src/lib/task-page.ts`, `src/components/portfolio/` |
| Pace, craft, Ravelry | `src/lib/pace.ts`, `src/lib/work-sessions/`, `src/lib/craft.ts`, `src/lib/craft/`, `src/lib/ravelry/` |
| Launch metrics | `src/lib/launch-metrics/`, `docs/runbooks/launch-metrics.md` |

## Keeping these docs short

Keep this file under 20,000 bytes: every session loads it whole, and Codex cuts `AGENTS.md` off at 32,768 bytes. Put detail and slice notes in the matching `docs/conventions/` file, rules at the top and history at the bottom. Add a line here only when it binds every change.
