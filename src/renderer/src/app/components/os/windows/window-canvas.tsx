"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Columns2,
  Grid2x2,
  Maximize2,
  Plus,
  Save,
  SquareArrowOutUpRight,
  X,
} from '@/components/ui/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { NAV_ICONS, RAIL_MODULES } from "@/lib/nav";
import type { ModuleId } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useWindowStore, zoneRect } from "@/lib/stores/window-store";
import { WindowFrame } from "./window-frame";
import { cn } from "@/lib/utils";
import "./windows.css";

/* ============================================================================
   SELFIMPULSE — Window canvas
   The workspace's multi-pane room: the dotted floor, the panes, the snap
   preview, and the taskbar shelf. The module navigation keeps working in
   here — switching a module focuses its pane, or opens it one when it has
   none, so the rail never strands the operator.
   ========================================================================= */

export function WindowCanvas() {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [canvas, setCanvas] = useState({ w: 1440, h: 800 });

  const windows = useWindowStore((s) => s.windows);
  const snapPreview = useWindowStore((s) => s.snapPreview);
  const activeModule = useSelfImpulse((s) => s.activeModule);
  const setModule = useSelfImpulse((s) => s.setModule);

  /* ——— the floor measures itself; every pane learns the room's true size ——— */
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const size = { w: el.clientWidth, h: el.clientHeight };
      setCanvas(size);
      /* Restored panes were sanitized against the DEFAULT canvas at load;
       * clamp them into the real one now (and on every resize) so no pane
       * can sit off-screen or piled past the visible floor. Clamp-only:
       * user arrangements are never re-cascaded on resize. */
      useWindowStore.getState().clampWindowsToCanvas(size);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ——— the rail still steers in here: a module switch opens or focuses its
      pane, so navigation and panes never disagree ——— */
  useEffect(() => {
    /* Intentionally keyed on activeModule ONLY: this steers panes when the
     * rail switches modules. depending on `windows` would re-run it on
     * every pane change (restoring panes the user just shelved). Latest
     * store state is read imperatively via getState() so the dependency
     * list stays honest without changing when the effect fires. */
    const { windows: latestWindows, openWindow: openLatest, focusWindow: focusLatest, restoreWindow: restoreLatest } =
      useWindowStore.getState();
    if (!latestWindows.length) return;
    const owned = latestWindows.find((w) => w.moduleId === activeModule);
    const dims = {
      w: canvasRef.current?.clientWidth ?? 1440,
      h: canvasRef.current?.clientHeight ?? 800,
    };
    if (!owned) {
      openLatest(activeModule, dims);
    } else if (owned.kind === "minimized") {
      restoreLatest(owned.id);
    } else {
      /* already the top pane? Steering must be a NO-OP — focusWindow's
         own guard compares against topZ, which after a load can lag the
         true max, and a redundant focus here fed the bridge below into
         a tell-steer-tell cycle on some cold launches. */
      const top = latestWindows.reduce(
        (t, w) => (w.kind !== "minimized" && (!t || w.z > t.z) ? w : t),
        null as (typeof latestWindows)[number] | null,
      );
      if (top?.id !== owned.id) focusLatest(owned.id);
    }
    // windows.length guards the very first pass — the cascade opens its own
  }, [activeModule]);

  /* ——— focusing a pane tells the rail where the operator now stands.
      STABLE identity (useCallback): PaneFocusBridge lists this in its
      effect deps, and a fresh function every render refired that effect
      on every commit — the tell half of the cold-launch tell-steer loop.
      Echo suppression: a tell that flips BACK to the previous module
      within 300ms is the steering↔bridge echo (proven by the nav-trace
      circuit breaker tripping on session↔home flips inside effects),
      never a human pane-click — drop it and let the layout settle. The
      next genuine focus tells normally. */
  const lastTellRef = useRef<{ id: ModuleId; at: number } | null>(null);
  const onPaneFocus = useCallback(
    (moduleId: ModuleId) => {
      if (moduleId === useSelfImpulse.getState().activeModule) return;
      const now = Date.now();
      const last = lastTellRef.current;
      if (last && last.id !== moduleId && now - last.at < 300) return;
      lastTellRef.current = { id: moduleId, at: now };
      setModule(moduleId);
    },
    [setModule],
  );

  const topWindow = windows.reduce(
    (top, w) => (w.kind !== "minimized" && (!top || w.z > top.z) ? w : top),
    null as (typeof windows)[number] | null,
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={canvasRef} className="os-wincanvas" role="region" aria-label="Workspace panes">
        {windows.map((spec) => (
          <PaneFocusBridge key={spec.id} spec={spec} isTop={topWindow?.id === spec.id} canvas={canvas} onFocus={onPaneFocus} />
        ))}

        {/* ——— the snap preview: stated, never guessed ——— */}
        {snapPreview && (
          <div
            className="os-snap-preview"
            style={(() => {
              const r = zoneRect(snapPreview, canvas);
              return { left: r.x, top: r.y, width: r.w, height: r.h };
            })()}
            aria-hidden
          />
        )}

        {/* ——— the empty floor: an invitation, not a void ——— */}
        {windows.every((w) => w.kind === "minimized") && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2">
            <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">
              the floor is open
            </p>
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              Open a pane from the taskbar below, or navigate as always — the rail follows.
            </p>
          </div>
        )}
      </div>

      <WindowTaskbar canvas={canvas} />
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The focus bridge — a pane's focus tells the rail where the
   operator stands, without the panes knowing about the rail.
   ———————————————————————————————————————————————————————— */

function PaneFocusBridge({
  spec,
  isTop,
  canvas,
  onFocus,
}: {
  spec: ReturnType<typeof useWindowStore.getState>["windows"][number];
  isTop: boolean;
  canvas: { w: number; h: number };
  onFocus: (moduleId: ModuleId) => void;
}) {
  /* tell the rail on the way up — never on the way down */
  const toldRef = useRef(false);
  useEffect(() => {
    if (isTop && !toldRef.current) {
      toldRef.current = true;
      onFocus(spec.moduleId);
    }
    if (!isTop) toldRef.current = false;
  }, [isTop, spec.moduleId, onFocus]);
  return <WindowFrame spec={spec} focused={isTop} canvas={canvas} />;
}

/* ============================================================================
   SELFIMPULSE — Window taskbar
   The panes' shelf: one chip per pane (focus, shelve, close), the module
   opener, the three presets, and the layouts — saved arrangements by name.
   ========================================================================= */

function WindowTaskbar({ canvas }: { canvas: { w: number; h: number } }) {
  const windows = useWindowStore((s) => s.windows);
  const layouts = useWindowStore((s) => s.layouts);
  const openWindow = useWindowStore((s) => s.openWindow);
  const focusWindow = useWindowStore((s) => s.focusWindow);
  const minimizeWindow = useWindowStore((s) => s.minimizeWindow);
  const closeWindow = useWindowStore((s) => s.closeWindow);
  const applyPreset = useWindowStore((s) => s.applyPreset);
  const saveLayout = useWindowStore((s) => s.saveLayout);
  const applyLayout = useWindowStore((s) => s.applyLayout);
  const setWindowsMode = useWindowStore((s) => s.setWindowsMode);
  const [layoutName, setLayoutName] = useState("");

  const topWindow = windows.reduce(
    (top, w) => (w.kind !== "minimized" && (!top || w.z > top.z) ? w : top),
    null as (typeof windows)[number] | null,
  );

  return (
    <div className="os-taskbar os-taskbar-animate" role="toolbar" aria-label="Pane shelf">
      {/* ——— the panes' chips ——— */}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none">
        {windows.map((w) => {
          const Icon = NAV_ICONS[w.moduleId];
          const active = topWindow?.id === w.id;
          return (
            <div
              key={w.id}
              className={cn(
                "os-taskbar-chip group",
                active && "os-taskbar-chip--active",
                w.kind === "minimized" && "os-taskbar-chip--min",
              )}
            >
              <button
                type="button"
                className="flex min-w-0 items-center gap-1.5"
                onClick={() => (w.kind === "minimized" ? useWindowStore.getState().restoreWindow(w.id) : focusWindow(w.id))}
                onDoubleClick={() => minimizeWindow(w.id)}
                title={`${w.title} pane`}
              >
                {Icon && <Icon className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />}
                <span className="truncate">{w.title}</span>
              </button>
              <button
                type="button"
                className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => closeWindow(w.id)}
                aria-label={`Close ${w.title} pane`}
              >
                <X className="size-3" strokeWidth={2} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>

      {/* ——— the opener: any module, one pane of its own ——— */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label="Open a pane">
            <Plus className="size-3.5" strokeWidth={1.8} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-80 w-52 overflow-y-auto">
          <DropdownMenuLabel className="font-mono text-[length:var(--t-11)] ">
            Open a pane
          </DropdownMenuLabel>
          {RAIL_MODULES.map((id) => {
            const Icon = NAV_ICONS[id];
            return (
              <DropdownMenuItem
                key={id}
                onSelect={() => openWindow(id, canvas)}
                className="gap-2 text-[length:var(--t-13)]"
              >
                {Icon && <Icon className="size-3.5" strokeWidth={1.7} aria-hidden />}
                {id === "session" ? "Session" : id.charAt(0).toUpperCase() + id.slice(1)}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* ——— the presets and the layouts ——— */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label="Arrange panes">
            <Grid2x2 className="size-3.5" strokeWidth={1.8} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="font-mono text-[length:var(--t-11)] ">
            Arrange
          </DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => applyPreset("tiled", canvas)} className="gap-2 text-[length:var(--t-13)]">
            <Grid2x2 className="size-3.5" strokeWidth={1.7} aria-hidden /> Tiled — four quarters
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => applyPreset("split", canvas)} className="gap-2 text-[length:var(--t-13)]">
            <Columns2 className="size-3.5" strokeWidth={1.7} aria-hidden /> Split — two halves
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => applyPreset("focus", canvas)} className="gap-2 text-[length:var(--t-13)]">
            <Maximize2 className="size-3.5" strokeWidth={1.7} aria-hidden /> Focus — one pane, full floor
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="font-mono text-[length:var(--t-11)] ">
            Save this arrangement
          </DropdownMenuLabel>
          <div className="flex items-center gap-1.5 px-2 pb-2">
            <input
              value={layoutName}
              onChange={(e) => setLayoutName(e.target.value)}
              placeholder="name it"
              className="h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-[length:var(--t-11)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
              aria-label="Arrangement name"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  saveLayout(layoutName || `Arrangement ${layouts.length + 1}`);
                  setLayoutName("");
                }
              }}
            />
            <Button
              variant="outline"
              size="icon"
              className="size-7 shrink-0"
              aria-label="Save arrangement"
              onClick={() => {
                saveLayout(layoutName || `Arrangement ${layouts.length + 1}`);
                setLayoutName("");
              }}
            >
              <Save className="size-3" strokeWidth={1.8} />
            </Button>
          </div>
          {layouts.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="font-mono text-[length:var(--t-11)] ">
                Saved arrangements
              </DropdownMenuLabel>
              {layouts.map((l) => (
                <DropdownMenuItem
                  key={l.id}
                  onSelect={() => applyLayout(l.id, canvas)}
                  className="flex items-center justify-between gap-2 text-[length:var(--t-13)]"
                >
                  <span className="truncate">
                    {l.name}
                    <span className="ml-1.5 text-[length:var(--t-11)] text-muted-foreground">
                      {l.windows.length} pane{l.windows.length === 1 ? "" : "s"}
                    </span>
                  </span>
                </DropdownMenuItem>
              ))}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* ——— leave the room ——— */}
      <Button
        variant="ghost"
        size="icon"
        className="size-7 shrink-0"
        onClick={() => setWindowsMode(false)}
        aria-label="Return to single module view"
        title="Back to single view"
      >
        <SquareArrowOutUpRight className="size-3.5" strokeWidth={1.8} />
      </Button>
    </div>
  );
}
