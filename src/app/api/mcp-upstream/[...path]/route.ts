import { NextRequest, NextResponse } from 'next/server';
import { getRequiredScopesForPath } from '@/lib/mcp/upstream-scopes';
import * as applicationsRoute from '@/app/api/applications/route';
import * as applicationRoute from '@/app/api/applications/[id]/route';
import * as applicationCopyUpdateRoute from '@/app/api/applications/[id]/copy-update/route';
import * as applicationHealthRoute from '@/app/api/applications/health-scores/route';
import * as briefingRoute from '@/app/api/briefing/route';
import * as briefingDigestRoute from '@/app/api/briefing/digest/route';
import * as briefingRenderRoute from '@/app/api/briefing/render/route';
import * as briefingNarrativeRoute from '@/app/api/briefing/narrative/route';
import * as briefingWeeklyReviewRoute from '@/app/api/briefing/weekly-review/route';
import * as briefsRoute from '@/app/api/briefs/route';
import * as briefRoute from '@/app/api/briefs/[code]/route';
import * as briefStatusRoute from '@/app/api/briefs/status/route';
import * as notesRoute from '@/app/api/notes/route';
import * as noteMeetingRoute from '@/app/api/notes/meeting/route';
import * as noteRoute from '@/app/api/notes/[id]/route';
import * as noteArchiveRoute from '@/app/api/notes/[id]/archive/route';
import * as noteLinksRoute from '@/app/api/notes/[id]/links/route';
import * as noteLinksUnlinkRoute from '@/app/api/notes/[id]/links/unlink/route';
import * as noteTasksRoute from '@/app/api/notes/[id]/tasks/route';
import * as noteCreateTaskRoute from '@/app/api/notes/[id]/tasks/create/route';
import * as noteDecisionsRoute from '@/app/api/notes/[id]/decisions/route';
import * as noteDecisionRoute from '@/app/api/notes/[id]/decisions/[decisionId]/route';
import * as commitmentsRoute from '@/app/api/commitments/route';
import * as commitmentRoute from '@/app/api/commitments/[id]/route';
import * as focusRoute from '@/app/api/focus/route';
import * as focusItemRoute from '@/app/api/focus/[id]/route';
import * as focusClearRoute from '@/app/api/focus/clear/route';
import * as calendarRoute from '@/app/api/calendar/route';
import * as intelligenceArtifactsRoute from '@/app/api/intelligence/artifacts/route';
import * as intelligenceArtifactStatusRoute from '@/app/api/intelligence/artifacts/[id]/status/route';
import * as intelligenceArtifactApplyRoute from '@/app/api/intelligence/artifacts/[id]/apply/route';
import * as plannerPlanRoute from '@/app/api/planner/plan/route';
import * as plannerSyncTodayRoute from '@/app/api/planner/sync-today/route';
import * as projectsRoute from '@/app/api/projects/route';
import * as projectRoute from '@/app/api/projects/[id]/route';
import * as projectSectionsRoute from '@/app/api/projects/[id]/sections/route';
import * as projectForecastRoute from '@/app/api/projects/[id]/forecast/route';
import * as paceRatesRoute from '@/app/api/pace-rates/route';
import * as workSessionsRoute from '@/app/api/work-sessions/route';
import * as workSessionRoute from '@/app/api/work-sessions/[id]/route';
import * as craftSetupRoute from '@/app/api/craft/setup/[projectId]/route';
import * as craftResetRoute from '@/app/api/craft/[projectId]/reset/route';
import * as craftGearRoute from '@/app/api/craft/[projectId]/gear/route';
import * as craftGearPreviewRoute from '@/app/api/craft/[projectId]/gear/preview/route';
import * as ravelryReadRoute from '@/app/api/ravelry/[...path]/route';
import * as sectionRoute from '@/app/api/sections/[id]/route';
import * as sprintsRoute from '@/app/api/sprints/route';
import * as sprintRoute from '@/app/api/sprints/[id]/route';
import * as stakeholdersRoute from '@/app/api/stakeholders/route';
import * as stakeholderRoute from '@/app/api/stakeholders/[id]/route';
import * as stakeholderCommitmentsRoute from '@/app/api/stakeholders/[id]/commitments/route';
import * as tasksRoute from '@/app/api/tasks/route';
import * as taskExternalLookupRoute from '@/app/api/tasks/lookup-external/route';
import * as taskRoute from '@/app/api/tasks/[id]/route';
import * as taskCommentsRoute from '@/app/api/tasks/[id]/comments/route';
import * as taskChecklistRoute from '@/app/api/tasks/[id]/checklist/route';
import * as taskDependenciesRoute from '@/app/api/tasks/[id]/dependencies/route';
import * as taskDependencyRoute from '@/app/api/tasks/[id]/dependencies/[dep_id]/route';
import * as taskRecurrenceRoute from '@/app/api/tasks/[id]/recur/route';
import * as taskDateCascadeRoute from '@/app/api/tasks/[id]/date-cascade/route';
import * as taskParkRoute from '@/app/api/tasks/park/[id]/route';
import * as parkedTasksRoute from '@/app/api/tasks/parked/route';
import * as recurringTasksRoute from '@/app/api/tasks/recurring/route';
import * as generateRecurringRoute from '@/app/api/tasks/generate-recurring/route';
import { requireMcpOauthRoute } from '@/lib/mcp/oauth';
import { writeInternalAuthContext } from '@/lib/supabase/internal-auth';

