"use client";

/**
 * Craft slice 2: a task that holds a craft section or rows shows one line in the task panel, the project's place as its
 * counter shows it, and one Resume button to the counter. Nothing is counted from the panel.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Button, buttonClasses } from "@/components/ui/Button";
import { useProjectSwitch } from "@/components/craft/useProjectSwitch";
import type { TaskCraft } from "@/lib/craft/loader";
import { newIdempotencyKey } from "@/lib/craft/actions";
import { isMeasureStepText } from "@/lib/craft/measured";
import { switchUnsavedText, type SwitchReply } from "@/lib/craft/project-switch";
import { createQuietTimer, readQuietReply } from "@/lib/craft/quiet-timer";

export type TaskCraftState = { status: "loading" } | { status: "failed" } | { status: "ready"; craft: TaskCraft };

/** The task's craft place, keyed by task so another task's never shows; `reload` reads it again after a tick. */
export function useTaskCraft(taskId: string): { state: TaskCraftState; reload: () => void } {
  const [loaded, setLoaded] = useState<{ taskId: string; state: TaskCraftState } | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/tasks/${encodeURIComponent(taskId)}/craft`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setLoaded({ taskId, state: { status: "ready", craft: (await response.json()) as TaskCraft } });
      })
      .catch((error: unknown) => {
        // A re-read that fails keeps the place as shown.
        if ((error as { name?: string }).name !== "AbortError") setLoaded((now) => (now?.taskId === taskId && now.state.status === "ready" ? now : { taskId, state: { status: "failed" } }));
      });
    return () => controller.abort();
  }, [taskId, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { state: loaded?.taskId === taskId ? loaded.state : { status: "loading" }, reload };
}

/**
 * How a checklist line shows: "counter" = the measuring step of an open measured section, which is marked reached on the
 * counter (ticking it here would not close the section); "wait" = it may be one, until the answer is in; "unknown" = it may be
 * one and the read failed, so it isn't ticked here either.
 */
export function craftStepState(state: TaskCraftState, item: { id: string; text: string; is_done: boolean }): "counter" | "wait" | "unknown" | null {
  if (item.is_done) return null;
  if (state.status === "ready") return state.craft.measure_step_ids.includes(item.id) ? "counter" : null;
  return !isMeasureStepText(item.text) ? null : state.status === "loading" ? "wait" : "unknown";
}

/** The switch, sent to the project being opened (085 saves a timer running on any other one). */
async function postSwitch(body: object, to: string | null): Promise<SwitchReply> {
  try {
    const res = await fetch(`/api/craft/${to}/quiet-timer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null) as Record<string, unknown> | null;
    return readQuietReply({ ok: res.ok, status: res.status, reason: (json?.reason as string | undefined) ?? null, body: json });
  } catch { return { ok: false, status: null, body: null }; }
}

/**
 * "Winter mittens · Hand · Repeats completed 20" and Resume knitting; nothing for a task with no craft in it. Resume is a
 * choice of project, so a timer running on another one is saved first; with no answer it says so and offers Retry.
 */
export function TaskCraftLine({ state }: { state: TaskCraftState }) {
  const quiet = useMemo(() => createQuietTimer(postSwitch, newIdempotencyKey), []);
  const change = useProjectSwitch(quiet, { needsAnswer: true });
  const resume = state.status === "ready" ? state.craft.resume : null;
  if (!resume) return null;
  return (
    <section className="tp-craft" aria-label="Craft">
      <p>{resume.line}</p>
      <Link href={`/craft/${resume.project_id}`} className={buttonClasses({ variant: "primary" })} onClick={(event) => change.onLink(event, resume.project_id)} aria-busy={change.busy !== null || undefined}>{resume.craft === "crochet" ? "Resume crochet" : "Resume knitting"}</Link>
      {change.failed && <div className="tp-craft-unsaved" role="alert"><p>{switchUnsavedText(null)}</p><Button type="button" variant="secondary" size="sm" onClick={change.retry}>Retry</Button><Button type="button" variant="ghost" size="sm" onClick={change.onAnyway}>Open anyway</Button></div>}
    </section>
  );
}
