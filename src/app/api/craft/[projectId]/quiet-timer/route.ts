import type { NextRequest } from "next/server";
import { craftWriteRoute } from "@/lib/craft/http";
/** Craft slice 2 (migration 085): the quiet timer (start, pause, settle). See writeQuietTimer in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "quiet_timer", (await params).projectId);
}
