/**
 * Craft slice 2: the screen's side of the quiet timer (085's craft_timer_quiet, POST /api/craft/[id]/quiet-timer).
 * Pure and browser-safe: the caller gives it `post`, so the rules below are tested without a browser.
 *
 * Why it has rules: a call that saved a sitting answers a repeat of its key with that sitting, but a call that saved
 * nothing is only recognised by the timer's state. An old pause sent again after a newer start would therefore pause
 * the new sitting. So:
 *  - every tap has a fresh one-time key, and a retry sends the same key and the same body;
 *  - only the latest call can be sent again, and only while it is unanswered; a newer tap drops the older one for good;
 *  - calls go out one at a time, in the order they were made;
 *  - pause names the timer version the screen showed: a sitting changed since on another screen answers 'stale' and
 *    changes nothing. (Versions start again at 1 with each new sitting, so this alone doesn't tell an old pause from a
 *    new one: the rules above do.)
 */
export type QuietAction = "start" | "pause" | "settle";
export interface QuietBody { action: QuietAction; client_key: string; part_id?: string; expected_version?: number }
export interface QuietReply { ok: boolean; status: number | null; reason?: string | null }
/** What came of a call, and which call it was (a settle can send an unanswered tap again). `superseded`: nothing was sent, because a newer call has been made since. */
export type QuietOutcome<R extends QuietReply> = { state: "answered" | "unanswered"; action: QuietAction; reply: R } | { state: "superseded"; action: QuietAction; reply: null };

/** No answer (the connection dropped), the server failing, or "the timer was busy": the same call may be sent again. */
export const quietUnanswered = (reply: QuietReply): boolean =>
  !reply.ok && (reply.status === null || reply.status >= 500 || (reply.status === 409 && reply.reason === "busy"));

export function createQuietTimer<R extends QuietReply>(post: (body: QuietBody) => Promise<R>, makeKey: () => string) {
  let latest = 0;
  let unanswered: { call: number; body: QuietBody } | null = null;
  /** A tap on its way: its reply brings the timer, so a settle at that moment has nothing to add (and never outranks it). */
  let tapsOut = 0;
  let line: Promise<unknown> = Promise.resolve();

  async function deliver(call: number, body: QuietBody): Promise<QuietOutcome<R>> {
    if (call !== latest) return { state: "superseded", action: body.action, reply: null };
    const tap = body.action !== "settle";
    if (tap) tapsOut++;
    let reply: R;
    try { reply = await post(body); } finally { if (tap) tapsOut--; }
    const open = quietUnanswered(reply);
    if (call === latest) unanswered = open ? { call, body } : null;
    return { state: open ? "unanswered" : "answered", action: body.action, reply };
  }
  function queue(call: number, body: QuietBody): Promise<QuietOutcome<R>> {
    const turn = line.then(() => deliver(call, body));
    line = turn.catch(() => undefined);
    return turn;
  }
  function begin(action: QuietAction, place: { part_id?: string | null; expected_version?: number | null }) {
    const call = ++latest;
    unanswered = null;
    const body: QuietBody = { action, client_key: makeKey(), ...(place.part_id ? { part_id: place.part_id } : {}),
      ...(action === "pause" && typeof place.expected_version === "number" ? { expected_version: place.expected_version } : {}) };
    return queue(call, body);
  }
  return {
    /** A tap on play. */
    start: (part_id: string | null) => begin("start", { part_id }),
    /** A tap on pause, for the timer version on the screen. */
    pause: (part_id: string | null, expected_version: number | null) => begin("pause", { part_id, expected_version }),
    /** On load and when the page is visible again. A tap that is still unanswered goes first (the same call), never past it. */
    settle: (part_id: string | null): Promise<QuietOutcome<R>> => {
      if (unanswered) return queue(unanswered.call, unanswered.body);
      if (tapsOut) return Promise.resolve({ state: "superseded", action: "settle", reply: null });
      return begin("settle", { part_id });
    },
    /** The latest call again, only while it is unanswered; null when there is nothing to send. */
    retry: () => (unanswered ? queue(unanswered.call, unanswered.body) : null),
    /** The tap still unanswered, if any (settle is not a tap). */
    waiting: (): QuietAction | null => (unanswered && unanswered.body.action !== "settle" ? unanswered.body.action : null),
  };
}
export type QuietTimer<R extends QuietReply> = ReturnType<typeof createQuietTimer<R>>;
