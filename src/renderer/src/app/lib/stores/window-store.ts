"use client";

import { create } from "zustand";
import type { ModuleId } from "@/lib/types/selfimpulse";

/* ============================================================================
   SELFIMPULSE — Window store
   The workspace's window manager: every module the operator pops out into
   its own pane — position, size, stacking, snap, minimize — plus the saved
   layouts that remember a whole arrangement. Geometry lives in canvas
   pixels; the canvas is the window layer itself, so drops never leave it.
   ========================================================================= */

const WINDOWS_STORAGE_KEY = "selfimpulse.windows.v1";
const LAYOUTS_STORAGE_KEY = "selfimpulse.window-layouts.v1";

export type SnapZone = "left" | "right" | "top" | "tl" | "tr" | "bl" | "br";

export type WindowStateKind = "normal" | "minimized" | "maximized";

export interface WindowSpec {
  /** unique pane id, `win-<n>` */
  id: string;
  /** the module rendering inside the pane */
  moduleId: ModuleId;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  kind: WindowStateKind;
  /** the geometry to return to when the pane un-maximizes / un-snaps */
  restore?: { x: number; y: number; w: number; h: number };
}

export interface SavedLayout {
  id: string;
  name: string;
  createdAt: number;
  windows: WindowSpec[];
}

/** The smallest pane dignity allows — no module renders usefully under this. */
export const MIN_WINDOW_W = 360;
export const MIN_WINDOW_H = 260;

/** The default opening geometry, in fractions of a 1440×800 canvas. */
const DEFAULT_FRACTIONS = { x: 0.18, y: 0.14, w: 0.52, h: 0.6 };

/** Canvas assumed before the real one is measured (load-time sanitize). */
export const DEFAULT_CANVAS = { w: 1440, h: 800 };

const VALID_KINDS: ReadonlySet<string> = new Set(["normal", "minimized", "maximized"]);

