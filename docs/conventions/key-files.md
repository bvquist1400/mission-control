# Key files, the full table

> Detail behind `CLAUDE.md`, moved word for word from it at 47f04c1.
>
> Read this when: `CLAUDE.md`'s short map doesn't name the file you need.

## Key Files

| Purpose | Path |
|---|---|
| Database types | `src/types/database.ts` |
| Recurrence rules | `src/lib/recurrence.ts` |
| Recurring generator | `src/lib/recurring-task-generator.ts` |
| Notes service surface | `src/lib/notes.ts` |
| Notes shared helpers | `src/lib/notes-shared.ts` |
| Notes relation helpers | `src/lib/notes-relations.ts` |
| Calendar event identity helper | `src/lib/calendar-event-identity.ts` |
| Top bar, account menu, nav | `src/components/layout/TopBar.tsx`, `AccountMenu.tsx`, `nav-items.tsx` |
| Light / dark choice, tokens | `src/lib/theme.ts`, `src/app/globals.css` |
| Project colours (rules, colour list, squares, editor) | `src/lib/project-colors.ts`, `src/lib/project-colors-queries.ts`, `src/components/project-colors/`, `src/app/api/project-colors/route.ts`, `supabase/migrations/069_project_colors.sql`, `070_project_colors_validate.sql` |
| Web-app manifest + icons | `src/app/manifest.ts`, `src/app/icon.svg`, `src/app/apple-icon.png`, `public/icons/` |
| Today page (server shell) | `src/app/page.tsx` |
| Today shared query layer | `src/lib/today/queries.ts` |
| Today server/client sections | `src/components/today/sections/`, cards `src/components/today/cards/BoardTaskCard.tsx`, `src/components/today/MoveToMenu.tsx`, `src/components/today/today-board.css` |
| Today board rules (one home per task, Move to…, columns, strip) | `src/lib/today/today-board.ts` |
| Today v2 day list (`?day`, groups, keys, phone default) | `src/lib/today/today-day.ts`, `src/components/today/sections/DayList.tsx`, `src/components/today/today-day.css` |
| Tasks page (card rows, filters in the URL, saved views, bulk edit) | `src/components/backlog/BacklogList.tsx`, `TaskListFilters.tsx`, `TaskCardList.tsx`, `TaskCardRow.tsx`, `tasks-list.css`, `src/lib/tasks-list.ts` |
| Task panel (one task view: provider, frame, body, width/URL rules) | `src/components/tasks/panel/`, `src/lib/task-panel.ts` |
| MCP server (all tools) | `src/app/api/mcp/route.ts` |
| MCP OAuth | `src/lib/mcp/oauth.ts` |
| MCP proxy config | `src/lib/mcp/config.ts` |
| OAuth routes | `src/app/oauth/` |
| CORS | `src/lib/cors.ts` |
| Route auth | `src/lib/supabase/route-auth.ts` |
| FamCal scoped key (personal tasks only) | `src/lib/famcal-api-key.ts` |
| Task dependency reads, loop check | `src/lib/task-dependency-links.ts` |
| Cascade due dates (planner, PATCH glue) | `src/lib/task-date-cascade.ts`, `supabase/migrations/061_task_date_cascade.sql` (`apply_task_date_cascade`, loop guard) |
| Cascade S2 (Undo / switch / retry, toast, confirm) | `src/lib/task-date-cascade-undo.ts`, `src/app/api/tasks/[id]/date-cascade/route.ts`, `src/components/tasks/DateCascadeProvider.tsx`, `src/lib/date-cascade-view.ts`, `supabase/migrations/062_task_date_cascade_undo.sql` |
| Multi-day tasks (start date, late/day/progress/pace rules) | `src/lib/task-range.ts`, `supabase/migrations/063_add_task_start_at.sql`, `src/components/tasks/TaskMetaEditor.tsx` |
| Multi-day card fill (S2: card view, board lane, cards) | `src/lib/task-range-view.ts`, `src/lib/today/multi-day-board.ts`, `src/components/tasks/TaskRangeParts.tsx`, `src/components/tasks/InlineSteps.tsx`, `src/components/today/cards/` |
| Break into tasks (umbrella, dialog, one-transaction create + Undo) | `src/lib/break-into-tasks.ts`, `src/lib/break-into-tasks-service.ts`, `src/app/api/tasks/[id]/break/route.ts`, `src/app/api/tasks/[id]/steps/route.ts`, `src/components/tasks/BreakIntoTasks.tsx`, `supabase/migrations/066_break_task_into_tasks.sql` |
| Machine key values + collision rule | `src/lib/machine-keys.ts` |
| FamCal eligibility + comment RPC | `supabase/migrations/060_famcal_personal_task_comment.sql` (`famcal_eligible`, `famcal_add_personal_task_comment`) |
| Calendar parsing | `src/lib/calendar.ts` |
| Daily brief digest builder | `src/lib/briefing/digest.ts` |
| Daily brief digest route | `src/app/api/briefing/digest/route.ts` |
| Daily brief render builder | `src/lib/briefing/render.ts` |
| Daily brief render route | `src/app/api/briefing/render/route.ts` |
| Review snapshot rollups | `src/lib/briefing/review-snapshots.ts` |
| Project status update route | `src/app/api/project-status-updates/route.ts` |
| Weekly review route | `src/app/api/briefing/weekly-review/route.ts` |
| Monthly review route | `src/app/api/briefing/monthly-review/route.ts` |
| Notes schema migration | `supabase/migrations/032_add_notes.sql` |
| Upstream API router | `src/app/api/mcp-upstream/[...path]/route.ts` |
| Brief pages service (save / get / act) | `src/lib/briefs/service.ts` |
| Brief page (`/briefs/[code]`) | `src/app/briefs/[code]/page.tsx`, `src/components/briefs/` |
| Portfolio page + model | `src/app/portfolio/page.tsx`, `src/components/portfolio/`, `src/lib/portfolio.ts` |
| Task owner fields | `src/lib/task-owner.ts`, `supabase/migrations/056_add_task_owner.sql` |
| Task page (`/r/task/*`) | `src/components/portfolio/TaskRecordPage.tsx`, `src/lib/task-page.ts` |
| Section planned dates | `src/lib/project-sections.ts` (`normalizeProjectSectionPlannedDates`), `supabase/migrations/057_add_section_planned_dates.sql` |
| Pace forecast (pure) | `src/lib/pace.ts`, `src/lib/pace-view.ts` |
| Pace section (project page) | `src/components/projects/pace/` |
| Craft screen (view, loader, setup, S2 writes and previews, S3 rows in progress and Ripped back, screen, sheets) | `src/lib/craft.ts`, `src/lib/craft/`, `src/app/api/craft/`, `src/components/craft/`, `supabase/migrations/071_add_craft_tables.sql`, `072_craft_setup.sql`, `073_craft_rpcs.sql`, `074_craft_progress.sql`, `075_craft_reset.sql`, `076_craft_add_sitting_rows.sql` (estimates E3), estimates `src/lib/craft/estimate.ts`, `shared.ts` |
| Ravelry on the craft screen (key gate, client, import, % by stitches, send with copy + compare, sheets) | `src/lib/ravelry/`, `src/app/api/craft/[projectId]/ravelry/`, `src/components/craft/CraftRavelry.tsx`, `scripts/test-ravelry.mjs`, `scripts/fixtures/ravelry/` |
| Ravelry 2a: assistant read gate + reads, needles/yarn preview → commit, yardage range (078) | `src/lib/ravelry/read.ts`, `read-format.ts`, `yardage.ts`, `src/app/api/ravelry/[...path]/`, `src/lib/craft/gear.ts`, `gear-service.ts`, `src/app/api/craft/[projectId]/gear/`, `src/components/craft/CraftGear.tsx`, `scripts/test-ravelry-2a.mjs`, `scripts/test-ravelry-2a-db.mjs` |
| Ravelry 2b: edits that go by themselves (088), the field rules, the "Edits to Ravelry" sheet | `src/lib/ravelry/edits.ts`, `edits-later.ts`, `fields.ts`, `words.ts`, `src/app/api/craft/[projectId]/ravelry/edits/`, `src/components/craft/CraftRavelryEdits.tsx`, `scripts/test-ravelry-2b.mjs`, `scripts/test-craft-088-db.mjs` |
| Work sessions service / backfill | `src/lib/work-sessions/`, `supabase/migrations/059_add_work_sessions_and_units.sql` |
| EOD routine prompt | `docs/routines/eod.md` |
| Brief refresh (refresh mode, brief_status, text caps, page line/banner, re-filed digest, forced rebuild) | `src/lib/briefs/refresh-status.ts`, `src/lib/briefs/note-version.ts`, `src/lib/briefs/refresh-view.ts`, `src/lib/briefs/text-cut.ts`, `src/app/api/briefs/status/route.ts`, `supabase/migrations/068_brief_revisions.sql`, `docs/routines/catchup.md` |
| Launch metrics: one-time Apple report-request setup (Brent runs it; dry run by default, never prints the key or token) | `scripts/launch-metrics/apple-create-requests.mjs`, `docs/runbooks/launch-metrics-apple-setup.md`, `npm run test:launch-metrics-apple-setup` |
| Launch metrics (Menu & Market live dashboard: clients incl. the App Store client `apple.ts`, sync, alerts, stale rules, page) | `src/lib/launch-metrics/`, `src/app/api/launch-metrics/`, `src/app/launch/page.tsx`, `src/components/launch/`, `supabase/migrations/065_add_launch_metrics.sql`, runbook `docs/runbooks/launch-metrics.md`, seed `scripts/launch-metrics/seed-import.mjs` |
