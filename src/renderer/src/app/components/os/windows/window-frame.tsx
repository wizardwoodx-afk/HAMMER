"use client";

import { useEffect, useRef, useState } from "react";
import { NAV_ICONS } from "@/lib/nav";
import { MIN_WINDOW_H, MIN_WINDOW_W, useWindowStore, type SnapZone, type WindowSpec } from "@/lib/stores/window-store";
import { ModuleSurface } from "@/components/os/shell/module-outlet";
import { cn } from "@/lib/utils";
import "./windows.css";

/* ============================================================================
   SELFIMPULSE — Window frame
   One pane: a title bar that carries, eight handles that stretch, three
   lights that close, shelf and stretch. Dragging near an edge courts a snap
   zone — the preview states where the pane will land before it does. All
   motion is pointer events; the DOM only ever hears the settled result.
   ========================================================================= */

/** How close the pointer must graze an edge to court its snap zone. */
const SNAP_MARGIN = 26;

/** One keyboard nudge: arrows move, shift+arrows resize. */
const KEY_STEP = 16;

/** The handles' eight directions. */
type Dir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** Client coords → canvas coords: the pointer speaks viewport, the canvas
    keeps its own frame. Without the translation a drag's edge courtship
    would read the whole room as one corner. */
function canvasPoint(e: React.PointerEvent): { x: number; y: number } {
  const host = (e.currentTarget as HTMLElement | null)?.closest(".os-wincanvas") as HTMLElement | null;
  if (!host) return { x: e.clientX, y: e.clientY };
  const r = host.getBoundingClientRect();
  /* trust the live rect over the measured state — the room can move */
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

/** Which zone the pointer is courting, if any — null mid-canvas. */
export function zoneForPointer(px: number, py: number, canvas: { w: number; h: number }): SnapZone | null {
  const m = SNAP_MARGIN;
  const nearL = px <= m;
  const nearR = px >= canvas.w - m;
  const nearT = py <= m;
  const nearB = py >= canvas.h - m;
  if (nearT && nearL) return "tl";
  if (nearT && nearR) return "tr";
  if (nearB && nearL) return "bl";
  if (nearB && nearR) return "br";
  if (nearT) return "top";
  if (nearL) return "left";
  if (nearR) return "right";
  return null;
}

export function WindowFrame({
  spec,
  focused,
  canvas,
}: {
  spec: WindowSpec;
  focused: boolean;
  canvas: { w: number; h: number };
}) {
  const moveWindow = useWindowStore((s) => s.moveWindow);
  const resizeWindow = useWindowStore((s) => s.resizeWindow);
  const snapWindow = useWindowStore((s) => s.snapWindow);
  const closeWindow = useWindowStore((s) => s.closeWindow);
  const minimizeWindow = useWindowStore((s) => s.minimizeWindow);
  const toggleMaximize = useWindowStore((s) => s.toggleMaximize);
  const focusWindow = useWindowStore((s) => s.focusWindow);
  const setDragging = useWindowStore((s) => s.setDragging);
  const setSnapPreview = useWindowStore((s) => s.setSnapPreview);
  const draggingId = useWindowStore((s) => s.draggingId);
  const Icon = NAV_ICONS[spec.moduleId];

  const isDragging = draggingId === spec.id;

  /* ——— the carry: pointer-captured, rAF-settled. The pointer translates the
     pane with a transform (composite only); the store hears the final
     position once, on release, so a drag never writes layout or storage
     every frame (spec 16: animate transform, never left/top). ——— */
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const rafRef = useRef(0);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null);

  /* plain handlers — the compiler memoizes; the refs keep the state */
  const onTitlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { dx: e.clientX - spec.x, dy: e.clientY - spec.y };
    setDragging(spec.id);
    focusWindow(spec.id);
  };

  const onTitlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const px = e.clientX - drag.dx;
    const py = e.clientY - drag.dy;
    /* clamp: a carried pane never leaves the room */
    const x = Math.min(Math.max(px, -spec.w + 120), canvas.w - 120);
    const y = Math.min(Math.max(py, 0), canvas.h - 44);
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() =>
      setDragOffset({ x: x - spec.x, y: y - spec.y }),
    );
    /* court the edges while carried — in the canvas's own coordinates */
    const p = canvasPoint(e);
    setSnapPreview(zoneForPointer(p.x, p.y, canvas));
  };

  const endDrag = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    /* a queued move must not land after the snap and undo it */
    cancelAnimationFrame(rafRef.current);
    setDragging(null);
    setDragOffset(null);
    const p = canvasPoint(e);
    const zone = zoneForPointer(p.x, p.y, canvas);
    setSnapPreview(null);
    if (zone) {
      snapWindow(spec.id, zone, canvas);
    } else {
      /* commit the pointer's final position once — the store (and its
         persistence) hears the end of the gesture, not every frame */
      const x = Math.min(Math.max(e.clientX - drag.dx, -spec.w + 120), canvas.w - 120);
      const y = Math.min(Math.max(e.clientY - drag.dy, 0), canvas.h - 44);
      moveWindow(spec.id, x, y);
    }
  };

  const cancelDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    cancelAnimationFrame(rafRef.current);
    setDragging(null);
    setDragOffset(null);
    setSnapPreview(null);
  };

  /* ——— the keyboard carry: the titlebar is a focus stop of its own; arrows
     move the pane, shift+arrows resize it, and the settled result is
     announced. The pointer path above stays the only continuous one. ——— */
  const [keyboardNotice, setKeyboardNotice] = useState("");

  const onTitleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    /* only the titlebar itself: arrows on its buttons belong to the buttons */
    if (e.target !== e.currentTarget || spec.kind === "maximized") return;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = delta[e.key];
    if (!d) return;
    e.preventDefault();
    focusWindow(spec.id);
    if (e.shiftKey) {
      const w = Math.max(MIN_WINDOW_W, spec.w + d[0] * KEY_STEP);
      const h = Math.max(MIN_WINDOW_H, spec.h + d[1] * KEY_STEP);
      if (w === spec.w && h === spec.h) return;
      resizeWindow(spec.id, w, h);
      setKeyboardNotice(`Pane resized to ${Math.round(w)} by ${Math.round(h)} pixels`);
    } else {
      const x = Math.min(Math.max(spec.x + d[0] * KEY_STEP, -spec.w + 120), canvas.w - 120);
      const y = Math.min(Math.max(spec.y + d[1] * KEY_STEP, 0), canvas.h - 44);
      if (x === spec.x && y === spec.y) return;
      moveWindow(spec.id, x, y);
      setKeyboardNotice(`Pane moved to ${Math.round(x)}, ${Math.round(y)}`);
    }
  };

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  /* ——— the stretch: one handle, one direction, eight geometries ——— */
  const resizeRef = useRef<{
    dir: Dir;
    start: { x: number; y: number; w: number; h: number };
    px: number;
    py: number;
  } | null>(null);

  const onHandlePointerDown = (dir: Dir) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    resizeRef.current = {
      dir,
      start: { x: spec.x, y: spec.y, w: spec.w, h: spec.h },
      px: e.clientX,
      py: e.clientY,
    };
    focusWindow(spec.id);
  };

  const onHandlePointerMove = (e: React.PointerEvent) => {
    const r = resizeRef.current;
    if (!r) return;
    const dx = e.clientX - r.px;
    const dy = e.clientY - r.py;
    let { x, y, w, h } = r.start;
    if (r.dir.includes("e")) w = r.start.w + dx;
    if (r.dir.includes("s")) h = r.start.h + dy;
    if (r.dir.includes("w")) {
      w = r.start.w - dx;
      x = r.start.x + dx;
    }
    if (r.dir.includes("n")) {
      h = r.start.h - dy;
      y = r.start.y + dy;
    }
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => resizeWindow(spec.id, w, h, x, y));
  };

  const endResize = () => {
    resizeRef.current = null;
  };

  /* Shelved ≠ destroyed. The old minimized branch returned an empty div,
   * unmounting the tenant — killing live PTYs (RealTerminal cleanup stops
   * the process) and losing composer drafts, contradicting the shell's
   * "every pane keeps its own module alive" contract. A minimized pane
   * stays MOUNTED but hidden + inert (no focus, no AT exposure); the CSS
   * class plays the exit and then holds it invisible, so the motion is
   * seen instead of the pane vanishing in one frame. */
  const minimized = spec.kind === "minimized";
  const maximized = spec.kind === "maximized";

  return (
    <section
      className={cn(
        "os-window",
        focused && "os-window--focused",
        isDragging && "os-window--lifted",
        minimized && "os-window--minimized",
        maximized && "os-window--maximized",
      )}
      style={{
        left: spec.x,
        top: spec.y,
        width: spec.w,
        height: spec.h,
        zIndex: spec.z,
        ...(dragOffset
          ? ({
              "--drag-x": `${dragOffset.x}px`,
              "--drag-y": `${dragOffset.y}px`,
            } as React.CSSProperties)
          : {}),
      }}
      aria-label={`${spec.title} pane`}
      aria-hidden={minimized || undefined}
      inert={minimized || undefined}
      onPointerDown={() => focusWindow(spec.id)}
    >
      {/* ——— the title bar: the pane's name and its three lights ——— */}
      <div
        className="os-window-titlebar"
        tabIndex={0}
        role="group"
        aria-label={`${spec.title} pane position: arrow keys move, shift plus arrow keys resize`}
        onKeyDown={onTitleKeyDown}
        onPointerDown={onTitlePointerDown}
        onPointerMove={onTitlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={cancelDrag}
        onDoubleClick={() => toggleMaximize(spec.id, canvas)}
      >
        <div className="os-window-lights">
          <button
            type="button"
            className="os-window-light os-window-light--close"
            onClick={() => closeWindow(spec.id)}
            aria-label={`Close ${spec.title} pane`}
            title="Close"
          />
          <button
            type="button"
            className="os-window-light os-window-light--min"
            onClick={() => minimizeWindow(spec.id)}
            aria-label={`Shelve ${spec.title} pane`}
            title="Shelve"
          />
          <button
            type="button"
            className="os-window-light os-window-light--max"
            onClick={() => toggleMaximize(spec.id, canvas)}
            aria-label={`Stretch ${spec.title} pane`}
            title="Stretch"
          />
        </div>
        {Icon && <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />}
        <span className="os-window-title">{spec.title}</span>
      </div>
      <span className="sr-only" aria-live="polite">
        {keyboardNotice}
      </span>

      {/* ——— the tenant: the module itself ——— */}
      <div className="os-window-body">
        <ModuleSurface moduleId={spec.moduleId} />
      </div>

      {/* ——— the eight handles ——— */}
      {(["n", "s", "e", "w", "ne", "nw", "se", "sw"] as Dir[]).map((dir) => (
        <div
          key={dir}
          className={`os-window-handle os-window-handle--${dir}`}
          onPointerDown={onHandlePointerDown(dir)}
          onPointerMove={onHandlePointerMove}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          role="presentation"
        />
      ))}
    </section>
  );
}
