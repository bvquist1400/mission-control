/**
 * The sheet that asks about a step due before this round ("Not done yet"): what it says and what its buttons do.
 * Pure and browser-safe. Not yet counts nothing (Brent, 12/21: still ribbing, he tapped it and a round was ticked);
 * "Count round 18 anyway" is the separate button that counts the round and leaves the step with the earlier steps.
 */
import type { CraftView } from "@/lib/craft";
import { rowDescription, type RowWord } from "@/lib/craft/actions";
import { craftLabelWords } from "@/lib/craft/label";

/** A step waiting on a length ("cuff 2.5 in from cast-on?"), not a gauge, a needle or a stitch count. */
const LENGTH = /[0-9½¼¾⅓⅔⅛⅜⅝⅞][ \t]*(?:inches|inch|cm|["”″]|in(?![A-Za-z]))/i;
const NOT_A_LENGTH = /=|\bgauge\b/i;
/** Words for one round only: shaping, joins, cast-ons and changes. Never "keep going with" these. */
const ONE_ROUND = /tog\b|\bssk\b|\bs[k2]+po?\b|\bdec|\binc|\bm1[lr]?\b|\bkf&?b\b|\byo\b|\bcast|\bbind|\bswitch|\bchange|\bplace\b|\bjoin|\brepeat|\bchart\b|\b(?:round|row|rnd)s?[ \t]*[0-9]/i;

/** The stitch to keep going with ("k1, p1 rib"): what the round before in this section says, when it plainly carries on. */
export function keepGoingWith(view: CraftView): string | null {
  const part = view.active_part;
  if (!part || part.finished || !view.due_checks.length || !view.due_checks.every((check) => LENGTH.test(check.text) && !NOT_A_LENGTH.test(check.text))) return null;
  const section = view.row_numbers[part.current_row]?.section ?? null;
  const [last, before] = view.row_states.filter((state) => state.row < part.current_row && (view.row_numbers[state.row]?.section ?? null) === section).sort((a, b) => b.row - a.row);
  if (!last || last.row !== part.current_row - 1) return null;
  // Rows that take turns (knit one, purl one) aren't one stitch to keep going with; one row alone can't tell.
  if (before ? craftLabelWords(before.text) !== craftLabelWords(last.text) : part.row_word !== "round") return null;
  const words = rowDescription(last.text).replace(/\s*\(est\.\)\s*/gi, " ").replace(/[\s.]+$/, "").trim();
  if (!words || words.length > 40 || /\.\s/.test(words) || ONE_ROUND.test(words)) return null;
  return /^[A-Z](?![A-Z])/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words;
}

export interface CheckFirstWords { question: string; yes: string; notYet: string; anyway: string; after: string }
export function checkFirstWords(view: CraftView): CheckFirstWords {
  const part = view.active_part, one = view.due_checks.length === 1;
  const word: RowWord = part?.row_word === "round" ? "round" : "row";
  // The section's own number, as on the counter.
  const n = part ? view.row_numbers[part.current_row]?.n ?? part.section?.n ?? part.current_row : 1;
  const stitch = keepGoingWith(view);
  return {
    question: `Done ${one ? "it" : "them"}?`,
    yes: `Yes ticks the ${one ? "step" : "steps"}, then ${word} ${n}.`,
    notYet: stitch ? `Not yet counts nothing. Keep going with ${stitch} until ${one ? "it's" : "they're"} done; the extra ${word}s aren't counted.`
      : `Not yet counts nothing. Extra ${word}s you work first aren't counted.`,
    anyway: `Count ${word} ${n} anyway`,
    after: `The ${one ? "step moves" : "steps move"} to your earlier steps.`,
  };
}

/** What the buttons do. Not yet, × and Escape are the same: the sheet closes and nothing is sent. */
export function checkFirstActions({ checkIds, close, tickChecks, next }: { checkIds: string[]; close: () => void; tickChecks: (ids: string[]) => Promise<{ ok: true } | { ok: false; error: string }>; next: () => void }) {
  return {
    notYet: close,
    anyway: () => { close(); next(); },
    /** The steps first; the round only once they are saved. */
    yes: async (): Promise<string | null> => {
      const reply = await tickChecks(checkIds);
      if (!reply.ok) return reply.error;
      close(); next();
      return null;
    },
  };
}