function clampInt(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * Make a restored/applied window list safe to render on a canvas:
 * - drops malformed specs and duplicate panes (one module, one pane —
 *   the highest-z copy wins, matching openWindow's invariant),
 * - clamps sizes to the canvas and positions so every pane keeps at
 *   least a titlebar's worth visible (no pane can be lost off-screen
 *   after a window resize between sessions),
 * - de-overlaps panes restored at (near-)identical positions — the
 *   classic pile-up where a dozen panes stack on one spot — by cascading
 *   repeats 28px apart (skipped when `cascade` is false, e.g. live
 *   resize clamping, which must never rearrange a user's layout).
 */
export function sanitizeWindowSpecs(
  windows: readonly WindowSpec[],
  canvas: { w: number; h: number } = DEFAULT_CANVAS,
  opts: { cascade?: boolean } = {},
): WindowSpec[] {
  const cascade = opts.cascade ?? true;
  const byId = new Map<string, WindowSpec>();
  const byModule = new Map<string, WindowSpec>();
  for (const raw of windows) {
    if (!raw || typeof raw !== "object") continue;
    const w = raw as Partial<WindowSpec>;
    if (typeof w.id !== "string" || !w.id || typeof w.moduleId !== "string" || !w.moduleId) continue;
    if (byId.has(w.id)) continue;
    const num = (v: unknown, fallback: number): number =>
      typeof v === "number" && Number.isFinite(v) ? v : fallback;
    const kind = typeof w.kind === "string" && VALID_KINDS.has(w.kind) ? (w.kind as WindowStateKind) : "normal";
    const spec: WindowSpec = {
      id: w.id,
      moduleId: w.moduleId as ModuleId,
      title: typeof w.title === "string" && w.title ? w.title : windowTitleFor(w.moduleId as ModuleId),
      x: num(w.x, 8),
      y: num(w.y, 8),
      w: num(w.w, 520),
      h: num(w.h, 480),
      z: num(w.z, 0),
      kind,
      ...(w.restore &&
      typeof w.restore === "object" &&
      [w.restore.x, w.restore.y, w.restore.w, w.restore.h].every((n) => typeof n === "number" && Number.isFinite(n))
        ? { restore: { x: w.restore.x, y: w.restore.y, w: w.restore.w, h: w.restore.h } }
        : {})
    };
    byId.set(spec.id, spec);
    const held = byModule.get(spec.moduleId);
    if (!held || spec.z > held.z) byModule.set(spec.moduleId, spec);
  }

  const kept = [...byId.values()].filter((w) => byModule.get(w.moduleId) === w);
  const placed: Array<{ x: number; y: number }> = [];
  return kept.map((w) => {
    let { x, y } = w;
    let width = clampInt(Math.round(w.w), MIN_WINDOW_W, Math.max(MIN_WINDOW_W, canvas.w));
    let height = clampInt(Math.round(w.h), MIN_WINDOW_H, Math.max(MIN_WINDOW_H, canvas.h));
    if (w.kind === "maximized") {
      width = canvas.w;
      height = canvas.h;
      x = 0;
      y = 0;
    } else {
      /* Fully-inside clamp: the pane's far edge must stay on the canvas
         whenever its size fits — a 72px titlebar grip still let a wide
         pane's right edge (and its composer Send disc) slide past the
         window edge after a window shrink. Panes wider than the canvas
         pin to the origin at canvas width instead. */
      const maxX = Math.max(8, canvas.w - width);
      const maxY = Math.max(8, canvas.h - height);
      x = clampInt(Math.round(x), 8, maxX);
      y = clampInt(Math.round(y), 8, maxY);
      if (cascade) {
        /* De-overlap against already-placed panes: while this pane's
         * top-left sits within 8px of a placed one on both axes, step
         * down-right (bounded, then re-clamped). */
        let guard = 0;
        while (
          guard++ < 24 &&
          placed.some((p) => Math.abs(p.x - x) < 8 && Math.abs(p.y - y) < 8)
        ) {
          x = clampInt(x + 28, 8, maxX);
          y = clampInt(y + 28, 8, maxY);
        }
      }
      placed.push({ x, y });
    }
    return { ...w, x, y, w: width, h: height };
  });
}

interface WindowStoreState {
  windows: WindowSpec[];
  layouts: SavedLayout[];
  windowsMode: boolean;
  topZ: number;
  seq: number;
  /** the pane id being dragged (drives the snap preview + the lifted chrome) */
  draggingId: string | null;
  /** the zone the drag is currently courting, if any */
  snapPreview: SnapZone | null;

  setWindowsMode: (on: boolean) => void;
  toggleWindowsMode: () => void;
  openWindow: (moduleId: ModuleId, canvas?: { w: number; h: number }, focus?: boolean) => string;
  closeWindow: (id: string) => void;
  closeAllWindows: () => void;
  focusWindow: (id: string) => void;
  setDragging: (id: string | null) => void;
  setSnapPreview: (zone: SnapZone | null) => void;
  moveWindow: (id: string, x: number, y: number) => void;
  resizeWindow: (id: string, w: number, h: number, x?: number, y?: number) => void;
  snapWindow: (id: string, zone: SnapZone, canvas: { w: number; h: number }) => void;
  minimizeWindow: (id: string) => void;
  restoreWindow: (id: string) => void;
  toggleMaximize: (id: string, canvas: { w: number; h: number }) => void;
  applyPreset: (preset: "tiled" | "split" | "focus", canvas: { w: number; h: number }) => void;
  saveLayout: (name: string) => void;
  applyLayout: (id: string, canvas?: { w: number; h: number }) => void;
  deleteLayout: (id: string) => void;
  /** Re-clamp every pane into a (possibly new) canvas without rearranging
   *  the layout — visibility guarantee after window resizes. */
  clampWindowsToCanvas: (canvas: { w: number; h: number }) => void;
}

/* ——— persistence: geometry and layouts outlive the tab ——— */

function loadWindows(): { windows: WindowSpec[]; windowsMode: boolean; topZ: number; seq: number } {
  if (typeof window === "undefined") return { windows: [], windowsMode: false, topZ: 10, seq: 0 };
  try {
    const raw = window.localStorage.getItem(WINDOWS_STORAGE_KEY);
    if (!raw) return { windows: [], windowsMode: false, topZ: 10, seq: 0 };
    const parsed = JSON.parse(raw) as Partial<WindowStoreState> & { windows?: WindowSpec[] };
    /* Restored geometry is untrusted: previous session canvas sizes differ,
     * panes pile at identical spots, duplicates creep in. Sanitize against
     * the default canvas now; WindowCanvas re-clamps to the real canvas. */
    const windows = sanitizeWindowSpecs(
      Array.isArray(parsed.windows) ? parsed.windows.filter((w) => w && w.id && w.moduleId) : [],
    );
    const topZ = windows.reduce((m, w) => Math.max(m, w.z), 10);
    /* seq tracks the highest pane number ever handed out, not the pane count:
       with [win-1, win-3] restored, a count of 2 would mint a duplicate win-3 */
    const seq = windows.reduce((m, w) => {
      const n = Number.parseInt(String(w.id).replace(/^win-/, ""), 10);
      return Number.isFinite(n) ? Math.max(m, n) : m;
    }, 0);
    return {
      windows,
      /* Boot CLEAN, always: the app opens in the single-module room.
         Panes mode is an explicit workspace the operator ENTERS (Panes
         toggle / ⌘\\ / palette action) — never a persisted trap that
         piles sixteen mini-pages behind every sidebar click. The saved
         pane layout itself is preserved untouched in storage; entering
         panes mode restores it (sanitized above). */
      windowsMode: false,
      topZ,
      seq,
    };
  } catch {
    return { windows: [], windowsMode: false, topZ: 10, seq: 0 };
  }
}

function writeWindows(state: WindowStoreState) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      WINDOWS_STORAGE_KEY,
      JSON.stringify({ windows: state.windows, windowsMode: state.windowsMode && state.windows.length > 0 }),
    );
  } catch {
    /* storage unavailable — the arrangement lives for the session only */
  }
}

