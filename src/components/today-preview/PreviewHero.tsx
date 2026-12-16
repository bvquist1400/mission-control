"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { heroDateLabel, meetingLine, type MeetingLike } from "@/lib/today/today-preview";
import { NashvilleArt } from "@/components/today-preview/NashvilleArt";
import { PREVIEW_ICONS } from "@/components/today-preview/PreviewBoard";
import { DEFAULT_WORKDAY_CONFIG } from "@/lib/workday";

const TIME_ZONE = DEFAULT_WORKDAY_CONFIG.timezone;

const WATCH = (
  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 2a8 8 0 1 0 .001 16A8 8 0 0 0 10 2M10 5v5l3 2" />
  </svg>
);

function clock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: TIME_ZONE }).format(date);
}

export interface HeroMeeting extends MeetingLike {
  location?: string | null;
}

/**
 * The date strip (reference `.hero`): the serif date, ONE meeting line (the
 * one under way or next, "· n more" unfolds the day's list), and the
 * Nashville art at the right fading toward the text. No greeting, no chart
 * row, no second meeting card: the week stays high on the screen.
 */
export function PreviewHero({
  todayDate,
  meetings,
  meetingsFailed = false,
  workCalendarNote = false,
  fixedNowMs,
}: {
  todayDate: string;
  meetings: HeroMeeting[];
  meetingsFailed?: boolean;
  /** Personal: the meetings are the work calendar's. */
  workCalendarNote?: boolean;
  /** The sample week's own clock (the real page uses the browser's). */
  fixedNowMs?: number;
}) {
  const [nowMs, setNowMs] = useState<number | null>(fixedNowMs ?? null);
  const [open, setOpen] = useState(false);
  const listId = useId();

  // The browser's clock, after hydration (the server's would not match).
  useEffect(() => {
    if (fixedNowMs !== undefined) return;
    const first = window.setTimeout(() => setNowMs(Date.now()), 0);
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [fixedNowMs]);

  const line = meetingLine(meetings, nowMs ?? 0);
  const sorted = [...meetings].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const prefix = workCalendarNote ? "Work calendar · " : "";

  let text: ReactNode;
  if (meetingsFailed) text = <span>Meetings didn&apos;t load</span>;
  else if (line.total === 0) text = <span>No meetings today</span>;
  else if (nowMs === null) text = <span>{`${line.total} ${line.total === 1 ? "meeting" : "meetings"} today`}</span>;
  else if (!line.next) text = <span>No more meetings today</span>;
  else
    text = (
      <>
        {prefix}
        <b>{line.now ? "Now" : clock(line.next.start)}</b> {line.next.title || "Untitled meeting"}
        {line.more > 0 ? ` · ${line.more} more` : ""}
      </>
    );

  return (
    <div className="btp-hero">
      <div className="btp-art" aria-hidden="true">
        <NashvilleArt />
      </div>
      <h1>{heroDateLabel(todayDate)}</h1>
      <div className="btp-next">
        {line.total > 0 && !meetingsFailed ? (
          <button type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen((value) => !value)}>
            {WATCH}
            <span>{text}</span>
            {PREVIEW_ICONS.down}
          </button>
        ) : (
          <>
            {WATCH}
            {text}
          </>
        )}
      </div>
      {open ? (
        <ul id={listId} className="btp-meetings" aria-label="Today's meetings">
          {sorted.map((event, index) => {
            const ended = nowMs !== null && Date.parse(event.end) <= nowMs;
            return (
              <li key={`${event.start}-${index}`} data-ended={ended ? "" : undefined}>
                <span>
                  {clock(event.start)}–{clock(event.end)}
                </span>
                <span>
                  {event.title || "Untitled meeting"}
                  {event.location ? ` · ${event.location}` : ""}
                  {ended ? " · ended" : ""}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
