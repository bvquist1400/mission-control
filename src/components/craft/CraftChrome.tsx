"use client";
/**
 * Craft slice 2: the counter's own chrome, in Clay (mock-craft-v3-clay): its icons and garter sprig, the page header
 * (Baseline · Craft, Counter | Pace, Projects, the moon, ⋯), and the small dialogs the mock draws (Your projects, Match,
 * Undo last change). The older sheets keep their own frame (CraftSheets).
 */
import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { craftProjectHref, type CraftProjectOption, type MatchOffer } from "@/lib/craft";
import type { ProjectSwitch } from "@/components/craft/useProjectSwitch";
import { withPiece } from "@/lib/craft/actions";
import type { LastChange } from "@/lib/craft/last-change";
import { applyThemeColorMeta, pageIsDark, themeCookieString, watchPageDark } from "@/lib/theme";

const PATHS = {
  book: "M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15", chart: "M3 3v17h18M7 15l4-5 4 2 6-8M16 4h5v5", stack: "M3 7h18v13H3zM5 4h14M9 12h6",
  more: "M4 12h.5M12 12h.5M20 12h.5", down: "M6 9l6 6 6-6", right: "M9 6l6 6-6 6", next: "M4 12h16m-7-7 7 7-7 7", minus: "M4 12h16", plus: "M4 12h16M12 4v16",
  check: "M5 12l4 4 10-10", close: "M5 5l14 14M19 5 5 19", pause: "M8 5v14M16 5v14", play: "M6 4l13 8-13 8z",
  star: "M12 2v4m7-1-2.5 2.5M22 12h-4m1 7-2.5-2.5M12 22v-4m-7 1 2.5-2.5M2 12h4M5 5l2.5 2.5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  // A screen with a tick: it stays on. The sun is the light theme's alone.
  awake: "M3 4h18v12H3zM8 20h8M12 16v4M8.5 10l2.5 2.5 4.5-4.5",
  moon: "M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z", pen: "M12 4H4v16h16v-8M10 14l1-4 8-8 3 3-8 8z", ruler: "M2 15 15 2l7 7L9 22zM6 11l3 3m0-6 2 2m1-5 3 3",
  needle: "M5 5l15 16M19 5 4 21M6 3.5A2.5 2.5 0 1 1 1 3.5 2.5 2.5 0 1 1 6 3.5M23 3.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  stitch: "M12 20C12 6 4 3 3 6c-2 5 6 10 9 14Zm0 0C12 6 20 3 21 6c2 5-6 10-9 14Z", undo: "M9 4 3 10l6 6M3 10h12a6 6 0 0 1 0 12",
  yarn: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM4 16q4-8 14-10M7 19q2-7 13-10M4 8l4 3M6 5l5 4M12 14l6 5M9 17l4 4", pin: "M12 22v-8M6 3h12l-2 3v4l3 4H5l3-4V6z",
  timer: "M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0M10 2h4m-2 4V2m0 12 3-4", menu: "M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1", back: "M20 12H4m7-7-7 7 7 7",
} as const;
export type IconName = keyof typeof PATHS;
export function Icon({ name, className }: { name: IconName; className?: string }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" className={className ? `ck-i ${className}` : "ck-i"}><path d={PATHS[name]} style={name === "more" || name === "pause" ? { strokeWidth: 3.1 } : undefined} /></svg>;
}
/** The garter-stitch sprig either side of the count. */
export function Sprig() {
  return <svg className="ck-garter" viewBox="0 0 52 18" fill="currentColor" aria-hidden="true"><path d="M0 9l3-3 3 3-3 3zm11 0 5-5 5 5-5 5zm15 0 8-8 8 8-8 8zm4 0 4 4 4-4-4-4zm16 0 3-3 3 3-3 3z" fillRule="evenodd" /></svg>;
}