// Ravelry 2b: a needles edit made by an assistant goes to Ravelry behind its reply, after a quiet moment (edits-later.ts).
export const maxDuration = 90;

type StaticHandler = ((request: NextRequest) => Promise<Response>) | undefined;
type DynamicHandler<TParams extends Record<string, string> = { id: string }> =
  ((request: NextRequest, context: { params: Promise<TParams> }) => Promise<Response>) | undefined;

function methodNotAllowed(): NextResponse {
  return NextResponse.json({ error: 'Method not allowed' }, { status: 405 });
}

async function invokeStatic(handler: StaticHandler, request: NextRequest): Promise<Response> {
  if (!handler) {
    return methodNotAllowed();
  }

  return handler(request);
}

async function invokeDynamic<TParams extends Record<string, string>>(
  handler: DynamicHandler<TParams>,
  request: NextRequest,
  params: TParams
): Promise<Response> {
  if (!handler) {
    return methodNotAllowed();
  }

  return handler(request, { params: Promise.resolve(params) });
}

function normalizeSegments(input: string[] | undefined): string[] {
  return (input || []).filter(Boolean);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> }
) {
  return handleRequest(request, params);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> }
) {
  return handleRequest(request, params);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> }
) {
  return handleRequest(request, params);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> }
) {
  return handleRequest(request, params);
}

