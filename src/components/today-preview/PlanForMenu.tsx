"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PlanChoice } from "@/lib/today/today-preview";

/** What a card's "Plan for…" menu offers (built by the page from `planChoices`). */
export interface CardPlanMenu {
  title: string;
  /** Today and the next six days; days after the due day are off, with the reason (Q2). */
  choices: PlanChoice[];
  /** The task has a plan: offer "Not planned" (back to its due day). */
  canClear: boolean;
  /** The due day ("Thu 17") for the line under disabled days, or null with no due date. */
  dueLabel: string | null;
  /** An Overdue task: the menu only offers a new due date (Q10). */
  overdue: boolean;
  onPlan: (date: string | null) => void;
  /** Opens the task with its "Move due date" form (the due-date path, unchanged). */
  onMoveDue: () => void;
}

/**
 * "Plan for…" on a Today preview card (step 3; renamed from the board's "Move
 * to…"): a small non-modal pop-up with today and the next six days. Picking a
 * day changes only the plan (the page saves `plan_day` with Undo). A day after
 * the due day is shown but off, "after it's due (Thu 17)", with a link to Move
 * due date; "Move due date…" is always the last item. On an Overdue card it
 * offers only Move due date (a late task gets a new due date, Q10).
 *
 * Esc closes it (focus back on the button); ↑ / ↓ move between items; a click
 * outside or a scroll closes it. It is a fixed pop-up at the panel's layer so
 * it never hides under the docked task panel; on a phone it is a bottom sheet.
 */
export function PlanForMenu({ menu }: { menu: CardPlanMenu }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const headingId = useId();

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const panel = document.querySelector(".tp-panel");
    const panelLeft = panel && window.innerWidth >= 1024 ? panel.getBoundingClientRect().left : window.innerWidth;
    const width = 248;
    const left = Math.max(8, Math.min(rect.right - width, panelLeft - width - 8));
    const menuHeight = menuRef.current?.offsetHeight ?? 320;
    const below = rect.bottom + 4;
    const top = below + menuHeight > window.innerHeight - 8 ? Math.max(8, rect.top - menuHeight - 4) : below;
    setPosition({ left, top });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button.btp-pm-item:not(:disabled)")?.focus({ preventScroll: true });
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button.btp-pm-item:not(:disabled)") ?? []);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        if (items.length === 0 || index === -1) return;
        event.preventDefault();
        event.stopPropagation();
        items[event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length].focus();
      }
    }
    function onPointer(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && (menuRef.current?.contains(target) || buttonRef.current?.contains(target))) return;
      close(false);
    }
    function onScroll(event: Event) {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      close(false);
    }
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, close]);

  const pick = (action: () => void) => {
    close(true);
    action();
  };
  const anyAfterDue = menu.choices.some((choice) => choice.disabled);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="btp-pm-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={menu.overdue ? `Give “${menu.title}” a new due date` : `Plan “${menu.title}” for another day`}
        title={menu.overdue ? "New due date…" : "Plan for…"}
        onClick={(event) => {
          event.stopPropagation();
          if (open) close(false);
          else setOpen(true);
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 5h14v12H3zM6 3v4m8-4v4M3 9h14" />
        </svg>
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="dialog"
              aria-modal="false"
              aria-labelledby={headingId}
              className="btp-pm"
              style={position ? { left: position.left, top: position.top } : { left: -9999, top: 0 }}
              onClick={(event) => event.stopPropagation()}
            >
              {menu.overdue ? (
                <>
                  <h4 id={headingId}>Overdue</h4>
                  <p className="btp-pm-why">A late task gets a new due date, with the usual check of the tasks after it.</p>
                  <ul>
                    <li>
                      <button type="button" className="btp-pm-item" data-plan-choice="move-due" onClick={() => pick(menu.onMoveDue)}>
                        Move due date…
                      </button>
                    </li>
                  </ul>
                </>
              ) : (
                <>
                  <h4 id={headingId}>Plan for…</h4>
                  <ul>
                    {menu.choices.map((choice) => (
                      <li key={choice.date}>
                        <button
                          type="button"
                          className="btp-pm-item"
                          disabled={choice.disabled || choice.current}
                          aria-current={choice.current ? "date" : undefined}
                          data-plan-choice={choice.date}
                          aria-label={choice.reason ? `${choice.label}, ${choice.reason}` : choice.current ? `${choice.label}, where it is now` : undefined}
                          onClick={() => pick(() => menu.onPlan(choice.date))}
                        >
                          {choice.label}
                          {choice.reason ? <em>{choice.reason}</em> : choice.current ? <em>now</em> : null}
                        </button>
                      </li>
                    ))}
                    {menu.canClear ? (
                      <li className="btp-pm-sep">
                        <button type="button" className="btp-pm-item" data-plan-choice="none" onClick={() => pick(() => menu.onPlan(null))}>
                          Not planned
                          <em>{menu.dueLabel ? `back to ${menu.dueLabel}` : "no day"}</em>
                        </button>
                      </li>
                    ) : null}
                    <li className={menu.canClear ? undefined : "btp-pm-sep"}>
                      <button type="button" className="btp-pm-item" data-plan-choice="move-due" onClick={() => pick(menu.onMoveDue)}>
                        Move due date…
                        {anyAfterDue && menu.dueLabel ? <em>later than {menu.dueLabel}</em> : null}
                      </button>
                    </li>
                  </ul>
                </>
              )}
            </div>,
            document.body
          )
        : null}
    </>
  );
}