/** "8-inch", "2-1/2-inch", "20-cm": a length written with a hyphen. */
const HYPHENED = /((?:[0-9]+[-\u2011])?[0-9½¼¾⅓⅔⅛⅜⅝⅞][0-9½¼¾⅓⅔⅛⅜⅝⅞.,/⁄]*[-\u2011](?:inch(?:es)?|in|cm|mm)(?![A-Za-z0-9]))/gi;
/** The pattern's words letter for letter; "8-inch" stays on one line. */
export function Words({ text }: { text: string }) {
  return <>{text.split(HYPHENED).map((piece, i) => (i % 2 ? <i key={i} className="ck-keep">{piece}</i> : piece))}</>;
}
/** The needles line may wrap; the icon stays with the size ("US 8 / 5.0 mm"). */
export function NeedlesLine({ text }: { text: string }) {
  const at = text.indexOf(" · "), size = at < 0 ? text : text.slice(0, at);
  return <span className="ck-needles"><i className="ck-keep"><Icon name="needle" />{size}</i>{at < 0 ? null : text.slice(at)}</span>;
}

/** A Clay dialog: the browser's own (focus stays inside, Escape and a tap outside close it, focus goes back after). */
export function CraftDialog({ title, open = true, onClose, children }: { title: string; open?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    if (!el.open) el.showModal();
    return () => { if (el.open) el.close(); };
  }, [open]);
  return (
    <dialog ref={ref} className="ck-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === ref.current) onClose(); }}>
      <div className="ck-dialog-in">
        <div className="ck-dialog-head"><h2 id={titleId}>{title}</h2><button type="button" className="ck-ico" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
        {children}
      </div>
    </dialog>
  );
}

// ── The header ───────────────────────────────────────────────────────────────
/** The moon sets the app's own Light / Dark choice (the account menu's Appearance, the same cookie). */
export function setCraftTheme(dark: boolean) {
  const preference = dark ? "dark" : "light";
  document.cookie = themeCookieString(preference);
  document.documentElement.dataset.theme = preference;
  applyThemeColorMeta(document, preference);
}

export type CraftMode = "counter" | "pace";
export function CraftHeader({ mode, onMode, onProjects, menu }: { mode: CraftMode; onMode: (mode: CraftMode) => void; onProjects: () => void; menu: ReactNode }) {
  const dark = useSyncExternalStore(watchPageDark, pageIsDark, () => false);
  return (
    <header className="ck-header">
      <div className="ck-bar">
        <Link href="/" className="ck-brand" aria-label="Baseline: back to Today">
          <svg viewBox="0 0 20 20" stroke="currentColor" fill="none" strokeWidth="1.35" aria-hidden="true"><rect x="2" y="2" width="16" height="16" /><path d="M10 2v16M2 10h16" /><circle cx="10" cy="10" r="3.5" /></svg>
          <b>Baseline</b><span>Craft</span>
        </Link>
        <nav aria-label="Craft">
          <button type="button" aria-pressed={mode === "counter"} onClick={() => onMode("counter")}><Icon name="needle" />Counter</button>
          <button type="button" aria-pressed={mode === "pace"} onClick={() => onMode("pace")}><Icon name="chart" />Pace</button>
        </nav>
        <div className="ck-tools">
          <button type="button" className="ck-quiet" onClick={onProjects} aria-label="Projects" title="Projects"><Icon name="stack" /><span>Projects</span></button>
          <button type="button" className="ck-ico" onClick={() => setCraftTheme(!dark)} aria-label={dark ? "Use the light theme" : "Use the dark theme"} title="Change theme"><Icon name={dark ? "star" : "moon"} /></button>
          {menu}
        </div>
      </div>
    </header>
  );
}

// ── The dialogs ──────────────────────────────────────────────────────────────
/**
 * "Your projects": each opens at its own place, so the count you left is the count you find. Choosing one saves the
 * running sitting first (`change`); with no answer the list stays, says so (`unsaved`) and offers Retry. Finished and
 * cancelled ones are in a group below that starts closed; the project on the screen is always in the main list.
 */
