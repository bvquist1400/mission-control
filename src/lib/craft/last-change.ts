/**
 * Craft slice 2: "Undo last change…" (⋯ menu) and the toasts' Undo. Pure and browser-safe. The newest change still in
 * effect on the project, in the counter's words, and which existing undo takes it back:
 *
 *  - a Next or a correction: `correct` back to the count before it (no knitting, no time), or `undo_one` when that Next
 *    finished its section (the place is now in the next section, where `correct` can't reach);
 *  - Mark reached, Switch back, added rounds, Match, Add back: each one's own Undo.
 *
 * The undo of a Next or a correction is itself logged as a correction, so it carries the change it took back in its
 * one-time key (`undo.<change id>.<random>`). That is how pressing Undo again goes one change further back instead of
 * putting the last one back. Nothing here writes; a change whose state has moved on since is never offered.
 */
import { minutesText, newIdempotencyKey, type RowWord } from "@/lib/craft/actions";
import { repeatsAndOverText, type CraftPosition } from "@/lib/craft/measured";

/** A row of craft_counter_changes, as the loader reads it. */
export interface LoggedChange {
  id: string; kind: string; part_id: string | null; segment_id: string | null; section_name: string | null; created_at: string; undone_at: string | null;
  client_key: string | null; ticked_ids: string[] | null; details: Record<string, unknown> | null; removed_rows?: unknown;
}
export type UndoRequest =
  /** POST /row; `client_key` is added at the tap (a retry sends the same one). */
  | { via: "row"; body: { part_id: string; mode: "correct"; to_row: number; position: { section_key: string; done: number } } | { part_id: string; mode: "undo_one"; to_row: number; expected_row: number } }
  /** Several rounds, or rounds after it are ticked: the Undo rounds… sheet, opened at that round. */
  | { via: "rows-sheet"; to: number }
  | { via: "reached" | "reach" | "switch-back" | "raise" | "add-back"; change_id: string }
  | { via: "match"; segment_id: string };
export interface LastChange { id: string; kind: string; part_id: string | null; part_name: string | null; client_key: string | null; created_at: string; /** "Next round" */ title: string; /** "Hand · 19 → 20 repeats" */ text: string; undo: UndoRequest }

interface PartNow {
  id: string; name: string; finished: boolean; current_row: number; total_rows: number;
  row_word: string; place: { section_key: string; done: number } | null;
  /** The piece's own word, for a section that carries none. */
  part_row_word?: string;
  /** The current section's number for its current round (a section on the pattern's numbers starts above 1). */
  section?: { key: string; n: number; pos: number } | null;
}
export interface LastChangeContext {
  parts: PartNow[]; active_part_id: string | null;
  items: { id: string; craft_part_id: string | null; craft_row: number | null; is_done: boolean }[];
  segments: { id: string; name: string; part_id: string; row_word?: string | null; match_segment_id?: string | null }[];
  /** The project's sittings: an Add back whose sitting was adjusted since can't be undone (084 refuses). */
  sessions?: { id: string; minutes: number }[];
}

export const UNDOABLE = ["next", "minus", "plus", "fix", "mark_reached", "reached", "match", "switch_back", "raise", "add_back"] as const;
const UNDO_KEY = /^undo\.([0-9a-f-]{36})\./i;
/** The one-time key of the correction that takes a change back: it names that change. */
export const undoKey = (changeId: string) => `undo.${changeId}.${newIdempotencyKey()}`;
/** The change a correction's key says it took back, or null. */
export const undoneBy = (clientKey: string | null | undefined) => clientKey?.match(UNDO_KEY)?.[1]?.toLowerCase() ?? null;

const many = (word: RowWord, n: number) => (n === 1 ? word : `${word}s`);
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const rowWord = (word: string | null | undefined): RowWord => (word === "round" ? "round" : "row");
const details_of = (change: LoggedChange) => change.details ?? {};

/**
 * The newest change that can be taken back now, or null. Changes already undone are skipped; the first one left is the
 * answer, unless the piece has moved on from where it left it (rows undone or ripped back since): then nothing is offered.
 */
