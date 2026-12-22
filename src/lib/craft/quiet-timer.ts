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
 *  - a tap is protected from the moment it is made: while one is queued, on its way or unanswered, a settle (the page
 *    loading or coming back) sends nothing of its own and never takes the tap's place. Only a later tap does;
 *  - pause names the timer version the screen showed: a sitting changed since on another screen answers 'stale' and
 *    changes nothing. (Versions start again at 1 with each new sitting, so this alone doesn't tell an old pause from a
 *    new one: the rules above do.)
 *  - Adjust time (074's `adjust`, which has no one-time key) waits its turn in the same line and never takes a tap's
 *    place: with a tap queued, on its way or unanswered it isn't sent. It moves the timer's version, so after one with no
 *    answer the next pause names no version: that pause must not be refused for a change this screen made itself.
 */
export type QuietAction = "start" | "pause" | "settle" | "switch";
export interface QuietBody { action: QuietAction; client_key: string; part_id?: string; expected_version?: number }
export interface QuietReply { ok: boolean; status: number | null; reason?: string | null; /** It was a yes, but its words were lost on the way (readQuietReply). */ lost?: boolean }
/** What came of a call, and which call it was (a settle can send an unanswered tap again). `superseded`: nothing was sent, because a tap was made since, or is still going. */
export type QuietOutcome<R extends QuietReply> = { state: "answered" | "unanswered"; action: QuietAction; reply: R } | { state: "superseded"; action: QuietAction; reply: null };

/** No answer (the connection dropped), the server failing, or "the timer was busy": the same call may be sent again. */
export const quietUnanswered = (reply: QuietReply): boolean =>
  !reply.ok && (reply.status === null || reply.status >= 500 || (reply.status === 409 && reply.reason === "busy"));

/**
 * Every yes brings the screen's fresh view. A 200 without it (its words were lost) is no answer: the screen can't tell what
 * was saved, so the call stays unanswered and Retry sends it again with its own key, which saves nothing twice.
 */
export const readQuietReply = <R extends QuietReply & { body?: Record<string, unknown> | null }>(reply: R): R =>
  (reply.ok && !reply.body?.view ? { ...reply, ok: false, status: null, lost: true } : reply);

/** One call: `to` is the project it is sent to when that isn't the screen's own (a switch, or a pause of the timer running elsewhere). */
interface QuietCall { call: number; body: QuietBody; to: string | null }

export function createQuietTimer<R extends QuietReply>(post: (body: QuietBody, to: string | null) => Promise<R>, makeKey: () => string) {
  let latest = 0;
  let unanswered: QuietCall | null = null;
  /** Taps queued or on their way. Their reply brings the timer, so a settle at that moment has nothing to add. */
  let taps = 0;
  let line: Promise<unknown> = Promise.resolve();
  /** The last adjust got no answer: the version on the screen may be behind. */
  let adjustOpen = false;

  async function deliver(sent: QuietCall): Promise<QuietOutcome<R>> {
    const { call, body, to } = sent;
    if (call !== latest) return { state: "superseded", action: body.action, reply: null };
    const reply = await post(body, to);
    const open = quietUnanswered(reply);
    if (call === latest) unanswered = open ? sent : null;
    if (!open) adjustOpen = false;
    return { state: open ? "unanswered" : "answered", action: body.action, reply };
  }
  function queue(sent: QuietCall): Promise<QuietOutcome<R>> {
    const tap = sent.body.action !== "settle";
    if (tap) taps++;
    const turn = line.then(() => deliver(sent)).finally(() => { if (tap) taps--; });
    line = turn.catch(() => undefined);
    return turn;
  }
  function begin(action: QuietAction, { part_id, expected_version, to }: { part_id?: string | null; expected_version?: number | null; to?: string | null }) {
    unanswered = null;
    const body: QuietBody = { action, client_key: makeKey(), ...(part_id ? { part_id } : {}),
      ...(action === "pause" && typeof expected_version === "number" && !adjustOpen ? { expected_version } : {}) };
    return queue({ call: ++latest, body, to: to ?? null });
  }
  const tapOpen = () => taps > 0 || (unanswered !== null && unanswered.body.action !== "settle");
  const isSwitch = () => unanswered?.body.action === "switch";
  return {
    /** A tap on play. */
    start: (part_id: string | null) => begin("start", { part_id }),
    /** A tap on pause, for the timer version on the screen. `to`: the other project whose timer is running. */
    pause: (part_id: string | null, expected_version: number | null, to: string | null = null) => begin("pause", { part_id, expected_version, to }),
    /** Another project was chosen: whatever timer is running elsewhere is saved before it opens. */
    switchTo: (projectId: string) => begin("switch", { to: projectId }),
    /** On load and when the page is visible again. A tap that is still unanswered goes first (the same call), never past it; a switch waits for its own Retry. */
    settle: (part_id: string | null): Promise<QuietOutcome<R>> => {
      if (taps || isSwitch()) return Promise.resolve({ state: "superseded", action: "settle", reply: null });
      return unanswered ? queue(unanswered) : begin("settle", { part_id });
    },
    /** Adjust time on the timer: `send` is called in turn, or not at all (null) while a tap is still open. */
    adjust: (send: () => Promise<R>): Promise<R | null> => {
      const turn = line.then(async () => {
        if (tapOpen()) return null;
        const reply = await send();
        adjustOpen = quietUnanswered(reply);
        return reply;
      });
      line = turn.catch(() => undefined);
      return turn;
    },
    /** The latest call again, only while it is unanswered and not already going again; null when there is nothing to send. */
    retry: () => (unanswered && !taps ? queue(unanswered) : null),
    /** The start or pause still unanswered, if any. */
    waiting: (): "start" | "pause" | null => (unanswered?.body.action === "start" || unanswered?.body.action === "pause" ? unanswered.body.action : null),
    /** The project whose switch got no answer, if any. */
    switching: (): string | null => (isSwitch() ? unanswered!.to : null),
    /** The knitter stayed, or went without saving: an unanswered switch is never sent again. */
    forgetSwitch: () => { if (isSwitch()) unanswered = null; },
  };
}
export type QuietTimer<R extends QuietReply> = ReturnType<typeof createQuietTimer<R>>;