async function handleRequest(
  request: NextRequest,
  paramsPromise: Promise<{ path?: string[] }>
): Promise<Response> {
  const segments = normalizeSegments((await paramsPromise).path);
  const auth = await requireMcpOauthRoute(request, getRequiredScopesForPath(segments, request.method));
  if (auth.response || !auth.context) {
    return auth.response as Response;
  }

  const requestWithContext = writeInternalAuthContext(request, auth.context);

  if (segments.length === 0) {
    return NextResponse.json({ error: 'Upstream path required' }, { status: 404 });
  }

  if (segments[0] === 'briefing' && segments.length === 1) {
    return invokeStatic(briefingRoute.GET, requestWithContext);
  }

  if (segments[0] === 'briefing' && segments[1] === 'digest' && segments.length === 2) {
    return invokeStatic(briefingDigestRoute.GET, requestWithContext);
  }

  if (segments[0] === 'briefing' && segments[1] === 'render' && segments.length === 2) {
    return invokeStatic(briefingRenderRoute.GET, requestWithContext);
  }

  if (segments[0] === 'briefing' && segments[1] === 'weekly-review' && segments.length === 2) {
    return invokeStatic(briefingWeeklyReviewRoute.GET, requestWithContext);
  }

  if (segments[0] === 'briefing' && segments[1] === 'narrative' && segments.length === 2) {
    return invokeStatic(briefingNarrativeRoute.POST, requestWithContext);
  }

  if (segments[0] === 'briefs' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(briefsRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(briefsRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'briefs' && segments[1] === 'status' && segments.length === 2) {
    if (request.method === 'GET') return invokeStatic(briefStatusRoute.GET, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'briefs' && segments[1] && segments.length === 2) {
    if (request.method === 'GET') return invokeDynamic(briefRoute.GET, requestWithContext, { code: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(briefRoute.PATCH, requestWithContext, { code: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(notesRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(notesRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] === 'meeting' && segments.length === 2) {
    if (request.method === 'POST') return invokeStatic(noteMeetingRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments.length === 2) {
    if (request.method === 'GET') return invokeDynamic(noteRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(noteRoute.PATCH, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments[2] === 'archive' && segments.length === 3) {
    if (request.method === 'POST') return invokeDynamic(noteArchiveRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments[2] === 'links' && segments.length === 3) {
    if (request.method === 'POST') return invokeDynamic(noteLinksRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments[2] === 'links' && segments[3] === 'unlink' && segments.length === 4) {
    if (request.method === 'POST') return invokeDynamic(noteLinksUnlinkRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments[2] === 'tasks' && segments.length === 3) {
    if (request.method === 'POST') return invokeDynamic(noteTasksRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments[2] === 'tasks' && segments[3] === 'create' && segments.length === 4) {
    if (request.method === 'POST') return invokeDynamic(noteCreateTaskRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments[2] === 'decisions' && segments.length === 3) {
    if (request.method === 'POST') return invokeDynamic(noteDecisionsRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'notes' && segments[1] && segments[2] === 'decisions' && segments[3] && segments.length === 4) {
    if (request.method === 'PATCH') {
      return invokeDynamic(noteDecisionRoute.PATCH, requestWithContext, {
        id: segments[1],
        decisionId: segments[3],
      });
    }
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(tasksRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(tasksRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] === 'lookup-external' && segments.length === 2) {
    if (request.method === 'POST') return invokeStatic(taskExternalLookupRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] === 'parked' && segments.length === 2) {
    return invokeStatic(parkedTasksRoute.GET, requestWithContext);
  }

  if (segments[0] === 'tasks' && segments[1] === 'recurring' && segments.length === 2) {
    return invokeStatic(recurringTasksRoute.GET, requestWithContext);
  }

  if (segments[0] === 'tasks' && segments[1] === 'generate-recurring' && segments.length === 2) {
    if (request.method === 'GET') return invokeStatic(generateRecurringRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(generateRecurringRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] === 'park' && segments[2] && segments.length === 3) {
    return invokeDynamic(taskParkRoute.POST, requestWithContext, { id: segments[2] });
  }

  if (segments[0] === 'tasks' && segments[1] && segments[2] === 'comments' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(taskCommentsRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'POST') return invokeDynamic(taskCommentsRoute.POST, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(taskCommentsRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(taskCommentsRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] && segments[2] === 'checklist' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(taskChecklistRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'POST') return invokeDynamic(taskChecklistRoute.POST, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(taskChecklistRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(taskChecklistRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] && segments[2] === 'dependencies' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(taskDependenciesRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'POST') return invokeDynamic(taskDependenciesRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] && segments[2] === 'dependencies' && segments[3] && segments.length === 4) {
    if (request.method === 'DELETE') {
      return invokeDynamic(taskDependencyRoute.DELETE, requestWithContext, { id: segments[1], dep_id: segments[3] });
    }
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] && segments[2] === 'date-cascade' && segments.length === 3) {
    if (request.method === 'POST') return invokeDynamic(taskDateCascadeRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] && segments[2] === 'recur' && segments.length === 3) {
    if (request.method === 'POST') return invokeDynamic(taskRecurrenceRoute.POST, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(taskRecurrenceRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'tasks' && segments[1] && segments.length === 2) {
    if (request.method === 'GET') return invokeDynamic(taskRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(taskRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(taskRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'applications' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(applicationsRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(applicationsRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'applications' && segments[1] === 'health-scores' && segments.length === 2) {
    return invokeStatic(applicationHealthRoute.GET, requestWithContext);
  }

  if (segments[0] === 'applications' && segments[1] && segments.length === 2) {
    if (request.method === 'GET') return invokeDynamic(applicationRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(applicationRoute.PATCH, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'applications' && segments[1] && segments[2] === 'copy-update' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(applicationCopyUpdateRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'POST') return invokeDynamic(applicationCopyUpdateRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'projects' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(projectsRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(projectsRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'projects' && segments[1] && segments[2] === 'sections' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(projectSectionsRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'POST') return invokeDynamic(projectSectionsRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'projects' && segments[1] && segments[2] === 'forecast' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(projectForecastRoute.GET, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'work-sessions' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(workSessionsRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(workSessionsRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'work-sessions' && segments[1] && segments.length === 2) {
    if (request.method === 'PATCH') return invokeDynamic(workSessionRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(workSessionRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  // Craft S4 (075): MCP craft_setup and craft_reset (preview = GET, commit = POST), the screen's own routes.
  if (segments[0] === 'craft' && segments[1] === 'setup' && segments[2] && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(craftSetupRoute.GET, requestWithContext, { projectId: segments[2] });
    if (request.method === 'POST') return invokeDynamic(craftSetupRoute.POST, requestWithContext, { projectId: segments[2] });
    return methodNotAllowed();
  }

  if (segments[0] === 'craft' && segments[1] && segments[2] === 'reset' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(craftResetRoute.GET, requestWithContext, { projectId: segments[1] });
    if (request.method === 'POST') return invokeDynamic(craftResetRoute.POST, requestWithContext, { projectId: segments[1] });
    return methodNotAllowed();
  }

  // Ravelry 2a: the needles line and yarn rows (read, preview, commit), the screen's own routes.
  if (segments[0] === 'craft' && segments[1] && segments[2] === 'gear' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(craftGearRoute.GET, requestWithContext, { projectId: segments[1] });
    if (request.method === 'POST') return invokeDynamic(craftGearRoute.POST, requestWithContext, { projectId: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'craft' && segments[1] && segments[2] === 'gear' && segments[3] === 'preview' && segments.length === 4) {
    if (request.method === 'POST') return invokeDynamic(craftGearPreviewRoute.POST, requestWithContext, { projectId: segments[1] });
    return methodNotAllowed();
  }

  // Ravelry 2a: the AI assistant's Ravelry reads. GET only; ravelryReadGate inside opens only for this path's
  // OAuth context (authSource mcp_oauth) and RAVELRY_OWNER_ID.
  if (segments[0] === 'ravelry' && segments.length >= 2 && segments.length <= 3) {
    if (request.method === 'GET') return ravelryReadRoute.GET(requestWithContext, { params: Promise.resolve({ path: segments.slice(1) }) });
    return methodNotAllowed();
  }

  if (segments[0] === 'pace-rates' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(paceRatesRoute.GET, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'projects' && segments[1] && segments.length === 2) {
    if (request.method === 'GET') return invokeDynamic(projectRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(projectRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(projectRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'sections' && segments[1] && segments.length === 2) {
    if (request.method === 'PATCH') return invokeDynamic(sectionRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(sectionRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'sprints' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(sprintsRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(sprintsRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'sprints' && segments[1] && segments.length === 2) {
    if (request.method === 'GET') return invokeDynamic(sprintRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(sprintRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(sprintRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'stakeholders' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(stakeholdersRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(stakeholdersRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'stakeholders' && segments[1] && segments[2] === 'commitments' && segments.length === 3) {
    if (request.method === 'GET') return invokeDynamic(stakeholderCommitmentsRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'POST') return invokeDynamic(stakeholderCommitmentsRoute.POST, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'stakeholders' && segments[1] && segments.length === 2) {
    if (request.method === 'GET') return invokeDynamic(stakeholderRoute.GET, requestWithContext, { id: segments[1] });
    if (request.method === 'PATCH') return invokeDynamic(stakeholderRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(stakeholderRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'commitments' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(commitmentsRoute.GET, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'commitments' && segments[1] && segments.length === 2) {
    if (request.method === 'PATCH') return invokeDynamic(commitmentRoute.PATCH, requestWithContext, { id: segments[1] });
    if (request.method === 'DELETE') return invokeDynamic(commitmentRoute.DELETE, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'focus' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(focusRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(focusRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'focus' && segments[1] === 'clear' && segments.length === 2) {
    return invokeStatic(focusClearRoute.POST, requestWithContext);
  }

  if (segments[0] === 'focus' && segments[1] && segments.length === 2) {
    if (request.method === 'PATCH') return invokeDynamic(focusItemRoute.PATCH, requestWithContext, { id: segments[1] });
    return methodNotAllowed();
  }

  if (segments[0] === 'calendar' && segments.length === 1) {
    if (request.method === 'GET') return invokeStatic(calendarRoute.GET, requestWithContext);
    if (request.method === 'PATCH') return invokeStatic(calendarRoute.PATCH, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'intelligence' && segments[1] === 'artifacts' && segments.length === 2) {
    if (request.method === 'GET') return invokeStatic(intelligenceArtifactsRoute.GET, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'intelligence' && segments[1] === 'artifacts' && segments[2] && segments[3] === 'status' && segments.length === 4) {
    if (request.method === 'POST') return invokeDynamic(intelligenceArtifactStatusRoute.POST, requestWithContext, { id: segments[2] });
    return methodNotAllowed();
  }

  if (segments[0] === 'intelligence' && segments[1] === 'artifacts' && segments[2] && segments[3] === 'apply' && segments.length === 4) {
    if (request.method === 'POST') return invokeDynamic(intelligenceArtifactApplyRoute.POST, requestWithContext, { id: segments[2] });
    return methodNotAllowed();
  }

  if (segments[0] === 'planner' && segments[1] === 'plan' && segments.length === 2) {
    if (request.method === 'GET') return invokeStatic(plannerPlanRoute.GET, requestWithContext);
    if (request.method === 'POST') return invokeStatic(plannerPlanRoute.POST, requestWithContext);
    return methodNotAllowed();
  }

  if (segments[0] === 'planner' && segments[1] === 'sync-today' && segments.length === 2) {
    return invokeStatic(plannerSyncTodayRoute.POST, requestWithContext);
  }

  return NextResponse.json({ error: 'Not found' }, { status: 404 });
}
