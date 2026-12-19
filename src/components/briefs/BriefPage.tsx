"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useToast } from "@/components/ui/Toast";
import {
  BRIEF_SECTIONS,
  proposalSectionTitle,
  CARD_REGISTRY,
  TaskLink,
  sectionOf,
  defaultAcceptDue,
  effectiveAcceptDue,
  type ActRequest,
  type BriefCardContext,
  type DismissDraft,
  type DueSelection,
} from "@/components/briefs/cards";
import { DayTile, HeroTile, NextTile, RecapBento, Sheet, TILE_REGISTRY } from "@/components/briefs/tiles";
import { dateHeading } from "@/components/briefs/format";
import { patchForRefusedAction } from "@/lib/briefs/act-patch";
import { countBriefItems } from "@/lib/briefs/counts";
import { assistantReviewLine } from "@/lib/briefs/copy";
import { stuckUnblocksText } from "@/lib/briefs/unblocked";
import { refreshLineText } from "@/lib/briefs/refresh-view";
import { buildDayTimeline } from "@/components/briefs/timeline";
import type { BriefCounts, BriefDeferral, BriefItemRow, BriefMeetingRef, BriefTaskSummary, BriefTile, BriefView } from "@/lib/briefs/types";

type Override = { baseUpdatedAt: string; patch: Partial<BriefItemRow> };

interface ActResult {
  n: number;
  ok: boolean;
  state?: BriefItemRow["state"];
  task_id?: string;
  choice?: string;
  due_at?: string | null;
  /** Tomorrow / Move: what the database applied: plan moved, due date moved, not moved (082). */
  deferral?: BriefDeferral;
  /** Tomorrow / Move of a group: some tasks can't be planned and were left as they were. */
  warning?: string;
  owner?: string;
  already?: boolean;
  error?: string;
  conflict?: boolean;
  undo_blocked?: boolean;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  return element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName);
}

function countOpen(items: BriefItemRow[]): BriefCounts {
  return countBriefItems(items, (kind) => CARD_REGISTRY[kind].section === "meetings");
}

/**
 * `lateDigestBanner`: the server's sentence when a work digest note this brief
 * should cover came in after it was built (computed at render, never stored).
 */
