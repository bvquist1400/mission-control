import type { NextRequest } from "next/server";
import { craftGearRoute } from "@/lib/craft/http";
/** Ravelry 2b: the edit is answered at once; its send to Ravelry runs behind the reply, after a quiet moment. */
export const maxDuration = 90;
type Context = { params: Promise<{ projectId: string }> };
/** Ravelry 2a: the needles line and the yarn rows (typed and From Ravelry), with row ids. */
export async function GET(request: NextRequest, { params }: Context) {
  return craftGearRoute(request, "read", (await params).projectId);
}
/** Commit: { change, token } from the preview; 409 "changed" when anything changed since it (or the token was used). */
export async function POST(request: NextRequest, { params }: Context) {
  return craftGearRoute(request, "commit", (await params).projectId);
}
