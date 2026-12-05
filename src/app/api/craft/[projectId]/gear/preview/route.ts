import type { NextRequest } from "next/server";
import { craftGearRoute } from "@/lib/craft/http";
type Context = { params: Promise<{ projectId: string }> };
/** Ravelry 2a: preview one needles/yarn change: { change } → { token, summary, before }. Writes nothing. */
export async function POST(request: NextRequest, { params }: Context) {
  return craftGearRoute(request, "preview", (await params).projectId);
}
