import type { NextRequest } from "next/server";
import { craftWriteRoute } from "@/lib/craft/http";
/** Craft slice 1 (migration 084): Add back the minutes the timer cut, and its Undo. See writeAddBack in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "add_back", (await params).projectId);
}
