"use client";
/**
 * Ravelry 2a: fix the needles line and the yarn rows by hand. One sheet ("Needles & yarn", the craft sheets' look):
 * the needles line with Save, the yarn rows with Edit / Remove each, and Add yarn. Every save is the same two calls
 * the AI assistant makes (preview → commit with its token), so a change made elsewhere since the sheet loaded is
 * refused ("changed … Preview again") instead of overwritten. What Save will do is shown first (gearChangeSummary,
 * the server's own words). No Ravelry call here: this edits Baseline's craft tables; on a linked project the needles
 * and the gauge then go to Ravelry by themselves (Ravelry 2b, src/lib/ravelry/edits.ts).
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import {
  GEAR_MAX, YARN_COLOR_MAX, YARN_NAME_MAX, YARN_WEIGHT_MAX, GearInputError, gearChangeSummary, parseGearChange, yarnColorText,
  type GearChange, type GearYarnRow, type GearYarnView,
} from "@/lib/craft/gear";
import { ravelryPartsText } from "@/lib/ravelry/fields";
import { RAVELRY_YARN_ROLE } from "@/lib/ravelry/words";

export interface GearRead { project_id: string; project: string; craft?: string; needles: string | null; yarns: GearYarnView[] }
type Fetcher = typeof fetch;
export type GearFocus = "needles" | "yarn" | { edit: string };

/** Preview, then commit with the preview's token. A dropped connection or an unreadable answer says so; nothing is assumed saved. */
export async function saveGearChange(projectId: string, change: GearChange, fetcher: Fetcher = fetch): Promise<{ ok: true; summary: string; view: unknown; gear: GearRead } | { ok: false; error: string }> {
  const post = async (path: string, body: unknown) => {
    try {
      const res = await fetcher(`/api/craft/${projectId}/${path}`, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json().catch(() => null) as Record<string, unknown> | null;
      return { ok: res.ok && json !== null, json, status: res.status };
    } catch {
      return { ok: false, json: null, status: null };
    }
  };
  const failed = (reply: { json: Record<string, unknown> | null; status: number | null }) =>
    ({ ok: false as const, error: typeof reply.json?.error === "string" ? reply.json.error : reply.status === null ? "Not saved: the connection dropped. Try again." : "Not saved. Try again." });
  const preview = await post("gear/preview", { change });
  if (!preview.ok) return failed(preview);
  const commit = await post("gear", { change, token: preview.json?.token });
  if (!commit.ok) return failed(commit);
  return { ok: true, summary: String(commit.json?.summary ?? ""), view: commit.json?.view, gear: commit.json?.gear as GearRead };
}

/** The sheet's rows as the summary words need them (the server's shape back to stored columns). */
function rowsOf(gear: GearRead): GearYarnRow[] {
  return gear.yarns.map((y) => ({ id: y.id, part_id: y.part_id, role: y.from_ravelry ? RAVELRY_YARN_ROLE : null, name: y.name, color: yarnColorText(y.colour, y.lot),
    weight: y.weight, yards_per_skein: y.yards_per_skein, skeins_on_hand: y.skeins, yards_needed: y.yards_needed, yards_needed_min: y.yards_needed_min, updated_at: "" }));
}
/** What Save will do, or the reason it can't, from the form as typed. */
export function gearDraftSummary(gear: GearRead, raw: unknown): { change: GearChange | null; text: string | null; error: string | null } {
  try {
    const change = parseGearChange(raw);
    const text = gearChangeSummary(change, { gear: gear.needles, yarns: rowsOf(gear) }, gear.craft);
    return { change: text ? change : null, text: text ?? "No change yet.", error: null };
  } catch (error) {
    return { change: null, text: null, error: error instanceof GearInputError ? error.message : "Check the fields." };
  }
}

interface YarnDraft { name: string; colour: string; lot: string; weight: string; skeins: string; yards_per_skein: string }
const EMPTY: YarnDraft = { name: "", colour: "", lot: "", weight: "", skeins: "", yards_per_skein: "" };
const draftOf = (y: GearYarnView): YarnDraft => ({ name: y.name, colour: y.colour ?? "", lot: y.lot ?? "", weight: y.weight ?? "", skeins: y.skeins === null ? "" : String(y.skeins), yards_per_skein: y.yards_per_skein === null ? "" : String(y.yards_per_skein) });
/** The change a yarn form sends: an add carries every field; an edit only the fields that differ from the row. */
export function yarnChange(draft: YarnDraft, row: GearYarnView | null): Record<string, unknown> {
  const value = (text: string) => (text.trim() === "" ? null : text.trim());
  const amount = (text: string) => (text.trim() === "" ? null : /^[0-9]+(\.[0-9]+)?$/.test(text.trim()) ? Number(text.trim()) : text.trim());
  const yarn: Record<string, unknown> = { name: draft.name.trim(), colour: value(draft.colour), lot: value(draft.lot), weight: value(draft.weight), skeins: amount(draft.skeins), yards_per_skein: amount(draft.yards_per_skein) };
  if (!row) return { kind: "yarn_add", part_id: null, yarn };
  const was: Record<string, unknown> = { name: row.name, colour: row.colour, lot: row.lot, weight: row.weight, skeins: row.skeins, yards_per_skein: row.yards_per_skein };
  return { kind: "yarn_edit", yarn_id: row.id, yarn: Object.fromEntries(Object.entries(yarn).filter(([key, v]) => String(v ?? "") !== String(was[key] ?? ""))) };
}

export function GearSheet({ projectId, focus, initial = null, onClose, onSaved, fetcher = fetch, toRavelry = false }: {
  projectId: string; focus: GearFocus; initial?: GearRead | null; onClose: () => void;
  /** Ravelry 2b: the needles line also goes to the linked Ravelry project. */
  toRavelry?: boolean;
  onSaved: (view: unknown, summary: string) => void; fetcher?: Fetcher;
}) {
  const [gear, setGear] = useState<GearRead | null>(initial);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [needles, setNeedles] = useState(initial?.needles ?? "");
  const [editing, setEditing] = useState<string | "new" | null>(typeof focus === "object" ? focus.edit : null);
  const [draft, setDraft] = useState<YarnDraft>(() => {
    const row = initial && typeof focus === "object" ? initial.yarns.find((y) => y.id === focus.edit) : null;
    return row ? draftOf(row) : EMPTY;
  });
  const [removing, setRemoving] = useState<string | null>(null);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  // Fix round 1 (phone): a form's problems show (red) only after Save was tried; before, one neutral line.
  const [attempted, setAttempted] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  // Opening a row's form (or Add yarn) brings it into view and puts the cursor in its first field.
  useEffect(() => {
    if (!editing || !gear) return;
    const id = requestAnimationFrame(() => {
      formRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
      firstFieldRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [editing, gear]);

  useEffect(() => {
    if (initial) return;
    let live = true;
    (async () => {
      try {
        const res = await fetcher(`/api/craft/${projectId}/gear`, { cache: "no-store" });
        const json = await res.json().catch(() => null) as GearRead & { error?: string } | null;
        if (!live) return;
        if (!res.ok || !json) { setLoadError(json?.error ?? "Couldn't load the yarn and tools. Close and try again."); return; }
        setGear(json); setNeedles(json.needles ?? "");
        if (typeof focus === "object") { const row = json.yarns.find((y) => y.id === focus.edit); if (row) setDraft(draftOf(row)); else setEditing(null); }
      } catch { if (live) setLoadError("Couldn't load the yarn and tools. Close and try again."); }
    })();
    return () => { live = false; };
  }, [projectId, initial, focus, fetcher]);

  async function save(change: GearChange | null) {
    if (!change) return;
    setState({ busy: true, error: null });
    const reply = await saveGearChange(projectId, change, fetcher);
    if (!reply.ok) { setState({ busy: false, error: reply.error }); return; }
    setState({ busy: false, error: null });
    setGear(reply.gear); setNeedles(reply.gear?.needles ?? ""); setEditing(null); setRemoving(null); setDraft(EMPTY); setAttempted(false);
    onSaved(reply.view, reply.summary);
  }

  const needlesDraft = gear ? gearDraftSummary(gear, { kind: "needles", needles: needles.trim() || null }) : null;
  const editRow = gear && editing && editing !== "new" ? gear.yarns.find((y) => y.id === editing) ?? null : null;
  const yarnDraft = gear && editing ? gearDraftSummary(gear, yarnChange(draft, editRow)) : null;
  const field = (key: keyof YarnDraft, label: string, max: number, extra: { inputMode?: "decimal"; placeholder?: string } = {}) => (
    <div className="craft-field">
      <label htmlFor={`gear-${key}`}>{label}</label>
      <Input id={`gear-${key}`} ref={key === "name" ? firstFieldRef : undefined} value={draft[key]} maxLength={max} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} {...extra} />
    </div>
  );
  const openForm = (target: string | "new", row: GearYarnView | null) => {
    setEditing(target); setDraft(row ? draftOf(row) : EMPTY); setRemoving(null); setAttempted(false); setState({ busy: false, error: null });
  };
  const closeForm = () => { setEditing(null); setAttempted(false); setState({ busy: false, error: null }); };
  /** Before Save is tried: "No change yet." / what Add needs, in the neutral style. After: the problem, red. */
  const draftLine = (() => {
    if (!yarnDraft) return null;
    if (!yarnDraft.error) return <p className="craft-sheet-preview">{yarnDraft.text}</p>;
    if (attempted) return <p className="craft-sheet-error" role="alert">{yarnDraft.error}</p>;
    const calm = editing === "new" && !draft.name.trim() ? "Type the yarn's name to add it." : editing !== "new" && /Say which yarn fields change/.test(yarnDraft.error) ? "No change yet." : yarnDraft.error;
    return <p className="craft-sheet-hint">{calm}</p>;
  })();
  const yarnForm = editing && (
    <form ref={formRef} onSubmit={(e: FormEvent) => { e.preventDefault(); setAttempted(true); void save(yarnDraft?.change ?? null); }} aria-label={editing === "new" ? "Add yarn" : "Edit yarn"}>
      <p className="rv-k">{editing === "new" ? "Add yarn" : `Edit ${editRow?.name ?? "yarn"}`}</p>
      {field("name", "Yarn", YARN_NAME_MAX, { placeholder: "e.g. Malabrigo Rios" })}
      {field("colour", "Colour", YARN_COLOR_MAX)}
      {field("lot", "Dye lot", YARN_COLOR_MAX)}
      {field("weight", "Weight", YARN_WEIGHT_MAX, { placeholder: "e.g. worsted" })}
      {field("skeins", "Skeins", 12, { inputMode: "decimal" })}
      {field("yards_per_skein", "Yards per skein", 12, { inputMode: "decimal" })}
      {editRow?.from_ravelry && <p className="craft-sheet-hint">This row came from Ravelry: Import again will replace it. Add a typed row to keep a change for good.</p>}
      <div className="craft-sheet-foot">
        {draftLine}
        {state.error && <p className="craft-sheet-error" role="alert">{state.error}</p>}
        <div className="craft-sheet-actions">
          <Button type="button" variant="secondary" size="lg" onClick={closeForm} disabled={state.busy}>Cancel</Button>
          <Button type="submit" variant="primary" size="lg" disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : editing === "new" ? "Add yarn" : "Save yarn"}</Button>
        </div>
      </div>
    </form>
  );

  const tool = gear?.craft === "crochet" ? "Hook" : "Needles";
  return (
    <Modal open onClose={onClose} title={gear ? `${tool} & yarn` : "Yarn & tools"}>
      <div className="craft-sheet rv-sheet">
        {loadError && <p className="craft-sheet-error" role="alert">{loadError}</p>}
        {!gear && !loadError && <p className="craft-sheet-hint">Loading…</p>}
        {gear && (
          <>
            <form onSubmit={(e: FormEvent) => { e.preventDefault(); void save(needlesDraft?.change ?? null); }} aria-label={`${tool} line`}>
              <div className="craft-field">
                <label htmlFor="gear-needles">{tool} line<span>{needles.length}/{GEAR_MAX}</span></label>
                <Input id="gear-needles" value={needles} maxLength={GEAR_MAX} placeholder="e.g. US 8 / 5 mm · 20 sts = 4 in" autoFocus={focus === "needles"} onChange={(e) => setNeedles(e.target.value)} />
              </div>
              {needlesDraft && (needlesDraft.error ? <p className="craft-sheet-error" role="alert">{needlesDraft.error}</p> : needlesDraft.change && <p className="craft-sheet-preview">{needlesDraft.text}{toRavelry && ravelryPartsText(gear.needles, needles)}</p>)}
              {needlesDraft?.change && <div className="rv-links"><Button type="submit" variant="primary" size="sm" disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : `Save ${tool.toLowerCase()}`}</Button></div>}
            </form>
            <div className="rv-card">
              <div>
                <p className="rv-k">Yarn</p>
                {gear.yarns.length ? <ul className="rv-yarns">{gear.yarns.map((y) => (
                  <li key={y.id}>
                    <p className="rv-v">{y.name}<small className="rv-typed">{y.from_ravelry ? " · from Ravelry" : " · typed"}{y.part ? ` · ${y.part}` : ""}</small></p>
                    <p className="rv-s">{[yarnColorText(y.colour, y.lot), y.weight, y.skeins !== null ? `${y.skeins} ${y.skeins === 1 ? "skein" : "skeins"}` : null, y.yards_per_skein !== null ? `${y.yards_per_skein} yd each` : null, y.pattern_needs].filter(Boolean).join(" · ") || "No details yet"}</p>
                    <div className="rv-links">
                      <button type="button" onClick={() => openForm(y.id, y)} disabled={state.busy} aria-label={`Edit yarn ${y.name}`}>Edit</button>
                      <button type="button" onClick={() => { closeForm(); setRemoving(y.id); }} disabled={state.busy} aria-label={`Remove yarn ${y.name}`}>Remove</button>
                    </div>
                    {removing === y.id && (
                      <div className="rv-confirm" role="group" aria-label={`Remove yarn ${y.name}`}>
                        <p>{gearDraftSummary(gear, { kind: "yarn_remove", yarn_id: y.id }).text}</p>
                        <Button variant="secondary" size="sm" onClick={() => setRemoving(null)} disabled={state.busy}>Keep</Button>
                        <Button variant="danger" size="sm" onClick={() => { void save({ kind: "yarn_remove", yarn_id: y.id }); }} disabled={state.busy} aria-busy={state.busy || undefined}>Remove</Button>
                      </div>
                    )}
                    {editing === y.id && yarnForm}
                  </li>
                ))}</ul> : <p className="rv-s">No yarn on this project yet.</p>}
                {editing === null && <div className="rv-links"><button type="button" onClick={() => openForm("new", null)} disabled={state.busy}>Add yarn</button></div>}
                {editing === "new" && yarnForm}
              </div>
            </div>
            {!editing && state.error && <p className="craft-sheet-error" role="alert">{state.error}</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
