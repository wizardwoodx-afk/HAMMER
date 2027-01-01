"use client";

import { lazy, Suspense, useEffect } from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { AppSidebar } from "./app-sidebar";
import { RegionErrorBoundary } from "./region-boundary";
import { TopBar } from "./top-bar";
import { InspectorPanel } from "./inspector-panel";
import { setSideHost } from "./side-panel";
import "./shell.css";
import { ModuleOutlet } from "./module-outlet";
import { StatusBar } from "./status-bar";
import { installWindowMotion } from "@/lib/motion";
import { toggleSidebarViewed } from "@/lib/motion/sidebar-view";
import { useSelfImpulse, OS_EVENTS, syncStoredRadiance, syncStoredTheme } from "@/lib/stores/os-store";
import { useWorkspace } from "@/lib/stores/workspace-store";
import { useWindowStore } from "@/lib/stores/window-store";
import { useBootCeremony } from "@/lib/stores/boot-ceremony-store";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useMediaQuery, useKeyboardShortcut } from "@/hooks/use-foundry";
import { AmbientAurora } from "./ambient-aurora";
import { WindowCanvas } from "../windows/window-canvas";
import { BootCeremony } from "../overlays/boot-ceremony/boot-ceremony";
import { CelebrationLayer } from "../emotion/celebration";
const LazyMotionLab = lazy(() =>
  import("@/components/lab/motion-lab").then((m) => ({ default: m.MotionLab }))
);
import { openCheatSheet } from "@/components/os/overlays/cheat-sheet-entry";
import { TourLauncher } from "@/components/os/overlays/tour/tour-launcher";
import { CheatSheetOverlay } from "@/components/os/overlays/cheat-sheet";
import { useActiveWorkspace } from "./workspaces/use-workspace";

/* ============================================================================
   SELFIMPULSE — Shell
   The whole company on one route: a flat sidebar flush left, and ONE
   inset curved content pane (top bar, module outlet, status line) with a
   ~10px margin on top/right/bottom — the clean two-layer frame.
   Mobile folds the navigation into a sheet; ⌘K opens search everywhere.
   ========================================================================= */

