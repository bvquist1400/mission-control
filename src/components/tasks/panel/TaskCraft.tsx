"use client";

/**
 * Craft slice 2: a task that holds a craft section or rows shows one line in the task panel, the project's place as its
 * counter shows it, and one Resume button to the counter. Nothing is counted from the panel.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/Button";
import type { TaskCraft } from "@/lib/craft/loader";
import { isMeasureStepText } from "@/lib/craft/measured";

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
 * counter (ticking it here would not close the section); "wait" = it may be one, until the answer is in.
 */
export function craftStepState(state: TaskCraftState, item: { id: string; text: string; is_done: boolean }): "counter" | "wait" | null {
  if (item.is_done) return null;
  if (state.status === "ready") return state.craft.measure_step_ids.includes(item.id) ? "counter" : null;
  return state.status === "loading" && isMeasureStepText(item.text) ? "wait" : null;
}

/** "Winter mittens · Hand · Repeats completed 20" and Resume knitting; nothing for a task with no craft in it. */
export function TaskCraftLine({ state }: { state: TaskCraftState }) {
  const resume = state.status === "ready" ? state.craft.resume : null;
  if (!resume) return null;
  return (
    <section className="tp-craft" aria-label="Craft">
      <p>{resume.line}</p>
      <Link href={`/craft/${resume.project_id}`} className={buttonClasses({ variant: "primary" })}>{resume.craft === "crochet" ? "Resume crochet" : "Resume knitting"}</Link>
    </section>
  );
}
