/**
 * Ravelry on the craft screen (Ravelry 1/4): the plain words the screen and the routes share. Client-safe: no
 * secrets, no server imports. Copy names Ravelry only as the site's name.
 */

/** Why a Ravelry call didn't happen or didn't work, as the routes report it (`reason`). */
export type RavelryFailure = "not_set_up" | "key" | "gone" | "busy" | "bad_request" | "bad_reply" | "not_yours" | "bad_link";

export const RAVELRY_WORDS: Record<RavelryFailure, string> = {
  not_set_up: "Ravelry isn't set up",
  key: "Ravelry didn't accept the key. Check it in Vercel.",
  gone: "That Ravelry project is gone. Link another?",
  busy: "Ravelry didn't answer. Nothing changed.",
  bad_request: "Ravelry refused the request. Nothing changed.",
  bad_reply: "Ravelry sent back something Baseline couldn't read. Nothing changed.",
  not_yours: "That's not one of your projects.",
  bad_link: "That isn't a Ravelry project link. It looks like ravelry.com/projects/<name>/<project>.",
};

/** A failure the person can simply try again (no queue, no auto retry: Retry sends the same thing once). */
export const ravelryRetryable = (reason: string | null | undefined) => reason === "busy" || reason === "unconfirmed";

/** Ravelry 2b: how long after an edit the screen itself asks for the send (the server's own turn comes first). */
export const EDIT_WAIT_MS = 35_000;
/** Ravelry 2b: why an edit is still here, by reason. */
export const EDIT_REASONS: Record<string, string> = {
  busy: "Ravelry didn't answer. Baseline tries again by itself while this page is open.",
  bad_reply: "Ravelry sent back something Baseline couldn't read. It tries again by itself while this page is open.",
  unconfirmed: "Sent, but Ravelry couldn't be read to check it. Baseline checks before it sends anything again.",
  key: "Ravelry didn't accept the key. Check it in Vercel.",
  gone: "That Ravelry project is gone. Link another.",
  not_yours: "That's not one of your projects.",
  bad_request: "Ravelry refused it, so nothing changed there.",
  bad_value: "It is too long for Ravelry.",
  not_applied: "Ravelry took it but shows no change.",
  copy_failed: "Baseline couldn't save a copy of the Ravelry project first, so nothing was sent.",
  send_first: "A progress send isn't checked yet. Open Send and tap Check again.",
};

/** Ravelry 2b: the private notes changed, and which words there are Baseline's can't be told: nothing is replaced and nothing is added twice. */
export const EDIT_LOST = "Baseline can't tell which of these words on Ravelry are its own, so it adds and removes nothing. Put the notes right on ravelry.com, then tap Keep Ravelry's. Your next note goes as usual.";

/** Small print on the Send sheet (plan §1). */
export const SEND_SMALL_PRINT = "Only the progress bar (and status if you pick one) changes. Your Ravelry notes, yarn and photos are not touched.";

/** The yarn rows an import makes carry this role, so "Import again" replaces only them and hand-typed yarn stays. */
export const RAVELRY_YARN_ROLE = "From Ravelry";

/** The status choices on the Send sheet. "keep" sends no status at all. */
export type RavelryStatusChoice = "keep" | "in_progress" | "finished";
export const RAVELRY_STATUS_NAMES: Record<Exclude<RavelryStatusChoice, "keep">, string> = { in_progress: "In progress", finished: "Finished" };

/** "Pattern: One Row Handspun Scarf · Stephanie Pearl-McPhee" → { name, designer }. */
export function patternTitleParts(title: string): { name: string; designer: string | null } {
  const body = title.replace(/^Pattern:\s*/, "");
  const at = body.lastIndexOf(" · ");
  return at > 0 ? { name: body.slice(0, at), designer: body.slice(at + 3) } : { name: body, designer: null };
}
