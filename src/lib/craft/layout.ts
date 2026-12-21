/**
 * Duo layout (Baseline 343e8c6f, Brent 12/4: "splits where the duo folds when the screen is open … either side to be
 * able to scroll independatly"). Pure and browser-safe.
 *
 * The craft screen shows two columns, each scrolling on its own inside a screen one viewport high, whenever this media
 * query matches: 600 px and wider (today's 50/50 split), or two side-by-side screen segments (the iPhone Duo open, with
 * Safari's Viewport Segments; then the split sits on the fold). Under 600 px with no segments (the Duo closed) it is one
 * pane at a time (slice 2: the pattern is one tap away). craft-counter.css's bands add up to the same query;
 * `test:craft-layout` pins that they agree.
 */
export const CRAFT_TWO_COLUMN_QUERY = "(min-width: 600px), (horizontal-viewport-segments: 2)";

/**
 * When the screen turns two-column (unfolded, rotated wider), the page itself stops scrolling. A page that was scrolled
 * down in one column would otherwise stay shifted with the header out of reach, so it goes back to the top; the columns
 * keep their own scroll. Nothing else changes: the count, the timer and an open sheet live in React state and stay.
 */
export function watchTwoColumn(win: Pick<Window, "matchMedia" | "scrollTo" | "scrollY">): () => void {
  if (typeof win.matchMedia !== "function") return () => {};
  const query = win.matchMedia(CRAFT_TWO_COLUMN_QUERY);
  const settle = () => { if (query.matches && win.scrollY !== 0) win.scrollTo(0, 0); };
  settle();
  query.addEventListener("change", settle);
  return () => query.removeEventListener("change", settle);
}