export function lastChangeOf(changes: readonly LoggedChange[], ctx: LastChangeContext): LastChange | null {
  const takenBack = new Set(changes.map((change) => undoneBy(change.client_key)).filter((id): id is string => id !== null));
  const itemById = new Map(ctx.items.map((item) => [item.id, item]));
  // An Add back that can't be undone any more still stands after the older changes: 084 refuses to undo a Mark reached or a
  // Switch back under it (later_change), so those aren't offered. A count correction is.
  let stuck = false;
  for (const change of [...changes].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))) {
    if (change.undone_at || takenBack.has(change.id.toLowerCase()) || undoneBy(change.client_key)) continue;
    const part = ctx.parts.find((entry) => entry.id === change.part_id) ?? null;
    const segment = ctx.segments.find((entry) => entry.id === change.segment_id) ?? null;
    // The word of the section the change was made in (its place before the tap when the change names none).
    const before = (details_of(change).reply as { previous_position?: CraftPosition } | undefined)?.previous_position?.section_key;
    const made = segment ?? ctx.segments.find((entry) => before === `s:${entry.id}`) ?? null;
    const word = rowWord(made ? made.row_word ?? part?.part_row_word ?? part?.row_word : part?.row_word);
    const name = change.section_name || segment?.name || part?.name || "This section";
    const details = change.details ?? {};
    const base = { id: change.id, kind: change.kind, part_id: change.part_id, part_name: part?.name ?? null, client_key: change.client_key, created_at: change.created_at };
    switch (change.kind) {
      case "next": case "minus": case "plus": case "fix": {
        const reply = details.reply as { previous_position?: CraftPosition; position?: CraftPosition } | undefined;
        const before = reply?.previous_position, after = reply?.position;
        const ticked = list(change.ticked_ids).map((id) => itemById.get(String(id)));
        // Its rounds were unticked, ripped back or taken out since: it is no longer in effect.
        if (change.kind === "next" && (!ticked.length || ticked.some((item) => !item?.is_done))) continue;
        if (!part || !before || !after || typeof before.done !== "number") return null;
        const here = after.finished ? part.finished : !part.finished && part.place?.section_key === after.section_key && part.place?.done === after.done;
        if (!here) return null;
        const title = change.kind === "next" ? `Next ${word}` : change.kind === "fix" ? "Fix count" : "Count adjusted";
        const same = !after.finished && after.section_key === before.section_key && typeof after.done === "number";
        if (same) {
          // A correction reaches only the piece on the screen (the server makes the piece it changes the current one).
          if (part.id !== ctx.active_part_id || !part.place) return null;
          return { ...base, title, text: `${name} · ${countText(before, before.done, after.done as number, word, part.section && part.section.key === after.section_key ? part.section.n - part.section.pos : 0)}`,
            undo: { via: "row", body: { part_id: part.id, mode: "correct", to_row: before.done, position: { section_key: part.place.section_key, done: part.place.done } } } };
        }
        const rows = ticked.map((item) => item?.craft_row).filter((row): row is number => typeof row === "number");
        const text = `${name} · finished`;
        if (rows.length !== 1 || ctx.items.some((item) => item.craft_part_id === part.id && item.is_done && (item.craft_row ?? 0) > rows[0])) {
          return rows.length ? { ...base, title, text, undo: { via: "rows-sheet", to: Math.min(...rows) } } : null;
        }
        return { ...base, title, text, undo: { via: "row", body: { part_id: part.id, mode: "undo_one", to_row: rows[0], expected_row: part.current_row } } };
      }
      case "mark_reached": {
        if (stuck) return null;
        // 084's details: the rows knitted (count), the whole repeats and the rows over.
        const repeats = Number(details.repeats ?? details.count ?? 0), over = details.repeats === undefined ? 0 : Number(details.row_in_repeat ?? 0);
        return { ...base, title: "Mark reached", text: `${name} reached at ${repeatsAndOverText(repeats, over, word)}`, undo: { via: "reached", change_id: change.id } };
      }
      case "reached": if (stuck) return null; return { ...base, title: "Mark reached", text: `${name} reached`, undo: { via: "reach", change_id: change.id } };
      case "match": {
        const from = ctx.segments.find((entry) => entry.id === details.match_segment_id);
        const fromPart = ctx.parts.find((entry) => entry.id === (details.match_part_id ?? from?.part_id));
        if (!change.segment_id || segment?.match_segment_id !== details.match_segment_id) continue;
        return { ...base, title: "Match", text: `${part?.name ?? "The other piece"} · ${name} uses ${fromPart ? `${fromPart.name}'s` : "the other piece's"} count as a guide`, undo: { via: "match", segment_id: change.segment_id } };
      }
      case "switch_back": if (stuck) return null; return { ...base, title: "Switch back", text: `${name} · listed ${word}s again`, undo: { via: "switch-back", change_id: change.id } };
      case "raise": {
        if (stuck) return null;
        const added = list(details.added).length;
        return { ...base, title: `Added ${word}s`, text: `${added} ${many(word, added)} added${part ? ` to ${part.name}` : ""}`, undo: { via: "raise", change_id: change.id } };
      }
      case "add_back": {
        const sitting = ctx.sessions?.find((entry) => entry.id === details.session_id);
        if (ctx.sessions && sitting?.minutes !== details.minutes_after) { stuck = true; continue; }
        return { ...base, title: "Add back", text: `${minutesText(Number(details.cut_minutes ?? 0))} added back to a session`, undo: { via: "add-back", change_id: change.id } };
      }
      default: continue;
    }
  }
  return null;
}

/** "19 → 20 repeats" (a measured section of one round), "round 3 → 4" (a listed one), "36 → 37 rows" (a longer repeat). */
function countText(before: CraftPosition, from: number, to: number, word: RowWord, offset: number): string {
  if (before.kind === "measured") return `${from} → ${to} ${(before.repeat_rows ?? 1) > 1 ? many(word, to) : to === 1 ? "repeat" : "repeats"}`;
  return `${word} ${from + 1 + offset} → ${to + 1 + offset}`;
}
