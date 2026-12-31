import { AsyncLocalStorage } from 'node:async_hooks';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { getAllowedCorsOrigin, applyCorsHeaders } from '@/lib/cors';
import { getCanonicalAppUrl, getUpstreamApiUrl, isMcpDeployment } from '@/lib/mcp/config';
import { compactTaskList, installPlainInputErrors, mcpBoolean } from '@/lib/mcp/input-schemas';
import { fetchMissionControlItemById, searchMissionControlData } from '@/lib/mcp/search';
import { PROJECT_STAGE_VALUES } from '@/lib/project-stage';
import { isRefusedCollidingMachineKey } from '@/lib/machine-keys';
import { secureCompare } from '@/lib/secure-compare';
import { OWNER_LABEL_MAX_LENGTH, STATUS_LINE_MAX_LENGTH, TASK_OWNERS } from '@/lib/task-owner';
import { createSupabaseAdminClient } from '@/lib/supabase/server';
import { isLaunchOwner } from '@/lib/launch-metrics/route-guards';
import { getLaunchMetrics, LAUNCH_MCP_WEEKS_DEFAULT, LAUNCH_MCP_WEEKS_MAX, LAUNCH_MCP_WEEKS_MIN } from '@/lib/launch-metrics/mcp-summary';
import { readVercelAnalyticsConfig } from '@/lib/launch-metrics/vercel-analytics';
import { z } from 'zod';

const ET_TIMEZONE = 'America/New_York';
const LEGACY_APP_ORIGIN = 'https://mission-control-orpin-chi.vercel.app';
const TASK_RECURRENCE_FREQUENCIES = ['daily', 'weekday', 'weekly', 'biweekly', 'monthly'] as const;
const EXTERNAL_SOURCE_ID_INPUT_SCHEMA = z.union([z.string(), z.number()]).transform((value) => String(value));
const TASK_OWNER_INPUT_SCHEMA = z.enum(TASK_OWNERS as unknown as ['brent', 'agent']);
const TASK_OWNER_DESCRIPTION =
  'Who holds the task now. "brent" = Brent must act (it lands in his "Assigned to you" list); "agent" = an agent has it. New tasks default to "agent".';
const TASK_OWNER_LABEL_DESCRIPTION =
  `Which agent holds it, e.g. "PM" or "Codex" (max ${OWNER_LABEL_MAX_LENGTH} characters).`;
const TASK_STATUS_LINE_DESCRIPTION =
  `One plain-English sentence on where the task stands, for Brent (max ${STATUS_LINE_MAX_LENGTH} characters; newlines are collapsed).`;
const SECTION_PLANNED_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const WORK_TYPE_DESCRIPTION =
  'Pace tracking work type: a lowercase slug such as "sc", "plain-dc", "waffle", "colorwork-dc", "chain".';
const TASK_START_AT_DESCRIPTION =
  'Start date of a multi-day task as ISO string (optional; the due date is the end). It can\'t be after the due date. A task is late only after its due date, never because of its start; a cascade moves only the due date.';
const TASK_PLAN_DAY_DESCRIPTION =
  'Plan day YYYY-MM-DD (New York): the day Brent means to work on the task; the Today board shows it on that day instead of its due day. It is not the due date: setting or moving it never changes due_at, never moves any other task (no cascade), never changes priority or status, and a passed plan is never late. Refused after the task\'s due day, in the past, and on a multi-day task (start before due), a Parked task or a repeating pattern. A due date moved earlier than the plan pulls the plan along (the reply\'s cascade.plan_moved says so, and undo_date_cascade puts both back); Park, a repeating pattern, moving it to the Backlog with no date and a multi-day start clear it. Plan changes are logged as made by an agent.';
const SECTION_PLANNED_START_DESCRIPTION =
  'Planned start date YYYY-MM-DD (timeline only: never changes due dates, overdue, priority or briefs).';
const SECTION_PLANNED_END_DESCRIPTION =
  'Planned end date YYYY-MM-DD, on or after planned_start (timeline only).';
const NOTE_TYPE_VALUES = [
  'working_note',
  'meeting_note',
  'application_note',
  'decision_note',
  'prep_note',
  'retrospective_note',
] as const;
const NOTE_STATUS_VALUES = ['active', 'archived'] as const;
const NOTE_LINK_ENTITY_TYPE_VALUES = [
  'task',
  'calendar_event',
  'implementation',
  'project',
  'stakeholder',
  'commitment',
  'sprint',
] as const;
const NOTE_LINK_ROLE_VALUES = [
  'primary_context',
  'meeting_for',
  'related_task',
  'decision_about',
  'prep_for',
  'reference',
] as const;
const NOTE_TASK_RELATIONSHIP_VALUES = ['linked', 'created_from', 'discussed_in'] as const;
const NOTE_DECISION_STATUS_VALUES = ['active', 'superseded', 'reversed'] as const;
const STAKEHOLDER_CONTEXT_SCHEMA = z.object({
  last_contacted_at: z.string().nullable().optional().describe('Last contact timestamp (ISO)'),
  preferred_contact: z.string().nullable().optional().describe('Preferred contact method'),
  current_priorities: z.string().nullable().optional().describe('Current stakeholder priorities'),
  notes: z.string().nullable().optional().describe('Structured context notes'),
});

type McpRuntimeMode = 'legacy' | 'oauth';

interface McpRuntimeConfig {
  mode: McpRuntimeMode;
  apiBaseUrl: string;
  apiPathPrefix: string;
  canonicalAppUrl: string;
  apiKey?: string;
  bearerToken?: string;
  userId?: string | null;
}

interface LegacyMcpAuthResult {
  apiKey: string;
  userId: string | null;
}

const nativeFetch = globalThis.fetch.bind(globalThis);
const mcpRuntimeStorage = new AsyncLocalStorage<McpRuntimeConfig>();

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function getRuntimeConfig(): McpRuntimeConfig {
  const config = mcpRuntimeStorage.getStore();
  if (!config) {
    throw new Error('MCP runtime config not initialized');
  }

  return config;
}

function buildRoutedUrl(rawInput: string | URL, config: McpRuntimeConfig): string {
  const inputUrl = typeof rawInput === 'string' || rawInput instanceof URL
    ? new URL(rawInput.toString(), LEGACY_APP_ORIGIN)
    : new URL(String(rawInput));

  if (inputUrl.origin !== LEGACY_APP_ORIGIN || !inputUrl.pathname.startsWith('/api/')) {
    return inputUrl.toString();
  }

  const baseUrl = new URL(config.apiBaseUrl);
  const basePathname = trimTrailingSlash(baseUrl.pathname);
  const apiPathPrefix = trimTrailingSlash(config.apiPathPrefix);
  const routedPath = `${basePathname}${apiPathPrefix}${inputUrl.pathname.slice(4)}` || '/';

  baseUrl.pathname = routedPath;
  baseUrl.search = inputUrl.search;
  baseUrl.hash = inputUrl.hash;
  return baseUrl.toString();
}

async function fetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const config = mcpRuntimeStorage.getStore();
  if (!config) {
    return nativeFetch(input, init);
  }

  const headers = new Headers(init?.headers);
  headers.delete('x-mission-control-key');

  if (config.mode === 'legacy') {
    headers.set('X-Mission-Control-Key', config.apiKey!);
  } else {
    headers.set('Authorization', `Bearer ${config.bearerToken!}`);
  }

  return nativeFetch(buildRoutedUrl(input, config), {
    ...init,
    headers,
  });
}

async function readMcpUpstreamJson(response: Response, operation: string): Promise<unknown> {
  const body = await response.text();

  if (!response.ok) {
    throw new Error(
      `Failed to reach intelligence artifacts backend while ${operation}: ${response.status} ${body || response.statusText}`
    );
  }

  if (!body.trim()) {
    throw new Error(`Intelligence artifacts backend returned an empty response while ${operation}`);
  }

  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`Intelligence artifacts backend returned invalid JSON while ${operation}`);
  }
}

function getCurrentTimeEt(): string {
  return new Date().toLocaleString('en-US', {
    timeZone: ET_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  });
}

/**
 * Annotate calendar events with temporal_status relative to current time.
 * This prevents the LLM from misinterpreting whether meetings are past or upcoming.
 */
function annotateCalendarEvents(
  events: Array<Record<string, unknown>>,
  now: Date = new Date()
): Array<Record<string, unknown>> {
  const nowMs = now.getTime();

  return events.map(event => {
    const startStr = (event.start_at ?? event.start) as string | undefined;
    const endStr = (event.end_at ?? event.end) as string | undefined;

    if (!startStr || !endStr) return event;

    const startMs = new Date(startStr).getTime();
    const endMs = new Date(endStr).getTime();

    let temporal_status: 'past' | 'in_progress' | 'upcoming';
    if (nowMs >= endMs) {
      temporal_status = 'past';
    } else if (nowMs >= startMs) {
      temporal_status = 'in_progress';
    } else {
      temporal_status = 'upcoming';
    }

    return {
      ...event,
      temporal_status,
    };
  });
}

function toMcpResponse(data: unknown) {
  const now = new Date();
  return {
    content: [{
      type: 'text' as const,
      text: JSON.stringify(
        {
          current_time_et: getCurrentTimeEt(),
          current_time_utc: now.toISOString(),
          data,
        },
        null,
        2
      ),
    }],
  };
}

