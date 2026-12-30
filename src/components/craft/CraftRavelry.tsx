"use client";
/**
 * Ravelry 1/4 on the craft screen (plan §1, mockup grocery-design-mockups/ravelry-craft): the quiet line under the
 * project name, the Pattern & yarn card (right column; a sheet on the phone, where the column is hidden under 600 px),
 * the Link sheet (pick from his list or paste a link → preview → Link and import) and the Send progress sheet. The % and
 * the status reach Ravelry only on a tap: the line and the card read only Baseline's own tables; the list, the preview
 * and the send each call Ravelry once they are opened. Needles, gauge and notes go by themselves (CraftRavelryEdits).
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import type { CraftScreenView, CraftView } from "@/lib/craft";
import { partProgressText, percentFor, progressBasisText, ravelryProgress, type RavelryProgress } from "@/lib/ravelry/progress";
import { ravelryPercentText } from "@/lib/ravelry/send";
import { linkForPart, type RavelryLinkView, type RavelryProjectChoice, type RavelryState } from "@/lib/ravelry/types";
import { RAVELRY_WORDS, SEND_SMALL_PRINT, ravelryRetryable, type RavelryStatusChoice } from "@/lib/ravelry/words";
import type { ImportPlan } from "@/lib/ravelry/import";
import { RavelryEditsLine } from "@/components/craft/CraftRavelryEdits";
import { toolWord } from "@/lib/craft/needles";
import { patternNeedsText } from "@/lib/ravelry/yardage";

type Fetcher = typeof fetch;
interface Reply<T> { ok: boolean; status: number | null; body: (T & { error?: string; reason?: string }) | null; error: string | null; reason: string | null }

/** One call to a Ravelry route; a dropped connection is "Ravelry didn't answer" (retryable), never a silent failure. */
export async function ravelryCall<T>(url: string, init: RequestInit = {}, fetcher: Fetcher = fetch): Promise<Reply<T>> {
  try {
    const res = await fetcher(url, { cache: "no-store", ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) } });
    const body = await res.json().catch(() => null) as (T & { error?: string; reason?: string }) | null;
    const reason = res.ok ? null : body?.reason ?? null;
    return { ok: res.ok, status: res.status, body, reason, error: res.ok ? null : body?.error ?? "Something went wrong." };
  } catch {
    return { ok: false, status: null, body: null, reason: "busy", error: RAVELRY_WORDS.busy };
  }
}

const toolTitle = (craft: string | null | undefined) => (craft === "crochet" ? "Hook" : "Needles");
const sheetKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
const timeText = (at: number) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });

export interface LastSend { percent: number; at: number; part_id: string | null }

/** The number "here" for a link: Baseline's own % over that link's scope (the whole craft screen or one part). */
export function hereFor(view: CraftView, link: RavelryLinkView | null): RavelryProgress | null {
  return link ? ravelryProgress(view, link.part_id) : null;
}

/**
 * The Send a saved timer session offers beside Adjust: the link of the piece on screen, when Ravelry is set up and there is
 * a percent that differs from the last one sent. Nothing while offline, while a start or pause is unanswered, or for Pace
 * showing another project. It only opens the Send sheet.
 */
export function pauseSendOffer({ view, lastSend, offline, away, unanswered }: {
  view: CraftView & { ravelry?: RavelryState | null }; lastSend: LastSend | null; offline: boolean; away: boolean; unanswered: boolean;
}): { part_id: string | null; percent: number } | null {
  if (offline || away || unanswered || !view.ravelry?.available) return null;
  const link = linkForPart(view.ravelry, view.active_part?.id ?? null);
  const here = hereFor(view, link);
  const percent = here ? percentFor(here, "keep") : null;
  if (!link || percent === null) return null;
  return lastSend && lastSend.part_id === link.part_id && lastSend.percent === percent ? null : { part_id: link.part_id, percent };
}

// ── The line under the project name ──────────────────────────────────────────
export function RavelryLine({ state, view, lastSend, onLink, onSend, onCard, onEdits }: {
  state: RavelryState | null | undefined; view: CraftView; lastSend: LastSend | null;
  onLink: () => void; onSend: () => void;
  /** Opens "Pattern & yarn"; left out when the line is already inside that sheet. */
  onCard?: () => void;
  /** Ravelry 2b: opens "Edits to Ravelry" (why one didn't go, or what Baseline needs to know). */
  onEdits?: () => void;
}) {
  if (!state) return null;
  const link = linkForPart(state, view.active_part?.id ?? null);
  if (!state.available && !link) return <p className="rv-line" data-off="" aria-label={RAVELRY_WORDS.not_set_up}><b>Ravelry</b><span>isn&apos;t set up</span></p>;
  if (!link) {
    return <p className="rv-line"><b>Ravelry</b><span>not linked</span><button type="button" className="rv-go" onClick={onLink}>Link project</button></p>;
  }
  const here = hereFor(view, link)?.percent ?? null;
  const sentHere = lastSend && lastSend.part_id === link.part_id ? lastSend : null;
  return (
    <p className="rv-line" data-linked="">
      <b>Ravelry</b>
      {sentHere
        ? <span><span className="rv-pct">{sentHere.percent}%</span>{sentHere.percent === here ? " · same as here" : ` · ${here === null ? "–" : `${here}%`} here`} · sent {timeText(sentHere.at)}</span>
        : <span><span className="rv-pct">{here === null ? "–" : `${here}%`}</span> here</span>}
      {link.part_id && <span>· {view.parts.find((part) => part.id === link.part_id)?.name ?? "one piece"}</span>}
      {state.available ? (!sentHere || sentHere.percent !== here) && here !== null && <button type="button" className="rv-go" onClick={onSend}>Send</button>
        : <span>· isn&apos;t set up</span>}
      <RavelryEditsLine state={state} link={link} crochet={view.craft === "crochet"} onOpen={onEdits} />
      {onCard && <button type="button" className="rv-go rv-card-open" onClick={onCard}>Pattern &amp; yarn</button>}
    </p>
  );
}