export function OsShell() {
  /* Backend boot failures surface here, once, in the shell — instead of
   * every module silently rendering an empty state (audit remediation). */
  const bootError = useOsBoot((s) => s.error);
  const setSearchOpen = useSelfImpulse((s) => s.setSearchOpen);
  const mobileNavOpen = useSelfImpulse((s) => s.mobileNavOpen);
  const setMobileNavOpen = useSelfImpulse((s) => s.setMobileNavOpen);
  const isMobile = useMediaQuery("(max-width: 767px)");
  /* One resolution for the whole shell: the active engine comes from the
     active coworker/session, and the workspace definition table answers what
     the sidebar shows for it. */
  const workspace = useActiveWorkspace();

  /* ——— the persisted theme and radiance sync after hydration, from an
      effect — the first render must match the server (see
      syncStoredTheme / syncStoredRadiance) ——— */
  useEffect(() => {
    syncStoredTheme();
    syncStoredRadiance();
  }, []);

  /* ——— faces, cards and the open place travel between screens ——— */
  useEffect(() => installWindowMotion(), []);

  /* ——— the boot ceremony: staged once per browser, on the house ——— */
  useEffect(() => {
    useBootCeremony.getState().prime();
  }, []);

  /* ——— the multi-pane floor: one chord toggles the window room ——— */
  const windowsMode = useWindowStore((s) => s.windowsMode);
  const galleryOpen = useWorkspace((s) => s.galleryOpen);
  const isDesktop = !isMobile;
  useEffect(() => {
    if (!isDesktop && useWindowStore.getState().windowsMode) {
      useWindowStore.getState().setWindowsMode(false);
    }
  }, [isDesktop]);

  /* ——— global keyboard law ——— */
  useKeyboardShortcut("mod+k", (e) => {
    e.preventDefault();
    setSearchOpen(true);
  });
  useKeyboardShortcut("mod+b", (e) => {
    e.preventDefault();
    if (isMobile) setMobileNavOpen(true);
    else toggleSidebarViewed();
  });
  useKeyboardShortcut("mod+shift+k", (e) => {
    e.preventDefault();
    setSearchOpen(false);
  });
  /* ⌘⇧O — a fresh session, blank composer, from anywhere in the app */
  useKeyboardShortcut("mod+shift+o", (e) => {
    e.preventDefault();
    useSelfImpulse.getState().requestNewSession();
  });
  /* ⌘/ — the operator manual, the chord the platforms already promise */
  useKeyboardShortcut("mod+/", (e) => {
    e.preventDefault();
    openCheatSheet();
  });
  /* ⌘⇧L — the motion lab: every loader, skeleton, transition and
      animation in the company, browsable in one diagnostics overlay */
  useKeyboardShortcut("mod+shift+l", (e) => {
    e.preventDefault();
    useWorkspace.getState().toggleGallery();
  });
  /* ⌘\ — the multi-pane floor: the window room and the single room,
      one chord apart (desktop only) */
  useKeyboardShortcut("mod+\\", (e) => {
    if (isMobile) return;
    e.preventDefault();
    const store = useWindowStore.getState();
    if (store.windowsMode) {
      store.setWindowsMode(false);
    } else {
      store.openWindow(useSelfImpulse.getState().activeModule);
      store.setWindowsMode(true);
    }
  });
  useKeyboardShortcut("/", () => {
    window.dispatchEvent(new Event(OS_EVENTS.focusComposer));
  }, { ignoreInputs: true });

  /* Escape, the last layer of one law: overlays (dialogs, menus, the
     palette, sheets) mark the event first, the session module's composer
     owns Escape while a run streams, and only then does the shell walk
     module history back to the previous page. */
  useKeyboardShortcut("escape", (e) => {
    if (e.defaultPrevented) return;
    /* an IME composition owns every key until it commits */
    if (e.isComposing || e.keyCode === 229) return;
    /* Alt+Esc belongs to the OS window switcher, not to us */
    if (e.altKey) return;
    /* an open overlay keeps its own Escape handling */
    if (
      document.querySelector(
        '[role="dialog"], [cmdk-root], [role="menu"], [role="listbox"]',
      )
    ) {
      return;
    }
    /* the boot stage and the multi-pane floor have their own rooms */
    const ceremony = useBootCeremony.getState().phase;
    if (ceremony !== "idle" && ceremony !== "done") return;
    if (useWindowStore.getState().windowsMode) return;
    const { activeModule, goBack } = useSelfImpulse.getState();
    /* the session module owns Escape for its run (stop, then blur) */
    if (activeModule === "session") return;
    goBack();
  });

  return (
    /* The panel room: floating panels on one shell. The navigation panel and
       the center panel are held apart by the shell background itself (an 8px
       frame on the main pane, flush left against the sidebar) instead of
       being welded edge-to-edge. */
    <div className="si-floor flex h-dvh w-full flex-row overflow-hidden text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-sm focus:font-medium focus:text-primary-foreground focus:shadow-lg"
      >
        Skip to main content
      </a>
      {/* ——— the living layer: a whisper of drifting light over the whole
          room — above the base UI, under every overlay, never interactive ——— */}
      <AmbientAurora />

      {/* The frame: the navigation column is part of the floor and runs the
          full height of the window; ONE raised page pane stands in the room
          beside it, inset on every side that touches the floor. */}
      {!isMobile ? (
        <div className="si-panel si-panel-nav z-[1] shrink-0">
          <RegionErrorBoundary region="sidebar">
            <AppSidebar workspace={workspace} />
          </RegionErrorBoundary>
        </div>
      ) : (
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent
            side="left"
            className="w-[80vw] max-w-80 border-sidebar-border bg-sidebar p-0 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]"
          >
            {/* the sheet is a dialog — name it for screen readers even
                though the sidebar carries its own visual labels */}
            <SheetTitle className="sr-only">Workspace navigation</SheetTitle>
            <RegionErrorBoundary region="navigation">
              <AppSidebar inSheet workspace={workspace} />
            </RegionErrorBoundary>
          </SheetContent>
        </Sheet>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col p-[var(--floor-gap)]">
        {/* the strip: where you are, who is calling, and the window's own keys.
            It lies on the floor, so no panel has to carry it. */}
        <TopBar />
        <div className="flex min-h-0 min-w-0 flex-1">
          <div className="si-panel si-panel-page flex-1">
            <div aria-hidden className="si-sky" />
            {bootError && (
              <div
                role="status"
                className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-[length:var(--t-12)] text-warning"
              >
                Some workspace data could not be loaded from the app backend ({bootError}) —
                modules may show empty states until you restart the app.
              </div>
            )}
            {/* the main area's two rooms: the single module outlet, or the
                multi-pane floor — every pane keeps its own module alive */}
            {windowsMode ? (
              <RegionErrorBoundary region="pane floor">
                <WindowCanvas />
              </RegionErrorBoundary>
            ) : (
              <RegionErrorBoundary region="workspace">
                <ModuleOutlet />
              </RegionErrorBoundary>
            )}
            {/* the status line lives INSIDE the one pane now — a flat footer
                strip, never a third floating pill below it */}
            <StatusBar />
          </div>
          {/* the third panel's place; inspector opens cleanly beside main pane */}
          <InspectorPanel />
          <div ref={windowsMode ? undefined : setSideHost} key={windowsMode ? "panes" : "page"} className="contents" />
        </div>
      </div>

      {/* ——— the overlay layer: the guided walks and the cheat sheet, in
          the palette's z family (z-50) — above the shell, under the
          toasts — mounted from the shell so the whole OS can speak them.
          The Guide module covers the walks in reading form and the cheat
          sheet (⌘/) launches them; no floating chip competes with content. ——— */}
      <RegionErrorBoundary region="guided tour" silent>
        <TourLauncher />
      </RegionErrorBoundary>
      <RegionErrorBoundary region="cheat sheet" silent>
        <CheatSheetOverlay />
      </RegionErrorBoundary>

      {/* ——— the motion lab: the system's diagnostics gallery — every
          loader, skeleton, transition and animation, live. It sits above
          its sibling overlays (z-70) because diagnostics look down on
          everything; mounted from the shell so ⌘⇧L speaks everywhere ——— */}
      {galleryOpen ? (
        <Suspense fallback={null}>
          <RegionErrorBoundary region="motion lab" silent>
            <LazyMotionLab />
          </RegionErrorBoundary>
        </Suspense>
      ) : null}

      {/* ——— the celebration layer: the company's quiet applause — mounted
          once from the shell, above the overlays, under the ceremony ——— */}
      <RegionErrorBoundary region="celebration layer" silent>
        <CelebrationLayer />
      </RegionErrorBoundary>

      {/* ——— the boot ceremony: staged over everything while it stands,
          once per browser — the encore lives in settings ——— */}
      <RegionErrorBoundary region="boot ceremony" silent>
        <BootCeremony />
      </RegionErrorBoundary>
    </div>
  );
}

/** Open the mobile nav sheet from anywhere in the app. */
export function openMobileNav() {
  useSelfImpulse.getState().setMobileNavOpen(true);
}
