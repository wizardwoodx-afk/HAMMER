"use client";

/* ============================================================================
   AGENTS module - hover flyout
   ----------------------------------------------------------------------------
   A row that opens a small menu on hover after 120ms and closes 180ms after
   the pointer leaves, with the gap between row and menu kept hoverable (the
   flyout's own padding is the invisible bridge), so it never flickers. Click
   and Enter/Space also toggle it for touch and keyboard; Escape closes it and
   returns focus to the row. Motion lives in agents.css and is reduced to
   opacity when the operator asks for reduced motion.
   ========================================================================= */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

/** Hover open delay, per the motion spec. */
export const HOVER_FLYOUT_OPEN_MS = 120;
/** Hover close delay, per the motion spec. */
export const HOVER_FLYOUT_CLOSE_MS = 180;

export interface HoverFlyoutProps {
  /** Accessible name of both the row and the flyout menu. */
  label: string;
  /** The row's visible content (icon, label, current value). */
  trigger: ReactNode;
  /** The flyout menu content; usually role="menuitem" buttons. */
  children: ReactNode;
  /** Which side the flyout opens on: to the left of the row, or below it. */
  side?: "left" | "bottom";
  disabled?: boolean;
  className?: string;
  flyoutClassName?: string;
}

export function HoverFlyout({
  label,
  trigger,
  children,
  side = "left",
  disabled = false,
  className,
  flyoutClassName,
}: HoverFlyoutProps) {
  const [open, setOpen] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);

  const clearTimers = useCallback(() => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (!open || !focusOnOpen.current) return;
    focusOnOpen.current = false;
    flyoutRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };

  const scheduleOpen = () => {
    if (disabled) return;
    cancelClose();
    if (open || openTimer.current) return;
    openTimer.current = setTimeout(() => {
      openTimer.current = null;
      setOpen(true);
    }, HOVER_FLYOUT_OPEN_MS);
  };

  const scheduleClose = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
    if (!open || closeTimer.current) return;
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setOpen(false);
    }, HOVER_FLYOUT_CLOSE_MS);
  };

  const closeNow = (restoreFocus = false) => {
    clearTimers();
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const openKey = side === "left" ? "ArrowLeft" : "ArrowDown";
    if (event.key === openKey) {
      event.preventDefault();
      focusOnOpen.current = true;
      clearTimers();
      setOpen(true);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      closeNow(true);
    }
  };

  return (
    <div
      className={cn("relative", className)}
      onPointerEnter={scheduleOpen}
      onPointerLeave={scheduleClose}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        onClick={() => (open ? closeNow() : setOpen(true))}
        onKeyDown={onTriggerKeyDown}
        className={cn(
          "flex h-9 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[length:var(--t-12)] text-foreground/85",
          "transition-colors duration-150 hover:bg-secondary/60 hover:text-foreground motion-reduce:transition-none",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
          "disabled:pointer-events-none disabled:opacity-50",
          open && "bg-secondary/60 text-foreground",
        )}
      >
        {trigger}
      </button>

      {open && (
        <div
          ref={flyoutRef}
          role="menu"
          aria-label={label}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeNow(true);
          }}
          className={cn(
            "agent-flyout-in absolute z-50",
            side === "left" ? "right-full top-0 pr-2" : "left-0 top-full pt-2",
            flyoutClassName,
          )}
        >
          <div className="min-w-[13.75rem] rounded-[var(--shape-surface)] border border-border bg-popover p-1.5 shadow-[0_16px_40px_oklch(0_0_0/0.45),0_2px_8px_oklch(0_0_0/0.3)]">
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

/** One row inside a flyout: label, one-line description, optional check. */
export function HoverFlyoutItem({
  label,
  description,
  selected = false,
  onSelect,
  disabled = false,
  icon,
}: {
  label: string;
  description?: string;
  selected?: boolean;
  onSelect: () => void;
  disabled?: boolean;
  icon?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full items-start gap-2 rounded-[8px] px-2 py-1.5 text-left",
        "transition-colors duration-150 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        "disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none",
        selected && "bg-ring/10",
      )}
    >
      {icon && <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--t-12)] font-medium text-foreground">
          {label}
        </span>
        {description && (
          <span className="mt-0.5 block text-[length:var(--t-11)] leading-snug text-muted-foreground">
            {description}
          </span>
        )}
      </span>
      {selected && (
        <span aria-hidden className="mt-1 size-1.5 shrink-0 rounded-full bg-ring" />
      )}
    </button>
  );
}
