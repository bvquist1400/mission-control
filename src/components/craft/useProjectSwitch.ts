"use client";
/**
 * The taps of `project-switch.ts`: a link to another craft project saves the running sitting, then opens. The link itself
 * is followed once the answer is in, so opening it in a new tab, or without this script, still works as a link.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createProjectSwitch, leaveNote, savedElsewhereText, type QuietSaved, type SwitchReply } from "@/lib/craft/project-switch";
import type { QuietTimer } from "@/lib/craft/quiet-timer";

export interface ProjectSwitch {
  /** The project being opened, while the answer is awaited. */
  busy: string | null;
  /** The project whose switch got no answer. */
  failed: string | null;
  onLink: (event: MouseEvent<HTMLAnchorElement>, projectId: string) => void;
  retry: () => void;
  /** Open it without the answer. */
  onAnyway: () => void;
  /** The knitter stayed: an answer that still comes opens nothing. */
  cancel: () => void;
}

/**
 * `needsAnswer`: false when no timer is known to be running, so a dropped connection doesn't stand in the way.
 * `onStayed`: a sitting was saved but the knitter had closed the list by then.
 */
export function useProjectSwitch<R extends SwitchReply>(quiet: QuietTimer<R>, { needsAnswer, onStayed }: { needsAnswer: boolean; onStayed?: (saved: QuietSaved) => void }): ProjectSwitch {
  const chooser = useMemo(() => createProjectSwitch(quiet), [quiet]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const link = useRef<HTMLAnchorElement | null>(null);
  const through = useRef(false), turn = useRef(0);
  useEffect(() => () => { turn.current++; }, []);
  const go = () => { through.current = true; link.current?.click(); through.current = false; };
  async function choose(projectId: string) {
    const mine = ++turn.current;
    setBusy(projectId); setFailed(null);
    const { does, saved } = await chooser.choose(projectId);
    if (mine !== turn.current) { if (saved) onStayed?.(saved); return; }
    setBusy(null);
    if (does === "failed" && needsAnswer) { setFailed(projectId); return; }
    if (does === "stay") return;
    quiet.forgetSwitch();
    if (saved) leaveNote(projectId, savedElsewhereText(saved));
    go();
  }
  return {
    busy, failed,
    onLink: (event, projectId) => {
      if (through.current || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (busy) return;
      link.current = event.currentTarget;
      void choose(projectId);
    },
    retry: () => { if (failed && !busy) void choose(failed); },
    onAnyway: () => { quiet.forgetSwitch(); setFailed(null); go(); },
    cancel: () => { turn.current++; quiet.forgetSwitch(); setBusy(null); setFailed(null); },
  };
}
