# Database, generated types and the local test stack

> Detail behind `CLAUDE.md`, moved word for word from it at 47f04c1.
>
> Read this when: you write a migration, touch priority scores or the data hierarchy, regenerate types, or run any `*-db` test.

## Database

- RLS: 4-policy pattern (SELECT, INSERT, UPDATE, DELETE) on every table
- `updated_at` triggers: reuse `set_updated_at()` function
- New tables get explicit `GRANT ... TO authenticated, service_role` (see 055): newer Supabase stacks, including a fresh `supabase start`, no longer auto-grant public tables to the API roles

## Priority Model

- `tasks.base_priority` is the un-boosted base (0-100); `tasks.priority_score` is always derived as `clamp(base_priority + boosts, 0, 100)` via `recalculateTaskPriority()` in `src/lib/priority.ts`.
- Never feed `priority_score` back in as the base — that recreates the pre-migration-044 compounding bug.
- API `priority_score` inputs (create/PATCH/MCP) set `base_priority`; the stored score is recomputed server-side.

## Data Hierarchy

```
Implementation (Application) -> Project -> Task
```

Hierarchy is DB-enforced (migration 046, project wins): a task in a project inherits the project's `implementation_id` via trigger; re-pointing a project cascades to its tasks. Caller-supplied `implementation_id` is overridden when the project has an application; kept only when the project has none or the task has no project.

External task identities are stored as the nullable pair `external_source_system` + `external_source_id`. Migration 054 enforces user-scoped uniqueness; callers must never assign an external ID without its source-system namespace.

## Schema Types

- `src/types/supabase.generated.ts` is generated truth — never edit by hand. Regenerate after every migration: `npm run gen:types`; verify with `npm run test:types-drift`. Pinned style (12/1): the file keeps the hosted generator's output that `gen:types` and `test:types-drift` read from the linked project (`NonNullable<Json>` on non-null Json columns, `ComputedFields` on every table), so never replace it with the local CLI generator's output, which may still use the older style.
- `src/types/database.ts` remains the domain layer (narrowed unions like `TaskStatus`); `src/types/type-assertions.ts` compile-time-pins its row interfaces to the generated schema (key parity + nullability), so `npx tsc --noEmit` fails on drift.
- Supabase clients are typed with `<Database>` — inserts/updates are schema- and enum-checked at compile time. JSONB domain shapes (e.g. `TaskRecurrence`) cast via `as unknown as Json` at the write boundary.

## Local DB test stack

- The DB suites (`test:pace-db`, `test:portfolio-db`, `test:task-owner-db`, `test:briefs*-db`, `test:famcal-db`, `test:task-range-db`, `test:break-into-tasks-db`, `test:task-unblocks-db`, `test:task-auto-block-db`, `test:project-colors-db`, `test:craft-db`) need a disposable LOCAL Supabase stack. Use the private one checked in at `scripts/test-stack/` (project `mc-pace`, API 58321, DB 58322, migrations symlinked to `supabase/migrations`): `bash scripts/test-stack/up.sh` starts it with only images the installed CLI already has (realtime, studio, storage, mail, edge runtime, analytics and the pooler are off), applies every migration, grants the pre-055 tables to the API roles (a fresh stack doesn't; production does) and writes `scripts/test-stack/.env.local` (git-ignored; never print it). `bash scripts/test-stack/down.sh` stops it and deletes its volumes.
- Then: `set -a; . scripts/test-stack/.env.local; set +a` and map the variables, e.g. `PACE_TEST_SUPABASE_URL=$STACK_API_URL PACE_TEST_ANON_KEY=$STACK_ANON_KEY PACE_TEST_SERVICE_ROLE_KEY=$STACK_SERVICE_ROLE_KEY PACE_TEST_DB_CONTAINER=$STACK_DB_CONTAINER npm run test:pace-db` (same for `PORTFOLIO_TEST_*`, `OWNER_TEST_*`, `BRIEFS_TEST_*`, `FAMCAL_TEST_*`, `RANGE_TEST_*`, `BIT_TEST_*`, `UNBLOCK_TEST_*`, `AUTOBLOCK_TEST_*`, `COLORS_TEST_*`, `CRAFT_TEST_*`).
- Never `supabase db reset`/stop another project's stack (e.g. the Grocery App's `pantry-local`), never `--linked`. Local types: `supabase gen types typescript --local --workdir scripts/test-stack` (keep the generated file's `__InternalSupabase` header).
