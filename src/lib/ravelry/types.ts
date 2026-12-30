/** Ravelry 1/4: what the craft screen gets about Ravelry (client-safe; never a secret). */

/** One Ravelry project linked to the whole craft project (part_id null) or to one part. */
export interface RavelryLinkView {
  part_id: string | null;
  project: { link_id: string; title: string; url: string; ravelry_id: number | null; permalink: string };
  pattern: { link_id: string; title: string; url: string; name: string; designer: string | null } | null;
}

export interface RavelryYarnView {
  id: string; part_id: string | null; name: string; color: string | null; weight: string | null;
  yards_per_skein: number | null; skeins_on_hand: number | null; yards_needed: number | null;
  /** Ravelry 2a (078): the pattern's low yardage when it gives a range (yards_needed is the top). */
  yards_needed_min: number | null;
  /** Made by an import (role "From Ravelry"): "Import again" replaces it; typed yarn stays. */
  from_ravelry: boolean;
}

/** Ravelry 2b: one field Baseline sends by itself (needles, gauge or notes) of one linked Ravelry project. */
export interface RavelryEditView {
  ravelry_id: number; field: "needles" | "gauge" | "notes";
  /** idle: nothing to send; ask: words Baseline couldn't read; changed: the field changed on Ravelry since the last send. */
  state: "idle" | "waiting" | "failed" | "changed" | "ask";
  /** Something of this field has gone to Ravelry (or was found there already) since the edits started. */
  sent: boolean;
  edited_at: string; next_try_at: string | null; reason: string | null;
  ask: { id: string; words: string; ids: number[]; gauge: { gauge: number | null; row_gauge: number | null; gauge_divisor: number | null; gauge_pattern: string | null } | null } | null;
  /** lost: which words there are Baseline's can't be told, so Baseline's can't be sent in their place. */
  changed: { id: string; ravelry: string; baseline: string; lost?: boolean } | null;
  /** Other fields that changed on Ravelry with a send, in words, and the saved copy's title. */
  warning: { labels: string; note_title: string } | null;
}
export interface RavelryEdits { on: boolean; items: RavelryEditView[] }

export interface RavelryState {
  /** The key is set and this signed-in user is its owner. False = "Ravelry isn't set up" and no buttons. */
  available: boolean;
  links: RavelryLinkView[];
  yarns: RavelryYarnView[];
  /** Ravelry 2b: edits that go to Ravelry by themselves; null or absent before migration 088. */
  edits?: RavelryEdits | null;
}

/** The link the screen uses: the one on the screen's part, else the whole-project link. */
export function linkForPart(state: RavelryState | null | undefined, partId: string | null): RavelryLinkView | null {
  if (!state) return null;
  return (partId ? state.links.find((link) => link.part_id === partId) : undefined) ?? state.links.find((link) => link.part_id === null) ?? null;
}

/** One row of "Your Ravelry projects" (the link sheet's list). */
export interface RavelryProjectChoice {
  id: number; permalink: string; name: string; status_name: string | null; progress: number | null;
  pattern_name: string | null; created_at: string | null;
}
