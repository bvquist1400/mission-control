/**
 * Duo layout (Baseline 343e8c6f, Brent 12/4: "splits where the duo folds when the screen is open … either side to be
 * able to scroll independatly"). Pure and browser-safe.
 *
 * The craft screen shows two columns, each scrolling on its own inside a screen one viewport high, whenever this media
 * query matches: 600 px and wider (today's 50/50 split), or two side-by-side screen segments (the iPhone Duo open, with
 * Safari's Viewport Segments; then the split sits on the fold). Under 600 px with no segments (the Duo closed) it is one
 * column and the page scrolls, as before. craft.css carries the same query; `test:craft-layout` pins that they agree.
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

/** The custom property the two-column CSS reads for the pinned foot's height (scroll clearance above it). */
export const CRAFT_FOOT_HEIGHT_VAR = "--craft-foot-h";

type FootBox = { box?: "border-box" | "content-box" };
type FootObserver = { observe(target: Element, options?: FootBox): void; disconnect(): void };
type FootObserverCtor = new (callback: () => void) => FootObserver;
type FootWindow = Pick<Window, "addEventListener" | "removeEventListener">;
const browserWindow = (): (FootWindow & Pick<Window, "matchMedia">) | undefined => (typeof window === "undefined" ? undefined : window);
const browserObserver = (): FootObserverCtor | undefined => (globalThis as { ResizeObserver?: FootObserverCtor }).ResizeObserver;

/**
 * FR1 (Opus P2, Codex P3): in two columns the foot (timer, Log sitting, Row done and the links) is pinned at the bottom
 * of the left column, and what scrolls into view there (the earlier-steps list, the Now card, the checks) must stop
 * above all of it. Its height changes (a failure line, the "left on?" prompt, the tip, wrapping, the safe-area padding
 * on rotation), so it is measured and written to --craft-foot-h on the column, which craft.css's two-column
 * scroll-margin reads.
 * FR2 (Codex P2, Opus P3): the height written is the BORDER box (padding included), so the observer watches the border
 * box too; a padding-only change (safe area) would not wake a content-box observer. resize and orientationchange
 * re-measure as well, for a browser without the border-box option or without ResizeObserver (then the measurement on
 * start and those events stand in for it).
 */
export function watchFootHeight(foot: HTMLElement, column: HTMLElement, Observer: FootObserverCtor | undefined = browserObserver(), win: FootWindow | undefined = browserWindow()): () => void {
  const write = () => column.style.setProperty(CRAFT_FOOT_HEIGHT_VAR, `${Math.ceil(foot.getBoundingClientRect().height)}px`);
  const observer = typeof Observer === "function" ? new Observer(write) : null;
  observer?.observe(foot, { box: "border-box" });
  win?.addEventListener("resize", write);
  win?.addEventListener("orientationchange", write);
  write();
  return () => {
    observer?.disconnect();
    win?.removeEventListener("resize", write);
    win?.removeEventListener("orientationchange", write);
    column.style.removeProperty(CRAFT_FOOT_HEIGHT_VAR);
  };
}

/**
 * FR2 (Codex P3): measure only while the screen is two-column. In one column (the Duo closed) nothing is observed and
 * nothing is written, exactly as at e1f4988; unfolding starts the measurement, folding stops it and removes the property.
 */
export function watchFootWhenTwoColumn(foot: HTMLElement, column: HTMLElement, win: (FootWindow & Pick<Window, "matchMedia">) | undefined = browserWindow(), Observer: FootObserverCtor | undefined = browserObserver()): () => void {
  if (!win || typeof win.matchMedia !== "function") return () => {};
  const query = win.matchMedia(CRAFT_TWO_COLUMN_QUERY);
  let stop: (() => void) | null = null;
  const sync = () => {
    if (query.matches && !stop) stop = watchFootHeight(foot, column, Observer, win);
    else if (!query.matches && stop) { stop(); stop = null; }
  };
  sync();
  query.addEventListener("change", sync);
  return () => { query.removeEventListener("change", sync); stop?.(); stop = null; };
}
