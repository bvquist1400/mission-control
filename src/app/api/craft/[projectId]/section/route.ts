import type { NextRequest } from "next/server";
import { craftWriteRoute } from "@/lib/craft/http";
/** Craft slice 1 (migration 084): a section's structure — read, preview, commit (the craft_section MCP tool). See writeSection in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "section", (await params).projectId);
}
