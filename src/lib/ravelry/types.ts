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

export interface RavelryState {
  /** The key is set and this signed-in user is its owner. False = "Ravelry isn't set up" and no buttons. */
  available: boolean;
  links: RavelryLinkView[];
  yarns: RavelryYarnView[];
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
