/**
 * The sheet that asks about a step due before this round ("Not done yet"): what it says and what its buttons do.
 * Pure and browser-safe. Not yet counts nothing (Brent, 12/21: still ribbing, he tapped it and a round was ticked);
 * "Count round 18 anyway" is the separate button that counts the round and leaves the step with the earlier steps.
 */
import type { CraftView } from "@/lib/craft";
import { rowDescription, type RowWord } from "@/lib/craft/actions";
import { craftLabelWords } from "@/lib/craft/label";
import { isMeasureStepText } from "@/lib/craft/measured";

/**
 * A step waiting on a length to reach ("cuff 2.5 in from cast-on?"), by the measuring steps' own rule: not a gauge, a
 * stitch count or "the 16 in circular needle". Only its first question counts ("Then switch to US 7" is what comes after).
 */
const waitsOnLength = (text: string) => isMeasureStepText(text.split(/[?!;]|\.(?=\s|$)/)[0].replace(/[ \t]+(?:wide|deep)\b.*$/i, ""));

/**
 * Plain fabric that carries on as it is, the only words ever named: a rib (k1, p1), knit, purl, garter, stockinette, or
 * plain sc / hdc / dc in each stitch. Everything else (shaping, a cast-on, a marker, a count of stitches to reach, an
 * increase) gets the general line, so an unknown word is never "keep going with".
 */
const REACH = "(?: (?:every|each|all) (?:stitch|stitches|st|sts|round|row))?(?: (?:around|across|to (?:the )?end))?";
const PLAIN = [
  "(?:k|knit) ?([1-9]),? (?:p|purl) ?\\1(?: rib(?:bing)?)?(?: (?:around|across|to (?:the )?end))?",
  "(?:work (?:in )?)?(?:([1-9]) ?x ?\\1 )?rib(?:bing)?(?: (?:around|across))?",
  `(?:knit|purl)${REACH}`,
  "(?:work (?:in )?)?(?:garter|stockinette|stocking)(?: st| stitch)?",
  "(?:sc|hdc|dc|(?:half )?double crochet|single crochet)(?: in (?:each|every) (?:st|stitch|sc|hdc|dc))?(?: (?:around|across))?",
].map((words) => new RegExp(`^${words}$`, "i"));

/** The stitch to keep going with ("k1, p1 rib"): what every round before in this section says, when it is plain fabric. */
export function keepGoingWith(view: CraftView): string | null {
  const part = view.active_part;
  if (!part || part.finished || !view.due_checks.length || !view.due_checks.every((check) => waitsOnLength(check.text))) return null;
  const section = view.row_numbers[part.current_row]?.section ?? null;
  const before = view.row_states.filter((state) => state.row < part.current_row && (view.row_numbers[state.row]?.section ?? null) === section).sort((a, b) => b.row - a.row);
  const last = before[0];
  if (!last || last.row !== part.current_row - 1) return null;
  // Rows that take turns (knit one, purl one; a welt) aren't one stitch to keep going with, and one flat row can't tell.
  // Only a section's first round may differ (a cast-on or a join).
  const same = (row: { text?: string }) => craftLabelWords(row.text) === craftLabelWords(last.text);
  if (before.length === 1 ? part.row_word !== "round" : !before.slice(0, before.length > 2 ? -1 : undefined).every(same)) return null;
  const words = rowDescription(last.text).replace(/\s*\(est\.\)\s*/gi, " ").replace(/\s+/g, " ").replace(/[\s.]+$/, "").trim();
  if (!PLAIN.some((plain) => plain.test(words))) return null;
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
    yes: `Yes marks the ${one ? "step" : "steps"} done, then ${word} ${n}.`,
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
