"use client";

/* ============================================================================
   The one way to switch views inside a page
   ----------------------------------------------------------------------------
   The same piece as the dock at the foot of the sidebar: a quiet track and one
   raised thumb that slides to the word you press. Words only; an icon beside
   each made five small things to read where one was enough. Eight pages used
   to draw this in four different ways.
   ========================================================================= */

import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { rovingTabKeyDown } from "@/lib/roving-tabs";
import "./view-tabs.css";

export interface ViewTab<T extends string> {
  id: T;
  label: string;
  /** shown only when there is something to count */
  count?: number | undefined;
  /** what a screen reader hears, when the word alone is not enough */
  name?: string | undefined;
}

export function ViewTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  panels = false,
  idPrefix,
  className,
}: {
  label: string;
  tabs: readonly ViewTab<T>[];
  value: T;
  onChange: (next: T) => void;
  /** each word owns a panel (role tab) rather than changing what is shown */
  panels?: boolean;
  idPrefix?: string;
  className?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [glides, setGlides] = useState(false);

  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const read = () => {
      const on = el.querySelector<HTMLElement>("[data-on]");
      if (!on) return setThumb(null);
      const next = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
      setThumb((now) => (now && now.x === next.x && now.y === next.y && now.w === next.w && now.h === next.h ? now : next));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [value, tabs]);

  return (
    <div ref={track} role={panels ? "tablist" : "group"} aria-label={label} className={cn("si-views", className)}>
      {thumb && (
        <span
          aria-hidden
          className="si-views-thumb"
          data-glides={glides || undefined}
          style={{ transform: `translate(${thumb.x}px, ${thumb.y}px)`, width: thumb.w, height: thumb.h }}
        />
      )}
      {tabs.map((tab) => {
        const on = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            data-on={on || undefined}
            aria-label={tab.name}
            {...(panels
              ? { role: "tab", "aria-selected": on, tabIndex: on ? 0 : -1, onKeyDown: rovingTabKeyDown, id: idPrefix ? `${idPrefix}${tab.id}` : undefined }
              : { "aria-pressed": on })}
            onClick={(event) => {
              /* arrow keys and Enter jump; only a pointer sees it travel */
              setGlides(event.detail > 0);
              onChange(tab.id);
            }}
          >
            {tab.label}
            {tab.count ? <span className="si-views-count">{tab.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
