"use client";
/**
 * Craft slice 3 (rule 6): the timer's break time, in Pace and in ⋯: with no tap for this long the timer stops and saves
 * the sitting. The server's own number for this round (`GET /api/craft/[id]/break`) says when a slow one gets longer.
 */
import { useEffect, useId, useState } from "react";
import { BREAK_CHOICES, breakLabel, craftBreak, longerText, type BreakNow } from "@/lib/craft/break-time";

export function BreakTime({ projectId, craft, minutes, partId, row, locked, onSet }: {
  projectId: string; craft: string; /** As set; null = the craft's own. */ minutes: number | null; partId: string | null; row: number | null;
  locked: boolean; onSet: (minutes: number) => void;
}) {
  const name = useId();
  const key = [projectId, minutes, partId, row].join("|");
  const [read, setRead] = useState<{ key: string; now: BreakNow } | null>(null);
  useEffect(() => {
    if (!partId || row === null) return;
    let live = true;
    fetch(`/api/craft/${projectId}/break?part_id=${encodeURIComponent(partId)}&row=${row}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null)).then((now: BreakNow | null) => { if (live && now) setRead({ key, now }); }).catch(() => { /* the choices stand on their own */ });
    return () => { live = false; };
  }, [projectId, partId, row, key]);
  const usual = craftBreak(craft), set = minutes ?? usual;
  const longer = read?.key === key ? longerText(read.now, set) : null;
  const choices = BREAK_CHOICES.includes(set) ? BREAK_CHOICES : [...BREAK_CHOICES, set].sort((a, b) => (a || Infinity) - (b || Infinity));
  return (
    <fieldset className="pg-break" disabled={locked}>
      <legend className="ck-sr">Timer break time</legend>
      {choices.map((choice) => (
        <label key={choice}><input type="radio" name={name} checked={choice === set} onChange={() => onSet(choice)} />
          <span>{breakLabel(choice)}{choice === usual && <small>The default for {craft === "crochet" ? "crochet" : "knitting"}</small>}</span></label>
      ))}
      <p>{set === 0 ? "The timer runs until you pause it." : "With no tap for this long, the timer stops and saves the sitting. The wait counts in your day, not in your speed."}</p>
      {longer && <p role="status">{longer}</p>}
    </fieldset>
  );
}
