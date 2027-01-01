"use client";

/* The third panel. A page puts its side surface here and the shell stands it
   beside the page as a panel of its own, with the floor showing between them.
   The gap is the splitter: drag it, or focus it and use the arrow keys. */

import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { cn } from "@/lib/utils";

const KEY = "si:side-panel-width";
const MIN = 320;
const MAX = 760;
/** What the page itself must keep. */
const PAGE_MIN = 440;

export const useSideHost = create<{ host: HTMLElement | null }>(() => ({ host: null }));

export function setSideHost(host: HTMLElement | null): void {
  useSideHost.setState({ host });
}

function clamp(width: number, room: number): number {
  return Math.round(Math.max(MIN, Math.min(width, MAX, Math.max(MIN, room - PAGE_MIN))));
}

function saved(name: string): number | null {
  try {
    const value = Number(localStorage.getItem(`${KEY}:${name}`));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function SidePanel({ name, label, initial = 440, className, children }: {
  /** Each kind of side surface remembers its own width. */
  name: string;
  label: string;
  initial?: number;
  className?: string;
  children: ReactNode;
}) {
  const host = useSideHost((state) => state.host);
  const [width, setWidth] = useState(() => saved(name) ?? initial);
  const [dragging, setDragging] = useState(false);
  const from = useRef({ x: 0, width: 0 });
  if (!host) return null;

  const room = (): number => host.parentElement?.clientWidth ?? window.innerWidth;
  const keep = (next: number): void => {
    const value = clamp(next, room());
    setWidth(value);
    try {
      localStorage.setItem(`${KEY}:${name}`, String(value));
    } catch {
      /* it still applies until the window closes */
    }
  };

  return createPortal(
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${label}`}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={width}
        tabIndex={0}
        data-dragging={dragging || undefined}
        className="si-splitter"
        onDoubleClick={() => keep(initial)}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          const panel = event.currentTarget.nextElementSibling as HTMLElement | null;
          from.current = { x: event.clientX, width: panel?.offsetWidth ?? width };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (dragging) setWidth(clamp(from.current.width + from.current.x - event.clientX, room()));
        }}
        onPointerUp={() => {
          setDragging(false);
          keep(width);
        }}
        onPointerCancel={() => setDragging(false)}
        onKeyDown={(event) => {
          const step = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
          if (step === 0) return;
          event.preventDefault();
          keep(width + step);
        }}
      />
      <aside aria-label={label} style={{ width }} className={cn("si-panel si-panel-side", className)}>
        {children}
      </aside>
    </>,
    host,
  );
}
