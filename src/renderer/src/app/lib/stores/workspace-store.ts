"use client";

import { create } from "zustand";
import type { ThemeId } from "@/lib/types";
import { THEME_STORAGE_KEY, isThemeId } from "@/lib/themes";
import { useSelfImpulse } from "./os-store";

/* ============================================================================
   SELFIMPULSE — Workspace store
   Global UI state: theme, panels, overlays, boot lifecycle.
   ========================================================================= */

export type InspectorTab = "files" | "terminal" | "timeline";

export type LabTab = "loaders" | "skeletons" | "transitions" | "animations";

interface WorkspaceState {
  /* — theme — */
  theme: ThemeId;
  setTheme: (theme: ThemeId, persist?: boolean) => void;
  cycleTheme: () => void;

  /* — layout panels — */
  leftOpen: boolean;
  rightOpen: boolean;
  toggleLeft: () => void;
  toggleRight: () => void;
  setLeftOpen: (open: boolean) => void;
  setRightOpen: (open: boolean) => void;

  /* — inspector — */
  inspectorTab: InspectorTab;
  setInspectorTab: (tab: InspectorTab) => void;
  /** path of the file currently focused in the inspector (driven by tool calls) */
  inspectorActiveFile: string | null;
  setInspectorActiveFile: (path: string | null) => void;

  /* — motion lab — */
  labTab: LabTab;
  setLabTab: (tab: LabTab) => void;

  /* — active agent — */
  activeAgentId: string;
  setActiveAgentId: (id: string) => void;

  /* — overlays — */
  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;
  toggleCommand: () => void;
  galleryOpen: boolean;
  setGalleryOpen: (open: boolean) => void;
  toggleGallery: () => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  toggleShortcuts: () => void;

  /* — boot lifecycle — */
  bootPhase: "boot" | "reveal" | "ready";
  setBootPhase: (phase: "boot" | "reveal" | "ready") => void;
}

/* One source of truth: useSelfImpulse owns the theme registry, the DOM
   attribute and the persisted key. This store mirrors it so existing
   selectors keep working instead of drifting on a second copy that only
   knew two themes. */
export const useWorkspace = create<WorkspaceState>((set) => ({
  theme: useSelfImpulse.getState().theme,
  setTheme: (theme, persist = true) => {
    useSelfImpulse.getState().setTheme(theme, persist);
  },
  cycleTheme: () => {
    useSelfImpulse.getState().toggleTheme();
  },

  leftOpen: true,
  rightOpen: true,
  toggleLeft: () => set((s) => ({ leftOpen: !s.leftOpen })),
  toggleRight: () => set((s) => ({ rightOpen: !s.rightOpen })),
  setLeftOpen: (open) => set({ leftOpen: open }),
  setRightOpen: (open) => set({ rightOpen: open }),

  inspectorTab: "files",
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  inspectorActiveFile: null,
  setInspectorActiveFile: (inspectorActiveFile) => set({ inspectorActiveFile }),

  labTab: "loaders",
  setLabTab: (labTab) => set({ labTab }),

  activeAgentId: "vulcan",
  setActiveAgentId: (activeAgentId) => set({ activeAgentId }),

  commandOpen: false,
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  toggleCommand: () => set((s) => ({ commandOpen: !s.commandOpen })),
  galleryOpen: false,
  setGalleryOpen: (galleryOpen) => set({ galleryOpen }),
  toggleGallery: () => set((s) => ({ galleryOpen: !s.galleryOpen })),
  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  toggleShortcuts: () => set((s) => ({ shortcutsOpen: !s.shortcutsOpen })),

  bootPhase: "boot",
  setBootPhase: (bootPhase) => set({ bootPhase }),
}));

/* mirror every theme change made through the shell store */
useSelfImpulse.subscribe((state) => {
  if (useWorkspace.getState().theme !== state.theme) {
    useWorkspace.setState({ theme: state.theme });
  }
});

/** Hydrate theme from localStorage on client mount (post-boot). */
export function hydrateTheme() {
  if (typeof window === "undefined") return;
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeId(stored) && stored !== useWorkspace.getState().theme) {
      useWorkspace.getState().setTheme(stored, false);
    }
  } catch {
    /* noop */
  }
}