export function BriefPage({ view, lateDigestBanner = null }: { view: BriefView; lateDigestBanner?: string | null }) {
  const router = useRouter();
  const { toast } = useToast();
  const { brief } = view;
  const content = brief.content;

  const [filter, setFilter] = useState<string | null>(null);
  const [focusN, setFocusN] = useState<number | null>(null);
  const [sheetKey, setSheetKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<number, DismissDraft>>({});
  const [sources, setSources] = useState<Record<number, boolean>>({});
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const [overrides, setOverrides] = useState<Record<number, Override>>({});
  const [dueChoices, setDueChoices] = useState<Record<number, DueSelection>>({});
  const [pickedDates, setPickedDates] = useState<Record<number, string>>({});
  // A task's new due date right after Tomorrow / Move, before router.refresh() brings the server's copy.
  // It only applies while the server still shows the date it replaced; the server copy wins after that.
  const [movedTasks, setMovedTasks] = useState<Record<string, { base: string | null; due_at: string }>>({});
  // Tasks this page just created, so the accepted tile can say where it went
  // before router.refresh() brings the server's copy (which then wins).
  const [createdTasks, setCreatedTasks] = useState<Record<string, BriefTaskSummary>>({});
  const tasks = useMemo(() => {
    const merged: Record<string, BriefTaskSummary> = { ...createdTasks, ...view.tasks };
    for (const [id, moved] of Object.entries(movedTasks)) {
      const task = merged[id];
      if (task && task.due_at === moved.base) merged[id] = { ...task, due_at: moved.due_at };
    }
    return merged;
  }, [createdTasks, movedTasks, view.tasks]);

  // Show an action's result immediately; once router.refresh() brings the
  // server's row (a newer updated_at), the server copy wins.
  const items = useMemo(
    () =>
      view.items.map((item) => {
        const override = overrides[item.n];
        return override && override.baseUpdatedAt === item.updated_at ? { ...item, ...override.patch } : item;
      }),
    [view.items, overrides]
  );
  const counts = useMemo(() => countOpen(items), [items]);

  const timeline = useMemo(() => buildDayTimeline(content.meetings ?? [], brief.created_at), [brief.created_at, content.meetings]);

  // One colour per meeting, in timeline order, then any meeting only an item cites,
  // then meetings still ahead of the save (which may have no id).
  const meetingOrder = useMemo(() => {
    const ids: string[] = [];
    for (const meeting of content.meetings ?? []) if (meeting.id && !ids.includes(meeting.id)) ids.push(meeting.id);
    for (const item of items) for (const meeting of item.source.meetings) if (!ids.includes(meeting.id)) ids.push(meeting.id);
    for (const span of timeline.spans) if (span.upcoming && !ids.includes(span.key)) ids.push(span.key);
    return ids;
  }, [content.meetings, items, timeline]);

  // #n of the card that carries each task, so a meeting's prep row can point at it.
  const itemForTask = useMemo(() => {
    const result: Record<string, number> = {};
    for (const item of items) for (const id of item.task_ids) result[id] ??= item.n;
    return result;
  }, [items]);
  const meetingColor = useCallback(
    (meetingId: string) => `var(--m-${(Math.max(0, meetingOrder.indexOf(meetingId)) % 6) + 1})`,
    [meetingOrder]
  );
  const meetingLabel = useCallback(
    (ref: BriefMeetingRef) => content.meetings?.find((meeting) => meeting.id === ref.id)?.short ?? ref.title,
    [content.meetings]
  );

  const openCounts = useMemo(() => {
    const result: Record<string, number> = {};
    for (const item of items) {
      if (item.state !== "open") continue;
      for (const id of new Set(item.source.meetings.map((meeting) => meeting.id))) result[id] = (result[id] ?? 0) + 1;
    }
    return result;
  }, [items]);

  const meetingItems = items.filter(
    (item) =>
      CARD_REGISTRY[item.kind].section === "meetings" &&
      (!filter || item.source.meetings.some((meeting) => meeting.id === filter))
  );
  const unblockedItems = filter ? [] : items.filter((item) => sectionOf(item) === "unblocked");
  const callItems = filter ? [] : items.filter((item) => sectionOf(item) === "calls");
  const groups = [...new Set(meetingItems.map((item) => item.payload.group ?? ""))];

  // J/K walk the open, visible items in page order.
  const navigable = [...meetingItems, ...unblockedItems, ...callItems].filter((item) => item.state === "open").map((item) => item.n);

  const act = useCallback(
    async (request: ActRequest) => {
      const item = view.items.find((entry) => entry.n === request.n);
      if (!item) return;
      setPending((current) => ({ ...current, [request.n]: true }));
      try {
        const response = await fetch(`/api/briefs/${encodeURIComponent(brief.code)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actions: [request] }),
        });
        const body = (await response.json().catch(() => null)) as { results?: ActResult[]; error?: string } | null;
        const result = body?.results?.[0];
        if (!response.ok || !result || !result.ok) {
          toast({ message: result?.error ?? body?.error ?? "That didn't save. Try again.", tone: "danger" });
          // A refused Undo that will keep failing: show the message once and drop the dead link.
          const refused = patchForRefusedAction(request.action, result);
          if (refused) setOverrides((current) => ({ ...current, [request.n]: { baseUpdatedAt: item.updated_at, patch: refused } }));
          // Lost a race (e.g. accepted in Claude meanwhile): show what actually happened.
          if (result?.conflict) router.refresh();
          return;
        }

        const patch: Partial<BriefItemRow> = { state: result.state ?? item.state, acted_at: new Date().toISOString() };
        if (result.task_id) patch.created_task_id = result.task_id;
        if (request.action === "accept" && result.task_id && result.due_at !== undefined) {
          const created: BriefTaskSummary = {
            id: result.task_id,
            title: item.payload.title,
            status: "Backlog",
            due_at: result.due_at,
            owner: result.owner ?? null,
          };
          setCreatedTasks((current) => ({ ...current, [created.id]: created }));
        }
        if (request.action === "pick") patch.choice = result.choice ?? request.choice ?? null;
        if (request.action === "keep") Object.assign(patch, { choice: result.choice ?? "keep", can_undo: true });
        if (request.action === "dismiss") {
          patch.dismissed_reason = request.reason ?? null;
          patch.dismissed_note = request.note ?? null;
        }
        if (request.action === "undo") Object.assign(patch, { dismissed_reason: null, dismissed_note: null, choice: null, can_undo: false, deferral: null });
        if (result.state === "deferred" && !result.already) {
          // Tomorrow / Move just saved the earlier dates and plans (064, 082), so Undo is on offer straight away.
          patch.can_undo = true;
          if (result.deferral) patch.deferral = result.deferral;
          // A group whose tasks that can't hold a plan were left as they were: say so once.
          if (result.warning) toast({ message: result.warning, tone: "warning" });
          const dueAt = result.due_at;
          // Only the tasks whose due date moved get the new date; a plan move leaves the due date alone (D1).
          const dueMovedIds = result.deferral ? result.deferral.due_moved_task_ids : item.task_ids;
          if (dueAt && dueMovedIds.length) {
            setMovedTasks((current) => {
              const next = { ...current };
              for (const id of dueMovedIds) next[id] = { base: view.tasks[id]?.due_at ?? null, due_at: dueAt };
              return next;
            });
          }
        }
        setOverrides((current) => ({ ...current, [request.n]: { baseUpdatedAt: item.updated_at, patch } }));
        setDrafts((current) => {
          const next = { ...current };
          delete next[request.n];
          return next;
        });
        router.refresh();
      } catch {
        toast({ message: "Couldn't reach Baseline. Nothing changed.", tone: "danger" });
      } finally {
        setPending((current) => ({ ...current, [request.n]: false }));
      }
    },
    [brief.code, router, toast, view.items, view.tasks]
  );

  const focusItem = useCallback((n: number) => {
    setFocusN(n);
    requestAnimationFrame(() => document.getElementById(`item-${n}`)?.focus({ preventScroll: false }));
  }, []);

  const startDismiss = useCallback((n: number) => {
    setDrafts((current) => ({ ...current, [n]: current[n] ?? { reason: null, note: "" } }));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (sheetKey || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") {
        if (!navigable.length) return;
        const index = focusN === null ? -1 : navigable.indexOf(focusN);
        const nextIndex = index < 0 ? 0 : Math.max(0, Math.min(navigable.length - 1, index + (key === "j" ? 1 : -1)));
        event.preventDefault();
        focusItem(navigable[nextIndex]);
        return;
      }
      if (focusN === null) return;
      const item = items.find((entry) => entry.n === focusN);
      if (!item || item.state !== "open" || CARD_REGISTRY[item.kind].keyboard !== "decide" || pending[item.n]) return;
      if (key === "a") {
        event.preventDefault();
        const due = effectiveAcceptDue(dueChoices[item.n] ?? defaultAcceptDue(item), pickedDates[item.n] ?? "");
        if (due) void act({ n: item.n, action: "accept", due });
      } else if (key === "d") {
        event.preventDefault();
        startDismiss(item.n);
      } else if (key === "s") {
        event.preventDefault();
        setSources((current) => ({ ...current, [item.n]: !current[item.n] }));
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [act, brief.brief_date, dueChoices, focusItem, focusN, items, navigable, pending, pickedDates, sheetKey, startDismiss]);

  const closeSheet = useCallback(() => setSheetKey(null), []);
  const toggleFilter = useCallback((meetingId: string) => setFilter((current) => (current === meetingId ? null : meetingId)), []);

  const cardContext = (item: BriefItemRow): BriefCardContext => ({
    tasks,
    briefDate: brief.brief_date,
    dueChoice: dueChoices[item.n] ?? defaultAcceptDue(item),
    setDueChoice: (choice) => setDueChoices((current) => ({ ...current, [item.n]: choice })),
    pickedDate: pickedDates[item.n] ?? "",
    setPickedDate: (date) => setPickedDates((current) => ({ ...current, [item.n]: date })),
    acceptDue: effectiveAcceptDue(dueChoices[item.n] ?? defaultAcceptDue(item), pickedDates[item.n] ?? ""),
    meetingColor,
    meetingLabel,
    pending: Boolean(pending[item.n]),
    focused: focusN === item.n,
    draft: drafts[item.n] ?? null,
    showSource: Boolean(sources[item.n]),
    act: (request) => void act(request),
    startDismiss: () => startDismiss(item.n),
    cancelDismiss: () =>
      setDrafts((current) => {
        const next = { ...current };
        delete next[item.n];
        return next;
      }),
    setDraft: (draft) => setDrafts((current) => ({ ...current, [item.n]: draft })),
    toggleSource: () => setSources((current) => ({ ...current, [item.n]: !current[item.n] })),
    focus: () => setFocusN(item.n),
    openSheet: setSheetKey,
  });

  const renderItem = (item: BriefItemRow) => {
    const { Card } = CARD_REGISTRY[item.kind];
    return <Card key={item.id} item={item} ctx={cardContext(item)} />;
  };

  // Recap tiles are data. A brief without a narrative tile still shows its narrative.
  const recapTiles: BriefTile[] = useMemo(() => {
    const tiles = content.tiles ?? [];
    if (content.narrative && !tiles.some((tile) => tile.type === "narrative")) {
      return [
        {
          key: "summary",
          type: "narrative",
          label: "Summary",
          text: content.narrative,
          ...(content.first_moves?.length ? { list: content.first_moves, list_label: "First moves" } : {}),
        },
        ...tiles,
      ];
    }
    return tiles;
  }, [content.first_moves, content.narrative, content.tiles]);

  const heading = content.heading ?? dateHeading(brief.brief_date);
  const openMeetings = meetingItems.filter((item) => item.state === "open").length;
  const openUnblocked = unblockedItems.filter((item) => item.state === "open").length;
  const openCalls = callItems.filter((item) => item.state === "open").length;

  let sheet: { eyebrow: string; title: string; body: React.ReactNode } | null = null;
  if (sheetKey === "next" && content.next) {
    sheet = {
      eyebrow: content.next.label,
      title: "First moves",
      body: (
        <>
          {content.first_moves?.length ? (
            <ol className="moves">
              {content.first_moves.map((move, index) => (
                <li key={index}>{move}</li>
              ))}
            </ol>
          ) : null}
          {content.next.agenda.length ? (
            <>
              <p className="subh">On the calendar</p>
              <ul className="rows">
                {content.next.agenda.map((line, index) => (
                  <li key={index}>
                    <div className="r">
                      <span>{line.title}</span>
                      <span className="idlink">{line.time}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ),
    };
  } else if (sheetKey?.startsWith("tile:")) {
    const tile = recapTiles.find((entry) => `tile:${entry.key}` === sheetKey);
    if (tile) {
      const { Sheet: TileSheet } = TILE_REGISTRY[tile.type];
      sheet = {
        eyebrow: "Recap",
        title: tile.value !== undefined ? `${tile.label} · ${tile.value}` : tile.label,
        body: <TileSheet tile={tile} tasks={tasks} />,
      };
    }
  } else if (sheetKey?.startsWith("item:")) {
    const item = items.find((entry) => `item:${entry.n}` === sheetKey);
    if (item) {
      sheet = {
        eyebrow: `#${item.n} · ${item.payload.label ?? `${item.task_ids.length} tasks`}`,
        title: item.payload.title,
        body: (
          <ul className="rows">
            {item.task_ids.map((id) => (
              <li key={id}>
                <div className="r">
                  <span>{tasks[id]?.title ?? "Task not found"}</span>
                  <TaskLink id={id} />
                </div>
                {tasks[id] ? <span className="meta">{tasks[id].status}</span> : null}
              </li>
            ))}
          </ul>
        ),
      };
    }
  }

  return (
    <>
    <div className="page">
      <div className="topbar">
        <span className="mono">{assistantReviewLine(brief.code)}</span>
      </div>

      <div className="bento">
        <HeroTile
          code={brief.code}
          heading={heading}
          savedAt={brief.created_at}
          counts={counts}
          stats={content.stats}
          wide={!content.next}
          prepCount={timeline.withPrep}
          refreshLine={refreshLineText(content.refreshes)}
        />
        {content.next ? (
          <NextTile next={content.next} items={items} movesCount={content.first_moves?.length ?? 0} onOpen={() => setSheetKey("next")} />
        ) : null}
        {content.meetings?.length ? (
          <DayTile
            meetings={content.meetings}
            savedAt={brief.created_at}
            filter={filter}
            onFilter={toggleFilter}
            meetingColor={meetingColor}
            openCounts={openCounts}
            itemForTask={itemForTask}
          />
        ) : null}
      </div>

      {lateDigestBanner ? (
        <p className="late-digest" role="status">
          {lateDigestBanner}
        </p>
      ) : null}

      {content.unblock_stuck ? (
        <p className="ub-stuck" role="status">
          {stuckUnblocksText(content.unblock_stuck)}
        </p>
      ) : null}

      {meetingItems.length || filter ? (
        <section className="sec" aria-labelledby="sec-meetings">
          <div className="sec-h">
            <h2 id="sec-meetings">{proposalSectionTitle(meetingItems)}</h2>
            <span className="count">{openMeetings}</span>
            {BRIEF_SECTIONS.meetings.hint ? <span className="hint">{BRIEF_SECTIONS.meetings.hint}</span> : null}
          </div>
          {filter ? (
            <div className="filternote">
              Showing {content.meetings?.find((meeting) => meeting.id === filter)?.short ?? "one meeting"} only ·{" "}
              <button type="button" className="linkbtn" onClick={() => setFilter(null)}>
                Show all
              </button>
            </div>
          ) : null}
          <div className="list">
            {meetingItems.length ? (
              groups.map((group) => (
                <div key={group || "_"} className="list">
                  {group ? <div className="grp">{group}</div> : null}
                  {meetingItems.filter((item) => (item.payload.group ?? "") === group).map(renderItem)}
                </div>
              ))
            ) : (
              <p className="fine">No items from this meeting.</p>
            )}
          </div>
          <div className="kbdhint" aria-hidden="true">
            <span>
              <kbd>J</kbd> <kbd>K</kbd> move
            </span>
            <span>
              <kbd>A</kbd> accept
            </span>
            <span>
              <kbd>D</kbd> dismiss
            </span>
            <span>
              <kbd>S</kbd> note lines
            </span>
          </div>
        </section>
      ) : null}

      {unblockedItems.length ? (
        <section className="sec" aria-labelledby="sec-unblocked">
          <div className="sec-h">
            <h2 id="sec-unblocked">{BRIEF_SECTIONS.unblocked.title}</h2>
            <span className="count">{openUnblocked}</span>
            <span className="hint">{BRIEF_SECTIONS.unblocked.hint}</span>
          </div>
          <div className="bento calls">{unblockedItems.map(renderItem)}</div>
        </section>
      ) : null}

      {callItems.length ? (
        <section className="sec" aria-labelledby="sec-calls">
          <div className="sec-h">
            <h2 id="sec-calls">{BRIEF_SECTIONS.calls.title}</h2>
            <span className="count">{openCalls}</span>
          </div>
          <div className="bento calls">{callItems.map(renderItem)}</div>
        </section>
      ) : null}

      {recapTiles.length ? (
        <section className="sec" aria-labelledby="sec-recap">
          <div className="sec-h">
            <h2 id="sec-recap">Recap</h2>
            <span className="hint">Tap a tile for details.</span>
          </div>
          <RecapBento tiles={recapTiles} onOpen={setSheetKey} />
        </section>
      ) : null}

      {content.footnote ? <p className="fine">{content.footnote}</p> : null}
    </div>

    {sheet ? (
      <Sheet eyebrow={sheet.eyebrow} title={sheet.title} onClose={closeSheet}>
        {sheet.body}
      </Sheet>
    ) : null}
    </>
  );
}
