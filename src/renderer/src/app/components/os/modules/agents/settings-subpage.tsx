"use client";

/* ============================================================================
   AGENTS module - settings subpage
   ----------------------------------------------------------------------------
   A chevron row opens a subpage instead of leaving the panel: the list slides
   away and the subpage arrives from the right (24px, fading), with a back
   chevron and the row's label as its header. Going back restores the list's
   exact scroll position and returns focus to the row that opened it.

   The scroll helpers are plain functions over the real scroll parent so the
   contract is tested without a browser layout.
   ========================================================================= */

import { useEffect, useRef, type ReactNode } from "react";
import { ChevronLeft } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/** The closest actually-scrolling ancestor of an element, or null for the page. */
export function findScrollParent(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

export interface SubpageScrollMemory {
  element: HTMLElement | null;
  top: number;
}

/** Remember where the surrounding scroll container was before the subpage. */
export function captureSubpageScroll(anchor: HTMLElement | null): SubpageScrollMemory {
  const element = findScrollParent(anchor);
  return {
    element,
    top:
      element?.scrollTop ??
      (typeof window !== "undefined" ? window.scrollY : 0),
  };
}

/** Put the scroll container back exactly where it was captured. */
export function restoreSubpageScroll(memory: SubpageScrollMemory | null): void {
  if (!memory) return;
  if (memory.element) {
    memory.element.scrollTop = memory.top;
    return;
  }
  if (typeof window !== "undefined") {
    window.scrollTo({ top: memory.top });
  }
}

export interface SettingsSubpageProps {
  title: string;
  onBack: () => void;
  children: ReactNode;
  /** Accessible name of the back control; defaults to "Back". */
  backLabel?: string;
  className?: string;
}

export function SettingsSubpage({
  title,
  onBack,
  children,
  backLabel = "Back",
  className,
}: SettingsSubpageProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  /* the subpage takes focus when it arrives so the keyboard lands inside it */
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section
      aria-label={title}
      className={cn("space-y-3", className)}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      <header className="flex items-center gap-1">
        <button
          type="button"
          aria-label={backLabel}
          onClick={onBack}
          className={cn(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground",
            "transition-[background-color,color,transform] duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90",
            "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 motion-reduce:transition-none",
          )}
        >
          <ChevronLeft className="size-4" strokeWidth={1.8} aria-hidden />
        </button>
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="min-w-0 truncate text-[length:var(--t-13)] font-semibold tracking-[0.02em] text-foreground focus:outline-none"
        >
          {title}
        </h3>
      </header>
      <div>{children}</div>
    </section>
  );
}
