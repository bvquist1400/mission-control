import type { NextRequest } from "next/server";
import { jsonBody, ravelryRoute } from "@/lib/ravelry/http";
import { ravelryEditsAction, ravelrySizes } from "@/lib/ravelry/edits";
type Context = { params: Promise<{ projectId: string }> };
/** One run is up to five Ravelry calls (10 s each) and the copy; the limit is set here, like Send's. */
export const maxDuration = 90;
/** Ravelry 2b: Ravelry's own needle or hook sizes, for picking the size of words Baseline couldn't read. */
export async function GET(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, client }) => {
    const { data, error } = await supabase.from("craft_projects").select("craft").eq("user_id", userId).eq("project_id", projectId).single();
    if (error) throw error;
    return { body: { sizes: (await ravelrySizes(client, data.craft)).map(({ id, text }) => ({ id, text })) } };
  });
}
/** Send what is waiting, or answer what Baseline asked: see ravelryEditsAction. */
export async function POST(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, config, client, request: req }) =>
    ({ body: await ravelryEditsAction({ supabase, userId, projectId, config, client, now: Date.now }, await jsonBody(req)) }));
}