// ── Pattern & yarn card ──────────────────────────────────────────────────────
export function RavelryCard({ state, view, link, onImportAgain, onUnlink, onLink, busy, onEditGear }: {
  state: RavelryState; view: CraftView; link: RavelryLinkView | null;
  onImportAgain: () => void; onUnlink: () => void; onLink: () => void; busy?: boolean;
  /** Ravelry 2a: open the Needles & yarn sheet (the needles line, one yarn row, or the yarn list). */
  onEditGear?: (focus: "needles" | "yarn" | { edit: string }) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!link) {
    return (
      <div className="rv-card">
        <div><p className="rv-s">{state.available ? "Not linked to a Ravelry project yet." : RAVELRY_WORDS.not_set_up}</p>
          {state.available && <div className="rv-links"><button type="button" onClick={onLink}>Link project</button></div>}</div>
      </div>
    );
  }
  const yarns = state.yarns.filter((yarn) => yarn.part_id === link.part_id || yarn.part_id === null || link.part_id === null);
  return (
    <div className="rv-card">
      <div>
        <p className="rv-k">Pattern</p>
        {link.pattern ? <><p className="rv-v">{link.pattern.name}</p>{link.pattern.designer && <p className="rv-s">{link.pattern.designer}</p>}</>
          : <p className="rv-s">No Ravelry pattern on this project.</p>}
      </div>
      <div>
        <p className="rv-k">Yarn</p>
        {yarns.length ? <ul className="rv-yarns">{yarns.map((yarn) => (
          <li key={yarn.id}>
            <p className="rv-v">{yarn.name}{!yarn.from_ravelry && <small className="rv-typed"> · typed</small>}</p>
            <p className="rv-s">{yarnFacts(yarn)}</p>
            {onEditGear && <div className="rv-links"><button type="button" onClick={() => onEditGear({ edit: yarn.id })} aria-label={`Edit yarn ${yarn.name}`}>Edit</button></div>}
          </li>
        ))}</ul> : <p className="rv-s">No yarn on the Ravelry project yet.</p>}
        {onEditGear && <div className="rv-links"><button type="button" onClick={() => onEditGear("yarn")}>Add yarn</button></div>}
      </div>
      {(view.gear || onEditGear) && <div><p className="rv-k">{toolTitle(view.craft)} · gauge</p>{view.gear ? <p className="rv-s">{view.gear}</p> : <p className="rv-s">No {toolWord(view.craft)} line yet.</p>}
        {onEditGear && <div className="rv-links"><button type="button" onClick={() => onEditGear("needles")} aria-label={`Edit the ${toolWord(view.craft)} line`}>Edit</button></div>}</div>}
      <div>
        <p className="rv-k">Ravelry project</p>
        <p className="rv-v">{link.project.title}{link.part_id && <small className="rv-typed"> · {view.parts.find((part) => part.id === link.part_id)?.name ?? "one piece"}</small>}</p>
        <div className="rv-links">
          <a href={link.project.url} target="_blank" rel="noopener noreferrer">View on Ravelry ↗</a>
          {state.available && <button type="button" onClick={onImportAgain} disabled={busy}>Import again</button>}
          <button type="button" onClick={() => setConfirming(true)} disabled={busy}>Unlink</button>
        </div>
        {confirming && (
          <div className="rv-confirm" role="group" aria-label="Unlink Ravelry project">
            <p>Unlink removes the Ravelry links. Imported yarn and the {toolWord(view.craft)} line stay. Nothing changes on Ravelry.</p>
            <Button variant="secondary" size="sm" onClick={() => setConfirming(false)} disabled={busy}>Keep</Button>
            <Button variant="danger" size="sm" onClick={() => { setConfirming(false); onUnlink(); }} disabled={busy} aria-busy={busy || undefined}>Unlink</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Ravelry 2a: "pattern needs 437–722 yd" when the low end is stored too (078), else the one number. */
export function yarnFacts(yarn: { color: string | null; weight: string | null; skeins_on_hand: number | null; yards_per_skein: number | null; yards_needed: number | null; yards_needed_min?: number | null }) {
  const n = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return [yarn.color, yarn.skeins_on_hand !== null ? `${n(yarn.skeins_on_hand)} ${yarn.skeins_on_hand === 1 ? "skein" : "skeins"}` : null,
    yarn.yards_per_skein !== null ? `${n(yarn.yards_per_skein)} yd each` : null, yarn.weight,
    patternNeedsText(yarn.yards_needed_min ?? null, yarn.yards_needed)].filter(Boolean).join(" · ") || "No details on Ravelry";
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <Modal open onClose={onClose} title={title}><div className="craft-sheet rv-sheet">{children}</div></Modal>;
}

/** The sheet the Ravelry buttons open: the line that holds Send first, then the card. */
export function RavelryCardSheet(props: Parameters<typeof RavelryCard>[0] & { onClose: () => void; lastSend: LastSend | null; onSend: () => void; onEdits?: () => void }) {
  return <Sheet title="Pattern & yarn" onClose={props.onClose}>
    <RavelryLine state={props.state} view={props.view} lastSend={props.lastSend} onLink={props.onLink} onSend={props.onSend} onEdits={props.onEdits} />
    {props.link && <RavelryCard {...props} />}
  </Sheet>;
}

// ── Link sheet: pick or paste → preview → Link and import ────────────────────
interface Preview { plan: ImportPlan; part_id: string | null; again: boolean; replaces_yarns: number; gear_mine: string | null; gear_differs: boolean; summary: string; summary_ravelry_gear: string }

export function RavelryLinkSheet({ projectId, view, again, onClose, onLinked, fetcher = fetch }: {
  projectId: string; view: CraftView;
  /** Import again: straight to the preview of the linked project. */
  again?: { ravelry_id: number | null; url: string; part_id: string | null } | null;
  onClose: () => void; onLinked: (view: CraftScreenView) => void; fetcher?: Fetcher;
}) {
  const [step, setStep] = useState<"pick" | "preview">(again ? "preview" : "pick");
  const [tab, setTab] = useState<"list" | "paste">("list");
  const [list, setList] = useState<{ loading: boolean; projects: RavelryProjectChoice[]; error: string | null; reason: string | null }>({ loading: tab === "list" && !again, projects: [], error: null, reason: null });
  const [picked, setPicked] = useState<number | null>(again?.ravelry_id ?? null);
  const [url, setUrl] = useState(again && again.ravelry_id === null ? again.url : "");
  const [scope, setScope] = useState<string | null>(again?.part_id ?? null);
  const [onePart, setOnePart] = useState(Boolean(again?.part_id));
  const [preview, setPreview] = useState<{ loading: boolean; data: Preview | null; error: string | null; reason: string | null }>({ loading: Boolean(again), data: null, error: null, reason: null });
  const [gear, setGear] = useState<"keep" | "ravelry">("keep");
  const [save, setSave] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const listAsked = useRef(false);

  async function loadList() {
    listAsked.current = true;
    setList((current) => ({ ...current, loading: true, error: null, reason: null }));
    const reply = await ravelryCall<{ projects: RavelryProjectChoice[] }>(`/api/craft/${projectId}/ravelry/projects`, {}, fetcher);
    setList({ loading: false, projects: reply.body?.projects ?? [], error: reply.ok ? null : reply.error, reason: reply.reason });
  }
  async function loadPreview(target: { ravelry_id: number | null; url: string }, partId: string | null) {
    setStep("preview");
    setPreview({ loading: true, data: null, error: null, reason: null });
    const q = new URLSearchParams();
    if (target.ravelry_id) q.set("ravelry_id", String(target.ravelry_id)); else q.set("url", target.url);
    if (partId) q.set("part_id", partId);
    const reply = await ravelryCall<Preview>(`/api/craft/${projectId}/ravelry/link?${q}`, {}, fetcher);
    setPreview({ loading: false, data: reply.ok ? reply.body : null, error: reply.ok ? null : reply.error, reason: reply.reason });
    setGear("keep");
  }
  useEffect(() => {
    // The list is read once, when the sheet opens on it (a tap); Import again reads only the preview.
    const id = setTimeout(() => {
      if (again) void loadPreview({ ravelry_id: again.ravelry_id, url: again.url }, again.part_id);
      else if (!listAsked.current) void loadList();
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const partId = onePart ? scope ?? view.parts[0]?.id ?? null : null;
  function next(event: FormEvent) {
    event.preventDefault();
    if (tab === "list" && picked === null) { setSave({ busy: false, error: "Pick a project first." }); return; }
    if (tab === "paste" && !url.trim()) { setSave({ busy: false, error: "Paste the Ravelry project link first." }); return; }
    setSave({ busy: false, error: null });
    void loadPreview(tab === "list" ? { ravelry_id: picked, url: "" } : { ravelry_id: null, url: url.trim() }, partId);
  }
  async function link(event: FormEvent) {
    event.preventDefault();
    if (!preview.data || save.busy) return;
    setSave({ busy: true, error: null });
    const reply = await ravelryCall<{ view: CraftScreenView }>(`/api/craft/${projectId}/ravelry/link`, {
      method: "POST", body: JSON.stringify({ ravelry_id: preview.data.plan.ravelry.id, part_id: preview.data.part_id, gear }),
    }, fetcher);
    if (!reply.ok || !reply.body?.view) { setSave({ busy: false, error: reply.error }); return; }
    onLinked(reply.body.view);
  }

  if (step === "preview") {
    const data = preview.data;
    return (
      <Sheet title={again ? "Import again from Ravelry" : "Import from Ravelry"} onClose={onClose}>
        <form onSubmit={link}>
          {preview.loading && <p className="craft-sheet-sub" role="status">Reading Ravelry…</p>}
          {preview.error && <p className="craft-sheet-error" role="alert">{preview.error}</p>}
          {data && <ImportPreview data={data} view={view} />}
          {data?.gear_differs && (
            <div className="craft-field">
              <p className="rv-k">{toolTitle(view.craft)} line under the name</p>
              <div className="craft-toggle" role="group" aria-label={`${toolTitle(view.craft)} line`}>
                <Button type="button" variant="toggle" size="sm" active={gear === "keep"} onClick={() => setGear("keep")}>Keep mine</Button>
                <Button type="button" variant="toggle" size="sm" active={gear === "ravelry"} onClick={() => setGear("ravelry")}>Use Ravelry&apos;s</Button>
              </div>
              <p className="craft-sheet-hint">{gear === "keep" ? `Stays: ${data.gear_mine}` : `Becomes: ${data.plan.gear}`}</p>
            </div>
          )}
          <div className="craft-sheet-foot">
            {data && <p className="craft-sheet-preview">{gear === "ravelry" ? data.summary_ravelry_gear : data.summary}</p>}
            {save.error && <p className="craft-sheet-error" role="alert">{save.error}</p>}
            <div className="craft-sheet-actions">
              <Button type="button" variant="secondary" size="lg" onClick={again ? onClose : () => { setStep("pick"); setSave({ busy: false, error: null }); }} disabled={save.busy}>{again ? "Cancel" : "Back"}</Button>
              {preview.error && ravelryRetryable(preview.reason)
                ? <Button type="button" variant="primary" size="lg" onClick={() => void loadPreview(again ? { ravelry_id: again.ravelry_id, url: again.url } : tab === "list" ? { ravelry_id: picked, url: "" } : { ravelry_id: null, url: url.trim() }, again ? again.part_id : partId)}>Retry</Button>
                : <Button type="submit" variant="primary" size="lg" disabled={!data || save.busy} aria-busy={save.busy || undefined}>{save.busy ? "Saving…" : again ? "Import again" : "Link and import"}</Button>}
            </div>
          </div>
        </form>
      </Sheet>
    );
  }

  return (
    <Sheet title="Link Ravelry project" onClose={onClose}>
      <form onSubmit={next}>
        <div className="craft-toggle" role="group" aria-label="How to find it">
          <Button type="button" variant="toggle" size="sm" active={tab === "list"} onClick={() => { setTab("list"); if (!listAsked.current) void loadList(); }}>My Ravelry projects</Button>
          <Button type="button" variant="toggle" size="sm" active={tab === "paste"} onClick={() => setTab("paste")}>Paste a link</Button>
        </div>
        {tab === "list" ? (
          <>
            <p className="craft-sheet-sub">Pick the Ravelry project for <strong>{view.project.name}</strong>.</p>
            {list.loading && <p className="craft-sheet-sub" role="status">Reading your Ravelry projects…</p>}
            {list.error && <div className="craft-sheet-error" role="alert">{list.error}{ravelryRetryable(list.reason) && <> <Button type="button" variant="secondary" size="sm" onClick={() => void loadList()}>Retry</Button></>}</div>}
            {!list.loading && !list.error && !list.projects.length && <p className="craft-sheet-sub">No projects on Ravelry yet. Baseline never makes a new Ravelry project.</p>}
            {list.projects.length > 0 && (
              <fieldset className="craft-choices rv-choices">
                <legend className="rv-sr">Your Ravelry projects</legend>
                {list.projects.map((project) => (
                  <label key={project.id} data-on={picked === project.id ? "" : undefined}>
                    <input type="radio" name="rv-project" value={project.id} checked={picked === project.id} onChange={() => setPicked(project.id)} />
                    <span>{project.name}</span>
                    <small>{[project.status_name, ravelryPercentText(project.progress)].filter(Boolean).join(" · ")}</small>
                  </label>
                ))}
              </fieldset>
            )}
            <p className="craft-sheet-hint">Newest first. Only your own projects. Baseline never makes a new Ravelry project.</p>
          </>
        ) : (
          <div className="craft-field">
            <label htmlFor="rv-url">Ravelry project link<span>from the project page</span></label>
            <Input id="rv-url" inputMode="url" autoComplete="off" placeholder="ravelry.com/projects/…" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
        )}
        {view.parts.length > 1 && (
          <div className="craft-field">
            <p className="rv-k">Link it to one bar on Ravelry</p>
            <div className="craft-toggle" role="group" aria-label="Link to">
              <Button type="button" variant="toggle" size="sm" active={!onePart} onClick={() => setOnePart(false)}>Whole project</Button>
              <Button type="button" variant="toggle" size="sm" active={onePart} onClick={() => { setOnePart(true); setScope(scope ?? view.active_part?.id ?? view.parts[0]?.id ?? null); }}>One piece…</Button>
            </div>
            {onePart && <Select aria-label="Piece" value={partId ?? ""} onChange={(e) => setScope(e.target.value)}>
              {view.parts.map((part) => <option key={part.id} value={part.id}>{part.name}</option>)}
            </Select>}
            <p className="craft-sheet-hint">&ldquo;One piece…&rdquo; is for when pieces are separate projects on Ravelry (Mitten 1 and Mitten 2).</p>
          </div>
        )}
        <div className="craft-sheet-foot">
          {save.error && <p className="craft-sheet-error" role="alert">{save.error}</p>}
          <div className="craft-sheet-actions">
            <Button type="button" variant="secondary" size="lg" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" size="lg">Next: preview</Button>
          </div>
        </div>
      </form>
    </Sheet>
  );
}

function ImportPreview({ data, view }: { data: Preview; view: CraftView }) {
  const { plan } = data;
  return (
    <>
      <p className="craft-sheet-sub">{view.project.name}{data.part_id ? ` · ${view.parts.find((p) => p.id === data.part_id)?.name ?? "one piece"}` : ""} ← Ravelry &ldquo;{plan.ravelry.name}&rdquo;</p>
      <div className="rv-card">
        <div>
          <p className="rv-k">Pattern</p>
          {plan.pattern ? <><p className="rv-v">{plan.pattern.name}</p><p className="rv-s">{plan.pattern.url
            ? [plan.pattern.designer, plan.pattern.free ? "free" : null].filter(Boolean).join(" · ") || "Designer not listed"
            : "Not a Ravelry pattern page, so no pattern link is saved."}</p></>
            : <p className="rv-s">No Ravelry pattern on this project.</p>}
        </div>
        <div>
          <p className="rv-k">Yarn</p>
          {plan.yarns.length ? <ul className="rv-yarns">{plan.yarns.map((yarn, i) => <li key={i}><p className="rv-v">{yarn.name}</p><p className="rv-s">{yarnFacts(yarn)}</p></li>)}</ul>
            : <p className="rv-s">No yarn on the Ravelry project.{plan.pattern_yarn ? ` The pattern calls for ${plan.pattern_yarn} (not added).` : ""}</p>}
        </div>
        <div><p className="rv-k">{toolTitle(view.craft)} · gauge</p><p className="rv-s">{[plan.needles, plan.gauge].filter(Boolean).join(" · ") || "Not listed"}</p></div>
        <div><p className="rv-k">Yardage</p><p className="rv-s">{plan.yardage ?? "Not listed"}</p></div>
      </div>
      <p className="craft-sheet-hint">Pattern text, PDFs and photos are never copied: links only. Your pieces and rows stay as they are.</p>
    </>
  );
}

// ── Send progress sheet ──────────────────────────────────────────────────────
export interface SendRead { part_id: string | null; link_id: string; ravelry_id: number | null;
  /** FR2: an earlier send that was never checked (from the server's saved copy, so it survives closing the sheet). */
  pending?: { copy_note_id: string; copy_note_title: string; sent_percent: number } | null;
  /** FR3: `unreadable` = Ravelry didn't answer (or answered something unreadable) while a send is pending. */
  ravelry: { name: string; progress: number | null; status_name: string | null; url: string; unreadable?: boolean }; here: RavelryProgress }
interface ChangedView { key: string; label: string; before_text: string; after_text: string; before_full?: string }
export interface SendResult {
  status: "same" | "sent" | "mismatch" | "unconfirmed" | "checked"; percent: number; ravelry_progress?: number | null; changed?: ChangedView[];
  copy_note_title?: string; status_name?: string | null; status_not_applied?: string | null; sent_percent?: number;
}

const UNCONFIRMED_TEXT = "Sent, but Baseline couldn't confirm. Check on Ravelry.";
export const CHECK_AGAIN_WORDS = "Baseline didn't answer, so the send may or may not have reached Ravelry. Tap Check again.";
/**
 * FR2 (Opus P2): what the sheet does with the send route's answer. Only Baseline's own readable answers count: a
 * result, or a refusal with its reason. Anything else after the request left (dropped connection, a 504 page, HTML,
 * a 500 without a reason) may have sent: Check again, never "Nothing changed".
 */
export function sendReplyState(reply: Reply<SendResult & { ravelry_progress?: number | null }>):
  { kind: "result"; result: SendResult } | { kind: "check"; error: string } | { kind: "lower"; from: number | null } | { kind: "changed"; error: string | null } | { kind: "refused"; error: string | null; reason: string } {
  const known = ["same", "sent", "mismatch", "unconfirmed", "checked"];
  if (reply.ok && reply.body && known.includes(String(reply.body.status))) return { kind: "result", result: reply.body as SendResult };
  if (reply.ok || reply.status === null || !reply.body || !reply.reason) return { kind: "check", error: CHECK_AGAIN_WORDS };
  if (reply.reason === "lower") return { kind: "lower", from: reply.body.ravelry_progress ?? null };
  if (reply.reason === "changed") return { kind: "changed", error: reply.error };
  return { kind: "refused", error: reply.error, reason: reply.reason };
}

/** The outcome in words (FR1): success only when Ravelry's check read shows it; never "nothing changed" after a write that may have landed. */
export function sendResultText(result: SendResult): string {
  const shows = ravelryPercentText(result.ravelry_progress ?? null);
  const statusNote = result.status_not_applied ? ` The status is still ${result.status_not_applied}.` : "";
  if (result.status === "same") return `Ravelry already shows ${result.percent}%. Nothing was sent.`;
  if (result.status === "unconfirmed") return UNCONFIRMED_TEXT;
  if (result.status === "checked") {
    const ok = result.ravelry_progress === result.sent_percent && !result.status_not_applied;
    return ok ? `Checked the earlier send: Ravelry shows ${shows}.` : `Checked the earlier send of ${result.sent_percent}%: Ravelry shows ${shows}.${statusNote}`;
  }
  if (result.status === "mismatch") return result.ravelry_progress === result.percent && result.status_not_applied
    ? `Sent, but the status didn't change on Ravelry.${statusNote} Check on Ravelry.`
    : `Sent, but Ravelry still shows ${shows}.${statusNote} Check on Ravelry.`;
  return `Ravelry now shows ${result.percent}%.`;
}

export function RavelrySendSheet({ projectId, view, link, onClose, onSent, fetcher = fetch, initialRead }: {
  projectId: string; view: CraftView; link: RavelryLinkView; onClose: () => void;
  onSent: (result: SendResult) => void; fetcher?: Fetcher;
  /** A preview already read (the sheet then doesn't read it again). */
  initialRead?: SendRead;
}) {
  const [read, setRead] = useState<{ loading: boolean; data: SendRead | null; error: string | null; reason: string | null }>(
    initialRead ? { loading: false, data: initialRead, error: null, reason: null } : { loading: true, data: null, error: null, reason: null });
  const [status, setStatus] = useState<RavelryStatusChoice>("keep");
  const [state, setState] = useState<{ busy: boolean; error: string | null; reason: string | null; lower: { from: number | null } | null; result: SendResult | null }>(
    { busy: false, error: null, reason: null, lower: null, result: null });
  // A new key for each new send; "Check again" after an unconfirmed send is a new request (the server checks the copy).
  const [key, setKey] = useState(sheetKey);
  const asked = useRef(false);
  async function load() {
    asked.current = true;
    setRead((current) => ({ ...current, loading: true, error: null, reason: null }));
    const q = link.part_id ? `?part_id=${encodeURIComponent(link.part_id)}` : "";
    const reply = await ravelryCall<SendRead>(`/api/craft/${projectId}/ravelry/send${q}`, {}, fetcher);
    setRead({ loading: false, data: reply.ok ? reply.body : null, error: reply.ok ? null : reply.error, reason: reply.reason });
  }
  useEffect(() => {
    const id = setTimeout(() => { if (!asked.current && !initialRead) void load(); }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The sheet shows the screen's own number (the server re-checks it and refuses another).
  const here = read.data?.here ?? ravelryProgress(view, link.part_id);
  const percent = percentFor(here, status);
  const ravelryNow = state.lower?.from !== undefined && state.lower ? state.lower.from : read.data?.ravelry.progress ?? null;
  const lowers = percent !== null && read.data !== null && (ravelryNow ?? 0) > percent;
  // FR2: a missing bar proves nothing ("already shows" needs a number).
  const same = percent !== null && read.data !== null && ravelryNow !== null && ravelryNow === percent && status === "keep";
  const word = view.parts.find((part) => part.id === (link.part_id ?? view.active_part?.id))?.row_word ?? "row";

  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (state.busy || percent === null || !read.data) return;
    setState((current) => ({ ...current, busy: true, error: null, reason: null }));
    // Bound to what this sheet showed (FR1): the link row, its scope and the Ravelry project id.
    const reply = await ravelryCall<SendResult & { percent?: number; ravelry_progress?: number | null }>(`/api/craft/${projectId}/ravelry/send`, {
      method: "POST", body: JSON.stringify({ part_id: read.data.part_id, link_id: read.data.link_id, ravelry_id: read.data.ravelry_id, expected_percent: percent, status,
        confirm_lower: lowers || state.lower !== null, key }),
    }, fetcher);
    setKey(sheetKey());
    const next = sendReplyState(reply);
    if (next.kind === "result") {
      const result = next.result;
      if (result.status === "sent" && !(result.changed?.length)) { onSent(result); return; }
      setState({ busy: false, error: null, reason: null, lower: null, result });
      if (result.status === "sent" || result.status === "mismatch" || result.status === "checked") onSent(result);
      return;
    }
    // The send may or may not have reached Ravelry. The next tap checks first.
    if (next.kind === "check") { setState({ busy: false, error: next.error, reason: "check", lower: null, result: null }); return; }
    if (next.kind === "lower") { setState({ busy: false, error: null, reason: null, lower: { from: next.from }, result: null }); return; }
    if (next.kind === "changed") { setState({ busy: false, error: next.error, reason: "changed", lower: null, result: null }); void load(); return; }
    setState({ busy: false, error: next.error, reason: next.reason, lower: null, result: null });
  }

  const result = state.result;
  // After an unconfirmed send (or a dropped answer) the only next step is a check; after a check that didn't land, a fresh send.
  // FR2 (Codex R2): an unchecked earlier send comes from the server, so a reopened sheet still offers Check again.
  const pending = !result && state.reason !== "check" ? read.data?.pending ?? null : null;
  const checkAgain = result?.status === "unconfirmed" || state.reason === "check" || pending !== null;
  const sendAgain = result?.status === "checked" && (result.ravelry_progress ?? 0) !== percent && !same;
  const again = () => setState({ busy: false, error: null, reason: null, lower: null, result: null });
  return (
    <Sheet title="Send progress to Ravelry" onClose={onClose}>
      <form onSubmit={send}>
        <p className="craft-sheet-sub">{view.project.name}{link.part_id ? ` · ${view.parts.find((p) => p.id === link.part_id)?.name ?? "one piece"}` : ""} → Ravelry &ldquo;{read.data?.ravelry.name ?? link.project.title}&rdquo;</p>
        {read.loading && <p className="craft-sheet-sub" role="status">Reading Ravelry…</p>}
        {read.error && <p className="craft-sheet-error" role="alert">{read.error}</p>}
        {read.data && (
          <div className="rv-pair">
            <div className="rv-from"><p className="rv-k">Ravelry now</p><p className="rv-big">{read.data.ravelry.unreadable ? "?" : `${ravelryNow ?? 0}%`}</p>
              <p className="rv-s">{read.data.ravelry.unreadable ? "Ravelry didn't answer" : [ravelryNow === null ? "not set" : null, read.data.ravelry.status_name].filter(Boolean).join(" · ")}</p></div>
            <span className="rv-arrow" aria-hidden="true">→</span>
            <div><p className="rv-k">Will show</p><p className="rv-big">{percent === null ? "–" : `${percent}%`}</p>{status !== "keep" && <p className="rv-s">{status === "finished" ? "Finished" : "In progress"}</p>}</div>
          </div>
        )}
        {percent !== null && <div className="rv-bar" aria-hidden="true"><i style={{ width: `${percent}%` }} />{ravelryNow !== null && <b style={{ left: `${Math.min(100, ravelryNow)}%` }} />}</div>}
        {here.parts.length > 1 && <ul className="rv-parts" aria-label="By piece">{here.parts.map((part) => <li key={part.part_id}><span>{part.name}</span><span>{partProgressText(part, here.by, word)}</span></li>)}</ul>}
        <p className="craft-sheet-hint">{here.percent === null ? `No ${word}s to count yet.` : progressBasisText(here, word)}</p>
        {!result && <div className="craft-field">
          <p className="rv-k">Status{read.data?.ravelry.status_name ? ` · Ravelry: ${read.data.ravelry.status_name}` : ""}</p>
          <div className="craft-toggle" role="group" aria-label="Status">
            <Button type="button" variant="toggle" size="sm" active={status === "keep"} onClick={() => setStatus("keep")}>Leave as is</Button>
            <Button type="button" variant="toggle" size="sm" active={status === "in_progress"} onClick={() => setStatus("in_progress")}>In progress</Button>
            <Button type="button" variant="toggle" size="sm" active={status === "finished"} disabled={!here.all_finished} onClick={() => setStatus("finished")}>Finished</Button>
          </div>
          {here.all_finished
            ? <p className="craft-sheet-hint">Every piece is finished. Pick Finished to send 100%.</p>
            : <p className="craft-sheet-hint">Finished turns on once every piece is finished. Until then the % stops at 99.</p>}
        </div>}
        {result && <SendOutcome result={result} url={read.data?.ravelry.url ?? link.project.url} />}
        {pending && (
          <div className="rv-alarm" role="alert">
            <h3>An earlier send wasn&apos;t confirmed</h3>
            <p>Baseline sent {pending.sent_percent}% but couldn&apos;t check Ravelry afterwards. Check again compares Ravelry with the copy saved before that send; nothing is sent.</p>
            <p>The copy is the note &ldquo;{pending.copy_note_title}&rdquo; on this project&apos;s notes.</p>
          </div>
        )}
        <div className="craft-sheet-foot">
          {pending ? <p className="craft-sheet-warn" role="status">{UNCONFIRMED_TEXT}</p>
            : result ? <p className={(result.status === "sent" || result.status === "checked") && !result.changed?.length && !result.status_not_applied ? "craft-sheet-preview" : "craft-sheet-warn"} role="status">{sendResultText(result)}{result.changed?.length ? " Ravelry changed more than the bar: see above." : ""}</p>
            : lowers ? <p className="craft-sheet-warn" role="status">Sending lowers Ravelry from {ravelryNow}% to {percent}%. Did you move the bar on Ravelry yourself, or rip back {word}s here?</p>
            : same ? <p className="craft-sheet-preview" role="status">Ravelry already shows {percent}%. Nothing to send.</p>
            : <p className="craft-sheet-preview">{SEND_SMALL_PRINT}</p>}
          {state.error && <p className="craft-sheet-error" role="alert">{state.error}</p>}
          <div className="craft-sheet-actions">
            <Button type="button" variant="secondary" size="lg" onClick={onClose} disabled={state.busy}>{result ? "Close" : lowers ? "Keep Ravelry's" : "Cancel"}</Button>
            {checkAgain ? <Button type="button" variant="primary" size="lg" disabled={state.busy} aria-busy={state.busy || undefined} onClick={() => { void send(); }}>{state.busy ? "Checking…" : "Check again"}</Button>
              : sendAgain ? <Button type="button" variant="primary" size="lg" onClick={again}>Send again…</Button>
              : result ? <a className="craft-link-button" href={read.data?.ravelry.url ?? link.project.url} target="_blank" rel="noopener noreferrer">View on Ravelry ↗</a>
              : read.error && ravelryRetryable(read.reason) ? <Button type="button" variant="primary" size="lg" onClick={() => void load()}>Retry</Button>
              : <Button type="submit" variant="primary" size="lg" disabled={state.busy || read.loading || !read.data || percent === null || same} aria-busy={state.busy || undefined}>
                {state.busy ? "Sending…" : ravelryRetryable(state.reason) ? "Retry" : lowers ? "Send anyway" : `Send ${percent ?? "–"}%`}
              </Button>}
          </div>
        </div>
      </form>
    </Sheet>
  );
}

function SendOutcome({ result, url }: { result: SendResult; url: string }) {
  const changed = result.changed ?? [];
  const alarm = useRef<HTMLDivElement>(null);
  // The warning is the most important thing on the sheet: bring it into view (a phone shows the top of the sheet).
  useEffect(() => { alarm.current?.scrollIntoView?.({ block: "start" }); }, []);
  return (
    <>
      {result.status === "unconfirmed" && (
        <div className="rv-alarm" role="alert" ref={alarm}>
          <h3>Sent, but Baseline couldn&apos;t confirm</h3>
          <p>The send left Baseline, but Ravelry didn&apos;t answer when Baseline checked. It may or may not have changed. Look at the project on Ravelry; Check again compares it with the copy.</p>
          <p>A full copy from before the send is saved in Baseline{result.copy_note_title ? <> as the note &ldquo;{result.copy_note_title}&rdquo;</> : null}, on this project&apos;s notes.</p>
          <p><a href={url} target="_blank" rel="noopener noreferrer">Open the project on Ravelry ↗</a></p>
        </div>
      )}
      {changed.length > 0 && (
        <div className="rv-alarm" role="alert" ref={alarm}>
          <h3>Ravelry changed more than the progress bar</h3>
          <p>Changed: <strong>{[...new Set(changed.map((field) => field.label))].join(", ")}</strong>. Check the project on Ravelry. Here is what it said before the send:</p>
          <ul>{changed.map((field) => (
            <li key={field.key}><strong>{field.label}</strong><span>Before: {field.before_text}</span><span>Now: {field.after_text}</span>
              {field.before_text !== "(empty)" && <CopyButton text={field.before_full ?? field.before_text} label={`Copy the old ${field.label.toLowerCase()}`} />}</li>
          ))}</ul>
          <p>A full copy from before the send is saved in Baseline{result.copy_note_title ? <> as the note &ldquo;{result.copy_note_title}&rdquo;</> : null}, on this project&apos;s notes.</p>
          <p><a href={url} target="_blank" rel="noopener noreferrer">Open the project on Ravelry ↗</a></p>
        </div>
      )}
    </>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <Button type="button" variant="secondary" size="xs" aria-label={label} onClick={() => { void navigator.clipboard?.writeText(text).then(() => setDone(true), () => setDone(false)); }}>{done ? "Copied" : "Copy"}</Button>;
}
