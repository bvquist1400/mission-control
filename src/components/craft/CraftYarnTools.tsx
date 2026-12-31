"use client";
/**
 * Craft slice 2 Part C: the Yarn & tools tab: the yarn, the needles line, the row gauge, the pattern and Ravelry, each
 * with its own Edit. The yarn and needles forms are Ravelry 2a's sheet (CraftGear); Ravelry's own actions (Import again,
 * Unlink) are in its card, behind "Ravelry details". The row gauge (084's column) is typed here: with it, a measured
 * section says "about 2.9 in so far"; without it, nothing is estimated from length. Ravelry's gauge is only a hint beside it.
 */
import { useState, type FormEvent } from "react";
import { Icon } from "@/components/craft/CraftChrome";
import { RavelryLine, yarnFacts, type LastSend } from "@/components/craft/CraftRavelry";
import type { GearFocus } from "@/components/craft/CraftGear";
import type { Send } from "@/components/craft/CraftSheets";
import type { CraftView } from "@/lib/craft";
import { toolWord } from "@/lib/craft/needles";
import { gaugeInGear, parseRowGauge, rowGaugeText } from "@/lib/craft/pattern-view";
import type { RavelryLinkView, RavelryState } from "@/lib/ravelry/types";

export interface YarnToolsProps {
  view: CraftView & { ravelry?: RavelryState | null };
  ravelryLink: RavelryLinkView | null; ravelryOpen: boolean; lastSend: LastSend | null; offline: boolean;
  /** The screen's own write: the row gauge saves through it, and its words show in the form. */
  send: Send;
  on: { gear: (focus: GearFocus) => void; ravelryLink: () => void; ravelrySend: () => void; ravelry: () => void; ravelryEdits?: () => void };
}
export function CraftYarnTools({ view, ravelryLink: link, ravelryOpen, lastSend, offline, send, on }: YarnToolsProps) {
  const yarns = view.ravelry?.yarns ?? null;
  const partName = (id: string | null) => (id && view.parts.length > 1 ? view.parts.find((part) => part.id === id)?.name ?? null : null);
  return (
    <div className="ck-pattern craft-inside">
      <div className="ck-pattern-head"><h2>Yarn &amp; tools</h2></div>
      <section className="ck-tool" aria-label="Yarn"><h3>Yarn</h3>
        {yarns?.length ? <ul>{yarns.map((yarn) => (
          <li key={yarn.id}><p>{yarn.name}{partName(yarn.part_id) && ` · ${partName(yarn.part_id)}`} <button type="button" className="rv-go" onClick={() => on.gear({ edit: yarn.id })} aria-label={`Edit yarn ${yarn.name}`}>Edit</button></p><small>{yarnFacts(yarn)}</small></li>
        ))}</ul> : yarns && <p>No yarn listed yet.</p>}
        <button type="button" className="rv-go" onClick={() => on.gear("yarn")}>{yarns ? "Add yarn" : "Open the yarn list"}</button>
      </section>
      <section className="ck-tool" aria-label={view.craft === "crochet" ? "Hook" : "Needles"}><h3>{view.craft === "crochet" ? "Hook" : "Needles"}</h3>
        <p>{view.gear ?? `No ${toolWord(view.craft)} line yet.`} <button type="button" className="rv-go" onClick={() => on.gear("needles")} aria-label={`Edit the ${toolWord(view.craft)} line`}>{view.gear ? "Edit" : "Add"}</button></p>
      </section>
      <RowGauge value={view.row_gauge} hint={gaugeInGear(view.gear)} fromRavelry={Boolean(link)} offline={offline} measures={view.has_measured !== false} tool={toolWord(view.craft)}
        onSave={async (value) => (await send("row-gauge", { rows_per_inch: value })).error} />
      <section className="ck-tool" aria-label="Pattern"><h3>Pattern</h3>
        {link?.pattern ? <p>{link.pattern.name}{link.pattern.designer && <small>{link.pattern.designer}</small>}</p> : <p>{link ? "No Ravelry pattern on this project." : "No pattern linked."}</p>}
      </section>
      {view.ravelry && (
        <section className="ck-tool" aria-label="Ravelry"><h3>Ravelry</h3>
          <RavelryLine state={view.ravelry} view={view} lastSend={lastSend} onLink={on.ravelryLink} onSend={on.ravelrySend} onCard={on.ravelry} onEdits={on.ravelryEdits} />
          {link && ravelryOpen && <div className="ck-tool-row"><button type="button" className="ck-outline" onClick={on.ravelry}><Icon name="yarn" />Ravelry details</button><a className="rv-go" href={link.project.url} target="_blank" rel="noopener noreferrer">View on Ravelry ↗</a></div>}
        </section>
      )}
    </div>
  );
}

/** "7 rows per inch · Edit"; the form saves with Enter, and an empty box with Clear takes the gauge away. */
export function RowGauge({ value, hint, fromRavelry, offline, onSave, startOpen = false, measures = true, tool = "needles" }: { measures?: boolean; tool?: string; value: number | null; hint: string | null; fromRavelry: boolean; offline: boolean; onSave: (value: number | null) => Promise<string | null>; startOpen?: boolean }) {
  const [text, setText] = useState<string | null>(startOpen ? (value === null ? "" : String(value)) : null);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  async function save(next: number | null) {
    setState({ busy: true, error: null });
    const error = await onSave(next);
    setState({ busy: false, error });
    if (!error) setText(null);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const typed = parseRowGauge(text ?? "");
    if ("error" in typed) { setState({ busy: false, error: typed.error }); return; }
    void save(typed.value);
  }
  const off = state.busy || offline;
  return (
    <section className="ck-tool" aria-label="Row gauge"><h3>Row gauge</h3>
      {text === null ? <p>{value === null ? "Not set." : rowGaugeText(value)} <button type="button" className="rv-go" onClick={() => { setState({ busy: false, error: null }); setText(value === null ? "" : String(value)); }} aria-label={value === null ? "Add your row gauge" : "Edit your row gauge"}>{value === null ? "Add" : "Edit"}</button></p> : (
        <form className="ck-gauge" onSubmit={submit}>
          <label htmlFor="ck-row-gauge">Rows per inch</label>
          <input id="ck-row-gauge" inputMode="decimal" autoComplete="off" autoFocus value={text} maxLength={8} onChange={(event) => setText(event.target.value)} />
          <button type="submit" className="ck-primary" disabled={off} aria-busy={state.busy || undefined}>{state.busy ? "Saving…" : "Save"}</button>
          <button type="button" className="ck-outline" onClick={() => { setText(null); setState({ busy: false, error: null }); }} disabled={state.busy}>Cancel</button>
          {value !== null && <button type="button" className="rv-go" onClick={() => { void save(null); }} disabled={off}>Clear</button>}
          <small>Count the rows in 4 in of your knitting and divide by 4.</small>
        </form>
      )}
      {state.error && <p className="ck-tool-error" role="alert">{state.error}</p>}
      {hint && <small>{fromRavelry ? "Ravelry's gauge" : `In your ${tool} line`}: {hint}</small>}
      {value === null && text === null && measures && <small>With it, a measured section also says about how long it is so far.</small>}
    </section>
  );
}
