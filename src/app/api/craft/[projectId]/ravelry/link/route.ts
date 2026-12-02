import type { NextRequest } from "next/server";
import { jsonBody, ravelryRoute } from "@/lib/ravelry/http";
import { linkAndImport, previewLink, unlinkRavelry } from "@/lib/ravelry/service";
type Context = { params: Promise<{ projectId: string }> };
/** Ravelry 1/4: the import preview (?ravelry_id= or ?url=, &part_id=). Reads Ravelry, writes nothing. */
export async function GET(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, config, client, request: req }) => {
    const q = req.nextUrl.searchParams;
    return { body: await previewLink(supabase, userId, projectId, config, client, { ravelry_id: q.get("ravelry_id"), url: q.get("url"), part_id: q.get("part_id") }) };
  });
}
/** Link and import, or Import again: { ravelry_id | url, part_id, gear: "keep" | "ravelry" }. */
export async function POST(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, config, client, request: req }) =>
    ({ body: await linkAndImport(supabase, userId, projectId, config, client, await jsonBody(req)) }));
}
/** Unlink: { part_id }. Removes the Ravelry links of that scope; imported yarn and the needles line stay. */
export async function DELETE(request: NextRequest, { params }: Context) {
  return ravelryRoute(request, (await params).projectId, async ({ supabase, userId, projectId, request: req }) =>
    ({ body: await unlinkRavelry(supabase, userId, projectId, await jsonBody(req)) }));
}