/* A resize drag commits geometry every animation frame; serializing the whole
   layout and writing it to localStorage on each one is synchronous disk work
   on the main thread. The coalescing writer keeps the React state immediate
   (the frame follows the pointer) and persists only the settled geometry on
   the trailing edge; any other action flushes first so storage never lags a
   deliberate change. */
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersist: WindowStoreState | null = null;

function flushWindowsPersistence() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const pending = pendingPersist;
  pendingPersist = null;
  if (pending) writeWindows(pending);
}

function persistWindowsSoon(state: WindowStoreState) {
  if (typeof window === "undefined") return;
  pendingPersist = state;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const pending = pendingPersist;
    pendingPersist = null;
    if (pending) writeWindows(pending);
  }, 150);
}

function persistWindows(state: WindowStoreState) {
  flushWindowsPersistence();
  writeWindows(state);
}

function loadLayouts(): SavedLayout[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LAYOUTS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as SavedLayout[]) : [];
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function persistLayouts(layouts: SavedLayout[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAYOUTS_STORAGE_KEY, JSON.stringify(layouts.slice(0, 8)));
  } catch {
    /* storage unavailable — layouts live for the session only */
  }
}

/** Zone rectangles — the whole grammar of a drop, in canvas pixels. */
export function zoneRect(zone: SnapZone, canvas: { w: number; h: number }) {
  const half = { w: canvas.w / 2, h: canvas.h / 2 };
  switch (zone) {
    case "left": return { x: 0, y: 0, w: half.w, h: canvas.h };
    case "right": return { x: half.w, y: 0, w: half.w, h: canvas.h };
    case "top": return { x: 0, y: 0, w: canvas.w, h: canvas.h };
    case "tl": return { x: 0, y: 0, w: half.w, h: half.h };
    case "tr": return { x: half.w, y: 0, w: half.w, h: half.h };
    case "bl": return { x: 0, y: half.h, w: half.w, h: half.h };
    case "br": return { x: half.w, y: half.h, w: half.w, h: half.h };
  }
}

const TITLE_FOR: Partial<Record<ModuleId, string>> = {
  home: "Home",
  sessions: "Sessions",
  session: "Session",
  agents: "Agents",
  assemblers: "Assemblers",
  apps: "Apps",
  goals: "Goals",
  review: "Review",
  inbox: "Inbox",
  schedule: "Automations",
  support: "Support",
  memory: "Memory",
  drive: "Drive",
  desk: "Desk",
  proof: "Checked work",
  live: "Live",
  connectors: "Connected apps",
  extensions: "Extensions",
  computer: "Computers",
  browser: "Browser",
  proceeder: "Proceeder",
  analytics: "Analytics",
  activity: "Activity",
  people: "People",
  roadmap: "Roadmap",
  billing: "Billing",
  security: "Security",
  docs: "Docs",
  spaces: "Spaces",
  settings: "Settings",
  guide: "Guide",
  whatsnew: "What's new",
};

export function windowTitleFor(moduleId: ModuleId): string {
  return TITLE_FOR[moduleId] ?? moduleId;
}

const boot = loadWindows();

