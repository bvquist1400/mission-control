import type { NextRequest } from "next/server";
import { craftBreakRead, craftWriteRoute } from "@/lib/craft/http";
/** Craft slice 1 (migration 084): The project's break time. See writeBreak and readBreak in src/lib/craft/write-service.ts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftWriteRoute(request, "break", (await params).projectId);
}
export async function GET(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return craftBreakRead(request, (await params).projectId);
}
