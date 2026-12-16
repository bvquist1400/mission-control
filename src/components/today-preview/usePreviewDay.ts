"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { DAY_PARAM, dayBackMode, hrefWithDay, parseDayParam } from "@/lib/today/today-day";
import { PREVIEW_PHONE_QUERY, previewView, type DayBounds, type PreviewView } from "@/lib/today/today-preview-nav";

function subscribePhone(onChange: () => void): () => void {
  const query = window.matchMedia(PREVIEW_PHONE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * The preview's Day / Week, addressed like the current board's (Slice B):
 * `?day=YYYY-MM-DD` opens that day as a list (a link or a reload lands there);
 * on a phone the preview opens on today's list (today-phone.png; the server
 * reads the user agent so the first HTML is already the list, and the client
 * re-checks the width). From the week a day pushes a history entry (Back
 * returns to the week); between days it replaces it; "Week" and Esc step back
 * only onto the very week entry the day came from (`dayBackMode`).
 */
export function usePreviewDay({ phoneHint, todayDate, bounds }: { phoneHint: boolean; todayDate: string; bounds?: DayBounds }): {
  view: PreviewView;
  isPhone: boolean;
  goToDay: (date: string) => void;
  backToWeek: () => void;
} {
  const params = useSearchParams();
  const dayParam = parseDayParam(params?.get(DAY_PARAM) ?? null);
  const isPhone = useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PREVIEW_PHONE_QUERY).matches,
    () => phoneHint
  );
  // A phone's "Week" shows the week until the next visit (as on the current board).
  const [phoneWeek, setPhoneWeek] = useState(false);
  // The week address a day was opened from with pushState (null: the day came from a link or a reload).
  const pushedFromRef = useRef<string | null>(null);
  const view = previewView({ dayParam, phone: isPhone, phoneWeek, todayDate, bounds });
  const viewMode = view.mode;

  const goToDay = (date: string) => {
    const here = window.location;
    const href = hrefWithDay(here.pathname, here.search, date, here.hash);
    if (viewMode === "week") {
      pushedFromRef.current = hrefWithDay(here.pathname, here.search, null, here.hash);
      window.history.pushState(null, "", href);
    } else {
      window.history.replaceState(null, "", href);
    }
  };

  const backToWeek = () => {
    if (isPhone) setPhoneWeek(true);
    if (!dayParam) return;
    const here = window.location;
    const weekHref = hrefWithDay(here.pathname, here.search, null, here.hash);
    const mode = dayBackMode(pushedFromRef.current, weekHref);
    pushedFromRef.current = null;
    if (mode === "back") window.history.back();
    else window.history.replaceState(null, "", weekHref);
  };

  return { view, isPhone, goToDay, backToWeek };
}
