/**
 * Ravelry 2b: after an edit is saved and answered, wait until it has been quiet for a while, then send what is waiting.
 * Runs behind the reply (Next's `after`), so an edit is never held up or failed by Ravelry; whatever goes wrong here, the
 * edit stays marked as waiting in the database and the craft page sends it the next time it is open.
 */
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase.generated";
import { ravelryEditGate } from "@/lib/ravelry/config";
import { createRavelryClient } from "@/lib/ravelry/client";
import { editRows } from "@/lib/ravelry/edits-view";
import { QUIET_MS, runRavelryEdits } from "@/lib/ravelry/edits";
import { ravelryFetch } from "@/lib/ravelry/http";

/** The database's clock and this server's may differ a little; the wait is over when the edit is this much short of quiet. */
const SLACK_MS = 3_000;
let schedule: (work: () => Promise<void>) => void = after;
let quiet = QUIET_MS;
export function setLaterForTests(next: ((work: () => Promise<void>) => void) | null, quietMs = QUIET_MS) { schedule = next ?? after; quiet = quietMs; }

export function sendEditsLater(auth: { supabase: SupabaseClient; userId: string; authSource: string }, projectId: string): void {
  const gate = ravelryEditGate(auth.userId, auth.authSource);
  if (!gate.ok) return;
  const supabase = auth.supabase as SupabaseClient<Database>;
  try {
    schedule(async () => {
      try {
        if (!(await editRows(supabase, auth.userId, projectId))?.some((row) => row.state === "waiting")) return;
        await new Promise((resolve) => setTimeout(resolve, quiet));
        // A newer edit has its own turn: this one then finds it too fresh and leaves both to it.
        await runRavelryEdits({ supabase, userId: auth.userId, projectId, config: gate.config, client: createRavelryClient(gate.config, ravelryFetch()), now: Date.now }, { quietMs: Math.max(0, quiet - SLACK_MS) });
      } catch (error) {
        console.error("Ravelry edits: the send after an edit failed:", (error as { name?: string })?.name ?? "error", (error as { code?: string })?.code ?? "");
      }
    });
  } catch (error) {
    console.error("Ravelry edits: no send was planned after an edit:", (error as { name?: string })?.name ?? "error");
  }
}
