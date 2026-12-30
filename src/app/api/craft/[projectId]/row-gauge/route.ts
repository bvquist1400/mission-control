import type { NextRequest } from "next/server";
import { craftWriteRoute } from "@/lib/craft/http";
/** Ravelry 2b: the edit is answered at once; its send to Ravelry runs behind the reply, after a quiet moment. */
export const maxDuration = 90;
/** Craft slice 2 (migration 085): the project's row gauge. See writeRowGauge in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "row_gauge", (await params).projectId);
}
