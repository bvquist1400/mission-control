# History

> Detail behind `CLAUDE.md`, moved word for word from it at 47f04c1.
>
> Read this when: you want to know what an earlier slice did. Nothing here is a rule.

## Lines of the old `CLAUDE.md` that were replaced

The old maintenance note, and the "latest migration" line (it said 082 while the repo was at 087):

> **Maintenance:** Keep this file and `AGENTS.md` in sync. Update both when adding new architectural patterns, key files, migrations, or environment variables. This is a living conventions doc, not a changelog.

- Migrations: `supabase/migrations/` (latest: 082); rollbacks in `supabase/rollbacks/`

## Today v2: follow-ups from the S4 review

- S4 review follow-ups fixed here: F1 (Esc on a Move menu in the fly-out closes only the menu), F2 (the panel's ↑ / ↓ walk a folded Overdue / Waiting list: `listOrder` in `task-panel.ts`), F4 (day headers wrap), F6 (`resolveDueFromKickoff` uses the ET end of day).
