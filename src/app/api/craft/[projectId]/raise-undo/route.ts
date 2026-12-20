import type { NextRequest } from "next/server";
import { craftWriteRoute } from "@/lib/craft/http";
/** Craft slice 1 (migration 084): Undo of the most recent raise — preview and commit. See writeRaiseUndo in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "raise_undo", (await params).projectId);
}