export function ProjectsDialog({ projects, currentId, currentName, change, unsaved, onClose }: { projects: CraftProjectOption[]; currentId: string; currentName: string; change: ProjectSwitch; unsaved: string; onClose: () => void }) {
  // The shown project is always listed, even if the list was read a moment before it existed.
  const list = projects.some((project) => project.id === currentId) ? projects : [{ id: currentId, name: currentName, craft: "", progress: null }, ...projects];
  const [open, setOpen] = useState(false);
  const groupId = useId();
  const over = list.filter((project) => project.finished && project.id !== currentId);
  const line = (project: CraftProjectOption, small: string) => {
    const here = project.id === currentId;
    const body = <><i className="ck-status" data-state={here ? "now" : "later"} aria-hidden="true" /><span>{project.name}<small>{small || (here ? "On the screen" : "No pieces yet")}</small></span><Icon name="right" /></>;
    return here ? <button key={project.id} type="button" className="ck-line" aria-current="page" onClick={onClose}>{body}</button>
      : <Link key={project.id} href={craftProjectHref(project.id)} className="ck-line" onClick={(event) => change.onLink(event, project.id)} aria-busy={change.busy === project.id || undefined}>{body}</Link>;
  };
  return (
    <CraftDialog title="Your projects" onClose={onClose}>
      {change.failed ? (
        <div className="ck-unsaved" role="alert"><p>{unsaved}</p><button type="button" className="ck-outline" onClick={change.retry}>Retry</button><button type="button" onClick={change.onAnyway}>Open {list.find((project) => project.id === change.failed)?.name ?? "it"} anyway</button></div>
      ) : <p>Resume where you left off.</p>}
      <div className="ck-lines">{list.filter((project) => !over.includes(project)).map((project) => line(project, [project.section, project.place].filter(Boolean).join(" · ")))}</div>
      {over.length > 0 && (
        <div className="ck-lines ck-over">
          <button type="button" className="ck-line" aria-expanded={open} aria-controls={groupId} onClick={() => setOpen(!open)}><i className="ck-status" data-state="done" aria-hidden="true"><Icon name="check" /></i><span>Finished<small>{over.length} {over.length === 1 ? "project" : "projects"}</small></span><Icon name="down" /></button>
          <div id={groupId} hidden={!open}>{over.map((project) => line(project, project.finished ?? ""))}</div>
        </div>
      )}
    </CraftDialog>
  );
}

/** Match with several other pieces to choose from (one is matched straight from the cue). */
export function MatchDialog({ offer, onPick, onClose }: { offer: MatchOffer; onPick: (target: MatchOffer["targets"][number]) => void; onClose: () => void }) {
  return (
    <CraftDialog title={`Match ${offer.name}`} onClose={onClose}>
      <p>Which piece should show {offer.count} as a guide? No count changes.</p>
      <div className="ck-lines">{offer.targets.map((target) => (
        <button key={target.segment_id} type="button" className="ck-line" onClick={() => onPick(target)}><span>{target.part_name}</span><Icon name="right" /></button>
      ))}</div>
    </CraftDialog>
  );
}

/** Undo last change…: names the change, then takes it back with its own undo. */
export function LastChangeDialog({ change, partCount, busy, onUndo, onClose }: { change: LastChange; partCount: number; busy: boolean; onUndo: () => void; onClose: () => void }) {
  return (
    <CraftDialog title="Undo last change" onClose={onClose}>
      <p><b>{change.title}</b><br />{partCount > 1 && change.part_name ? withPiece(change.part_name, change.text) : change.text}</p>
      <button type="button" className="ck-primary ck-wide" onClick={onUndo} disabled={busy} aria-busy={busy || undefined}>{change.undo.via === "raise" || change.undo.via === "rows-sheet" ? "Undo…" : "Undo"}</button>
    </CraftDialog>
  );
}
