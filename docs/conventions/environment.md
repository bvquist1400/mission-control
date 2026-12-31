# Environment variables and calendar source

> Detail behind `CLAUDE.md`, moved word for word from it at 47f04c1.
>
> Read this when: you need an environment variable or touch the calendar feed.

## Environment Variables (key ones)

- `DEPLOYMENT_ROLE` — `main` or `mcp`
- `MCP_UPSTREAM_API_URL` — upstream URL for proxy mode
- `MCP_CANONICAL_APP_URL` — public-facing URL for OAuth metadata
- `CALENDAR_SOURCE` — `local`, `ical`, or `none`
- `WORK_ICAL_URL` — remote ICS feed URL
- `MISSION_CONTROL_API_KEY` — legacy MCP auth
- `MISSION_CONTROL_USER_ID` — legacy MCP user binding
- `MISSION_CONTROL_FAMCAL_API_KEY` — FamCal Sunday brief key, personal tasks only (main deployment; its own value, same as FamCal's `BASELINE_API_KEY`; a value equal to the legacy or actions key is refused for every caller)
- `BASELINE_TELEGRAM_BOT_TOKEN`, `BASELINE_TELEGRAM_CHAT_ID` — the bot and chat for "brief ready" notices (main deployment; optional, a missing value is recorded on the brief)
- `MM_METRICS_URL`, `MM_METRICS_TOKEN` — the Grocery app's `launch-metrics` edge function (`https://<ref>.supabase.co/functions/v1/launch-metrics`, nothing else accepted) and its bearer token (same value as the function's `METRICS_READ_TOKEN`); counts only
- `VERCEL_ANALYTICS_TOKEN`, `VERCEL_ANALYTICS_PROJECT_ID`, `VERCEL_ANALYTICS_TEAM_ID` (optional), `VERCEL_ANALYTICS_TOKEN_EXPIRES` (YYYY-MM-DD) — website numbers for menuandmarket.com; the token is scoped to the menuandmarket-site project only and expires (the page warns 30 days ahead)
- `GSC_CLIENT_EMAIL`, `GSC_PRIVATE_KEY`, `GSC_SITE_URL` — Google Search Console service account (Restricted user on the property; read-only scope) and the property (`sc-domain:menuandmarket.com` or `https://menuandmarket.com/`)
- `ASC_PRIVATE_KEY`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_APP_ID` — App Store Connect "Sales" TEAM key for the launch page's App Store numbers (the .p8 text, pasted with real or `\n` newlines; the key id; the issuer id; the app's numeric Apple ID). None set = App Store "not connected yet"; some set = `apple_bad_config`. Not the temporary Admin key from the setup script.
- `LAUNCH_METRICS_ALERT_PROJECT_ID` (optional) — project for the "launch numbers stopped updating" task; without it the task is a standalone personal task
- `CRON_SECRET` — also authorises the launch-metrics sync crons
- `RAVELRY_USERNAME`, `RAVELRY_KEY_USER`, `RAVELRY_KEY_PASSWORD`, `RAVELRY_OWNER_ID` — Ravelry personal key (full account access; Vercel Sensitive, server only) and the one Baseline user who may use it; any missing = "Ravelry isn't set up". `RAVELRY_AUTO_SEND` — `off` stops every automatic send to Ravelry after a redeploy (edits still save and wait); unset = on (`ravelry.md`). `RAVELRY_TEST_API_BASE` — local development only (loopback http; ignored in production)

## Calendar

- Source: M365 published ICS feed via `WORK_ICAL_URL` env var
- ICS feed does NOT include ATTENDEE/ORGANIZER properties (Microsoft strips them)
- Attendee names only available if embedded in event title