export const useWindowStore = create<WindowStoreState>((set, get) => ({
  windows: boot.windows,
  layouts: loadLayouts(),
  windowsMode: boot.windowsMode,
  topZ: boot.topZ,
  seq: boot.seq,
  draggingId: null,
  snapPreview: null,

  setWindowsMode: (on) => {
    set({ windowsMode: on });
    persistWindows(get());
  },

  toggleWindowsMode: () => {
    set({ windowsMode: !get().windowsMode });
    persistWindows(get());
  },

  openWindow: (moduleId, canvas, focus = true) => {
    const state = get();
    /* one module, one pane — an open pane is focused, never duplicated */
    const existing = state.windows.find((w) => w.moduleId === moduleId);
    if (existing) {
      if (focus) get().focusWindow(existing.id);
      if (existing.kind === "minimized") get().restoreWindow(existing.id);
      return existing.id;
    }
    const id = `win-${state.seq + 1}`;
    const c = canvas ?? DEFAULT_CANVAS;
    const n = state.windows.length;
    /* the cascade: every new pane steps down-right (28px steps read as one
     * pile beyond a few panes, so step wider and wrap later), always
     * clamped fully inside the canvas. */
    const step = (n % 8) * 36;
    const w = clampInt(Math.round(c.w * DEFAULT_FRACTIONS.w), MIN_WINDOW_W, Math.max(MIN_WINDOW_W, c.w));
    const h = clampInt(Math.round(c.h * DEFAULT_FRACTIONS.h), MIN_WINDOW_H, Math.max(MIN_WINDOW_H, c.h));
    const spec: WindowSpec = {
      id,
      moduleId,
      title: windowTitleFor(moduleId),
      x: clampInt(Math.round(c.w * DEFAULT_FRACTIONS.x + step), 8, Math.max(8, c.w - w - 8)),
      y: clampInt(Math.round(c.h * DEFAULT_FRACTIONS.y + step), 8, Math.max(8, c.h - h - 8)),
      w,
      h,
      z: state.topZ + 1,
      kind: "normal",
    };
    set({ windows: [...state.windows, spec], topZ: state.topZ + 1, seq: state.seq + 1 });
    persistWindows(get());
    return id;
  },

  closeWindow: (id) => {
    set({ windows: get().windows.filter((w) => w.id !== id), draggingId: null, snapPreview: null });
    persistWindows(get());
  },

  closeAllWindows: () => {
    set({ windows: [], draggingId: null, snapPreview: null, windowsMode: false });
    persistWindows(get());
  },

  focusWindow: (id) => {
    const state = get();
    const target = state.windows.find((w) => w.id === id);
    if (!target) return;
    if (target.z === state.topZ && target.kind !== "minimized") return;
    set({
      topZ: state.topZ + 1,
      windows: state.windows.map((w) =>
        w.id === id
          ? { ...w, z: state.topZ + 1, kind: w.kind === "minimized" ? ("normal" as WindowStateKind) : w.kind }
          : w,
      ),
    });
    persistWindows(get());
  },

  setDragging: (id) => set({ draggingId: id }),
  setSnapPreview: (zone) => set({ snapPreview: zone }),

  moveWindow: (id, x, y) => {
    set({ windows: get().windows.map((w) => (w.id === id ? { ...w, x, y } : w)) });
    persistWindows(get());
  },

  resizeWindow: (id, w, h, x, y) => {
    set({
      windows: get().windows.map((win) =>
        win.id === id
          ? { ...win, w: Math.max(MIN_WINDOW_W, w), h: Math.max(MIN_WINDOW_H, h), x: x ?? win.x, y: y ?? win.y }
          : win,
      ),
    });
    /* every animation frame of a stretch lands here — coalesce the writes */
    persistWindowsSoon(get());
  },

  snapWindow: (id, zone, canvas) => {
    const r = zoneRect(zone, canvas);
    set({
      windows: get().windows.map((win) =>
        win.id === id
          ? {
              ...win,
              kind: zone === "top" ? ("maximized" as WindowStateKind) : ("normal" as WindowStateKind),
              restore: win.kind === "normal" ? { x: win.x, y: win.y, w: win.w, h: win.h } : win.restore,
              x: Math.round(r.x),
              y: Math.round(r.y),
              w: Math.round(r.w),
              h: Math.round(r.h),
            }
          : win,
      ),
    });
    persistWindows(get());
  },

  minimizeWindow: (id) => {
    set({ windows: get().windows.map((w) => (w.id === id ? { ...w, kind: "minimized" } : w)) });
    persistWindows(get());
  },

  restoreWindow: (id) => {
    const state = get();
    /* idempotent: restoring an already-restored top pane is a no-op, not
       another topZ bump + persist (steering can legitimately re-ask) */
    const target = state.windows.find((w) => w.id === id);
    if (!target || (target.kind !== "minimized" && target.z === state.topZ)) return;
    set({
      topZ: state.topZ + 1,
      windows: state.windows.map((w) => (w.id === id ? { ...w, kind: "normal" as WindowStateKind, z: state.topZ + 1 } : w)),
    });
    persistWindows(get());
  },

  toggleMaximize: (id, canvas) => {
    const state = get();
    set({
      windows: state.windows.map((w) => {
        if (w.id !== id) return w;
        if (w.kind === "maximized") {
          const r = w.restore ?? { x: w.x, y: w.y, w: canvas.w * 0.6, h: canvas.h * 0.6 };
          return { ...w, kind: "normal" as WindowStateKind, x: r.x, y: r.y, w: r.w, h: r.h, restore: undefined };
        }
        return {
          ...w,
          kind: "maximized" as WindowStateKind,
          restore: { x: w.x, y: w.y, w: w.w, h: w.h },
          x: 0,
          y: 0,
          w: canvas.w,
          h: canvas.h,
        };
      }),
    });
    persistWindows(get());
  },

  /* ——— the presets: three arrangements worth one keystroke ——— */

  applyPreset: (preset, canvas) => {
    const current = get().windows;
    const seed: ModuleId[] =
      current.length > 0 ? current.map((w) => w.moduleId) : ["sessions", "analytics", "inbox", "agents"];
    const four = seed.slice(0, 4);
    const base = Math.max(MIN_WINDOW_W, canvas.w / 2);
    const baseH = Math.max(MIN_WINDOW_H, canvas.h / 2);
    const mk = (moduleId: ModuleId, x: number, y: number, w: number, h: number, z: number): WindowSpec => ({
      id: `win-p${z}`,
      moduleId,
      title: windowTitleFor(moduleId),
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(w),
      h: Math.round(h),
      z,
      kind: "normal",
    });
    let next: WindowSpec[];
    if (preset === "split") {
      const [a, b] = four;
      next = [
        mk(a ?? "sessions", 0, 0, canvas.w / 2, canvas.h, 1),
        mk(b ?? "browser", canvas.w / 2, 0, canvas.w / 2, canvas.h, 2),
      ];
    } else if (preset === "focus") {
      next = [mk(four[0] ?? "sessions", 0, 0, canvas.w, canvas.h, 1)];
    } else {
      const [a, b, c, d] = four;
      next = [
        mk(a ?? "sessions", 0, 0, canvas.w / 2, canvas.h / 2, 1),
        mk(b ?? "analytics", canvas.w - base, 0, canvas.w / 2, canvas.h / 2, 2),
        mk(c ?? "inbox", 0, canvas.h - baseH, canvas.w / 2, canvas.h / 2, 3),
        mk(d ?? "agents", canvas.w - base, canvas.h - baseH, canvas.w / 2, canvas.h / 2, 4),
      ];
    }
    set({
      windows: next,
      topZ: next.length + 1,
      seq: next.length,
      windowsMode: true,
      draggingId: null,
      snapPreview: null,
    });
    persistWindows(get());
  },

  /* ——— the layouts: a named arrangement outlives its own unmaking ——— */

  saveLayout: (name) => {
    const state = get();
    if (state.windows.length === 0) return;
    const layout: SavedLayout = {
      id: `layout-${Date.now()}`,
      name: name.trim() || `Arrangement ${state.layouts.length + 1}`,
      createdAt: Date.now(),
      windows: state.windows.map((w) => ({ ...w })),
    };
    const layouts = [layout, ...state.layouts].slice(0, 8);
    set({ layouts });
    persistLayouts(layouts);
  },

  applyLayout: (id, canvas) => {
    const layout = get().layouts.find((l) => l.id === id);
    if (!layout) return;
    /* Saved layouts were captured on whatever canvas produced them —
     * sanitize against the current one so restoring never re-creates the
     * off-screen/piled-up states loadWindows protects against. */
    const windows = sanitizeWindowSpecs(layout.windows, canvas ?? DEFAULT_CANVAS);
    const topZ = windows.reduce((m, w) => Math.max(m, w.z), 10);
    const seq = windows.reduce((m, w) => {
      const n = Number.parseInt(String(w.id).replace(/^win-/, ""), 10);
      return Number.isFinite(n) ? Math.max(m, n) : m;
    }, get().seq);
    set({ windows, topZ, seq, windowsMode: true });
    persistWindows(get());
  },

  clampWindowsToCanvas: (canvas) => {
    const current = get().windows;
    if (current.length === 0) return;
    const clamped = sanitizeWindowSpecs(current, canvas, { cascade: false });
    const changed =
      clamped.length !== current.length ||
      clamped.some((w, i) => {
        const o = current[i];
        return !o || w.x !== o.x || w.y !== o.y || w.w !== o.w || w.h !== o.h || w.kind !== o.kind;
      });
    if (!changed) return;
    set({ windows: clamped });
    persistWindows(get());
  },

  deleteLayout: (id) => {
    const layouts = get().layouts.filter((l) => l.id !== id);
    set({ layouts });
    persistLayouts(layouts);
  },
}));

/* a coalesced write still in flight must land before the window goes away */
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushWindowsPersistence);
}
