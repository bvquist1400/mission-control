import type { NextRequest } from "next/server";
import { jsonBody, ravelryRoute } from "@/lib/ravelry/http";
import { sendPreview, sendProgress } from "@/lib/ravelry/service";
type Context = { params: Promise<{ projectId: string }> };
/** Ravelry 1/4: what Ravelry shows now and what Baseline would send (?part_id=). Reads Ravelry, writes nothing. */
export async function GET(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, config, client, request: req }) =>
    ({ body: await sendPreview(supabase, userId, projectId, config, client, { part_id: req.nextUrl.searchParams.get("part_id") }) }));
}
/** Send progress: { part_id, expected_percent, status: keep | in_progress | finished, confirm_lower?, key? }. Only on a tap. */
export async function POST(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, config, client, request: req }) =>
    ({ body: await sendProgress(supabase, userId, projectId, config, client, await jsonBody(req)) }));
}
