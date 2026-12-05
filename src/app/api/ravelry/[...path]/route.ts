import type { NextRequest } from "next/server";
import { ravelryReadRoute } from "@/lib/ravelry/http";
type Context = { params: Promise<{ path: string[] }> };
/**
 * Ravelry 2a: the AI assistant's reads (GET only): patterns (search) / patterns/<id>, projects / projects/<id or
 * permalink>, stash / stash/<id or permalink>, needles, queue, favorites. Behind ravelryReadGate (MCP sign-in, the
 * owner only); nothing here writes, to Baseline or to Ravelry.
 */
export async function GET(request: NextRequest, { params }: Context) {
  return ravelryReadRoute(request, (await params).path ?? []);
}