// ---------------------------------------------------------------------------
// Auth helper — validates API key before allowing legacy MCP access
// ---------------------------------------------------------------------------
function authenticateLegacyMcp(request: Request): LegacyMcpAuthResult | Response {
  const validApiKey = process.env.MISSION_CONTROL_API_KEY;
  const actionsApiKey = process.env.MISSION_CONTROL_ACTIONS_API_KEY;

  // Preserve the legacy MCP key path exactly as-is for Claude.
  // If the actions key is distinct, reject it explicitly for this endpoint.
  if (!validApiKey && !actionsApiKey) {
    return new Response(JSON.stringify({ error: 'API key auth not configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Accept API key via header or Bearer token only. Query-param keys are not
  // supported: URLs land in access logs and intermediaries.
  const customKey = request.headers.get('x-mission-control-key');
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const apiKey = customKey || bearerToken;

  // A legacy/actions value reused as the FamCal key is refused (fail closed).
  if (apiKey && isRefusedCollidingMachineKey(apiKey)) {
    return new Response(JSON.stringify({ error: 'Invalid API key' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (apiKey && validApiKey && secureCompare(apiKey, validApiKey)) {
    return {
      apiKey,
      userId: process.env.MISSION_CONTROL_USER_ID?.trim() || null,
    };
  }

  if (apiKey && actionsApiKey && secureCompare(apiKey, actionsApiKey)) {
    return new Response(JSON.stringify({ error: 'The actions API key cannot access /api/mcp' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!validApiKey) {
    return new Response(JSON.stringify({ error: 'API key auth not configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'Invalid or missing API key' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ error: 'Invalid or missing API key' }), {
    status: 401,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ---------------------------------------------------------------------------
// Build the MCP server with all Baseline tools
// ---------------------------------------------------------------------------
function createMcpServer(): McpServer {
  const mcp = new McpServer(
    { name: 'mission-control', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );
  // One plain line per bad param when a tool's input fails validation.
  installPlainInputErrors(mcp);

  // ── GET BRIEFING ──────────────────────────────────────────────────────
  mcp.tool(
    'get_briefing',
    'Get a daily briefing snapshot with calendar, tasks, capacity, and progress. Calendar events include temporal_status (past, in_progress, or upcoming) relative to current time — always use this to determine whether a meeting already happened. today.plan_day_today is the planned-for-today group: open tasks whose plan day is today, or whose plan day has passed (it rolls forward to today and is never late), tasks with no due date included and overdue tasks left out, with count, planned_ahead (planned for today but due later or undated), due_today and overdue (by the due date only, unchanged by plans; overdue means the due time has passed, the same rule as the daily-brief digest\'s overdue count, and due_today is the rest of today\'s due dates) and line, e.g. "1 due today · 2 planned ahead · 1 overdue". It is separate from today.tasks.planned, which is today\'s task list by status and due date. Capacity counts the New York day: tasks planned for today plus tasks due today that have no plan. Modes: morning, midday, eod, auto.',
    {
      mode: z.enum(['morning', 'midday', 'eod', 'auto']).default('auto').describe('Briefing mode'),
      date: z.string().optional().describe('ISO date (YYYY-MM-DD). Defaults to today ET.'),
    },
    async ({ mode, date }) => {
      const url = new URL('/api/briefing', 'https://mission-control-orpin-chi.vercel.app');
      url.searchParams.set('mode', mode);
      if (date) url.searchParams.set('date', date);

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();

      // Annotate calendar events with temporal_status so the LLM knows which are past/upcoming
      if (data.today?.calendar?.events && Array.isArray(data.today.calendar.events)) {
        data.today.calendar.events = annotateCalendarEvents(data.today.calendar.events);
      }
      if (data.tomorrow?.calendar?.events && Array.isArray(data.tomorrow.calendar.events)) {
        data.tomorrow.calendar.events = annotateCalendarEvents(data.tomorrow.calendar.events);
      }

      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'get_brief_digest',
    'Get a deterministic daily brief digest with sprint health, task buckets, stakeholder commitments, remaining meetings, guidance, and email-ready markdown. This is the preferred low-token brief for morning, midday, and eod. Activity (comments, task updates) is read since the previous brief was saved, at most 4 days back; `new_comments` lists every work task commented on in that window (hand-backs, REVIEW and HANDOFF first). Read a thread with list_task_comments. `work_digest` has today\'s work digest notes from Brent\'s mail and Teams (morning: `am`; eod: `am` and `pm`), each `ok` with its W items and still-waiting S entries, `missing`, or `unreadable` with a reason, and the note\'s `updated_at` (the version you read: send it back in the save\'s content.work_digest_note_versions); on the EOD, `am.in_morning_brief` says whether this morning\'s brief already has the AM note\'s current text (false, with `am.updated_after_morning_brief` true, when the note was re-filed after that brief was last built or refreshed).',
    {
      mode: z.enum(['morning', 'midday', 'eod', 'auto']).default('auto').describe('Briefing mode'),
      date: z.string().optional().describe('ISO date (YYYY-MM-DD). Defaults to today ET.'),
      since: z.string().optional().describe('Optional ISO timestamp that overrides the activity window start (default: the previous brief\'s save; never more than 4 days before the day start).'),
    },
    async ({ mode, date, since }) => {
      const url = new URL('/api/briefing/digest', 'https://mission-control-orpin-chi.vercel.app');
      url.searchParams.set('mode', mode);
      if (date) url.searchParams.set('date', date);
      if (since) url.searchParams.set('since', since);

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'get_brief_render',
    'Get the rendered daily brief with deterministic facts plus a concise chief-of-staff voice layer. Returns subject, html, text, digest, and llm metadata.',
    {
      mode: z.enum(['morning', 'midday', 'eod', 'auto']).default('auto').describe('Briefing mode'),
      date: z.string().optional().describe('ISO date (YYYY-MM-DD). Defaults to today ET.'),
      since: z.string().optional().describe('Optional ISO timestamp to define the activity window for midday/eod updates.'),
    },
    async ({ mode, date, since }) => {
      const url = new URL('/api/briefing/render', 'https://mission-control-orpin-chi.vercel.app');
      url.searchParams.set('mode', mode);
      if (date) url.searchParams.set('date', date);
      if (since) url.searchParams.set('since', since);

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── BRIEF PAGES (stored briefs with item buttons) ────────────────────
  const BRIEF_MEETING_REF_SCHEMA = z.object({
    id: z.string().describe('Granola meeting id'),
    title: z.string().describe('Meeting title'),
    start: z.string().optional().describe('Meeting start, ISO timestamp'),
    url: z.string().optional().describe('Granola link for the meeting notes'),
    lines: z.array(z.string()).optional().describe('The note line(s) this item came from'),
  });

  const BRIEF_WORK_DIGEST_REF_SCHEMA = z.object({
    note_id: z.string().describe('The work digest note id (work_digest.am.note_id or work_digest.pm.note_id from get_brief_digest)'),
    edition: z.enum(['am', 'pm']).describe('Which digest note: am or pm'),
    blocks: z.array(z.string()).describe('The W blocks this item came from, e.g. ["W3"]'),
    lines: z.array(z.string()).describe('Each cited block\'s `what` line, copied exactly'),
  });

  // save_brief and its EOD alias share one input shape; only the edition differs.
  const SAVE_BRIEF_FIELDS = {
    date: z.string().optional().describe('Brief date YYYY-MM-DD (ET). Defaults to today ET.'),
    mode: z.enum(['refresh']).optional().describe('Leave out for a normal save. "refresh" rebuilds an existing brief in place: every content field is replaced by what you send (the old content is kept in Baseline\'s history), every existing item keeps its number and state untouched, new items are appended, and no second notice is sent. A refresh when the brief does not exist yet is a normal first save (with the notice), unless force is true (then it is refused).'),
    refresh_reason: z.string().optional().describe('mode "refresh" only: one short line on why, shown on the page as "Refreshed 8:45 AM: <reason>", e.g. "AM work digest added" or "late meeting notes added". At most 200 characters.'),
    force: mcpBoolean().optional().describe('mode "refresh" only: true = a rebuild on command ("rebuild am" / "rebuild eod"), even when brief_status found nothing new. Same refresh rules (every item keeps its number and state, the old content is kept in Baseline\'s history, no notice is sent). The brief must already exist: a forced rebuild of a brief that does not exist is refused (409) and nothing is saved; build it with a normal save instead. Without refresh_reason the page says "Rebuilt on request".'),
    content: z.record(z.string(), z.unknown()).describe('Read-only page content: heading, narrative, first_moves[], stats[{key,label,value}] (in display order; the ready notice quotes the stat with key "done" if there is one, else the first stat, e.g. {key:"due",label:"due today"} first on a morning), next{label, agenda[{time,title,free?,choice_item?}]} (free=true for a free-time line; choice_item = 0-based position of a choice item in items; Baseline links that agenda line to the choice), meetings[{id?,title,short?,start,end?,url?,has_notes,prep?,task_ids?}] for the day timeline (a meeting that starts after the save draws as upcoming: prep = one or two lines on how to go in, task_ids = Brent\'s tasks that prepare for it), tiles[{key,type:"narrative"|"list",label,value?,suffix?,summary?,text?,list?,list_label?,groups[{label?,rows[{title,meta?,task_id?}]}],footnote?,href?}] (href links the tile to another brief page and must be "/briefs/<CODE>", e.g. "/briefs/EOD-0925"; anything else is dropped), footnote (keep it under about 400 characters; the cap is 1,200), work_digest_note_ids[] (the work digest note ids this brief read, even ones that produced no items), work_digest_note_versions{<note id>: <that note\'s updated_at as get_brief_digest gave it>} (the version of each note you read, so a note re-filed between your read and your save still counts as new; left out = the note\'s version at save time).'),
    covered_meeting_ids: z.array(z.string()).optional().describe('Granola ids of every meeting read for this brief, including ones that produced no items'),
    items: z.array(z.object({
      kind: z.enum(['proposed_task', 'carry_over', 'carry_group', 'choice']).describe('proposed_task = a meeting or work digest action item (Accept/Dismiss); carry_over = one task that needs a call (Done/Tomorrow/Park); carry_group = several tasks decided together (Tomorrow/Park); choice = pick one option, e.g. a calendar clash'),
      title: z.string().describe('What the item says, max 500 characters'),
      detail: z.string().optional().describe('Extra context; becomes the task description on Accept. Dropped on a proposed_task that cites source.work_digest (its task carries only the quoted lines)'),
      why: z.string().optional().describe('One line on why this needs a call'),
      group: z.string().optional().describe('Optional grouping label for proposals, e.g. a workstream. "Recently unblocked" is reserved for the rows Baseline adds.'),
      label: z.string().optional().describe('Short eyebrow, e.g. "Due today" or "Tomorrow 10 AM"'),
      suggested_due: z.string().optional().describe('proposed_task only: the due date the meeting notes give, YYYY-MM-DD (ET). Only when the notes state a date; never invent one. Accept offers it and pre-selects it.'),
      task_ids: z.array(z.string()).optional().describe('carry_over: exactly one task UUID; carry_group: 2-50 task UUIDs'),
      source: z.object({
        meetings: z.array(BRIEF_MEETING_REF_SCHEMA).optional(),
        work_digest: BRIEF_WORK_DIGEST_REF_SCHEMA.optional().describe('proposed_task only: the work digest item(s) this came from'),
      }).optional().describe('Where this item came from: meetings, a work digest item, or both'),
      maybe_tracked: z.object({
        task_id: z.string().describe('UUID of an existing task that may already cover this'),
        text: z.string().describe('Why it might already be tracked'),
      }).optional(),
      options: z.array(z.object({
        key: z.string().describe('Stable lowercase key, e.g. bootcamp'),
        label: z.string(),
        recommended: mcpBoolean().optional(),
      })).optional().describe('choice: 2-6 options'),
    })).describe('Items to decide, in display order. Numbers (#n) are assigned by Baseline.'),
  };

  async function postBrief(edition: string, args: Record<string, unknown>) {
    const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/briefs', {
      method: 'POST',
      headers: {
        'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...args, edition }),
    });
    const data = await res.json();
    return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
  }

  const SAVE_BRIEF_RULES = 'Proposals are NOT tasks: nothing is created until Brent accepts an item. Every proposed_task must cite at least one meeting in source.meetings or a work digest item in source.work_digest (its lines must be the cited W blocks\' what lines, exactly; only notes of the brief\'s own day: the morning brief cites today\'s AM note, the EOD today\'s AM or PM; a proposal citing the digest keeps no detail; record every digest note read in content.work_digest_note_ids, and its updated_at from get_brief_digest in content.work_digest_note_versions). The first save of the day creates the brief; a later save the same day only appends proposed_task items from meetings (or work digest notes) the brief has not covered yet, and never changes existing items, their numbers or their states. With mode "refresh" the content is rewritten as well (call brief_status first to see whether a refresh is needed); an item whose key matches one already on the brief is that item and stays exactly as it is (skipped as kept_on_refresh with its n), and new items follow the same append rules. Text over a field\'s cap is cut at a sentence or word boundary with "…" and listed in the result\'s warnings (field, original_length): shorten it and save again if it matters. All task_ids and maybe_tracked.task_id must be Brent\'s own tasks. Baseline itself sends Brent one "brief ready" notice on the first save of the day (never on reruns); do not email or message him yourself. The notify.status in the result says sent, failed (with the reason), already_claimed (an earlier save owns the one notice; notify.sent_at says whether it was delivered) or skipped_refresh (a refresh never notifies). Baseline adds a "Recently unblocked" row itself, on every save, for each work task still showing the "Now unblocked" pill (result.unblocked.added), so never list those yourself; a carry_over you send for such a task becomes its row, and the group name is reserved.';

  mcp.tool(
    'save_brief',
    `Save a brief as a stored page in Baseline and get its code and link: edition "eod" is the end-of-day brief (EOD-MMDD), "am" the morning brief (AM-MMDD). ${SAVE_BRIEF_RULES}`,
    {
      edition: z.enum(['eod', 'am']).describe('eod = end of day (EOD-MMDD); am = morning (AM-MMDD)'),
      ...SAVE_BRIEF_FIELDS,
    },
    async ({ edition, ...args }) => postBrief(edition, args)
  );

  mcp.tool(
    'save_eod_brief',
    `Save the end-of-day brief as a stored page in Baseline and get its code (EOD-MMDD) and link. Same as save_brief with edition "eod". ${SAVE_BRIEF_RULES}`,
    SAVE_BRIEF_FIELDS,
    async (args) => postBrief('eod', args)
  );

  mcp.tool(
    'brief_status',
    'Read-only and cheap: whether the brief of an edition ("am" or "eod") for a day exists, its code, built_at (first save), last_refresh {at, reason}, refresh_count and last_built_at (the later of built_at and the last refresh), the work digest notes it read (work_digest_note_ids) and the Granola meetings it covered (covered_meeting_ids), plus that day\'s work digest notes it should cover (am: the AM note; eod: the PM note, and the AM note unless the morning brief has its current text), each with status ok | missing | unreadable, note_id, filed_at, updated_at, in_brief, brief_version (the version of the note the brief was built from), updated_since_brief and reason. Re-filing a digest updates the same note, so a note the brief read but that was updated after its brief_version (with none, after last_built_at) counts as new. refresh_needed.digest is true when a readable note it should cover is not in the brief, or is in it with old text (reasons: am_digest_not_in_brief, pm_digest_not_in_brief, am_digest_updated, pm_digest_updated); it is false while the brief does not exist (build it instead). To rebuild with nothing new ("rebuild am"), save with mode "refresh" and force true. Baseline cannot see Granola: compare finished meetings with notes against covered_meeting_ids yourself. Call it first in a brief run.',
    {
      edition: z.enum(['am', 'eod']).describe('am = morning brief (AM-MMDD); eod = end of day (EOD-MMDD)'),
      date: z.string().optional().describe('Brief date YYYY-MM-DD (ET). Defaults to today ET.'),
    },
    async ({ edition, date }) => {
      const url = new URL('/api/briefs/status', 'https://mission-control-orpin-chi.vercel.app');
      url.searchParams.set('edition', edition);
      if (date) url.searchParams.set('date', date);
      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  mcp.tool(
    'get_brief',
    'Get a stored brief page by code (e.g. "EOD-0924"), or the latest one of an edition with latest="eod" | "am" (dated today or earlier, ET; e.g. the morning run reads last night\'s EOD, Friday\'s on a Monday). Returns its content, every numbered item with its state (open, accepted, dismissed, done, deferred, parked, decided, expired), the tasks it references, counts and the page link. Use for "review EOD-0924". Give code or latest, not both.',
    {
      code: z.string().optional().describe('Brief code, e.g. EOD-0924 or AM-0928'),
      latest: z.enum(['eod', 'am']).optional().describe('Instead of a code: the most recent brief of this edition dated today or earlier (ET)'),
    },
    async ({ code, latest }) => {
      const trimmed = code?.trim();
      if (Boolean(trimmed) === Boolean(latest)) {
        return { ...toMcpResponse({ error: 'Give either code or latest ("eod" or "am"), not both' }), isError: true };
      }
      const path = trimmed
        ? `/api/briefs/${encodeURIComponent(trimmed)}`
        : `/api/briefs?latest=${encodeURIComponent(latest as string)}`;
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app${path}`, {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  mcp.tool(
    'act_on_brief_items',
    'Act on numbered items of a stored brief, exactly as the page buttons do. proposed_task: accept (creates the Baseline task once, owned by Brent so it lands in his "Assigned to you"; repeating is safe and never changes the task; optional due = today | tomorrow | this_week (Friday of this ET week, next Friday from Fri-Sun) | none | any real date as YYYY-MM-DD from today (ET) to 2 years ahead, e.g. the item payload.suggested_due or a day Brent names; the task is due the end of that ET day; without due it is due tomorrow, the next ET weekday, end of day), dismiss (needs a reason already_tracked | not_mine | not_worth_it, or a note of at most 500 characters), undo (reopens a dismissed item). carry_over: done | tomorrow (the next ET weekday) | move (needs date = YYYY-MM-DD, from today (ET) to 2 years ahead) | park | undo. Tomorrow and move go by the task: when the day is on or before its due day, or it has no due date, they move its plan day to that day (its due date, priority and the tasks waiting on it stay as they are); when the day is after its due day, they move its due date to the end of that ET day and clear its plan. A task that can\'t hold a plan (multi-day, Parked or a repeating pattern) is refused when the day is on or before its due day or it has no due date: it is left exactly as it is (its deadline is never pulled earlier or invented) and the entry comes back ok=false with refused_task_ids and "This task can\'t be planned. Change its due date in the task."; after its due day its due date moves like any task. Neither ever cascades to other tasks, and the result\'s deferral says what the database applied (planned_task_ids, due_moved_task_ids, unmoved_task_ids). If a task changed after it was read, the move is refused with nothing changed (ok=false, conflict=true): re-read and decide again. undo (after tomorrow or move) puts back exactly what changed (the plan, the due date, or both, including none); it is refused if the task\'s plan or due date was changed since. A carry_over in the "Recently unblocked" group also takes keep (the task stays exactly as it is and its "Now unblocked" pill clears; undo reopens the row, but the pill does not come back); its move to the date the task already has clears the pill too. carry_group: tomorrow | move | park | undo, applied to all its tasks (tomorrow and move decide plan, due date or refusal for each task by the rule above; refused tasks are left as they are while the others move, and the entry comes back ok=true with refused_task_ids, a warning and the refused tasks in deferral.unmoved_task_ids; undo then puts back only the tasks that moved; if every task is refused, nothing changes and the entry is ok=false). choice: pick with choice=<option key>, undo. Every action is validated before any runs; if one is invalid, nothing changes. Repeating a move or tomorrow that leaves the same day is a no-op; tomorrow or move to a different day than the item already went to is refused until undo. If an item changed after validation (for example Brent acted on the page at the same moment), that entry comes back ok=false with conflict=true and was not applied: re-read with get_brief before trying again.',
    {
      code: z.string().describe('Brief code, e.g. EOD-0924'),
      actions: z.array(z.object({
        n: z.number().int().positive().describe('Item number (#n)'),
        action: z.enum(['accept', 'dismiss', 'done', 'tomorrow', 'move', 'keep', 'park', 'pick', 'undo']),
        reason: z.enum(['already_tracked', 'not_mine', 'not_worth_it']).optional().describe('Dismiss reason'),
        note: z.string().max(500).optional().describe('Dismiss note, at most 500 characters'),
        choice: z.string().optional().describe('Option key for pick'),
        due: z.string().optional().describe('Accept only: today | tomorrow | this_week | none | YYYY-MM-DD (any real date from today in ET to 2 years ahead). Omit for tomorrow.'),
        date: z.string().optional().describe('Move only (carry_over / carry_group): the day to move the task(s) to, YYYY-MM-DD, from today (ET) to 2 years ahead'),
      })).min(1).describe('One entry per item'),
    },
    async ({ code, actions }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/briefs/${encodeURIComponent(code.trim())}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ actions }),
        }
      );
      const data = await res.json();
      const failed = !res.ok || res.status === 207;
      return { ...toMcpResponse(data), ...(failed ? { isError: true } : {}) };
    }
  );

  // ── GET WEEKLY REVIEW ────────────────────────────────────────────────
  mcp.tool(
    'get_weekly_review',
    'Get the structured weekly review snapshot with shipped work, stalled work, pending decisions, health scores, and next-week suggestions.',
    {
      date: z.string().optional().describe('ISO date (YYYY-MM-DD). Defaults to today ET and reviews the current week-to-date.'),
      persist: mcpBoolean().optional().describe('When true, also persist the weekly snapshot for later monthly review.'),
    },
    async ({ date, persist }) => {
      const url = new URL('/api/briefing/weekly-review', 'https://mission-control-orpin-chi.vercel.app');
      if (date) url.searchParams.set('date', date);
      if (persist) url.searchParams.set('persist', 'true');

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET MONTHLY REVIEW ───────────────────────────────────────────────
  mcp.tool(
    'get_monthly_review',
    'Get a structured monthly review built from stored weekly reviews and project status updates.',
    {
      date: z.string().optional().describe('ISO date (YYYY-MM-DD). Defaults to today ET and reviews the current month-to-date.'),
      persist: mcpBoolean().optional().describe('When true, also persist the monthly snapshot.'),
    },
    async ({ date, persist }) => {
      const url = new URL('/api/briefing/monthly-review', 'https://mission-control-orpin-chi.vercel.app');
      if (date) url.searchParams.set('date', date);
      if (persist) url.searchParams.set('persist', 'true');

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LIST TASKS ────────────────────────────────────────────────────────
  mcp.tool(
    'list_tasks',
    'List or find active tasks (look up tasks by status, owner, tag, project, section, sprint or due soon) with optional filters, sorted by priority. Done, Parked, and Missed are excluded by default. Pass compact:true for short rows (id, title, status, due_at, plan_day, owner, priority_score, project_id, section_id, parent_task_id) when the full list is long. plan_day filters to the tasks planned for one day (the day Brent means to work on them, which is not the due date). Recurring instances expose recurring_template_id and templates expose is_recurring_template/latest_instance_id; use list_recurring_tasks for the paired series view.',
    {
      status: z.enum(['Backlog', 'Planned', 'In Progress', 'Blocked/Waiting', 'Parked', 'Missed', 'Done']).optional().describe('Filter by status'),
      needs_review: mcpBoolean().optional().describe('Only tasks flagged for review'),
      tag: z.string().optional().describe('Filter to tasks containing this lowercase tag'),
      owner: TASK_OWNER_INPUT_SCHEMA.optional().describe('Filter by owner: "brent" = tasks waiting on Brent to act, "agent" = tasks an agent holds'),
      implementation_id: z.string().optional().describe('Filter by application UUID'),
      project_id: z.string().optional().describe('Filter by project UUID'),
      section_id: z.string().optional().describe('Filter by project section UUID'),
      sprint_id: z.string().optional().describe('Filter by sprint UUID'),
      external_source_system: z.string().optional().describe('Filter by external source namespace'),
      external_source_id: EXTERNAL_SOURCE_ID_INPUT_SCHEMA.optional().describe('Filter by external source identifier'),
      due_soon: mcpBoolean().optional().describe('Due within 48 hours, excluding Done, Parked, and Missed'),
      include_done: mcpBoolean().optional().describe('Include completed tasks (default: excluded)'),
      include_parked: mcpBoolean().optional().describe('Include parked tasks (default: excluded)'),
      include_missed: mcpBoolean().optional().describe('Include missed recurring occurrences (default: excluded)'),
      limit: z.number().min(1).max(500).optional().describe('Max results (default 100)'),
      offset: z.number().min(0).max(5000).optional().describe('Result offset for pagination'),
      plan_day: z.string().regex(SECTION_PLANNED_DATE_PATTERN, 'plan_day must be YYYY-MM-DD').optional().describe('Only tasks planned for this day (YYYY-MM-DD, New York): plan_day, not the due date'),
      compact: mcpBoolean().optional().describe('Short rows: id, title, status, due_at, plan_day, owner, priority_score, project_id, section_id, parent_task_id only (default false: full rows)'),
    },
    async (args) => {
      const url = new URL('/api/tasks', 'https://mission-control-orpin-chi.vercel.app');
      if (args.status) url.searchParams.set('status', args.status);
      if (args.needs_review) url.searchParams.set('needs_review', 'true');
      if (args.tag) url.searchParams.set('tag', args.tag);
      if (args.owner) url.searchParams.set('owner', args.owner);
      if (args.implementation_id) url.searchParams.set('implementation_id', args.implementation_id);
      if (args.project_id) url.searchParams.set('project_id', args.project_id);
      if (args.section_id) url.searchParams.set('section_id', args.section_id);
      if (args.sprint_id) url.searchParams.set('sprint_id', args.sprint_id);
      if (args.plan_day) url.searchParams.set('plan_day', args.plan_day);
      if (args.external_source_system) url.searchParams.set('external_source_system', args.external_source_system);
      if (args.external_source_id) url.searchParams.set('external_source_id', args.external_source_id);
      if (args.due_soon) url.searchParams.set('due_soon', 'true');
      if (args.include_done) url.searchParams.set('include_done', 'true');
      if (args.include_parked) url.searchParams.set('include_parked', 'true');
      if (args.include_missed) url.searchParams.set('include_missed', 'true');
      if (args.limit) url.searchParams.set('limit', String(args.limit));
      if (typeof args.offset === 'number') url.searchParams.set('offset', String(args.offset));

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(args.compact ? compactTaskList(data) : data);
    }
  );

  // ── LOOK UP TASKS BY EXTERNAL IDS ────────────────────────────────────
  mcp.tool(
    'lookup_tasks_by_external_ids',
    'Resolve up to 500 external task identifiers to Mission Control tasks in one call and explicitly return unmatched identifiers.',
    {
      external_source_system: z.string().min(1).describe('External source namespace, e.g. taskadvisor or servicenow_spm'),
      external_source_ids: z.array(EXTERNAL_SOURCE_ID_INPUT_SCHEMA).min(1).max(500).describe('External identifiers to resolve'),
      project_id: z.string().optional().describe('Optionally restrict matches to a project UUID'),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/tasks/lookup-external', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  // ── LIST PARKED TASKS ─────────────────────────────────────────────────
  mcp.tool(
    'list_parked_tasks',
    'List deprioritized parked tasks. Recurring templates are excluded; use list_recurring_tasks for those.',
    {
      implementation_id: z.string().optional().describe('Filter by application UUID'),
      project_id: z.string().optional().describe('Filter by project UUID'),
      limit: z.number().min(1).max(500).optional().describe('Max results (default 100)'),
      offset: z.number().min(0).max(5000).optional().describe('Result offset for pagination'),
    },
    async (args) => {
      const url = new URL('/api/tasks/parked', 'https://mission-control-orpin-chi.vercel.app');
      if (args.implementation_id) url.searchParams.set('implementation_id', args.implementation_id);
      if (args.project_id) url.searchParams.set('project_id', args.project_id);
      if (args.limit) url.searchParams.set('limit', String(args.limit));
      if (typeof args.offset === 'number') url.searchParams.set('offset', String(args.offset));

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LIST RECURRING TASKS ─────────────────────────────────────────────
  mcp.tool(
    'list_recurring_tasks',
    'List active recurring templates with today\'s instance, the most recent instance and status, next scheduled date, last_generated_at, and the deterministic generation schedule.',
    {
      implementation_id: z.string().optional().describe('Filter by application UUID'),
      project_id: z.string().optional().describe('Filter by project UUID'),
    },
    async (args) => {
      const url = new URL('/api/tasks/recurring', 'https://mission-control-orpin-chi.vercel.app');
      if (args.implementation_id) url.searchParams.set('implementation_id', args.implementation_id);
      if (args.project_id) url.searchParams.set('project_id', args.project_id);

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET TASK ──────────────────────────────────────────────────────────
  mcp.tool(
    'get_task',
    'Get (look up, open, view) a single task by ID, including implementation details and explicit recurring template/instance linkage fields. Also returns its dependencies: blocked_by (what this task waits on: dependency_id, type task/commitment, id, title, status, due_at, unresolved) and blocks (the tasks waiting on it: dependency_id, id, title, status, due_at). Change them with add_task_dependency / remove_task_dependency. unblocked_at is set while the task shows "Now unblocked" (the last item it waited on became Done; cleared when it is started, finished, parked, re-dated or blocked again). plan_day is the day Brent plans to work on it (YYYY-MM-DD, or null: it sits on its due day); it is not the due date. A child task (subtask: made by Break into tasks, or given a parent with create_task / update_task parent_task_id) has parent_task_id and part_of (its parent task); a parent task lists its children in step_tasks (the first 200, oldest first) and steps_progress (done / total count every child; list_note says when step_tasks is cut).',
    {
      task_id: z.string().describe('Task UUID'),
    },
    async ({ task_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE TASK ───────────────────────────────────────────────────────
  mcp.tool(
    'create_task',
    'Create a new task (add a task or to-do). Only title is required. New tasks default to owner "agent". To add a child task (subtask, step) under another task, pass parent_task_id: with no owner and no owner_label given, the child takes its parent\'s owner (an owner_label alone means an agent holds it: owner "agent"). A parent does not wait on its children (use blocked_by_task_id or add_task_dependency for that). With blocked_by_task_id on a task that is not Done, the new task starts Blocked/Waiting with waiting_on set to that task\'s title, like add_task_dependency. If the parent is refused (not found, Done/Missed/Parked, a repeating template, a chain of more than 10), the task is not created.',
    {
      title: z.string().describe('Task title (required)'),
      description: z.string().optional().describe('Task description'),
      status: z.enum(['Backlog', 'Planned', 'In Progress', 'Blocked/Waiting', 'Parked', 'Missed', 'Done']).default('Backlog'),
      task_type: z.enum(['Task', 'Ticket', 'MeetingPrep', 'FollowUp', 'Admin', 'Build']).default('Task'),
      estimated_minutes: z.number().min(1).max(480).optional().describe('Time estimate in minutes'),
      estimate_source: z.enum(['default', 'llm', 'manual']).optional().describe('How the estimate was chosen'),
      start_at: z.string().optional().describe(TASK_START_AT_DESCRIPTION),
      due_at: z.string().optional().describe('Due date as ISO string'),
      plan_day: z.string().regex(SECTION_PLANNED_DATE_PATTERN, 'plan_day must be YYYY-MM-DD').optional().describe(TASK_PLAN_DAY_DESCRIPTION),
      follow_up_at: z.string().optional().describe('Follow-up date as ISO string'),
      priority_score: z.number().min(0).max(100).optional().describe('Priority 0-100'),
      blocker: mcpBoolean().optional().describe('Is this a blocker?'),
      needs_review: mcpBoolean().optional().describe('Flag for review'),
      waiting_on: z.string().optional().describe('Who/what is this waiting on'),
      blocked_reason: z.enum(['prerequisite', 'need_info', 'decision', 'approval', 'external', 'other']).optional().describe('Structured category for why the task is blocked'),
      implementation_id: z.string().optional().describe('Application UUID to link to. Ignored when project_id is set and that project has an application — the task inherits the project\'s application.'),
      project_id: z.string().optional().describe('Project UUID to link to'),
      section_id: z.string().optional().describe('Project section UUID to link to'),
      sprint_id: z.string().optional().describe('Sprint UUID to assign the task to'),
      tags: z.array(z.string()).optional().describe('Freeform lowercase tags'),
      stakeholder_mentions: z.array(z.string()).optional().describe('Stakeholder names'),
      source_type: z.string().optional().describe('Source label, e.g. Manual or Recurring'),
      source_url: z.string().optional().describe('Source URL for traceability'),
      external_source_system: z.string().optional().describe('External source namespace, e.g. taskadvisor'),
      external_source_id: EXTERNAL_SOURCE_ID_INPUT_SCHEMA.nullable().optional().describe('Identifier within the external source system'),
      pinned_excerpt: z.string().optional().describe('Pinned source excerpt'),
      owner: TASK_OWNER_INPUT_SCHEMA.optional().describe(TASK_OWNER_DESCRIPTION),
      owner_label: z.string().max(OWNER_LABEL_MAX_LENGTH).optional().describe(TASK_OWNER_LABEL_DESCRIPTION),
      status_line: z.string().max(STATUS_LINE_MAX_LENGTH).optional().describe(TASK_STATUS_LINE_DESCRIPTION),
      unit_count: z.number().min(0).optional().describe('Pace tracking: units for the whole task when its checklist rows carry none (e.g. 970 stitches for a border round)'),
      work_type: z.string().optional().describe(WORK_TYPE_DESCRIPTION),
      is_sample: mcpBoolean().optional().describe('Pace tracking: true for a swatch / test piece / prototype; its speeds are labelled as sample speeds'),
      blocked_by_task_id: z.string().optional().describe('Task UUID this new task waits on. If the link can\'t be saved, the task is not created and an error is returned.'),
      parent_task_id: z.string().nullable().optional().describe('Parent task UUID: makes this a child task (subtask) of that task. With no owner and no owner_label given, the child takes the parent\'s owner. Null or omitted: no parent.'),
      initial_comment: z.string().optional().describe('Creates first comment on the task'),
      initial_checklist: z.array(z.union([
        z.string(),
        z.object({
          text: z.string().min(1).describe('Row text'),
          unit_count: z.number().min(0).nullable().optional().describe('Units on this row (e.g. stitches)'),
          work_type: z.string().nullable().optional().describe(WORK_TYPE_DESCRIPTION),
        }),
      ])).max(500).optional().describe('Creates checklist items, in order: plain text, or { text, unit_count?, work_type? } for pace rows'),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/tasks', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  // ── UPDATE TASK ───────────────────────────────────────────────────────
  mcp.tool(
    'update_task',
    'Update an existing task: edit any field, reschedule (move, shift or change due date / start date), rename (title), reassign (owner, owner_label), change status, priority, project or section, or put it under a parent task (parent_task_id: make it a child task / subtask, move it to another parent, or null to clear). Provide task_id and any fields to change. Moving due_at LATER also moves the tasks that wait on this one (cascade): cascade_mode "same_gap" (default) moves them by the same number of working days (Mon-Fri, ET); "only_collisions" moves only a task that would now be due before a task it waits on, to that day. Pass cascade:false to move only this task, or cascade:"preview" to see what would move without saving anything. Done tasks stop the walk (nothing after them moves); Missed and recurring tasks never move; Parked and undated tasks never move but the walk goes past them. Moving a date earlier never moves other tasks. More than 25 moves are refused (nothing saved, the preview comes back) unless cascade_confirm:true. The reply\'s cascade object says which mode ran and lists every task that moved (old and new due date), what was left alone and why, and any project now past its target date (its RAG goes Green to Yellow; this task counts too: moving it past its own project\'s target turns the project Yellow even with cascade:false, and the reply then has a cascade_id to undo). Each moved task gets a comment saying why. To take a date change back, call undo_date_cascade with the reply\'s cascade.cascade_id. plan_day is separate from the due date: a plan move never cascades, never changes the due date and never moves another task.',
    {
      task_id: z.string().describe('Task UUID'),
      title: z.string().optional(),
      description: z.string().nullable().optional(),
      status: z.enum(['Backlog', 'Planned', 'In Progress', 'Blocked/Waiting', 'Parked', 'Missed', 'Done']).optional(),
      task_type: z.enum(['Task', 'Ticket', 'MeetingPrep', 'FollowUp', 'Admin', 'Build']).optional(),
      estimated_minutes: z.number().min(1).max(480).optional(),
      estimate_source: z.enum(['default', 'llm', 'manual']).optional(),
      actual_minutes: z.number().int().min(0).nullable().optional(),
      start_at: z.string().nullable().optional().describe(`${TASK_START_AT_DESCRIPTION} Null clears it.`),
      due_at: z.string().nullable().optional(),
      plan_day: z.string().regex(SECTION_PLANNED_DATE_PATTERN, 'plan_day must be YYYY-MM-DD').nullable().optional().describe(`${TASK_PLAN_DAY_DESCRIPTION} Null clears it (the task goes back to its due day).`),
      needs_review: mcpBoolean().optional(),
      blocker: mcpBoolean().optional(),
      waiting_on: z.string().nullable().optional(),
      blocked_reason: z.enum(['prerequisite', 'need_info', 'decision', 'approval', 'external', 'other']).nullable().optional().describe('Structured category for why the task is blocked'),
      follow_up_at: z.string().nullable().optional(),
      implementation_id: z.string().nullable().optional().describe('Application UUID or null. Overridden by the project\'s application when the task belongs to a project that has one.'),
      project_id: z.string().nullable().optional().describe('Project UUID or null to unlink'),
      section_id: z.string().nullable().optional().describe('Project section UUID or null to unlink'),
      sprint_id: z.string().nullable().optional().describe('Sprint UUID or null to unlink'),
      tags: z.array(z.string()).optional(),
      stakeholder_mentions: z.array(z.string()).optional().describe('Replace the stakeholder name mentions on the task'),
      priority_score: z.number().min(0).max(100).optional().describe('New base priority 0-100; urgency/stakeholder/due-date boosts are applied on top'),
      pinned_excerpt: z.string().nullable().optional(),
      pinned: mcpBoolean().optional(),
      owner: TASK_OWNER_INPUT_SCHEMA.optional().describe(TASK_OWNER_DESCRIPTION),
      owner_label: z.string().max(OWNER_LABEL_MAX_LENGTH).nullable().optional().describe(`${TASK_OWNER_LABEL_DESCRIPTION} Null clears it.`),
      status_line: z.string().max(STATUS_LINE_MAX_LENGTH).nullable().optional().describe(`${TASK_STATUS_LINE_DESCRIPTION} Null clears it.`),
      source_type: z.string().optional().describe('Source label, e.g. Manual or Recurring'),
      source_url: z.string().nullable().optional().describe('Source URL for traceability, or null to clear'),
      external_source_system: z.string().nullable().optional().describe('External source namespace, or null to clear'),
      external_source_id: EXTERNAL_SOURCE_ID_INPUT_SCHEMA.nullable().optional().describe('Identifier within the external source system, or null to clear'),
      unit_count: z.number().min(0).nullable().optional().describe('Pace tracking: units for the whole task when its checklist rows carry none; null clears'),
      work_type: z.string().nullable().optional().describe(`${WORK_TYPE_DESCRIPTION} Null clears.`),
      is_sample: mcpBoolean().optional().describe('Pace tracking: true for a swatch / test piece / prototype'),
      cascade: z.union([mcpBoolean(), z.literal('preview')]).optional().describe('When due_at moves later: true (default) moves the tasks that wait on this one too; false moves only this task; "preview" saves nothing and returns what would move'),
      cascade_mode: z.enum(['same_gap', 'only_collisions']).optional().describe('How later tasks move: "same_gap" (default) by the same number of working days; "only_collisions" only those that would be due before a task they wait on'),
      cascade_confirm: mcpBoolean().optional().describe('Required (true) when the cascade would move more than 25 tasks'),
      parent_task_id: z.string().nullable().optional().describe('Parent task UUID: makes this task a child task (subtask) of that one, or moves it to another parent; null clears it (no parent). Refused: the task itself, one of its own children (a loop), another user\'s task, a chain of more than 10, a repeating template, an open task under a Done/Missed/Parked parent, and moving a Break into tasks step away from the task it was broken out of. Changing the parent never changes the owner or adds waits-on links.'),
    },
    async ({ task_id, ...updates }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  // ── UNDO DATE CASCADE ─────────────────────────────────────────────────
  mcp.tool(
    'undo_date_cascade',
    'Undo a due-date change that moved later tasks (the cascade from update_task). Give task_id (the task whose date was changed) and cascade_id (from that update_task reply\'s cascade object). Every task the cascade moved goes back to its old date, but only if its date is still the one the cascade gave it (a task changed since is left alone and listed under kept). By default the task you changed also goes back to its previous date, again only if it still has the date the change set; pass restore_task:false to keep it. A project the cascade turned Yellow goes back to Green only if it is still Yellow, nothing else on the project changed since, and all its moved tasks went back. Each task put back gets a comment. Nothing else changes.',
    {
      task_id: z.string().describe('UUID of the task whose due date was changed'),
      cascade_id: z.string().describe('cascade.cascade_id from the update_task reply'),
      restore_task: mcpBoolean().optional().describe('Also put the changed task back on its previous date (default true)'),
    },
    async ({ task_id, cascade_id, restore_task }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${encodeURIComponent(task_id)}/date-cascade`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'undo', cascade_id, restore_root: restore_task !== false }),
        }
      );
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  // ── PARK TASK ─────────────────────────────────────────────────────────
  mcp.tool(
    'park_task',
    'Move a task into the Parked status using the dedicated convenience endpoint.',
    {
      task_id: z.string().describe('Task UUID'),
    },
    async ({ task_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/park/${task_id}`,
        {
          method: 'POST',
          headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── DELETE TASK ───────────────────────────────────────────────────────
  mcp.tool(
    'delete_task',
    'Delete a task by ID. A task with ticked craft rows or logged sittings is refused (nothing deleted; the reply says how many) unless force is true: deleting it takes those ticks and sittings off the craft screen and out of the pace numbers. To change a craft task\'s rows, edit them with update_task_checklist instead of deleting and recreating the task.',
    {
      task_id: z.string().describe('Task UUID'),
      force: mcpBoolean().optional().describe('Delete even when the task has ticked craft rows or sittings (default false)'),
    },
    async ({ task_id, force }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}${force ? '?force=true' : ''}`,
        {
          method: 'DELETE',
          headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
        }
      );
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  // ── TASK RECURRENCE ───────────────────────────────────────────────────
  mcp.tool(
    'set_task_recurrence',
    'Configure a task as a recurring template. The template is a persistent generator, is flagged is_recurring_template, is parked unless already Done, and is separate from generated Backlog instances. Instances receive due_at at local end-of-day and recurring_template_id; the template exposes latest_instance_id and last_generated_at. Use list_recurring_tasks to retrieve templates with today\'s/latest instance in one call. If next_due is today or earlier, due instances are generated eagerly. Set auto_mark_missed once on a series to mark older unfinished occurrences Missed whenever the next occurrence is generated.',
    {
      task_id: z.string().describe('Task UUID'),
      frequency: z.enum(TASK_RECURRENCE_FREQUENCIES).describe('Recurring cadence; weekday means Monday through Friday only'),
      next_due: z.string().optional().describe('Next scheduled date YYYY-MM-DD. Defaults from task due date or today.'),
      day_of_week: z.number().int().min(0).max(6).optional().describe('For weekly/biweekly schedules, 0=Sunday through 6=Saturday'),
      day_of_month: z.number().int().min(1).max(31).optional().describe('For monthly schedules, preferred day of month'),
      auto_mark_missed: mcpBoolean().optional().describe('When true, older unfinished occurrences become Missed as the series advances; defaults to false and preserves the existing value when omitted'),
    },
    async ({ task_id, ...recurrence }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}/recur`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(recurrence),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'clear_task_recurrence',
    'Stop future generation for a recurring template. Optionally mark the template Done so it does not remain as an orphaned parked task. Existing instances and linkage history are preserved.',
    {
      task_id: z.string().describe('Task UUID'),
      mark_done: mcpBoolean().optional().describe('Also mark the former template Done (default false for backward compatibility)'),
    },
    async ({ task_id, mark_done }) => {
      const url = new URL(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}/recur`
      );
      if (mark_done) url.searchParams.set('mark_done', 'true');
      const res = await fetch(
        url.toString(),
        {
          method: 'DELETE',
          headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'generate_recurring_tasks',
    'Manually run the idempotent recurring-task generator now. The normal schedule runs at local midnight America/New_York, with a paired UTC run for DST safety, and setting a recurrence due today generates eagerly.',
    {},
    async () => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/tasks/generate-recurring', {
        method: 'POST',
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── TASK DEPENDENCIES ─────────────────────────────────────────────────
  mcp.tool(
    'add_task_dependency',
    'Make a task wait on another task (or on a commitment). task_id is the task that waits; give exactly one of depends_on_task_id or depends_on_commitment_id. Refused when the link already exists, when a task would wait on itself, or when it would make a loop (the other task already waits on this one, directly or through other tasks). Adding a link to a task that is not Done also blocks the waiting task: a Backlog, Planned or In Progress task becomes Blocked/Waiting (reason prerequisite) and its waiting_on fills with the other task\'s title ("Title + n more" for several); a waiting_on already typed is kept. Done, Parked and repeating tasks, and commitment links, change nothing. No dates change. Returns the new link with task_state (the waiting task\'s status, waiting_on, blocked_reason as saved); get_task shows all of them.',
    {
      task_id: z.string().describe('UUID of the task that waits'),
      depends_on_task_id: z.string().optional().describe('UUID of the task it waits on'),
      depends_on_commitment_id: z.string().optional().describe('UUID of the commitment it waits on (instead of a task)'),
    },
    async ({ task_id, depends_on_task_id, depends_on_commitment_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${encodeURIComponent(task_id)}/dependencies`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ...(depends_on_task_id !== undefined ? { depends_on_task_id } : {}),
            ...(depends_on_commitment_id !== undefined ? { depends_on_commitment_id } : {}),
          }),
        }
      );
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  mcp.tool(
    'remove_task_dependency',
    'Remove a link so a task no longer waits on another task or commitment. Give task_id (the task that waits) and either dependency_id (from get_task blocked_by) or depends_on_task_id. When it was the last open item the task waited on and the link had blocked it automatically, the task goes back to the status it had before and the filled-in waiting_on is cleared (a status or waiting_on changed by hand since is kept). No dates change. Returns task_state.',
    {
      task_id: z.string().describe('UUID of the task that waits'),
      dependency_id: z.string().optional().describe('The link\'s dependency_id, from get_task blocked_by'),
      depends_on_task_id: z.string().optional().describe('UUID of the task it waits on (used when dependency_id is not given)'),
    },
    async ({ task_id, dependency_id, depends_on_task_id }) => {
      const taskPath = `https://mission-control-orpin-chi.vercel.app/api/tasks/${encodeURIComponent(task_id)}/dependencies`;
      let dependencyId = dependency_id?.trim() || null;

      if (!dependencyId) {
        const target = depends_on_task_id?.trim();
        if (!target) {
          return {
            ...toMcpResponse({ error: 'Give dependency_id or depends_on_task_id' }),
            isError: true,
          };
        }

        const listRes = await fetch(taskPath, {
          headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
        });
        const listData = await listRes.json();
        if (!listRes.ok) {
          return { ...toMcpResponse(listData), isError: true };
        }

        const dependencies = Array.isArray((listData as { dependencies?: unknown }).dependencies)
          ? ((listData as { dependencies: Array<{ id?: unknown; depends_on_task_id?: unknown }> }).dependencies)
          : [];
        const match = dependencies.find((dependency) => dependency.depends_on_task_id === target);
        if (!match || typeof match.id !== 'string') {
          return {
            ...toMcpResponse({ error: 'This task does not wait on that task' }),
            isError: true,
          };
        }
        dependencyId = match.id;
      }

      const res = await fetch(`${taskPath}/${encodeURIComponent(dependencyId)}`, {
        method: 'DELETE',
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return {
        ...toMcpResponse(res.ok ? { ...(data as Record<string, unknown>), dependency_id: dependencyId } : data),
        ...(res.ok ? {} : { isError: true }),
      };
    }
  );

  // ── TASK COMMENTS ─────────────────────────────────────────────────────
  mcp.tool(
    'list_task_comments',
    'List comments on a task.',
    {
      task_id: z.string().describe('Task UUID'),
    },
    async ({ task_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}/comments`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'add_task_comment',
    'Add a comment to a task.',
    {
      task_id: z.string().describe('Task UUID'),
      content: z.string().describe('Comment text'),
    },
    async ({ task_id, content }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}/comments`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ content }),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── TASK CHECKLIST ────────────────────────────────────────────────────
  mcp.tool(
    'get_task_checklist',
    'Get checklist items for a task.',
    {
      task_id: z.string().describe('Task UUID'),
    },
    async ({ task_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}/checklist`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'update_task_checklist',
    'Edit a task\'s checklist in place: mark rows done/undone, change a row\'s text or sort position, set its units for pace tracking (unit_count, e.g. 195 stitches, and work_type, e.g. "colorwork-dc"; null clears), add rows (at the end, at the start, or after a given row, moving the rows after them down) and delete rows. A row linked to the craft screen keeps its link when its text or position changes, so ticks and sittings stay; prefer this to deleting and recreating tasks. Added rows join the craft screen at its next Reset (craft_reset). A measured section (repeat until a measurement; see craft_section) takes no guessed "(est.)" rows: adding one, or typing "(est.)" into one of its rows, is refused. Deleting a craft row also tidies its part (a part left with no rows goes, unless it has sittings, rip-backs or notes). Order: items (edits), then add, then delete; every edit is validated before any is written. If some rows fail, the reply lists them and is marked as an error. To record time spent, use log_work_session instead (it can tick the rows too).',
    {
      task_id: z.string().describe('Task UUID'),
      items: z.array(z.object({
        id: z.string().describe('Checklist item UUID'),
        is_done: mcpBoolean().optional().describe('Whether the item is done'),
        text: z.string().min(1).optional().describe('New text for the row (the craft link stays)'),
        sort_order: z.number().int().optional().describe('New sort position (rows are shown by sort_order)'),
        unit_count: z.number().min(0).nullable().optional().describe('Units on this row (e.g. stitches); null clears'),
        work_type: z.string().nullable().optional().describe(WORK_TYPE_DESCRIPTION),
      })).optional().describe('Rows to edit'),
      add: z.array(z.object({
        text: z.string().min(1).describe('Row text, e.g. "Row 12 · k2, p2 → 30"'),
        unit_count: z.number().min(0).nullable().optional().describe('Units on this row; omit or null for none'),
        work_type: z.string().nullable().optional().describe(WORK_TYPE_DESCRIPTION),
        is_done: mcpBoolean().optional().describe('Add it already ticked (default false)'),
      })).max(500).optional().describe('Rows to add, in order'),
      after_item_id: z.string().optional().describe('Insert the added rows right after this row (an item of this task); the rows after it move down'),
      at_start: mcpBoolean().optional().describe('Insert the added rows before the first row (instead of at the end)'),
      delete_item_ids: z.array(z.string()).max(500).optional().describe('Checklist item UUIDs to delete'),
    },
    async ({ task_id, items, add, after_item_id, at_start, delete_item_ids }) => {
      const base = `https://mission-control-orpin-chi.vercel.app/api/tasks/${task_id}/checklist`;
      const headers = { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!, 'Content-Type': 'application/json' };
      // S4 FR4: a busy craft part is the route's 409 { error, reason: "busy" }; a body that isn't JSON still answers in plain words.
      const readReply = (res: Response) => res.json().catch(() => (res.status === 409
        ? { error: 'This project is busy, try again in a moment.', reason: 'busy' }
        : { error: `The checklist could not be changed (HTTP ${res.status}). Try again.` }));
      const reply: Record<string, unknown> = {};
      let failed = false;
      if (!items?.length && !add?.length && !delete_item_ids?.length) {
        return { ...toMcpResponse({ error: 'Give items to edit, rows to add or rows to delete' }), isError: true };
      }
      if (items?.length) {
        const res = await fetch(base, { method: 'PATCH', headers, body: JSON.stringify({ items }) });
        const data = await readReply(res);
        if (!res.ok || res.status === 207) failed = true;
        // Unchanged reply shape when only edits are sent.
        if (!add?.length && !delete_item_ids?.length) return { ...toMcpResponse(data), ...(failed ? { isError: true } : {}) };
        reply.updated = data;
        if (!res.ok && res.status !== 207) return { ...toMcpResponse(reply), isError: true };
      }
      if (add?.length) {
        const res = await fetch(base, {
          method: 'POST', headers,
          body: JSON.stringify({ items: add, ...(after_item_id ? { after_item_id } : {}), ...(at_start ? { at_start: true } : {}) }),
        });
        const data = await readReply(res);
        reply.added = data;
        if (!res.ok) return { ...toMcpResponse(reply), isError: true };
      }
      if (delete_item_ids?.length) {
        const deleted: string[] = [];
        const notDeleted: { id: string; error: string }[] = [];
        for (const itemId of delete_item_ids) {
          const res = await fetch(`${base}?itemId=${encodeURIComponent(itemId)}`, { method: 'DELETE', headers });
          const data = await res.json().catch(() => ({}));
          if (res.ok) deleted.push(itemId); else notDeleted.push({ id: itemId, error: (data as { error?: string }).error ?? `HTTP ${res.status}` });
        }
        reply.deleted = deleted;
        if (notDeleted.length) { reply.not_deleted = notDeleted; failed = true; }
      }
      return { ...toMcpResponse(reply), ...(failed ? { isError: true } : {}) };
    }
  );

  // ── CRAFT SCREEN (S4, migration 075): set up and reset, each a preview then a commit ─────────
  const craftPlanSummary = (plan: Record<string, unknown> | undefined) => {
    if (!plan) return plan;
    const parts = Array.isArray(plan.parts) ? (plan.parts as Record<string, unknown>[]) : [];
    return {
      ok: plan.ok, stops: plan.stops, active_part_index: plan.active_part_index, default_craft: plan.default_craft,
      parts: parts.map((part) => ({
        name: part.name, row_word: part.row_word, total_rows: part.total_rows, row_count: part.row_count, done_count: part.done_count,
        current_row: part.current_row, stitch_count: part.stitch_count, numbering: part.numbering, gap_notes: part.gap_notes,
        stitches: part.stitches,
        segments: Array.isArray(part.segments) ? (part.segments as Record<string, unknown>[]).map(({ task_id, name, from_row, to_row, row_word }) => ({ task_id, name, from_row, to_row, row_word })) : [],
      })),
      plain_steps: Array.isArray(plan.plain_items) ? plan.plain_items.length : 0,
      near_misses: plan.near_misses,
      stitch_fills: Array.isArray(plan.stitch_fills) ? plan.stitch_fills.length : 0,
    };
  };
  const craftCommit = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/craft/${path}`, {
      method: 'POST',
      headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
  };
  const craftPreview = async (path: string) => {
    const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/craft/${path}`, {
      headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
    });
    return { res, data: await res.json() as Record<string, unknown> };
  };

  mcp.tool(
    'craft_setup',
    'Put a knitting/crochet project on the craft screen, the same two steps as the app: action "preview" shows what Create would make (one part per section, the sections of each part with their own word (Row or Round; a sock with Rnd / Row / Rnd tasks is one part), rows counted as the pattern numbers them or straight through when labels restart, cast-on and checks as plain steps, the stitch counts it would fill on rows that have none, and any STOP that blocks it) with a fingerprint; action "commit" creates it with that fingerprint, refused if anything changed since the preview. Names (one per part, in order) and craft (knit/crochet/other) default to the preview\'s. Nothing is written by preview.',
    {
      project_id: z.string().describe('Project UUID'),
      action: z.enum(['preview', 'commit']).describe('preview first, then commit with its fingerprint'),
      fingerprint: z.string().optional().describe('The preview\'s fingerprint (required for commit)'),
      names: z.array(z.string()).optional().describe('One name per part, in the preview\'s order (default: the preview\'s names)'),
      craft: z.enum(['knit', 'crochet', 'other']).optional().describe('Craft kind (default: from the project\'s tags)'),
    },
    async ({ project_id, action, fingerprint, names, craft }) => {
      const path = `setup/${encodeURIComponent(project_id)}`;
      const { res, data } = await craftPreview(path);
      if (!res.ok) return { ...toMcpResponse(data), isError: true };
      const plan = data.plan as Record<string, unknown>;
      if (action === 'preview') return toMcpResponse({ fingerprint: data.fingerprint, plan: craftPlanSummary(plan) });
      if (!fingerprint) return { ...toMcpResponse({ error: 'fingerprint is required for commit; run preview first' }), isError: true };
      const parts = (plan.parts as { name: string }[]) ?? [];
      return craftCommit(path, { fingerprint, craft: craft ?? plan.default_craft, names: names ?? parts.map((part) => part.name) });
    }
  );

  mcp.tool(
    'craft_reset',
    'Reset a project\'s craft screen: unlink its parts and set it up again from the checklists with today\'s rules, in one transaction, the same two steps as the app\'s "Reset craft screen". Ticks stay on the rows; sittings, notes, rip-backs, instructions and the timer move to the same rows (by row first, then by task + row number). action "preview" shows the new parts (each with its sections and their own word, Row or Round), the stitch counts it would fill, what moves and everything that can\'t be matched to a row (and what happens to it), with a fingerprint; action "commit" resets with that fingerprint, refused if anything changed. Refused for projects with quarter rows, ridge counts or band checks. Names default to the preview\'s.',
    {
      project_id: z.string().describe('Project UUID'),
      action: z.enum(['preview', 'commit']).describe('preview first, then commit with its fingerprint'),
      fingerprint: z.string().optional().describe('The preview\'s fingerprint (required for commit)'),
      names: z.array(z.string()).optional().describe('One name per new part, in the preview\'s order (default: the preview\'s names)'),
    },
    async ({ project_id, action, fingerprint, names }) => {
      const path = `${encodeURIComponent(project_id)}/reset`;
      const { res, data } = await craftPreview(path);
      if (!res.ok) return { ...toMcpResponse(data), isError: true };
      const plan = data.plan as Record<string, unknown>;
      if (action === 'preview') {
        return toMcpResponse({ fingerprint: data.fingerprint, plan: craftPlanSummary(plan), old_parts: data.old_parts, carry: data.carry_lines, cannot_carry: (data.carry as { lost?: unknown })?.lost });
      }
      if (!fingerprint) return { ...toMcpResponse({ error: 'fingerprint is required for commit; run preview first' }), isError: true };
      const parts = (plan.parts as { name: string }[]) ?? [];
      return craftCommit(path, { fingerprint, names: names ?? parts.map((part) => part.name) });
    }
  );

  // ── CRAFT NEEDLES + YARN (Ravelry 2a): read, then preview → commit with the preview's token ─────────
  const gearYarnSchema = z.object({
    name: z.string().optional().describe('Yarn name, e.g. "Malabrigo Rios" (required when adding)'),
    colour: z.string().nullable().optional().describe('Colour or colourway, e.g. "Teal Feather" (null clears)'),
    color: z.string().nullable().optional().describe('Same as colour (either spelling; not both with different values)'),
    lot: z.string().nullable().optional().describe('Dye lot from the ball band (null clears)'),
    weight: z.string().nullable().optional().describe('Yarn weight, e.g. "worsted" (null clears)'),
    skeins: z.number().nonnegative().nullable().optional().describe('Skeins on hand (null clears)'),
    yards_per_skein: z.number().nonnegative().nullable().optional().describe('Yards per skein (null clears)'),
  });
  const gearChangeSchema = z.object({
    kind: z.enum(['needles', 'yarn_add', 'yarn_edit', 'yarn_remove']).describe('needles = set the needles line; yarn_add / yarn_edit / yarn_remove = one yarn row'),
    needles: z.string().nullable().optional().describe('kind needles: the whole new line, e.g. "US 8 / 5 mm · 20 sts = 4 in" ("" or null clears it)'),
    part_id: z.string().nullable().optional().describe('kind yarn_add: the part it belongs to (default: the whole project)'),
    yarn_id: z.string().optional().describe('kind yarn_edit / yarn_remove: the row id from get_craft_gear'),
    yarn: gearYarnSchema.optional().describe('kind yarn_add: the row; kind yarn_edit: only the fields that change'),
  });
  const craftJson = async (res: Response) => (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as Record<string, unknown>;

  // ── CRAFT SECTION STRUCTURE (084): read, then preview → commit with the preview's fingerprint ─────────
  const sectionLineSchema = z.object({
    words: z.string().describe('What this line of the repeat says, e.g. "k1, p1 to end"'),
    stitch_type: z.string().nullable().optional().describe('Stitch type for pace, e.g. "seed" (lowercase, dashes)'),
    stitch_change: z.number().int().optional().describe('Stitches gained (+) or lost (−) on this line (default 0)'),
  });
  const sectionStepSchema = z.object({
    every_rows: z.number().int().positive().describe('Shape every N rounds/rows, e.g. 8'),
    times: z.number().int().positive().describe('How many times, e.g. 6'),
    first_at: z.number().int().positive().nullable().optional().describe('The first shaping round of this step, counted from the end of the step before (default: every_rows)'),
    words: z.string().nullable().optional().describe('What the shaping round says, e.g. "dec 1 each side"'),
    stitch_change: z.number().int().optional().describe('Stitches per shaping round, e.g. -2'),
  });
  const sectionChangesSchema = z.object({
    row_word: z.enum(['row', 'round']).optional().describe('This section\'s word'),
    flat: mcpBoolean().optional().describe('Worked flat (right side / wrong side alternate) or in the round'),
    start_side: z.enum(['rs', 'ws']).nullable().optional().describe('Flat: the side of the section\'s first row (null = carried from the section before)'),
    kind: z.enum(['fixed', 'measured']).optional().describe('fixed = a set number of listed rows; measured = repeat until a measurement (Mark reached ends it)'),
    measure_text: z.string().nullable().optional().describe('Measured: the measurement in the pattern\'s words, e.g. "hand 3 in above the thumb gap"'),
    measure_amount: z.number().positive().nullable().optional().describe('Measured: the amount, e.g. 3'),
    measure_unit: z.enum(['in', 'cm']).nullable().optional().describe('Measured: in or cm'),
    estimate_repeats: z.number().int().min(0).nullable().optional().describe('Measured: about how many repeats (a guide only, never a finish line)'),
    repeat_rows: z.number().int().positive().optional().describe('Rows in one repeat (set from lines when lines are given)'),
    start_stitches: z.number().int().positive().nullable().optional().describe('Stitches at the start of the section'),
    lines: z.array(sectionLineSchema).optional().describe('The repeat\'s lines in order (replaces them all; [] clears)'),
    steps: z.array(sectionStepSchema).optional().describe('The shaping schedule in order (replaces it; [] clears)'),
  });

  mcp.tool(
    'craft_section',
    'Read or change (set, fix, update, edit) one section of a knitting/crochet project on the craft screen: its word (Row or Round), flat or in the round (and the first row\'s side), fixed (a set number of listed rows) or measured (repeat until a measurement: the measurement, an estimate of repeats, the repeat\'s lines), and its shaping schedule (every N rounds, how many times, stitches per shaping). action "read" shows the section and what the counter shows now (rows done, repeats, the line in the repeat, the side, stitches now, the next shaping) with a fingerprint; action "preview" with changes shows before and after (nothing is written); show that to the user, then action "commit" with the SAME changes and the preview\'s fingerprint. Commit is refused if the section changed since. A section that still lists rounds not knitted becomes measured only through the app\'s Convert this project… preview, and a measured section goes back to listed rounds only through Switch back; both keep every round knitted. Never records knitting or changes a row\'s words.',
    {
      project_id: z.string().describe('Project UUID'),
      segment_id: z.string().describe('Section UUID (from the craft screen)'),
      action: z.enum(['read', 'preview', 'commit']).describe('read, or preview first, then commit with its fingerprint'),
      changes: sectionChangesSchema.optional().describe('preview / commit: only the fields that change (send the same changes to commit)'),
      fingerprint: z.string().optional().describe('The preview\'s fingerprint (required for commit)'),
    },
    async ({ project_id, segment_id, action, changes, fingerprint }) => {
      if (action !== 'read' && !changes) return { ...toMcpResponse({ error: 'changes are required for preview and commit' }), isError: true };
      if (action === 'commit' && !fingerprint) return { ...toMcpResponse({ error: 'fingerprint is required for commit; run preview first' }), isError: true };
      const clean = changes ? Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) : undefined;
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/craft/${encodeURIComponent(project_id)}/section`, {
        method: 'POST',
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!, 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'read' ? { action, segment_id } : action === 'preview' ? { action, segment_id, changes: clean } : { action, segment_id, changes: clean, fingerprint }),
      });
      const data = await craftJson(res);
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );


  mcp.tool(
    'get_craft_gear',
    'Read (look up, show) a knitting/crochet project\'s needles line and yarn rows on the craft screen: needle sizes and gauge as one line, and each yarn row with name, colour, dye lot, weight, skeins, yards per skein, the pattern\'s yardage (a range when the pattern gives one) and whether it came from Ravelry. Use the row ids with craft_gear_edit. Put yarn and needles here, not in project or task descriptions.',
    {
      project_id: z.string().describe('Project UUID (a project on the craft screen)'),
    },
    async ({ project_id }) => {
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/craft/${encodeURIComponent(project_id)}/gear`, {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await craftJson(res);
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  mcp.tool(
    'craft_gear_edit',
    'Change (set, fix, update, add, edit, remove, delete) a craft project\'s needles line or one yarn row, the same two steps as craft_setup: action "preview" with one change shows exactly what it does and returns a token (nothing is written); show that to the user, then action "commit" with the SAME change and the token. Commit is refused if the needles or yarn changed since the preview, or the token was already used. Changes: kind "needles" sets the whole needles line; "yarn_add" adds a typed yarn row (Ravelry\'s Import again never replaces typed rows); "yarn_edit" changes only the fields given on one row; "yarn_remove" removes one row. Editing or removing a row that came from Ravelry is allowed, but Import again replaces those rows. On a project linked to Ravelry, a needles change also goes to that Ravelry project by itself a short while after the commit (its needle sizes and gauge); the preview\'s summary says so, and yarn changes stay in Baseline.',
    {
      project_id: z.string().describe('Project UUID'),
      action: z.enum(['preview', 'commit']).describe('preview first, then commit with its token'),
      change: gearChangeSchema.describe('The one change (send the same change to commit)'),
      token: z.string().optional().describe('The preview\'s token (required for commit)'),
    },
    async ({ project_id, action, change, token }) => {
      const base = `https://mission-control-orpin-chi.vercel.app/api/craft/${encodeURIComponent(project_id)}/gear`;
      if (action === 'commit' && !token) return { ...toMcpResponse({ error: 'token is required for commit; run preview first' }), isError: true };
      const clean: Record<string, unknown> = Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined));
      // Fix round 1: "color" (US spelling) is "colour", never silently dropped.
      if (change.yarn && 'color' in change.yarn && change.yarn.color !== undefined) {
        const { color, ...yarn } = change.yarn;
        if ('colour' in yarn && yarn.colour !== undefined && yarn.colour !== color) {
          return { ...toMcpResponse({ error: 'yarn.colour and yarn.color differ; send one of them', reason: 'bad_input' }), isError: true };
        }
        clean.yarn = Object.fromEntries(Object.entries({ ...yarn, colour: color }).filter(([, value]) => value !== undefined));
      }
      const res = await fetch(action === 'preview' ? `${base}/preview` : base, {
        method: 'POST',
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!, 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'preview' ? { change: clean } : { change: clean, token }),
      });
      const data = await craftJson(res);
      if (!res.ok) return { ...toMcpResponse(data), isError: true };
      if (action === 'preview') return toMcpResponse({ token: data.token, summary: data.summary, before: data.before });
      return toMcpResponse({ saved: data.saved, summary: data.summary, gear: data.gear });
    }
  );

  // ── RAVELRY READS (Ravelry 2a): GET only, the signed-in assistant connection only ─────────
  // The main app's ravelryReadGate opens only for the MCP's OAuth path and the Ravelry owner; the legacy key path
  // (this route on the main app with the static machine key) is refused here before any call, and again by the gate.
  const ravelryGet = async (path: string, query: Record<string, string | number | undefined> = {}) => {
    if (getRuntimeConfig().mode !== 'oauth') {
      return { ...toMcpResponse({ error: "Ravelry isn't set up", reason: 'not_set_up', detail: 'Ravelry tools work only through the signed-in assistant connection.' }), isError: true };
    }
    const url = new URL(`/api/ravelry/${path}`, 'https://mission-control-orpin-chi.vercel.app');
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
    const res = await fetch(url.toString());
    const data = await res.json().catch(() => ({ error: `Ravelry read failed (HTTP ${res.status})` }));
    return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
  };
  const ravelryRef = z.union([z.string(), z.number()]).transform((value) => String(value).trim());
  const pageArg = z.number().int().min(1).max(100).optional().describe('Page (default 1)');
  const pageSizeArg = z.number().int().min(1).max(20).optional().describe('Results per page (default 10, max 20)');

  mcp.tool(
    'ravelry_search_patterns',
    'Search (find, browse, look up) Ravelry patterns by words and filters: craft, yarn weight, designer, fit and availability (free, Ravelry download, online, in print, in your library). Small pages; each result has the pattern id (use it with ravelry_get_pattern), name, designer, free or not, and its Ravelry link. Read only.',
    {
      query: z.string().max(200).optional().describe('Search words, e.g. "top down raglan cardigan"'),
      craft: z.enum(['knitting', 'crochet']).optional(),
      weight: z.enum(['thread', 'cobweb', 'lace', 'light-fingering', 'fingering', 'sport', 'dk', 'worsted', 'aran', 'bulky', 'super-bulky', 'jumbo']).optional().describe('Yarn weight'),
      designer: z.string().max(80).optional().describe('Designer name'),
      fit: z.enum(['adult', 'child', 'teen', 'toddler', 'baby', 'newborn', 'preemie', 'doll', 'pet']).optional(),
      availability: z.enum(['free', 'ravelry', 'online', 'inprint', 'library']).optional(),
      page: pageArg,
      page_size: pageSizeArg,
    },
    async (args) => ravelryGet('patterns', args)
  );

  mcp.tool(
    'ravelry_get_pattern',
    'Get (open, look up) one Ravelry pattern\'s details: yardage (low and top, and as written), sizes, yarn weight, needle sizes, gauge, suggested yarns, whether it is in your favourites, queue or library, and its Ravelry link. Never the pattern text or PDF. Read only.',
    { pattern_id: z.number().int().positive().describe('Ravelry pattern id (from ravelry_search_patterns, a project or the queue)') },
    async ({ pattern_id }) => ravelryGet(`patterns/${pattern_id}`)
  );

  mcp.tool(
    'ravelry_list_projects',
    'List (browse) your Ravelry projects, newest first: id, name, pattern, status, progress %, craft, started and finished dates, link. Small pages. Use ravelry_get_project for one project\'s yarn, needles and notes. Read only.',
    { page: pageArg, page_size: pageSizeArg },
    async (args) => ravelryGet('projects', args)
  );

  mcp.tool(
    'ravelry_get_project',
    'Get (open, look up) one of your Ravelry projects: pattern, status, progress, size, needles, gauge, the yarn used (name, colour, dye lot, skeins, yards), tags and your notes (shortened). Read only.',
    { project: ravelryRef.describe('Ravelry project id or permalink') },
    async ({ project }) => ravelryGet(`projects/${encodeURIComponent(project)}`)
  );

  mcp.tool(
    'ravelry_list_stash',
    'List (browse) your Ravelry yarn stash, most recent first: id, yarn, colour, dye lot, weight, skeins, yards, where it is stored, status, link. Small pages; when the reply says more is "unknown", ask for the next page. ravelry_get_stash for one entry. Read only.',
    { page: pageArg, page_size: pageSizeArg },
    async (args) => ravelryGet('stash', args)
  );

  mcp.tool(
    'ravelry_get_stash',
    'Get (open, look up) one Ravelry stash entry: yarn, colour, dye lot, weight, skeins, total yards, yards and grams per skein, storage location, each pack, your notes (shortened). Read only.',
    { stash: ravelryRef.describe('Stash id or permalink (from ravelry_list_stash)') },
    async ({ stash }) => ravelryGet(`stash/${encodeURIComponent(stash)}`)
  );

  mcp.tool(
    'ravelry_list_needles',
    'List your Ravelry needle and hook library: each needle or hook with its kind, size, length and comment. Small pages. Read only.',
    { page: pageArg, page_size: pageSizeArg },
    async (args) => ravelryGet('needles', args)
  );

  mcp.tool(
    'ravelry_list_queue',
    'List (browse) your Ravelry queue in order: position, name, pattern and pattern id, designer, planned yarn and skeins, notes (shortened). Small pages. Read only.',
    { page: pageArg, page_size: pageSizeArg },
    async (args) => ravelryGet('queue', args)
  );

  mcp.tool(
    'ravelry_list_favorites',
    'List (browse) your Ravelry favourites (favorites, bookmarks), newest first, optionally one type: pattern, project, yarn, stash or designer. Each has its type, name, the item id (a pattern id works with ravelry_get_pattern), your comment and a link for patterns. Small pages. Read only.',
    {
      type: z.enum(['pattern', 'project', 'yarn', 'stash', 'designer']).optional().describe('Only this kind (default: all five)'),
      page: pageArg,
      page_size: pageSizeArg,
    },
    async (args) => ravelryGet('favorites', args)
  );

  // ── PACE TRACKING (work sessions + forecast) ─────────────────────────
  const paceHeaders = () => ({
    'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
    'Content-Type': 'application/json',
  });
  const paceReply = async (res: Response) => {
    const data = await res.json();
    return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
  };

  mcp.tool(
    'log_work_session',
    'Log one sitting of work on a project (e.g. "I crocheted rows 11-15 from 1:38 to 2:39 PM"). Give task_id (or project_id alone for a sitting that spanned several tasks), and minutes and/or start+end (ET clock times like "13:38" or "1:38 PM", or ISO; a clock-time end at or before the start is the next day, for a sitting past midnight up to 12 hours long; a sitting cannot start in the future: with no date, a clock-time start later than now is on the day before, and with a date a future start is an error; if you give all three, minutes may be less than start-end (breaks taken off) but not more). Name the work covered with rows ("11-15", "11, 12", "row 10": matched to checklist items starting "Row N" in that task, or the whole project without task_id; it errors on missing or ambiguous rows and never guesses; details.row_items_in_scope 0 means the task has no "Row N" steps, so log the sitting without rows and put them in the note) and/or item_ids. Those rows are ticked done unless mark_items_done is false. Set exclude_from_stats with a reason (learning, reading-instructions, interrupted, frogged) when the time should not count toward speed; it still counts as time spent. Replies with the saved session and a one-line forecast (speed, minutes per day needed, what size fits).',
    {
      task_id: z.string().optional().describe('Task UUID the sitting was on'),
      project_id: z.string().optional().describe('Project UUID, for a sitting across several tasks with no split (leave task_id out)'),
      date: z.string().optional().describe('ET calendar date YYYY-MM-DD; default today (ET)'),
      start: z.string().optional().describe('Start time: "13:38" / "1:38 PM" (ET, on date) or ISO with offset'),
      end: z.string().optional().describe('End time, same formats as start'),
      minutes: z.number().int().min(1).max(1440).optional().describe('Minutes worked; required unless start and end are both given'),
      rows: z.string().optional().describe('Rows covered, e.g. "11-15", "11, 12" or "row 10"'),
      item_ids: z.array(z.string()).optional().describe('Checklist item UUIDs covered (in addition to rows)'),
      mark_items_done: mcpBoolean().optional().describe('Tick the covered rows done (default true)'),
      extra_units: z.number().min(0).optional().describe('Units done that have no checklist row, e.g. half a row (90 stitches)'),
      extra_work_type: z.string().optional().describe(`Work type of extra_units (default: the task's). ${WORK_TYPE_DESCRIPTION}`),
      note: z.string().max(2000).optional().describe('Free note'),
      exclude_from_stats: mcpBoolean().optional().describe('True = real time, but not a fair measure of speed'),
      exclude_reason: z.string().max(200).optional().describe('Why it is excluded: learning, reading-instructions, interrupted, frogged …'),
      idempotency_key: z.string().min(1).max(190).optional().describe('Optional key unique to this sitting (e.g. the chat message id). Retrying with the same key returns the first session instead of logging it twice (duplicate: true).'),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/work-sessions', {
        method: 'POST',
        headers: paceHeaders(),
        body: JSON.stringify({ ...args, source: 'agent' }),
      });
      const data = await res.json();
      if (!res.ok) return { ...toMcpResponse(data), isError: true };
      const result = data as { forecast_line?: string };
      return toMcpResponse({ summary: result.forecast_line, ...data });
    }
  );

  mcp.tool(
    'list_work_sessions',
    'List logged sittings of work (newest first) for a project or a task, with minutes, times, linked checklist rows and whether each counts toward speed. item_ids are the rows each sitting finished; in_progress_item_ids are rows worked on in it but not finished (a row over several evenings is in progress in the earlier sittings and finished in the last; never count those as finished rows).',
    {
      project_id: z.string().optional().describe('Project UUID'),
      task_id: z.string().optional().describe('Task UUID'),
      since: z.string().optional().describe('Only sessions on or after this ET date (YYYY-MM-DD)'),
    },
    async ({ project_id, task_id, since }) => {
      const params = new URLSearchParams();
      if (project_id) params.set('project_id', project_id);
      if (task_id) params.set('task_id', task_id);
      if (since) params.set('since', since);
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/work-sessions?${params.toString()}`, {
        headers: paceHeaders(),
      });
      return paceReply(res);
    }
  );

  mcp.tool(
    'update_work_session',
    'Fix a logged sitting: its date, start/end, minutes, task, covered rows (rows or item_ids replace the finished rows; ticks are not undone; rows in progress stay, and a row in progress named here becomes finished in that sitting), note, extra units, or whether it counts toward speed (exclude_from_stats + exclude_reason).',
    {
      session_id: z.string().describe('Work session UUID'),
      task_id: z.string().nullable().optional().describe('Move to another task in the same project, or null for a multi-task sitting'),
      date: z.string().optional().describe('ET date YYYY-MM-DD'),
      start: z.string().nullable().optional().describe('Start time ("13:38", "1:38 PM", or ISO); null clears'),
      end: z.string().nullable().optional().describe('End time; null clears'),
      minutes: z.number().int().min(1).max(1440).optional().describe('Minutes worked'),
      rows: z.string().optional().describe('Rows covered, e.g. "11-15" (replaces the linked rows)'),
      item_ids: z.array(z.string()).optional().describe('Checklist item UUIDs covered (replaces the linked rows)'),
      extra_units: z.number().min(0).nullable().optional(),
      extra_work_type: z.string().nullable().optional().describe(WORK_TYPE_DESCRIPTION),
      note: z.string().max(2000).nullable().optional(),
      exclude_from_stats: mcpBoolean().optional(),
      exclude_reason: z.string().max(200).nullable().optional(),
    },
    async ({ session_id, ...updates }) => {
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/work-sessions/${encodeURIComponent(session_id)}`, {
        method: 'PATCH',
        headers: paceHeaders(),
        body: JSON.stringify(updates),
      });
      return paceReply(res);
    }
  );

  mcp.tool(
    'delete_work_session',
    'Delete a logged sitting that was wrong or a duplicate. Checklist rows it ticked stay ticked (untick them with update_task_checklist if needed).',
    {
      session_id: z.string().describe('Work session UUID'),
    },
    async ({ session_id }) => {
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/work-sessions/${encodeURIComponent(session_id)}`, {
        method: 'DELETE',
        headers: paceHeaders(),
      });
      return paceReply(res);
    }
  );

  mcp.tool(
    'get_project_forecast',
    'Get the pace forecast for a project that tracks units (e.g. stitches): speed per work type with where it came from (measured, measured_sample = from a swatch, other projects, plan × your pace, plan), time left, cadence (minutes per day over the last 14 days), minutes per day needed to hit the target date, projected finish, health, and (when the project has a size setting and the main piece is not started) the widest size that fits by the target date at several minutes per day (with a gauge set, also its length in inches or centimetres), and a projection per planned section (`sections`: projected end and on_track/behind against its planned end, from three counted sittings). Use it for "am I on pace?" or "how wide can I make it?".',
    {
      project_id: z.string().describe('Project UUID'),
      today: z.string().optional().describe('ET date to compute as of (YYYY-MM-DD); default today'),
    },
    async ({ project_id, today }) => {
      const query = today ? `?today=${encodeURIComponent(today)}` : '';
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/projects/${encodeURIComponent(project_id)}/forecast${query}`, {
        headers: paceHeaders(),
      });
      return paceReply(res);
    }
  );

  mcp.tool(
    'get_pace_rates',
    'Get measured speeds (seconds per unit) across all projects that count the same unit, e.g. unit_label "stitches", optionally for one work type. Only counted sessions, the most recent 8 per type; swatch/sample speeds are listed separately and labelled.',
    {
      unit_label: z.string().describe('The unit, e.g. "stitches"'),
      work_type: z.string().optional().describe(WORK_TYPE_DESCRIPTION),
    },
    async ({ unit_label, work_type }) => {
      const params = new URLSearchParams({ unit_label });
      if (work_type) params.set('work_type', work_type);
      const res = await fetch(`https://mission-control-orpin-chi.vercel.app/api/pace-rates?${params.toString()}`, {
        headers: paceHeaders(),
      });
      return paceReply(res);
    }
  );

  // ── LIST APPLICATIONS ─────────────────────────────────────────────────
  mcp.tool(
    'list_applications',
    'List all applications/implementations. Use with_stats for blocker counts, next action, and risk signals.',
    {
      with_stats: mcpBoolean().optional().describe('Include blockers_count and next_action'),
    },
    async ({ with_stats }) => {
      const url = new URL('/api/applications', 'https://mission-control-orpin-chi.vercel.app');
      if (with_stats) url.searchParams.set('with_stats', 'true');

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET APPLICATION HEALTH SCORES ────────────────────────────────────
  mcp.tool(
    'get_application_health_scores',
    'Compute and return current health scores for all applications. This also persists snapshots so later calls can report trend.',
    {},
    async () => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/applications/health-scores', {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET APPLICATION ───────────────────────────────────────────────────
  mcp.tool(
    'get_application',
    'Get application detail with open tasks, done tasks, and blocker count.',
    {
      application_id: z.string().describe('Application UUID'),
    },
    async ({ application_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/applications/${application_id}`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE APPLICATION ────────────────────────────────────────────────
  mcp.tool(
    'create_application',
    'Create a new application/implementation.',
    {
      name: z.string().describe('Application name (required)'),
      phase: z.enum(['Intake', 'Discovery', 'Design', 'Build', 'Test', 'Training', 'GoLive', 'Hypercare', 'Steady State', 'Sundown']).default('Intake'),
      rag: z.enum(['Green', 'Yellow', 'Red']).default('Green'),
      target_date: z.string().optional().describe('Target date (ISO)'),
      status_summary: z.string().optional(),
      next_milestone: z.string().optional(),
      next_milestone_date: z.string().optional(),
      stakeholders: z.array(z.string()).optional(),
      keywords: z.array(z.string()).optional(),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/applications', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── UPDATE APPLICATION ────────────────────────────────────────────────
  mcp.tool(
    'update_application',
    'Update an application. Provide application_id and fields to change.',
    {
      application_id: z.string().describe('Application UUID'),
      name: z.string().optional(),
      phase: z.enum(['Intake', 'Discovery', 'Design', 'Build', 'Test', 'Training', 'GoLive', 'Hypercare', 'Steady State', 'Sundown']).optional(),
      rag: z.enum(['Green', 'Yellow', 'Red']).optional(),
      target_date: z.string().nullable().optional(),
      status_summary: z.string().optional(),
      next_milestone: z.string().optional(),
      next_milestone_date: z.string().nullable().optional(),
      stakeholders: z.array(z.string()).optional(),
      keywords: z.array(z.string()).optional(),
      priority_weight: z.number().int().min(0).max(10).optional(),
      priority_note: z.string().nullable().optional(),
      portfolio_rank: z.number().int().min(1).optional(),
      color: z.string().nullable().optional().describe('Project square colour as "#RRGGBB" (e.g. "#3B5BA5"); null clears it back to the default. Yellow/gold is kept for "needs you" and refused, and so is a colour too pale for the light background (3:1).'),
    },
    async ({ application_id, ...updates }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/applications/${application_id}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  // ── APPLICATION STATUS UPDATES ────────────────────────────────────────
  mcp.tool(
    'list_application_status_updates',
    'List recent status update log entries for an application.',
    {
      application_id: z.string().describe('Application UUID'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum number of log entries to return; defaults to 10'),
    },
    async ({ application_id, limit }) => {
      const url = new URL(
        `/api/applications/${application_id}/copy-update`,
        'https://mission-control-orpin-chi.vercel.app'
      );
      if (typeof limit === 'number') {
        url.searchParams.set('limit', String(limit));
      }

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'create_application_status_update',
    'Append a status update log entry for an application. By default, also sync the application status_summary to the same note.',
    {
      application_id: z.string().describe('Application UUID'),
      note: z.string().min(1).describe('Status update text to store in the application log'),
      created_by: z.enum(['Brent', 'Assistant']).optional().describe('Who authored the status update; defaults to Assistant for MCP-created notes'),
      sync_status_summary: mcpBoolean().optional().describe('When true or omitted, also update application.status_summary to the same note'),
    },
    async ({ application_id, note, created_by, sync_status_summary }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/applications/${application_id}/copy-update`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            saveToLog: true,
            note,
            createdBy: created_by ?? 'Assistant',
            syncStatusSummary: sync_status_summary !== false,
          }),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'generate_application_copy_update',
    'Generate a Teams-ready status update snippet for an application and optionally save it to the application status update log.',
    {
      application_id: z.string().describe('Application UUID'),
      save_to_log: mcpBoolean().optional().describe('When true or omitted, save the generated snippet to the application status update log'),
    },
    async ({ application_id, save_to_log }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/applications/${application_id}/copy-update`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            saveToLog: save_to_log !== false,
          }),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LIST PROJECTS ─────────────────────────────────────────────────────
  mcp.tool(
    'list_projects',
    'List projects, optionally filtered by application. Use with_stats=true for open, completed, total, and blocker task counts.',
    {
      implementation_id: z.string().optional().describe('Filter by application UUID'),
      with_stats: mcpBoolean().optional().describe('Include task counts, blocker count, and linked application info'),
    },
    async ({ implementation_id, with_stats }) => {
      const url = new URL('/api/projects', 'https://mission-control-orpin-chi.vercel.app');
      if (implementation_id) url.searchParams.set('implementation_id', implementation_id);
      if (with_stats) url.searchParams.set('with_stats', 'true');

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET PROJECT ───────────────────────────────────────────────────────
  mcp.tool(
    'get_project',
    'Get a single project with open tasks (top 10 by priority), blocker count, linked application, and dependency_links: every "waits on" link between two of its tasks, any status (dependency_id, task_id + task_title = the task that waits, depends_on_task_id + depends_on_title = the task it waits on).',
    {
      project_id: z.string().describe('Project UUID'),
    },
    async ({ project_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/projects/${project_id}`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE PROJECT ────────────────────────────────────────────────────
  mcp.tool(
    'create_project',
    'Create a new project. Only name is required.',
    {
      name: z.string().describe('Project name (required)'),
      description: z.string().optional(),
      implementation_id: z.string().optional().describe('Application UUID to link to'),
      stage: z.enum(PROJECT_STAGE_VALUES).default('Planned'),
      rag: z.enum(['Green', 'Yellow', 'Red']).default('Green'),
      target_date: z.string().optional().describe('Target date (ISO date YYYY-MM-DD)'),
      servicenow_spm_id: z.string().optional().describe('ServiceNow SPM project ID'),
      status_summary: z.string().optional(),
      tags: z.array(z.string()).optional().describe('Freeform lowercase tags'),
      portfolio_rank: z.number().int().min(1).optional().describe('Positive integer for ordering within the portfolio'),
      color: z.string().optional().describe('Project square colour as "#RRGGBB" (e.g. "#3B5BA5"); leave out for the default (its application\'s colour, else the theme default). Yellow/gold and colours too pale for the light background are refused.'),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/projects', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  // ── PROJECT SECTIONS ─────────────────────────────────────────────────
  mcp.tool(
    'list_project_sections',
    'List sections for a project ordered by sort_order and creation time. Each section includes planned_start / planned_end (timeline-only planned dates, or null).',
    {
      project_id: z.string().describe('Project UUID'),
    },
    async ({ project_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/projects/${project_id}/sections`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'create_project_section',
    'Create a section within a project. planned_start / planned_end place it on the Portfolio timeline (drawn solid); they never change task due dates, priority or briefs.',
    {
      project_id: z.string().describe('Project UUID'),
      name: z.string().describe('Section name'),
      sort_order: z.number().int().optional().describe('Integer sort order'),
      planned_start: z.string().regex(SECTION_PLANNED_DATE_PATTERN).optional().describe(SECTION_PLANNED_START_DESCRIPTION),
      planned_end: z.string().regex(SECTION_PLANNED_DATE_PATTERN).optional().describe(SECTION_PLANNED_END_DESCRIPTION),
    },
    async ({ project_id, ...payload }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/projects/${project_id}/sections`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── SPRINTS ───────────────────────────────────────────────────────────
  mcp.tool(
    'list_sprints',
    'List all sprints, most recent first.',
    {},
    async () => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/sprints', {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'create_sprint',
    'Create a sprint for a custom planning window.',
    {
      name: z.string().describe('Sprint name'),
      start_date: z.string().describe('Start date YYYY-MM-DD'),
      end_date: z.string().describe('End date YYYY-MM-DD'),
      theme: z.string().optional().describe('Optional sprint theme'),
      focus_implementation_id: z.string().nullable().optional().describe('Application UUID to focus the sprint on'),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/sprints', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'get_sprint',
    'Get a sprint with completion stats and tasks grouped by status.',
    {
      sprint_id: z.string().describe('Sprint UUID'),
    },
    async ({ sprint_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/sprints/${sprint_id}`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'update_sprint',
    'Update sprint metadata. Provide sprint_id and any fields to change.',
    {
      sprint_id: z.string().describe('Sprint UUID'),
      name: z.string().optional(),
      start_date: z.string().optional().describe('Start date YYYY-MM-DD'),
      end_date: z.string().optional().describe('End date YYYY-MM-DD'),
      theme: z.string().nullable().optional(),
      focus_implementation_id: z.string().nullable().optional().describe('Application UUID or null to unlink'),
    },
    async ({ sprint_id, ...updates }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/sprints/${sprint_id}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'delete_sprint',
    'Delete a sprint by ID.',
    {
      sprint_id: z.string().describe('Sprint UUID'),
    },
    async ({ sprint_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/sprints/${sprint_id}`,
        {
          method: 'DELETE',
          headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── UPDATE PROJECT ────────────────────────────────────────────────────
  mcp.tool(
    'update_project',
    'Update a project. Provide project_id and any fields to change.',
    {
      project_id: z.string().describe('Project UUID'),
      name: z.string().optional(),
      description: z.string().nullable().optional(),
      implementation_id: z.string().nullable().optional(),
      stage: z.enum(PROJECT_STAGE_VALUES).optional(),
      rag: z.enum(['Green', 'Yellow', 'Red']).optional(),
      target_date: z.string().nullable().optional(),
      servicenow_spm_id: z.string().nullable().optional(),
      status_summary: z.string().optional(),
      tags: z.array(z.string()).optional().describe('Freeform lowercase tags'),
      portfolio_rank: z.number().int().min(1).optional(),
      unit_label: z.string().max(40).nullable().optional().describe('Pace tracking: the unit this project counts, e.g. "stitches"; null turns pace tracking off'),
      pace_settings: z.object({
        size: z.object({
          label: z.string().describe('What the size is called, e.g. "width"'),
          current: z.number().int().positive().describe('Planned size, e.g. 195'),
          step: z.number().int().positive().describe('Size step, e.g. 12'),
          offset: z.number().int().min(0).describe('Sizes are offset + step × k, e.g. 3'),
          min: z.number().int().positive().describe('Smallest size worth considering, e.g. 27'),
          unit: z.string().describe('The size unit, e.g. "stitches"'),
          work_types: z.array(z.string()).min(1).describe('Work types whose units scale with the size'),
          perimeter: z.object({
            task_ids: z.array(z.string()).min(1).describe('Task UUIDs whose units (and rows) scale with the perimeter, e.g. the border rounds'),
            side: z.number().positive().describe('The side edge in size units: those tasks scale by (width + side) ÷ (current + side) instead of linearly, e.g. 318 for a blanket whose border is about 2 × (195 + 318)'),
          }).nullable().optional().describe('Scale the border by the perimeter instead of by width alone; null clears'),
          gauge: z.object({
            units: z.number().positive().describe('Stitches (or other units) in the gauge square, e.g. 18'),
            length: z.number().positive().describe('The length they measure, e.g. 4'),
            length_unit: z.enum(['in', 'cm']).describe('"in" or "cm"'),
          }).nullable().optional().describe('Stitch gauge from the swatch (e.g. 18 stitches per 4 in): with it set, each width also returns its length; null clears'),
        }).nullable().optional(),
      }).nullable().optional().describe('Pace tracking settings; null clears'),
      color: z.string().nullable().optional().describe('Project square colour as "#RRGGBB" (e.g. "#3B5BA5"); null clears it (the square then shows its application\'s colour, else the theme default). Yellow/gold is kept for "needs you" and refused, and so is a colour too pale for the light background (3:1).'),
    },
    async ({ project_id, ...updates }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/projects/${project_id}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      return { ...toMcpResponse(data), ...(res.ok ? {} : { isError: true }) };
    }
  );

  mcp.tool(
    'update_project_section',
    'Rename, reorder or re-plan a project section. planned_start / planned_end (null clears) only move its bar on the Portfolio timeline; they never change task due dates, priority or briefs.',
    {
      section_id: z.string().describe('Project section UUID'),
      name: z.string().optional().describe('Section name'),
      sort_order: z.number().int().optional().describe('Integer sort order'),
      planned_start: z.string().regex(SECTION_PLANNED_DATE_PATTERN).nullable().optional().describe(`${SECTION_PLANNED_START_DESCRIPTION} Null clears it.`),
      planned_end: z.string().regex(SECTION_PLANNED_DATE_PATTERN).nullable().optional().describe(`${SECTION_PLANNED_END_DESCRIPTION} Null clears it.`),
    },
    async ({ section_id, ...updates }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/sections/${section_id}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── DELETE PROJECT ────────────────────────────────────────────────────
  mcp.tool(
    'delete_project',
    'Delete a project by ID.',
    {
      project_id: z.string().describe('Project UUID'),
    },
    async ({ project_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/projects/${project_id}`,
        {
          method: 'DELETE',
          headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'delete_project_section',
    'Delete a project section by ID.',
    {
      section_id: z.string().describe('Project section UUID'),
    },
    async ({ section_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/sections/${section_id}`,
        {
          method: 'DELETE',
          headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LIST STAKEHOLDERS ─────────────────────────────────────────────────
  mcp.tool(
    'list_stakeholders',
    'List stakeholders with open commitment counts. Optionally search by name/email/org.',
    {
      search: z.string().optional().describe('Search by name, email, or organization'),
    },
    async ({ search }) => {
      const url = new URL('/api/stakeholders', 'https://mission-control-orpin-chi.vercel.app');
      if (search) url.searchParams.set('search', search);

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET STAKEHOLDER ───────────────────────────────────────────────────
  mcp.tool(
    'get_stakeholder',
    'Get a stakeholder by ID.',
    {
      stakeholder_id: z.string().describe('Stakeholder UUID'),
    },
    async ({ stakeholder_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/stakeholders/${stakeholder_id}`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE STAKEHOLDER ────────────────────────────────────────────────
  mcp.tool(
    'create_stakeholder',
    'Create a new stakeholder.',
    {
      name: z.string().describe('Name (required)'),
      email: z.string().optional(),
      role: z.string().optional(),
      organization: z.string().optional(),
      notes: z.string().optional(),
      is_high_priority: mcpBoolean().optional().describe('Boosts priority_score for tasks that mention this stakeholder'),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/stakeholders', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── UPDATE STAKEHOLDER ────────────────────────────────────────────────
  mcp.tool(
    'update_stakeholder',
    'Update a stakeholder.',
    {
      stakeholder_id: z.string().describe('Stakeholder UUID'),
      name: z.string().optional(),
      email: z.string().nullable().optional(),
      role: z.string().nullable().optional(),
      organization: z.string().nullable().optional(),
      notes: z.string().nullable().optional(),
      is_high_priority: mcpBoolean().optional().describe('Boosts priority_score for tasks that mention this stakeholder'),
      context: STAKEHOLDER_CONTEXT_SCHEMA.optional().describe('Structured stakeholder memory to merge into existing context'),
    },
    async ({ stakeholder_id, ...updates }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/stakeholders/${stakeholder_id}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LIST COMMITMENTS ──────────────────────────────────────────────────
  mcp.tool(
    'list_commitments',
    'List commitments for a stakeholder.',
    {
      stakeholder_id: z.string().describe('Stakeholder UUID'),
    },
    async ({ stakeholder_id }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/stakeholders/${stakeholder_id}/commitments`,
        { headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! } }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE COMMITMENT ─────────────────────────────────────────────────
  mcp.tool(
    'create_commitment',
    'Create a commitment between Brent and a stakeholder.',
    {
      stakeholder_id: z.string().describe('Stakeholder UUID'),
      title: z.string().describe('Commitment title (required)'),
      direction: z.enum(['ours', 'theirs']).describe('"ours" = we promised them, "theirs" = they promised us'),
      status: z.enum(['Open', 'Done', 'Dropped']).default('Open'),
      due_at: z.string().optional().describe('Due date (ISO)'),
      notes: z.string().optional(),
      task_id: z.string().optional().describe('Link to a task UUID'),
    },
    async ({ stakeholder_id, ...rest }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/stakeholders/${stakeholder_id}/commitments`,
        {
          method: 'POST',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(rest),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── UPDATE COMMITMENT ─────────────────────────────────────────────────
  mcp.tool(
    'update_commitment',
    'Update a commitment.',
    {
      commitment_id: z.string().describe('Commitment UUID'),
      title: z.string().optional(),
      status: z.enum(['Open', 'Done', 'Dropped']).optional(),
      direction: z.enum(['ours', 'theirs']).optional(),
      due_at: z.string().nullable().optional(),
      done_at: z.string().nullable().optional(),
      notes: z.string().nullable().optional(),
      task_id: z.string().nullable().optional(),
    },
    async ({ commitment_id, ...updates }) => {
      const res = await fetch(
        `https://mission-control-orpin-chi.vercel.app/api/commitments/${commitment_id}`,
        {
          method: 'PATCH',
          headers: {
            'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(updates),
        }
      );
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LIST NOTES ────────────────────────────────────────────────────────
  mcp.tool(
    'list_notes',
    'List notes, optionally filtered by type, status, pinned state, or linked entity.',
    {
      note_type: z.enum(NOTE_TYPE_VALUES).optional(),
      status: z.enum(NOTE_STATUS_VALUES).optional(),
      pinned: mcpBoolean().optional(),
      entity_type: z.enum(NOTE_LINK_ENTITY_TYPE_VALUES).optional(),
      entity_id: z.string().optional().describe('Entity id for task, implementation, project, stakeholder, commitment, sprint, or encoded calendar entity id'),
      link_role: z.enum(NOTE_LINK_ROLE_VALUES).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    },
    async ({ note_type, status, pinned, entity_type, entity_id, link_role, limit, offset }) => {
      if ((entity_type && !entity_id) || (!entity_type && entity_id)) {
        return toMcpResponse({ error: 'entity_type and entity_id must be provided together' });
      }

      const url = new URL('/api/notes', LEGACY_APP_ORIGIN);
      if (note_type) url.searchParams.set('note_type', note_type);
      if (status) url.searchParams.set('status', status);
      if (typeof pinned === 'boolean') url.searchParams.set('pinned', String(pinned));
      if (entity_type && entity_id) {
        url.searchParams.set('entity_type', entity_type);
        url.searchParams.set('entity_id', entity_id);
      }
      if (link_role) url.searchParams.set('link_role', link_role);
      if (typeof limit === 'number') url.searchParams.set('limit', String(limit));
      if (typeof offset === 'number') url.searchParams.set('offset', String(offset));

      const res = await fetch(url.toString());
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET NOTE ──────────────────────────────────────────────────────────
  mcp.tool(
    'get_note',
    'Get a note by id, including links, linked tasks, and note decisions.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
    },
    async ({ note_id }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}`);
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE NOTE ───────────────────────────────────────────────────────
  mcp.tool(
    'create_note',
    'Create a standalone note. Use link_note_to_entity, link_task_to_note, or create_meeting_note to attach it to work context.',
    {
      title: z.string().min(1).describe('Note title'),
      body_markdown: z.string().optional(),
      note_type: z.enum(NOTE_TYPE_VALUES).optional(),
      status: z.enum(NOTE_STATUS_VALUES).optional(),
      pinned: mcpBoolean().optional(),
      last_reviewed_at: z.string().nullable().optional(),
    },
    async (args) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── UPDATE NOTE ───────────────────────────────────────────────────────
  mcp.tool(
    'update_note',
    'Update an existing note.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
      title: z.string().optional(),
      body_markdown: z.string().optional(),
      note_type: z.enum(NOTE_TYPE_VALUES).optional(),
      status: z.enum(NOTE_STATUS_VALUES).optional(),
      pinned: mcpBoolean().optional(),
      last_reviewed_at: z.string().nullable().optional(),
    },
    async ({ note_id, ...updates }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(updates),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── ARCHIVE NOTE ──────────────────────────────────────────────────────
  mcp.tool(
    'archive_note',
    'Archive a note without deleting it.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
    },
    async ({ note_id }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}/archive`, {
        method: 'POST',
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE MEETING NOTE ───────────────────────────────────────────────
  mcp.tool(
    'create_meeting_note',
    'Create a meeting note linked to a calendar event, and optionally to an implementation or project.',
    {
      calendar_event: z.object({
        source: z.enum(['local', 'ical', 'graph']).describe('Calendar provider source'),
        external_event_id: z.string().min(1).describe('Stored calendar external_event_id'),
        start_at: z.string().describe('Calendar event start timestamp (ISO)'),
      }),
      implementation_id: z.string().nullable().optional(),
      project_id: z.string().nullable().optional(),
      body_markdown: z.string().optional(),
      pinned: mcpBoolean().optional(),
    },
    async (args) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/meeting`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LINK NOTE TO ENTITY ───────────────────────────────────────────────
  mcp.tool(
    'link_note_to_entity',
    'Attach an existing note to a task, calendar event, implementation, project, stakeholder, commitment, or sprint.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
      entity_type: z.enum(NOTE_LINK_ENTITY_TYPE_VALUES),
      entity_id: z.string().min(1).describe('Entity id or canonical encoded calendar entity id'),
      link_role: z.enum(NOTE_LINK_ROLE_VALUES).optional(),
    },
    async ({ note_id, ...link }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}/links`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(link),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── UNLINK NOTE FROM ENTITY ───────────────────────────────────────────
  mcp.tool(
    'unlink_note_from_entity',
    'Remove an existing note-to-entity link.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
      entity_type: z.enum(NOTE_LINK_ENTITY_TYPE_VALUES),
      entity_id: z.string().min(1).describe('Entity id or canonical encoded calendar entity id'),
      link_role: z.enum(NOTE_LINK_ROLE_VALUES).optional(),
    },
    async ({ note_id, ...link }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}/links/unlink`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(link),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── LINK TASK TO NOTE ─────────────────────────────────────────────────
  mcp.tool(
    'link_task_to_note',
    'Link an existing task to an existing note.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
      task_id: z.string().uuid().describe('Task UUID'),
      relationship_type: z.enum(NOTE_TASK_RELATIONSHIP_VALUES).optional(),
    },
    async ({ note_id, ...body }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}/tasks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE TASK FROM NOTE ─────────────────────────────────────────────
  mcp.tool(
    'create_task_from_note',
    'Create a new task from a note and link it back to the note.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
      title: z.string().min(1).describe('Task title'),
      description: z.string().nullable().optional(),
      implementation_id: z.string().nullable().optional(),
      project_id: z.string().nullable().optional(),
      sprint_id: z.string().nullable().optional(),
      status: z.enum(['Backlog', 'Planned', 'In Progress', 'Blocked/Waiting', 'Parked', 'Missed', 'Done']).optional(),
      task_type: z.enum(['Task', 'Ticket', 'MeetingPrep', 'FollowUp', 'Admin', 'Build']).optional(),
      estimated_minutes: z.number().int().min(1).max(480).optional(),
      estimate_source: z.enum(['default', 'llm', 'manual']).optional(),
      due_at: z.string().nullable().optional(),
      start_at: z.string().nullable().optional().describe(TASK_START_AT_DESCRIPTION),
      priority_score: z.number().int().min(0).max(100).optional(),
      blocker: mcpBoolean().optional(),
      needs_review: mcpBoolean().optional(),
      waiting_on: z.string().nullable().optional(),
      relationship_type: z.enum(NOTE_TASK_RELATIONSHIP_VALUES).optional(),
    },
    async ({ note_id, ...body }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}/tasks/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CREATE NOTE DECISION ──────────────────────────────────────────────
  mcp.tool(
    'create_note_decision',
    'Record a decision on a note.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
      title: z.string().min(1).describe('Decision title'),
      summary: z.string().min(1).describe('Decision summary'),
      decision_status: z.enum(NOTE_DECISION_STATUS_VALUES).optional(),
      decided_at: z.string().nullable().optional(),
      decided_by_stakeholder_id: z.string().nullable().optional(),
    },
    async ({ note_id, ...body }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}/decisions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── UPDATE NOTE DECISION STATUS ───────────────────────────────────────
  mcp.tool(
    'update_note_decision_status',
    'Update a note decision status, decided timestamp, or deciding stakeholder.',
    {
      note_id: z.string().uuid().describe('Note UUID'),
      decision_id: z.string().uuid().describe('Decision UUID'),
      decision_status: z.enum(NOTE_DECISION_STATUS_VALUES).describe('Updated decision status'),
      decided_at: z.string().nullable().optional(),
      decided_by_stakeholder_id: z.string().nullable().optional(),
    },
    async ({ note_id, decision_id, ...body }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/notes/${note_id}/decisions/${decision_id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET FOCUS ─────────────────────────────────────────────────────────
  mcp.tool(
    'get_focus',
    'Get the active focus directive and optionally recent history.',
    {
      include_history: mcpBoolean().optional().describe('Include recent directives'),
    },
    async ({ include_history }) => {
      const url = new URL('/api/focus', 'https://mission-control-orpin-chi.vercel.app');
      if (include_history) url.searchParams.set('include_history', 'true');

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── SET FOCUS ─────────────────────────────────────────────────────────
  mcp.tool(
    'set_focus',
    'Set a focus directive to prioritize certain areas in the planner.',
    {
      text: z.string().describe('Description of the focus directive'),
      scope_type: z.enum(['implementation', 'project', 'stakeholder', 'task_type', 'query']).describe('What kind of thing to focus on'),
      scope_id: z.string().optional().describe('UUID — for scope_type=implementation or project'),
      scope_value: z.string().optional().describe('String value — for stakeholder/task_type/query'),
      strength: z.enum(['nudge', 'strong', 'hard']).default('strong'),
      reason: z.string().optional().describe('Why this focus matters'),
      starts_at: z.string().optional(),
      ends_at: z.string().optional(),
    },
    async (args) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/focus', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ...args, is_active: true }),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── CLEAR FOCUS ───────────────────────────────────────────────────────
  mcp.tool(
    'clear_focus',
    'Deactivate all active focus directives.',
    {},
    async () => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/focus/clear', {
        method: 'POST',
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET CALENDAR ──────────────────────────────────────────────────────
  mcp.tool(
    'get_calendar',
    'Get calendar events for a date range. Events include temporal_status (past, in_progress, or upcoming) relative to current time — always use this to determine whether a meeting already happened. Triggers iCal ingestion.',
    {
      range_start: z.string().describe('Start date (YYYY-MM-DD)'),
      range_end: z.string().describe('End date (YYYY-MM-DD)'),
    },
    async ({ range_start, range_end }) => {
      const url = new URL('/api/calendar', 'https://mission-control-orpin-chi.vercel.app');
      url.searchParams.set('rangeStart', range_start);
      url.searchParams.set('rangeEnd', range_end);

      const res = await fetch(url.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();

      // Annotate calendar events with temporal_status so the LLM knows which are past/upcoming
      if (data.events && Array.isArray(data.events)) {
        data.events = annotateCalendarEvents(data.events);
      }

      return toMcpResponse(data);
    }
  );

  // ── GET PLANNER ───────────────────────────────────────────────────────
  mcp.tool(
    'get_plan',
    'Get the AI-scored task plan for today, considering capacity, focus, and priority.',
    {},
    async () => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/planner/plan', {
        method: 'POST',
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── SYNC TODAY TASKS ─────────────────────────────────────────────────
  mcp.tool(
    'sync_today',
    'Promotes recommended tasks to Planned on the Today tab and demotes stale Planned tasks to Backlog. Call this at the end of every morning brief.',
    {
      task_ids: z.array(z.string()).min(1).max(20).describe('Task UUIDs to keep on Today'),
    },
    async ({ task_ids }) => {
      const res = await fetch('https://mission-control-orpin-chi.vercel.app/api/planner/sync-today', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ task_ids }),
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  // ── GET BRIEFING NARRATIVE ────────────────────────────────────────────
  mcp.tool(
    'get_briefing_narrative',
    'Get an AI-generated prose summary of the current day.',
    {
      mode: z.enum(['morning', 'midday', 'eod', 'auto']).default('auto').describe('Briefing mode'),
      date: z.string().optional().describe('ISO date (YYYY-MM-DD). Defaults to today ET.'),
    },
    async ({ mode, date }) => {
      const briefingUrl = new URL('/api/briefing', 'https://mission-control-orpin-chi.vercel.app');
      briefingUrl.searchParams.set('mode', mode);
      if (date) briefingUrl.searchParams.set('date', date);

      const briefingRes = await fetch(briefingUrl.toString(), {
        headers: { 'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY! },
      });

      if (!briefingRes.ok) {
        const errorText = await briefingRes.text();
        return toMcpResponse({
          error: 'Failed to fetch briefing for narrative generation',
          status: briefingRes.status,
          body: errorText,
        });
      }

      const briefing = await briefingRes.json();

      // Annotate calendar events with temporal_status before narrative generation
      if (briefing.today?.calendar?.events && Array.isArray(briefing.today.calendar.events)) {
        briefing.today.calendar.events = annotateCalendarEvents(briefing.today.calendar.events);
      }
      if (briefing.tomorrow?.calendar?.events && Array.isArray(briefing.tomorrow.calendar.events)) {
        briefing.tomorrow.calendar.events = annotateCalendarEvents(briefing.tomorrow.calendar.events);
      }

      const narrativeRes = await fetch('https://mission-control-orpin-chi.vercel.app/api/briefing/narrative', {
        method: 'POST',
        headers: {
          'X-Mission-Control-Key': process.env.MISSION_CONTROL_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ briefing }),
      });

      const payloadText = await narrativeRes.text();
      if (!payloadText.trim()) {
        return toMcpResponse({
          error: 'Narrative endpoint returned an empty response body',
          status: narrativeRes.status,
        });
      }

      let data: unknown;
      try {
        data = JSON.parse(payloadText);
      } catch {
        data = {
          error: 'Narrative endpoint returned non-JSON output',
          status: narrativeRes.status,
          body: payloadText,
        };
      }

      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'list_open_artifacts',
    'List active intelligence artifacts that are still open or accepted.',
    {},
    async () => {
      const runtime = getRuntimeConfig();
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/intelligence/artifacts`);
      const data = await readMcpUpstreamJson(res, 'listing artifacts');
      const payload = data as {
        open?: Array<{
          artifact_id?: string;
          artifact_type?: string;
          status?: string;
          summary?: string;
          task_id?: string | null;
          task_title?: string;
          task_status?: string | null;
          task_href?: string | null;
          suggested_action?: string;
          available_actions?: string[];
        }>;
        accepted?: Array<{
          artifact_id?: string;
          artifact_type?: string;
          status?: string;
          summary?: string;
          task_id?: string | null;
          task_title?: string;
          task_status?: string | null;
          task_href?: string | null;
          suggested_action?: string;
          available_actions?: string[];
        }>;
        counts?: { open?: number; accepted?: number };
      };

      const activeArtifacts = [
        ...(Array.isArray(payload.open) ? payload.open : []),
        ...(Array.isArray(payload.accepted) ? payload.accepted : []),
      ];

      const artifacts = activeArtifacts.map((item) => ({
            artifact_id: item.artifact_id ?? null,
            artifact_type: item.artifact_type ?? null,
            status: item.status ?? null,
            title: item.task_title ?? item.summary ?? 'Artifact',
            summary: item.summary ?? null,
            subject_task: {
              task_id: item.task_id ?? null,
              task_title: item.task_title ?? null,
              task_status: item.task_status ?? null,
              task_url: item.task_href ? `${runtime.canonicalAppUrl}${item.task_href}` : null,
            },
            suggested_action: item.suggested_action ?? null,
            available_actions: Array.isArray(item.available_actions) ? item.available_actions : [],
          }));

      return toMcpResponse({
        count: artifacts.length,
        open_count: typeof payload.counts?.open === 'number' ? payload.counts.open : 0,
        accepted_count: typeof payload.counts?.accepted === 'number' ? payload.counts.accepted : 0,
        artifacts,
      });
    }
  );

  mcp.tool(
    'accept_artifact',
    'Accept an open intelligence artifact by id using the existing transition and ledger path.',
    {
      artifact_id: z.string().uuid().describe('Open artifact UUID'),
    },
    async ({ artifact_id }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/intelligence/artifacts/${artifact_id}/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'accept' }),
      });
      const data = await readMcpUpstreamJson(res, 'accepting an artifact');
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'dismiss_artifact',
    'Dismiss an open intelligence artifact by id using the existing transition and ledger path.',
    {
      artifact_id: z.string().uuid().describe('Open artifact UUID'),
    },
    async ({ artifact_id }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/intelligence/artifacts/${artifact_id}/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'dismiss' }),
      });
      const data = await readMcpUpstreamJson(res, 'dismissing an artifact');
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'apply_artifact',
    'Apply an accepted intelligence artifact: executes the suggested action for the artifact type (stale_task parks the subject task; ambiguous_task flags the subject task needs_review), then records it as applied (status transition + ledger). Other artifact types have no executor yet and are recorded as applied without a side effect.',
    {
      artifact_id: z.string().uuid().describe('Accepted artifact UUID'),
    },
    async ({ artifact_id }) => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/intelligence/artifacts/${artifact_id}/apply`, {
        method: 'POST',
      });
      const data = await readMcpUpstreamJson(res, 'applying an artifact');
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'trigger_intelligence_run',
    'Trigger the full intelligence pipeline now and return the run summary counts.',
    {},
    async () => {
      const res = await fetch(`${LEGACY_APP_ORIGIN}/api/intelligence/run`, {
        method: 'POST',
      });
      const data = await res.json();
      return toMcpResponse(data);
    }
  );

  mcp.tool(
    'search',
    'Search (find) Mission Control records using a single free-text query: task titles, descriptions and waiting-on text, notes, applications, projects, sprints, stakeholders, commitments, emails and calendar events. Returns up to 10 results across all kinds with stable URLs; a task result id is record:task:<task_id> (use that task_id with get_task or update_task).',
    {
      query: z.string().min(1).describe('Free-text query'),
    },
    async ({ query }) => {
      const runtime = getRuntimeConfig();
      if (!runtime.userId) {
        return toMcpResponse({ error: 'Search is not configured for this MCP auth context' });
      }

      const supabase = createSupabaseAdminClient();
      const results = await searchMissionControlData(
        supabase,
        runtime.userId,
        query,
        runtime.canonicalAppUrl
      );

      return toMcpResponse(results);
    }
  );

  mcp.tool(
    'fetch',
    'Fetch the full stored text for a Mission Control search result id.',
    {
      id: z.string().min(1).describe('Typed search result id such as record:task:<id>, email:<id>, or calendar:<id>'),
    },
    async ({ id }) => {
      const runtime = getRuntimeConfig();
      if (!runtime.userId) {
        return toMcpResponse({ error: 'Fetch is not configured for this MCP auth context' });
      }

      const supabase = createSupabaseAdminClient();
      const result = await fetchMissionControlItemById(
        supabase,
        runtime.userId,
        id,
        runtime.canonicalAppUrl
      );

      if (!result) {
        return toMcpResponse({ error: 'Result not found', id });
      }

      return toMcpResponse(result);
    }
  );

  // Launch numbers (Brent 12/10): read-only, counts only. Calls the Launch
  // page's own loader and builder in-process, never the launch API routes
  // (they stay closed to MCP and machine keys, route-guards.ts). The ratings
  // lookup goes out on the plain fetch (nativeFetch), never this module's
  // fetch wrapper, which would attach the caller's key or bearer token.
  mcp.tool(
    'get_launch_metrics',
    'Read-only Menu & Market launch numbers: the same counts the Launch page shows, plus Monday-to-Sunday weekly rows. Counts and dates only (no ids, emails, names, search terms or pages). Windows: app totals and Plus (trial / paying / comp, by household) as of the newest New York day stored; "still using it a week later", "came back on a second day", active and shopping households over the last 7 days to that day; App Store impressions and page views over the newest 30 Apple report days the engagement report covers, first downloads and redownloads over the newest 30 the downloads report covers, conversion over the newest 30 both cover (each with its since/until), plus first downloads since launch (Oct 21); Google Search Console since release (Pacific days); website visitors, page views and App Store taps since tracking began (UTC days). Weekly rows: each source on its own day (Apple report day, New York, Pacific, UTC), with days_covered and a partial flag. health: each source\'s stale/ok state, the last full and light runs, and the website-access warning if the page shows one. ratings: the public App Store average and count (US). This tool never refreshes anything: "Refresh now" stays on the Launch page in the browser.',
    {
      weeks: z.number().int().optional().describe(`Weekly rows to return, newest first, including the current partial week (default ${LAUNCH_MCP_WEEKS_DEFAULT}; values below ${LAUNCH_MCP_WEEKS_MIN} or above ${LAUNCH_MCP_WEEKS_MAX} are clamped). No week before the release week is listed.`),
      include_ratings: mcpBoolean().optional().describe('Include the public App Store rating and rating count, US storefront (default true). false = no outside call at all.'),
    },
    async ({ weeks, include_ratings }) => {
      const runtime = getRuntimeConfig();
      if (!runtime.userId || !isLaunchOwner(runtime.userId, process.env.MISSION_CONTROL_USER_ID)) {
        return toMcpResponse({ error: 'Launch numbers are only available to the launch owner' });
      }

      try {
        const data = await getLaunchMetrics(
          {
            supabase: createSupabaseAdminClient(),
            userId: runtime.userId,
            tokenExpires: readVercelAnalyticsConfig(process.env)?.tokenExpires ?? null,
            appId: process.env.ASC_APP_ID,
            fetchImpl: nativeFetch,
            now: new Date(),
          },
          { weeks, includeRatings: include_ratings ?? true }
        );
        return toMcpResponse(data);
      } catch {
        return toMcpResponse({ error: 'The launch numbers could not be read from Baseline right now. Try again in a minute.' });
      }
    }
  );

  return mcp;
}

// ---------------------------------------------------------------------------
// Next.js App Router handlers — POST for MCP messages, GET for SSE, DELETE for cleanup
// ---------------------------------------------------------------------------

const STATELESS_SESSION_ID = 'stateless';

async function runConfiguredMcpRequest(
  request: Request,
  runtimeConfig: McpRuntimeConfig
): Promise<Response> {
  return mcpRuntimeStorage.run(runtimeConfig, async () => {
    const mcp = createMcpServer();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => STATELESS_SESSION_ID,
      enableJsonResponse: true,
    });

    await mcp.connect(transport);

    // For non-initialize requests, pre-set the transport as initialized
    // so it accepts the session ID from the client. This allows stateless
    // per-request transports to work with session-aware clients.
    const body = request.method === 'GET' || request.method === 'HEAD'
      ? undefined
      : await request.text();
    const parsedBody = body ?? '';
    let parsed: unknown;
    try { parsed = JSON.parse(parsedBody); } catch { parsed = null; }
    const isInit = parsed && typeof parsed === 'object' && 'method' in parsed && (parsed as { method: string }).method === 'initialize';

    if (!isInit) {
      // Trick the transport into accepting this session by marking it initialized
      // and setting the expected session ID.
      (transport as unknown as { _initialized: boolean })._initialized = true;
      (transport as unknown as { sessionId: string }).sessionId = STATELESS_SESSION_ID;
    }

    // Re-create the request with the consumed body
    const reconstructedRequest = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body,
    });

    try {
      return await transport.handleRequest(reconstructedRequest);
    } finally {
      await mcp.close();
    }
  });
}

async function handleLegacyMcpRequest(request: Request): Promise<Response> {
  const authResult = authenticateLegacyMcp(request);
  if (authResult instanceof Response) {
    return authResult;
  }

  return runConfiguredMcpRequest(request, {
    mode: 'legacy',
    apiBaseUrl: new URL(request.url).origin,
    apiPathPrefix: '/api',
    canonicalAppUrl: getCanonicalAppUrl(new URL(request.url).origin),
    apiKey: authResult.apiKey,
    userId: authResult.userId,
  });
}

export async function handleMcpUpstreamRequest(
  request: Request,
  input: {
    bearerToken: string;
    userId: string;
  }
): Promise<Response> {
  return runConfiguredMcpRequest(request, {
    mode: 'oauth',
    apiBaseUrl: new URL(request.url).origin,
    apiPathPrefix: '/api/mcp-upstream',
    canonicalAppUrl: getCanonicalAppUrl(new URL(request.url).origin),
    bearerToken: input.bearerToken,
    userId: input.userId,
  });
}

function buildWwwAuthenticateHeader(request: Request): string {
  const origin = new URL(request.url).origin;
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
}

function applyProxyCors(response: Response, request: Request): Response {
  const origin = request.headers.get('origin');
  const allowedOrigin = getAllowedCorsOrigin(origin);
  const headers = new Headers(response.headers);
  applyCorsHeaders(headers, allowedOrigin);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function proxyPublicMcpRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.searchParams.has('key') || request.headers.has('x-mission-control-key')) {
    return applyProxyCors(new Response(JSON.stringify({ error: 'Legacy API key auth is disabled on the public MCP deployment' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': buildWwwAuthenticateHeader(request),
      },
    }), request);
  }

  const authHeader = request.headers.get('authorization');
  if (!authHeader?.toLowerCase().startsWith('bearer ')) {
    return applyProxyCors(new Response(JSON.stringify({ error: 'OAuth bearer token required' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': buildWwwAuthenticateHeader(request),
      },
    }), request);
  }

  const body = request.method === 'GET' || request.method === 'DELETE'
    ? undefined
    : await request.text();
  const upstreamUrl = `${getUpstreamApiUrl()}/api/mcp-upstream${url.search}`;
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('x-mission-control-key');

  console.info('[mcp-proxy] forwarding', {
    method: request.method,
    upstreamUrl,
    bodyLength: body?.length ?? 0,
  });

  let upstreamResponse: Response;
  try {
    upstreamResponse = await nativeFetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
    });
  } catch (err) {
    console.error('[mcp-proxy] upstream fetch error', err);
    return applyProxyCors(new Response(JSON.stringify({ error: 'Upstream fetch failed', message: String(err) }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    }), request);
  }

  const upstreamBody = await upstreamResponse.text();

  console.info('[mcp-proxy] upstream response', {
    status: upstreamResponse.status,
    bodyLength: upstreamBody.length,
  });

  // Build clean headers: strip hop-by-hop and encoding headers since we
  // consumed the body as text (which auto-decompresses).
  const responseHeaders = new Headers(upstreamResponse.headers);
  responseHeaders.delete('content-encoding');
  responseHeaders.delete('transfer-encoding');
  responseHeaders.delete('content-length');

  return applyProxyCors(new Response(upstreamBody, {
    status: upstreamResponse.status,
    headers: responseHeaders,
  }), request);
}

async function handleMcpRequest(request: Request): Promise<Response> {
  if (isMcpDeployment()) {
    return proxyPublicMcpRequest(request);
  }

  return handleLegacyMcpRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function GET(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function HEAD(): Promise<Response> {
  return new Response(null, {
    status: 200,
    headers: {
      'MCP-Protocol-Version': '2025-06-18',
    },
  });
}
