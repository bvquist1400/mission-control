"use client";
/**
 * Ravelry 2b Release A on the craft screen: the edits (needles, gauge, notes) that go to Ravelry by themselves. The
 * Ravelry line says where they stand (Up to date, Waiting, Couldn't send, or what Baseline needs from Brent), and one
 * sheet holds everything there is to do about them. While the screen is open it also asks the server to send what is
 * due: the retry of a send that failed, or of one that never left. The server decides; the screen never writes to Ravelry.
 */
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { ravelryCall } from "@/components/craft/CraftRavelry";
import type { RavelryEditView, RavelryEdits, RavelryLinkView, RavelryState } from "@/lib/ravelry/types";
import { EDIT_LOST, EDIT_REASONS, EDIT_WAIT_MS } from "@/lib/ravelry/words";

type Fetcher = typeof fetch;
const NAMES = { needles: "Needles", gauge: "Gauge", notes: "Notes" } as const;
const nameOf = (item: RavelryEditView, crochet: boolean) => (item.field === "needles" && crochet ? "Hook" : NAMES[item.field]);
const listed = (words: string[]) => (words.length < 2 ? words[0] ?? "" : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** The edits of the Ravelry project a link opens. */
export const editsOf = (state: RavelryState | null | undefined, link: RavelryLinkView | null): RavelryEditView[] =>
  (link && state?.edits ? state.edits.items.filter((item) => item.ravelry_id === link.project.ravelry_id) : []);

export type EditsStatus = { state: "off" | "pick" | "failed" | "waiting" | "other" | "sent"; text: string; button: string | null };
/** One short status for the line, the thing that needs him first; null while no edit has gone yet. */
export function editsStatus(edits: RavelryEdits | null | undefined, items: RavelryEditView[], crochet = false): EditsStatus | null {
  if (!edits) return null;
  const names = (picked: RavelryEditView[]) => listed(picked.map((item, i) => (i ? nameOf(item, crochet).toLowerCase() : nameOf(item, crochet))));
  const changed = items.filter((item) => item.state === "changed"), ask = items.filter((item) => item.state === "ask");
  if (changed.length) return { state: "pick", text: `${names(changed)} changed on Ravelry`, button: "Pick one" };
  if (ask.length) return { state: "pick", text: `Can't read the ${names(ask).toLowerCase()}`, button: "Fill in" };
  const pending = items.filter((item) => item.state === "waiting" || item.state === "failed");
  if (pending.length && !edits.on) return { state: "off", text: "Not sent, turned off", button: null };
  if (pending.some((item) => item.state === "failed")) return { state: "failed", text: "Couldn't send", button: "See why" };
  if (pending.length) return { state: "waiting", text: "Waiting", button: null };
  if (items.some((item) => item.warning)) return { state: "other", text: "Something else changed too", button: "See" };
  return items.some((item) => item.sent) ? { state: "sent", text: "Up to date", button: null } : null;
}

/** "Edits: Up to date" on the Ravelry line. */
export function RavelryEditsLine({ state, link, crochet, onOpen }: { state: RavelryState; link: RavelryLinkView | null; crochet: boolean; onOpen?: () => void }) {
  const status = editsStatus(state.edits, editsOf(state, link), crochet);
  if (!status) return null;
  return (
    <span className="rv-edits" data-state={status.state}>
      <span role="status">Edits: <span className="rv-pct">{status.text}</span></span>
      {status.button && onOpen && state.available && <button type="button" className="rv-go" onClick={onOpen}>{status.button}</button>}
    </span>
  );
}

/** When this screen should next ask the server to send (ms from now), or null: nothing due, or only by a tap. */
export function nextAsk(items: RavelryEditView[], now: number): number | null {
  const times = items.flatMap((item) => {
    const again = item.next_try_at ? Date.parse(item.next_try_at) : null;
    // The server sends by itself after a quiet moment; the screen is only there in case it didn't.
    if (item.state === "waiting") return [again ?? Date.parse(item.edited_at) + EDIT_WAIT_MS];
    return item.state === "failed" && again !== null ? [again] : [];
  });
  return times.length ? Math.max(2_000, Math.min(...times) - now) : null;
}

/** Keeps asking while something is due, more slowly each time nothing came of it. `looks` changes when the page is looked at again. */
export function useRavelryEdits(projectId: string, state: RavelryState | null | undefined, offline: boolean, looks: number, onEdits: (edits: RavelryEdits) => void) {
  const items = state?.available && state.edits?.on ? state.edits.items.filter((item) => item.state === "waiting" || item.state === "failed") : [];
  const key = JSON.stringify(items.map((item) => [item.ravelry_id, item.field, item.state, item.edited_at, item.next_try_at]));
  const [asked, setAsked] = useState({ key: "", times: 0 });
  useEffect(() => {
    if (offline) return;
    const wait = nextAsk(JSON.parse(key).map(([ravelry_id, field, itemState, edited_at, next_try_at]: unknown[]) => ({ ravelry_id, field, state: itemState, edited_at, next_try_at }) as RavelryEditView), Date.now());
    if (wait === null) return;
    const times = asked.key === key ? asked.times : 0;
    let live = true;
    const id = setTimeout(async () => {
      if (document.visibilityState !== "visible") return;
      const reply = await ravelryCall<{ edits: RavelryEdits | null }>(`/api/craft/${projectId}/ravelry/edits`, { method: "POST", body: JSON.stringify({ action: "run" }) });
      if (!live) return;
      setAsked({ key, times: times + 1 });
      if (reply.ok && reply.body?.edits) onEdits(reply.body.edits);
    }, Math.max(wait, times ? Math.min(300_000, 15_000 * 2 ** (times - 1)) : 0));
    return () => { live = false; clearTimeout(id); };
  }, [projectId, key, offline, looks, asked, onEdits]);
}

// ── The sheet ────────────────────────────────────────────────────────────────
export function RavelryEditsSheet({ projectId, state, link, crochet, onClose, onEdits, fetcher = fetch, initialSizes = null }: {
  projectId: string; state: RavelryState; link: RavelryLinkView; crochet: boolean; onClose: () => void; onEdits: (edits: RavelryEdits) => void; fetcher?: Fetcher; initialSizes?: Size[] | null;
}) {
  const items = editsOf(state, link);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function act(label: string, body: Record<string, unknown>) {
    setBusy(label); setError(null);
    const url = `/api/craft/${projectId}/ravelry/edits`;
    const reply = await ravelryCall<{ edits: RavelryEdits | null }>(url, { method: "POST", body: JSON.stringify(body) }, fetcher);
    if (reply.ok && reply.body?.edits) onEdits(reply.body.edits);
    else {
      setError(reply.reason === "busy" ? "No answer. Try again." : reply.error);
      // Answered for something that has moved on: show what there is now (this asks for nothing to be sent).
      if (reply.reason === "changed") { const now = await ravelryCall<{ edits: RavelryEdits | null }>(url, { method: "POST", body: JSON.stringify({ action: "run" }) }, fetcher); if (now.body?.edits) onEdits(now.body.edits); }
    }
    setBusy(null);
  }
  const target = (item: RavelryEditView) => ({ ravelry_id: item.ravelry_id, field: item.field });
  const pending = items.filter((item) => item.state === "waiting" || item.state === "failed"), why = pending.find((item) => item.state === "failed")?.reason ?? pending.find((item) => item.reason)?.reason ?? null;
  const off = busy !== null;
  return (
    <Modal open onClose={onClose} title="Edits to Ravelry">
      <div className="craft-sheet rv-sheet">
        <p className="craft-sheet-sub">Needles, gauge and notes you edit here go to Ravelry &ldquo;{link.project.title}&rdquo; by themselves. Notes go to the private notes.</p>
        {items.map((item) => item.changed && (
          <section className="rv-card rv-edit" key={item.changed.id} aria-label={`${nameOf(item, crochet)} changed on Ravelry`}>
            <div><p className="rv-v">{item.field === "notes" ? "These notes were changed on Ravelry" : `The ${nameOf(item, crochet).toLowerCase()} on Ravelry ${item.field === "needles" && !crochet ? "are" : "is"} not what Baseline last knew`}</p><p className="rv-s">{item.changed.lost ? EDIT_LOST : "Which one stays?"}</p></div>
            <div><p className="rv-k">On Ravelry</p><p className="rv-words">{item.changed.ravelry}</p></div>
            <div><p className="rv-k">In Baseline</p><p className="rv-words">{item.changed.baseline || "nothing"}</p></div>
            <div className="rv-picks">
              <Button type="button" variant="secondary" size="lg" disabled={off} onClick={() => { void act("keep", { action: "keep", ...target(item), id: item.changed!.id, stays: "ravelry" }); }}>Keep Ravelry&apos;s</Button>
              {!item.changed.lost && <Button type="button" variant="primary" size="lg" disabled={off} aria-busy={busy === "use" || undefined} onClick={() => { void act("use", { action: "keep", ...target(item), id: item.changed!.id, stays: "baseline" }); }}>{busy === "use" ? "Sending…" : "Send Baseline's"}</Button>}
              <p className="craft-sheet-hint">Keep Ravelry&apos;s sends nothing, and nothing changes in Baseline.{item.field === "notes" && !item.changed.lost ? " Send Baseline's puts these notes back; anything else in the private notes stays." : ""}</p>
            </div>
          </section>
        ))}
        {items.map((item) => item.ask && (item.field === "gauge"
          ? <GaugeAsk key={item.ask.id} item={item} busy={off} onAnswer={(value) => { void act("answer", { action: "answer", ...target(item), id: item.ask!.id, value }); }} />
          : <SizeAsk key={item.ask.id} projectId={projectId} item={item} crochet={crochet} busy={off} fetcher={fetcher} initial={initialSizes} onAnswer={(value) => { void act("answer", { action: "answer", ...target(item), id: item.ask!.id, value }); }} />))}
        {items.map((item) => item.warning && (
          <div className="rv-alarm" role="alert" key={`${item.field}-warning`}>
            <h3>Ravelry changed something else too</h3>
            <p>With the last edit, this also changed there: {item.warning.labels}. The project as it was before is in this project&apos;s notes, &ldquo;{item.warning.note_title}&rdquo;.</p>
            <div className="rv-links"><button type="button" disabled={off} onClick={() => { void act("seen", { action: "seen", ...target(item) }); }}>OK, seen</button></div>
          </div>
        ))}
        {pending.length > 0 && (
          <div className="rv-confirm" role="group" aria-label="Waiting to go">
            <p><strong>{listed(pending.map((item, i) => (i ? nameOf(item, crochet).toLowerCase() : nameOf(item, crochet))))}</strong> {pending.length === 1 && !(pending[0].field === "needles" && !crochet) && pending[0].field !== "notes" ? "is" : "are"} waiting to go.{" "}
              {!state.edits?.on ? "Sending is turned off." : why ? EDIT_REASONS[why] ?? "It didn't work." : "They go a short while after the last edit."}</p>
            {state.edits?.on && <Button type="button" variant="secondary" size="sm" disabled={off} aria-busy={busy === "run" || undefined} onClick={() => { void act("run", { action: "run", force: true }); }}>{busy === "run" ? "Sending…" : why ? "Try again" : "Send now"}</Button>}
          </div>
        )}
        {!pending.length && items.every((item) => !item.ask && !item.changed && !item.warning) && <p className="craft-sheet-preview">{items.some((item) => item.sent) ? "Up to date." : "Nothing is waiting."}</p>}
        {error && <p className="craft-sheet-error" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

interface Size { id: number; text: string }
function SizeAsk({ projectId, item, crochet, busy, onAnswer, fetcher, initial }: { projectId: string; item: RavelryEditView; crochet: boolean; busy: boolean; onAnswer: (value: number[] | null) => void; fetcher: Fetcher; initial: Size[] | null }) {
  const [sizes, setSizes] = useState<{ list: Size[] | null; error: string | null }>({ list: initial, error: null });
  const [picked, setPicked] = useState<number[]>(item.ask?.ids ?? []);
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    if (initial) return;
    let live = true;
    void ravelryCall<{ sizes: Size[] }>(`/api/craft/${projectId}/ravelry/edits`, {}, fetcher).then((reply) => { if (live) setSizes(reply.ok && reply.body ? { list: reply.body.sizes, error: null } : { list: null, error: "Ravelry's sizes didn't load." }); });
    return () => { live = false; };
  }, [projectId, fetcher, initial, looks]);
  return (
    <form className="rv-card rv-edit" onSubmit={(event: FormEvent) => { event.preventDefault(); onAnswer(picked); }}>
      <div><p className="rv-v">Which {crochet ? "hook" : "needle"} sizes are these?</p><p className="rv-words">{item.ask?.words}</p><p className="rv-s">Baseline can&apos;t read them for sure. Your line here stays as you typed it.</p></div>
      <div>
        {sizes.error && <p className="craft-sheet-error" role="alert">{sizes.error} <Button type="button" variant="secondary" size="sm" onClick={() => setLooks((n) => n + 1)}>Retry</Button></p>}
        {!sizes.list && !sizes.error && <p className="rv-s" role="status">Loading Ravelry&apos;s sizes…</p>}
        {sizes.list && <fieldset className="craft-choices rv-choices rv-sizes"><legend className="rv-sr">Ravelry&apos;s sizes</legend>{sizes.list.map((size) => (
          <label key={size.id} data-on={picked.includes(size.id) ? "" : undefined}>
            <input type="checkbox" checked={picked.includes(size.id)} onChange={(event) => setPicked((now) => (event.target.checked ? [...now, size.id] : now.filter((id) => id !== size.id)))} />
            <span>{size.text}</span>
          </label>
        ))}</fieldset>}
      </div>
      <div className="rv-picks">
        <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => onAnswer(null)}>Don&apos;t send this</Button>
        <Button type="submit" variant="primary" size="lg" disabled={busy || !picked.length} aria-busy={busy || undefined}>{busy ? "Sending…" : picked.length > 1 ? `Send ${picked.length} sizes` : "Send this size"}</Button>
      </div>
    </form>
  );
}

function GaugeAsk({ item, busy, onAnswer }: { item: RavelryEditView; busy: boolean; onAnswer: (value: Record<string, unknown> | null) => void }) {
  const had = item.ask?.gauge;
  const text = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
  const [draft, setDraft] = useState({ gauge: text(had?.gauge), row_gauge: text(had?.row_gauge), gauge_divisor: text(had?.gauge_divisor), gauge_pattern: had?.gauge_pattern ?? "" });
  const [error, setError] = useState<string | null>(null);
  function submit(event: FormEvent) {
    event.preventDefault();
    const amount = (value: string) => (value.trim() === "" ? null : Number(value.trim().replace(",", ".")));
    const [gauge, row_gauge] = [amount(draft.gauge), amount(draft.row_gauge)];
    if (gauge === null && row_gauge === null) { setError("Type the stitches or the rows."); return; }
    if ([gauge, row_gauge].some((n) => n !== null && !(n > 0 && n <= 1000))) { setError("Type a number over 0, like 20 or 20.5."); return; }
    if (!draft.gauge_divisor) { setError("Pick over how many inches."); return; }
    setError(null);
    onAnswer({ gauge, row_gauge, gauge_divisor: Number(draft.gauge_divisor), gauge_pattern: draft.gauge_pattern.trim() || null });
  }
  const field = (key: "gauge" | "row_gauge" | "gauge_pattern", label: string, extra: { inputMode?: "decimal"; maxLength: number; placeholder?: string }) => (
    <div className="craft-field"><label htmlFor={`rv-${key}`}>{label}</label><Input id={`rv-${key}`} autoComplete="off" value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} {...extra} /></div>
  );
  return (
    <form className="rv-card rv-edit" onSubmit={submit}>
      <div><p className="rv-v">What is your gauge?</p><p className="rv-words">{item.ask?.words}</p><p className="rv-s">Baseline can&apos;t read it for sure. Your line here stays as you typed it.</p></div>
      <div className="rv-gauge">
        {field("gauge", "Stitches", { inputMode: "decimal", maxLength: 8 })}
        {field("row_gauge", "Rows", { inputMode: "decimal", maxLength: 8, placeholder: "optional" })}
        <div className="craft-field rv-wide"><p className="rv-k" id="rv-over">Over</p><div className="craft-toggle" role="group" aria-labelledby="rv-over">{["1", "2", "4"].map((inches) => (
          <Button key={inches} type="button" variant="toggle" size="sm" active={draft.gauge_divisor === inches} onClick={() => setDraft({ ...draft, gauge_divisor: inches })}>{inches} in</Button>))}</div></div>
        <div className="rv-wide">{field("gauge_pattern", "Stitch pattern", { maxLength: 100, placeholder: "optional, e.g. stockinette" })}</div>
        {error && <p className="craft-sheet-error rv-wide" role="alert">{error}</p>}
      </div>
      <div className="rv-picks">
        <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => onAnswer(null)}>Don&apos;t send this</Button>
        <Button type="submit" variant="primary" size="lg" disabled={busy} aria-busy={busy || undefined}>{busy ? "Sending…" : "Send this gauge"}</Button>
      </div>
    </form>
  );
}
