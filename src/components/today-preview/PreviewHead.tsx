"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AccountMenu } from "@/components/layout/AccountMenu";
import { MORE_NAV, PRIMARY_NAV } from "@/components/layout/nav-items";
import { briefButtonView, type TodayBriefStatus } from "@/lib/briefs/button";
import { normalizeTaskScope } from "@/lib/personal-exclusion";
import { currentBoardHref, previewScopeOptions } from "@/lib/today/today-preview";
import type { ThemePreference } from "@/lib/theme";
import "@/components/today-preview/today-preview.css";

/** The top bar's "Add task" asks the page for its create form (the page owns it, as on the current board). */
export const PREVIEW_ADD_TASK_EVENT = "baseline:preview-add-task";

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

/**
 * The preview's top bar (reference `.head`): the Baseline mark, "Today"
 * (a menu of every page, plus the way back to the current board), the Work
 * selector, search, Daily brief, Add task and the account menu (appearance,
 * project colours, shortcuts, sign out). Drawn by `TopBar` on
 * `/preview/today` only; the global shortcuts, search, shortcuts dialog and
 * phone tab bar stay the TopBar's own, so they work here exactly as anywhere.
 */
export function PreviewHead({
  userEmail,
  theme,
  brief,
  onOpenSearch,
  onOpenShortcuts,
}: {
  userEmail: string | null;
  theme: ThemePreference;
  brief: TodayBriefStatus | null;
  onOpenSearch: () => void;
  onOpenShortcuts: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const params = useSearchParams();
  const search = params?.toString() ?? "";
  const scopes = previewScopeOptions(search);
  const mode = normalizeTaskScope(params?.get("mode") ?? null, "work");
  const briefView = briefButtonView(brief);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback((focus: boolean) => {
    setMenuOpen(false);
    if (focus) buttonRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close(true);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, close]);

  return (
    <header className="btp-head">
      <div className="btp-head-row">
        <Link href={currentBoardHref(mode)} className="btp-word" aria-label="Baseline, back to the current board">
          <svg className="btp-logo" viewBox="0 0 20 20" stroke="currentColor" fill="none" strokeWidth="1.35" aria-hidden="true">
            <rect x="2" y="2" width="16" height="16" />
            <path d="M10 2v16M2 10h16" />
            <circle cx="10" cy="10" r="3.5" />
          </svg>
          <span className="btp-word-text">Baseline</span>
        </Link>
        <div className="btp-divider" />
        <div className="btp-pages" ref={menuRef}>
          <button
            ref={buttonRef}
            type="button"
            className="btp-current"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            aria-label="Today (preview): pages"
            onClick={() => setMenuOpen((value) => !value)}
          >
            Today <span className="btp-tag">Preview</span>
            <svg width="13" height="13" viewBox="0 0 16 16" {...stroke} aria-hidden="true">
              <path d="m4 6 4 4 4-4" />
            </svg>
          </button>
          {menuOpen ? (
            <nav id={menuId} className="btp-menu" aria-label="Pages">
              <Link href={currentBoardHref(mode)} onClick={() => close(false)}>
                Back to the current board
                <span>Today as it is now</span>
              </Link>
              <hr />
              {[...PRIMARY_NAV, ...MORE_NAV].map((item) => (
                <Link key={item.href} href={item.href} onClick={() => close(false)} aria-current={pathname === item.href ? "page" : undefined}>
                  {item.label}
                  <span>{item.hint}</span>
                </Link>
              ))}
            </nav>
          ) : null}
        </div>
        <div className="btp-scope">
          <select
            aria-label="Space"
            value={scopes.find((option) => option.active)?.value ?? "work"}
            onChange={(event) => {
              const next = scopes.find((option) => option.value === event.target.value);
              if (next) router.push(next.href);
            }}
          >
            {scopes.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <svg width="15" height="15" viewBox="0 0 16 16" {...stroke} aria-hidden="true">
            <path d="m4 6 4 4 4-4" />
          </svg>
        </div>
        <div className="btp-stretch" />
        <button type="button" className="btp-ghost" onClick={onOpenSearch} aria-label="Search everything" title="Search everything (⌘K)">
          <svg width="16" height="16" viewBox="0 0 16 16" {...stroke} aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" />
          </svg>
          <span className="btp-wide">Search</span>
        </button>
        {briefView ? (
          <Link href={briefView.href} className="btp-link btp-brief" data-lit={briefView.tone === "open" ? "" : undefined} title={briefView.title} aria-label={`Daily brief: ${briefView.title}`}>
            <svg width="17" height="17" viewBox="0 0 20 20" {...stroke} aria-hidden="true">
              <path d="M4 3h12v14H4zM7 7h6M7 10h6M7 13h3" />
            </svg>
            <span className="btp-wide">Daily brief</span>
            {briefView.tone === "open" && brief ? <b>{brief.open}</b> : null}
          </Link>
        ) : (
          <span className="btp-link btp-brief" title="No brief yet today" aria-label="Daily brief: none yet today">
            <svg width="17" height="17" viewBox="0 0 20 20" {...stroke} aria-hidden="true">
              <path d="M4 3h12v14H4zM7 7h6M7 10h6M7 13h3" />
            </svg>
            <span className="btp-wide">Daily brief</span>
          </span>
        )}
        <button type="button" className="btp-primary" onClick={() => window.dispatchEvent(new CustomEvent(PREVIEW_ADD_TASK_EVENT))} aria-label="Add task">
          <svg width="16" height="16" viewBox="0 0 16 16" {...stroke} strokeWidth={1.7} aria-hidden="true">
            <path d="M8 2v12M3 8h10" />
          </svg>
          <span>Add task</span>
        </button>
        <div className="btp-account">
          <AccountMenu email={userEmail} theme={theme} onOpenShortcuts={onOpenShortcuts} />
        </div>
      </div>
    </header>
  );
}
