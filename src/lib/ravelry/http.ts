/**
 * Ravelry 1/4: the three routes under /api/craft/[projectId]/ravelry. Order on every request: sign-in
 * (requireAuthenticatedRoute), the project id, then the Ravelry gate (key configured, the caller is RAVELRY_OWNER_ID,
 * signed in through the browser: machine keys and assistants never reach Ravelry) BEFORE any database read or outgoing
 * call; then the craft project; then Ravelry. Replies are `no-store` and CORS-wrapped like every craft route.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedRoute } from "@/lib/supabase/route-auth";
import { isPostgrestNotFound } from "@/lib/supabase/errors";
import { withCorsHeaders } from "@/lib/cors";
import { ravelryGate, ravelryReadGate, type RavelryConfig } from "@/lib/ravelry/config";
import { createRavelryClient, RavelryError, type RavelryClient } from "@/lib/ravelry/client";
import { RavelryRefusal, refusalFor } from "@/lib/ravelry/service";
import { ravelryRead } from "@/lib/ravelry/read";
import { RAVELRY_WORDS } from "@/lib/ravelry/words";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RavelryRouteContext {
  supabase: SupabaseClient<Database>; userId: string; projectId: string; config: RavelryConfig; client: RavelryClient; request: NextRequest;
}

/** Tests swap the fetch Ravelry calls go through (never the network in tests). */
let fetcher: typeof fetch | null = null;
export function setRavelryFetchForTests(next: typeof fetch | null) { fetcher = next; }
export const ravelryFetch = () => fetcher ?? fetch;

export async function ravelryRoute(request: NextRequest, projectIdRaw: string, handler: (ctx: RavelryRouteContext) => Promise<{ body: unknown; status?: number }>) {
  const json = (body: unknown, status: number) => withCorsHeaders(NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } }), request);
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) return auth.response as Response;
    if (!UUID.test(projectIdRaw)) return json({ error: "projectId must be a UUID" }, 400);
    const gate = ravelryGate(auth.context.userId, auth.context.authSource);
    if (!gate.ok) return json({ error: RAVELRY_WORDS.not_set_up, reason: "not_set_up" }, 503);
    const client = createRavelryClient(gate.config, fetcher ?? fetch);
    const reply = await handler({ supabase: auth.context.supabase as SupabaseClient<Database>, userId: auth.context.userId, projectId: projectIdRaw.toLowerCase(), config: gate.config, client, request });
    return json(reply.body, reply.status ?? 200);
  } catch (error) {
    if (error instanceof RavelryError) error = refusalFor(error);
    if (error instanceof RavelryRefusal) return json({ error: error.message, reason: error.reason, ...error.extra }, error.status);
    if (isPostgrestNotFound(error as { code: string } | null)) return json({ error: "Craft project not found" }, 404);
    // Never the error object itself: it could carry a request. Its name and code only.
    console.error("Ravelry route failed:", (error as { name?: string })?.name ?? "error", (error as { code?: string })?.code ?? "");
    return json({ error: "Internal server error" }, 500);
  }
}

/** Body as JSON or a 400. */
export async function jsonBody(request: NextRequest): Promise<unknown> {
  try { return await request.json(); } catch { throw new RavelryRefusal(400, "bad_body", "Body must be JSON"); }
}

/**
 * Ravelry 2a: GET /api/ravelry/<what>[/<ref>] for the AI assistant's read tools (reached through the MCP upstream
 * router). Order: sign-in, then `ravelryReadGate` (the MCP's OAuth path, RAVELRY_OWNER_ID, key configured) before
 * anything else; these routes read no Baseline table and only GET from Ravelry. Every refusal of the gate is the same
 * 503 "isn't set up", whatever failed.
 */
export async function ravelryReadRoute(request: NextRequest, path: string[]) {
  const json = (body: unknown, status: number) => withCorsHeaders(NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } }), request);
  try {
    const auth = await requireAuthenticatedRoute(request);
    if (auth.response || !auth.context) return auth.response as Response;
    const gate = ravelryReadGate(auth.context.userId, auth.context.authSource);
    if (!gate.ok) return json({ error: RAVELRY_WORDS.not_set_up, reason: "not_set_up" }, 503);
    const client = createRavelryClient(gate.config, fetcher ?? fetch);
    return json(await ravelryRead(gate.config, client, path, request.nextUrl.searchParams), 200);
  } catch (error) {
    if (error instanceof RavelryRefusal) return json({ error: error.message, reason: error.reason, ...error.extra }, error.status);
    console.error("Ravelry read failed:", (error as { name?: string })?.name ?? "error", (error as { code?: string })?.code ?? "");
    return json({ error: "Internal server error" }, 500);
  }
}
