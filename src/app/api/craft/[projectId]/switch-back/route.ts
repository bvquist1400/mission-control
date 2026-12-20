import type { NextRequest } from "next/server";
import { craftWriteRoute } from "@/lib/craft/http";
/** Craft slice 1 (migration 084): Switch back to listed rounds… — preview, commit, undo. See writeSwitchBack in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "switch_back", (await params).projectId);
}
