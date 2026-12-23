"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { CraftDialog, Icon, type IconName } from "@/components/craft/CraftChrome";
import { Modal } from "@/components/ui/Modal";
import { removeBlockersText } from "@/lib/craft";

export const REMOVE_KEEPS = "Your progress, stitch counts and saved time stay.";
/** Exactly what Remove takes away (072 refuses whenever there is more than this). */
export const removeGoes = (parts: number) =>
  `Removes the craft screen setup for this project: ${parts} ${parts === 1 ? "piece and its" : "pieces and their"} row links.`;

/** S4 (A): parts whose rows were all deleted but that keep history are hidden; Reset sets the project up again. */
export const hiddenPartsText = (n: number) =>
  `${n === 1 ? "One piece has" : `${n} pieces have`} no rows left (they were deleted from the checklist), so ${n === 1 ? "it is" : "they are"} hidden. Use Reset craft screen in the ⋯ menu to set the screen up again from the checklists.`;

export type RemoveResult = { ok: true } | { ok: false; message: string };
export async function sendRemove(projectId: string, fetcher: typeof fetch = fetch): Promise<RemoveResult> {
  try {
    const res = await fetcher(`/api/craft/${projectId}`, { method: "DELETE" });
    if (res.ok || res.status === 404) return { ok: true };
    const reply = await res.json().catch(() => ({})) as { error?: string };
    return { ok: false, message: reply.error ?? "Remove didn't work. Try again." };
  } catch {
    return { ok: false, message: "Remove didn't reach the server. Check the connection and try again." };
  }
}

/** One line of the ⋯ menu: what it does, or a link; `note` says more under it ("Hand · 19 → 20 repeats"). */
export interface CraftMenuAction { label: string; icon?: IconName; note?: string | null; disabled?: boolean; onSelect?: () => void; href?: string }

/**
 * The craft screen's ⋯ menu (slice 2: the mock's "Counter options" dialog, one line each), with "Remove from craft
 * screen" behind a confirm sheet, offered only when the server says nothing would be lost (canRemove); otherwise a plain
 * line says why it isn't there. `actions` are the counter's own, in the mock's order; `setup` are slice 1's conversions
 * and label checks, under a rule with Reset and Remove.
 */
export function CraftScreenMenu({ projectId, projectName, canRemove, partCount, blockers, actions, setup }: {
  projectId: string; projectName: string; canRemove: boolean; partCount: number; blockers: string[] | null;
  actions?: CraftMenuAction[]; setup?: CraftMenuAction[];
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const trigger = useRef<HTMLButtonElement>(null);

  async function remove() {
    setState({ busy: true, error: null });
    const result = await sendRemove(projectId);
    if (result.ok) { window.location.assign(`/projects/${projectId}`); return; }
    setState({ busy: false, error: result.message });
  }
  const close = () => { if (!state.busy) { setConfirming(false); setState({ busy: false, error: null }); trigger.current?.focus(); } };
  const line = (action: CraftMenuAction) => {
    const body = <>{action.icon && <Icon name={action.icon} />}<span>{action.label}{action.note && <small>{action.note}</small>}</span><Icon name="right" /></>;
    return action.href ? <a key={action.label} className="craft-menu-item ck-line" href={action.href}>{body}</a>
      : <button key={action.label} type="button" className="craft-menu-item ck-line" disabled={action.disabled} onClick={() => { setOpen(false); action.onSelect?.(); }}>{body}</button>;
  };

  return (
    <div className="craft-menu">
      <button ref={trigger} type="button" className="ck-ico" aria-label="Craft screen menu" title="More options" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><Icon name="more" /></button>
      <CraftDialog title="Counter options" open={open} onClose={() => setOpen(false)}>
        {actions && actions.length > 0 && <div className="ck-lines">{actions.map(line)}</div>}
        <div className="ck-lines ck-lines-setup">
          {setup?.map(line)}
          {/* S4 (B): Reset opens its preview, which confirms before anything changes. */}
          <a className="craft-menu-item ck-line" href={`/craft/setup/${projectId}?reset=1`}><span>Reset craft screen…</span><Icon name="right" /></a>
          {canRemove
            ? <button type="button" className="craft-menu-item ck-line" onClick={() => { setOpen(false); setConfirming(true); }}><span>Remove from craft screen</span><Icon name="right" /></button>
            : <p className="craft-menu-note">{blockers?.length
              ? `Remove from craft screen isn’t offered here: this project has ${removeBlockersText(blockers)} that Set up can’t make again.`
              : "Remove from craft screen isn’t offered for this project."}</p>}
        </div>
      </CraftDialog>
      {canRemove && <Modal open={confirming} onClose={close} title="Remove from craft screen?">
        <div className="craft-remove">
          <p><strong>{projectName}</strong></p>
          <p>{removeGoes(partCount)} <strong>{REMOVE_KEEPS}</strong></p>
          <p>The checklist items stay on their tasks, and you can set it up again from the project page.</p>
          {state.error && <p className="craft-setup-error" role="alert">{state.error}</p>}
          <div className="craft-remove-actions">
            <Button variant="secondary" size="md" onClick={close} disabled={state.busy}>Cancel</Button>
            <Button variant="danger" size="md" onClick={remove} disabled={state.busy} aria-busy={state.busy || undefined}>{state.busy ? "Removing…" : "Remove"}</Button>
          </div>
        </div>
      </Modal>}
    </div>
  );
}
