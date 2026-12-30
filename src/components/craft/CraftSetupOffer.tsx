"use client";
/**
 * Craft slice 4 step B, Part 3: right after Create, a section that goes until it measures is offered as a repeat to
 * count (mock-craft-v4-editor #setup). Yes shows the same preview as Convert this project…; nothing is converted until
 * its Convert, and Keep the list opens the counter as it is.
 */
import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Icon } from "@/components/craft/CraftChrome";
import { ConvertChoices, type ConvertPlan, type ConvertSection } from "@/components/craft/CraftSheets";
import { CraftTextile } from "@/components/craft/CraftTextile";
import { measureTarget, measureWords } from "@/lib/craft/counter";
import { ownName } from "@/lib/craft/measured";
import { convertChoice, convertProblem, type ConvertEdit } from "@/lib/craft/section-edit";
import "./craft-clay.css";
import "./craft-counter.css";
import "./craft-edit.css";
import "./craft-setup.css";

type Reply = { ok: boolean; result: ConvertPlan | null; error: string | null };
export async function convertCall(projectId: string, body: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<Reply> {
  try {
    const res = await fetcher(`/api/craft/${projectId}/convert`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null) as { result?: ConvertPlan & { plan?: ConvertPlan }; error?: string } | null;
    return { ok: res.ok, result: json?.result ?? null, error: res.ok ? null : json?.error ?? "That didn’t work. Try again." };
  } catch {
    return { ok: false, result: null, error: "That didn’t reach the server. Check the connection and try again." };
  }
}

/** The sections worth asking about: those Convert offers, with a measuring step. */
export const offeredSections = (plan: ConvertPlan | null) => (plan?.sections ?? []).filter((section) => section.offered);

/** "Seed stitch goes until 60 in." / "Seed stitch goes until scarf is long enough." */
export function offerQuestion(sections: ConvertSection[]) {
  const [first] = sections;
  const name = ownName(first.name, first.part_name);
  const step = first.check?.text ?? "";
  const target = step ? measureTarget(step) : "";
  const goes = !step ? `${name} repeats until you measure it.` : /[0-9½¼¾⅓⅔⅛⅜⅝⅞]/.test(target) ? `${name} goes until ${target}.` : `${name} goes until a measurement: “${measureWords(step)}”.`;
  return `${goes} Count repeats instead of listing ${first.row_word === "round" ? "rounds" : "rows"}?`;
}
function offerNote(sections: ConvertSection[]) {
  const [first] = sections;
  const word = first.row_word === "round" ? "round" : "row";
  const n = first.repeat?.lines.length ?? 1;
  const what = n === 1 ? `the ${word}` : `the ${n === 2 ? "two" : n} ${word}s`;
  return `You’ll see ${what} to repeat, and the counter gets a button to mark the length reached.${sections.length > 1 ? ` ${sections.length} sections can be counted this way.` : ""}`;
}

export function CraftSetupOffer({ projectId, projectName, plan: initialPlan, onDone, initialStep = "ask" }: {
  projectId: string; projectName: string; plan: ConvertPlan; onDone: () => void; initialStep?: "ask" | "preview";
}) {
  const [step, setStep] = useState(initialStep);
  const [plan, setPlan] = useState(initialPlan);
  const [first, setFirst] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries(offeredSections(initialPlan).map((section) => [section.key, true])));
  const [edits, setEdits] = useState<Record<string, ConvertEdit>>({});
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const offered = offeredSections(plan);
  const chosen = offered.filter((section) => picked[section.key]);
  const blocked = chosen.some((section) => convertProblem(section, edits[section.key]) !== null);
  const parts = new Set(plan.sections.map((section) => section.part_id)).size;

  async function load(next: Record<string, number>) {
    const reply = await convertCall(projectId, { action: "preview", ...(Object.keys(next).length ? { first: next } : {}) });
    if (reply.ok && reply.result) { setPlan(reply.result); setFirst(next); }
    return reply;
  }
  async function commit(event: FormEvent) {
    event.preventDefault();
    if (!chosen.length || blocked || state.busy) return;
    setState({ busy: true, error: null });
    const reply = await convertCall(projectId, { action: "commit", choices: chosen.map((section) => convertChoice(section, edits[section.key])) });
    if (reply.ok) { onDone(); return; }
    await load(first);
    setState({ busy: false, error: reply.error });
  }
  const move = (section: ConvertSection, by: number) => {
    if (section.first_row === null || state.busy) return;
    setEdits((now) => { const next = { ...now }; delete next[section.key]; return next; });
    setState({ busy: true, error: null });
    void load({ ...first, [section.key]: section.first_row + by }).then((reply) => setState({ busy: false, error: reply.error }));
  };

  // Converted on another screen meanwhile: nothing left to offer, so on to the counter rather than an empty screen.
  const nothing = !offered.length;
  useEffect(() => { if (nothing) onDone(); }, [nothing, onDone]);
  if (nothing) return null;
  const back = <Icon name="back" />;
  /** One Clay card: the New pattern header, the picture and the words, and the two buttons, which stay in view. */
  const card = (goBack: ReactNode, words: ReactNode, buttons: ReactNode) => (
    <>
      <header className="ce-top craft-offer-top">{goBack}<p>New pattern</p></header>
      <div className="craft-offer-body"><CraftTextile name={projectName} /><p className="ce-eyebrow">{projectName}</p>{words}</div>
      <div className="ce-foot">{buttons}</div>
    </>
  );
  return (
    <main className="craft-screen craft-setup craft-offer">
      {step === "ask" ? (
        <div className="craft-offer-card">
          {card(<Link href={`/projects/${projectId}`} className="ce-ico" aria-label="Back to project">{back}</Link>,
            <>
              <h1 className="craft-offer-q">{offerQuestion(offered)}</h1>
              <p className="ce-sub">{offerNote(offered)}</p>
              <p className="ce-good"><Icon name="check" />You can preview the change first.</p>
            </>,
            <>
              <button type="button" className="ce-text" onClick={onDone}>Keep the list</button>
              <button type="button" className="craft-clay-primary" onClick={() => setStep("preview")}>Yes</button>
            </>)}
        </div>
      ) : (
        <form className="craft-offer-card" onSubmit={commit}>
          {card(<button type="button" className="ce-ico" aria-label="Back" onClick={() => setStep("ask")} disabled={state.busy}>{back}</button>,
            <div className="craft-sheet craft-sheet-clay craft-convert">
              <h1 className="craft-offer-q">Check the repeat</h1>
              <p className="ce-sub">Nothing changes until you tap Convert.</p>
              <ConvertChoices sections={offered} parts={parts} picked={picked} edits={edits} busy={state.busy}
                on={{ pick: (key, on) => setPicked({ ...picked, [key]: on }), edit: (key, edit) => setEdits({ ...edits, [key]: edit }), move }} />
              {state.error && <p className="craft-clay-refusal" role="alert">{state.error}</p>}
            </div>,
            <>
              <button type="button" className="ce-text" onClick={onDone} disabled={state.busy}>Keep the list</button>
              <button type="submit" className="craft-clay-primary" disabled={state.busy || !chosen.length || blocked} aria-busy={state.busy || undefined}>
                {state.busy ? "Saving…" : chosen.length > 1 ? `Convert ${chosen.length} sections` : "Convert"}
              </button>
            </>)}
        </form>
      )}
    </main>
  );
}
