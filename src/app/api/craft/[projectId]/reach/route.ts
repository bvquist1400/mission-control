import type { NextRequest } from "next/server";
import { craftWriteRoute } from "@/lib/craft/http";
/** Craft interim fix (migration 083): Mark reached — preview, commit, undo. See writeReach in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "reach", (await params).projectId);
}
