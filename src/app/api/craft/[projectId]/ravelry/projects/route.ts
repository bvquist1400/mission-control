import type { NextRequest } from "next/server";
import { ravelryRoute } from "@/lib/ravelry/http";
import { listRavelryProjects } from "@/lib/ravelry/service";
type Context = { params: Promise<{ projectId: string }> };
/** Ravelry 1/4: his Ravelry projects for the link sheet, newest first (cached 10 min). Only the key's owner. */
export async function GET(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, config, client }) => {
    const { error } = await supabase.from("craft_projects").select("project_id").eq("user_id", userId).eq("project_id", projectId).single();
    if (error) throw error;
    return { body: { projects: await listRavelryProjects(config, client) } };
  });
}
