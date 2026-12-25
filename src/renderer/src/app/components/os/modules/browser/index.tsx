"use client";

/* ============================================================================
   BROWSER module — the session's real in-app browser, as a dock
   ----------------------------------------------------------------------------
   Two surfaces share one dock shell: the browser (native page views owned by
   the main process) and the session's workspace files (the files bridge).
   Only the active browser tab's view is placed over the page frame; this
   component draws the chrome (surface strip, page tabs, address bar, site
   chip, find bar, history/downloads, bookmarks) and reports the frame's
   rectangle so the native view sits exactly on it. The views share the agent
   browser's partition, egress guard and permission denials.
   ========================================================================= */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { InlineActivity } from "@/components/loaders";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Columns2,
  Download,
  ExternalLink,
  Folder,
  FolderOpen,
  GitPullRequest,
  Globe,
  History,
  Home,
  Lock,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  MoreHorizontal,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCw,
  ScanSearch,
  Search,
  Terminal,
  Trash2,
  TriangleAlert,
  X,
} from '@/components/ui/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useBootData } from "@/lib/stores/os-boot-store";
import { DEFAULT_CANVAS, useWindowStore } from "@/lib/stores/window-store";
import { EmptyState, PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { StartHere } from "@/components/os/start-here";
import { SelfImpulseWordmark } from "@/components/os/shell/os-brand";
import { cn } from "@/lib/utils";
import { addressSecurity, normalizeAddress } from "@shared/browserAddress";
import type { WebSearchOutcome } from "@shared/types";
import { WorkspaceFilesView } from "./workspace-files";
import { BrowserWebTools } from "./web-tools";
import { BrowserImportSection } from "./browser-import";
import { addressIntent, browserPaneOf, isDockedRight, START_SURFACE } from "./dock-model";

/* ——— bridge contract for the tabbed view (defined locally so this pane
   compiles on its own; the methods live on the same browserView container
   the single-view calls used) ——— */

interface BrowserTabInfo {
  tabId: string;
  title: string;
  url: string;
  faviconUrl: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  isActive: boolean;
  zoomLevel?: number;
  findMatches?: number;
  findActiveOrdinal?: number;
}

interface BrowserHistoryInfo {
  url: string;
  title: string;
  visitedAt: string;
}

interface BrowserDownloadInfo {
  id: string;
  filename: string;
  url: string;
  host: string;
  state: "progressing" | "completed" | "cancelled" | "failed";
  receivedBytes: number;
  totalBytes: number;
  savePath: string;
  startedAt: string;
}

interface BookmarkInfo {
  url: string;
  title: string;
}

interface BrowserTabsState {
  tabs: BrowserTabInfo[];
  activeTabId: string | null;
}

interface BrowserTabBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BrowserViewTabsApi {
  tabsList?: (scope: string) => Promise<BrowserTabsState>;
  tabCreate?: (scope: string, url?: string) => Promise<BrowserTabsState>;
  tabClose?: (scope: string, tabId: string) => Promise<BrowserTabsState>;
  tabActivate?: (scope: string, tabId: string) => Promise<BrowserTabsState>;
  tabSetBounds?: (
    scope: string,
    tabId: string,
    bounds: BrowserTabBounds | null,
  ) => Promise<void>;
  tabNavigate?: (scope: string, tabId: string, url: string) => Promise<BrowserTabsState>;
  tabBack?: (scope: string, tabId: string) => Promise<BrowserTabsState>;
  tabForward?: (scope: string, tabId: string) => Promise<BrowserTabsState>;
  tabReload?: (scope: string, tabId: string) => Promise<BrowserTabsState>;
  tabStop?: (scope: string, tabId: string) => Promise<BrowserTabsState>;
  tabFind?: (scope: string, tabId: string, text: string, forward?: boolean) => Promise<BrowserTabsState>;
  tabZoom?: (scope: string, tabId: string, level: number) => Promise<BrowserTabsState>;
  tabDuplicate?: (scope: string, tabId: string) => Promise<BrowserTabsState>;
  tabReopen?: (scope: string) => Promise<BrowserTabsState>;
  tabPrint?: (scope: string, tabId: string) => Promise<{ path: string; filename: string }>;
  browsingClear?: (scope?: string) => Promise<void>;
  historyList?: () => Promise<BrowserHistoryInfo[]>;
  historyClear?: () => Promise<void>;
  downloadsList?: () => Promise<BrowserDownloadInfo[]>;
  downloadReveal?: (id: string) => Promise<boolean>;
}

/* Home opens the built-in start page (this pane's own new-tab page), never
   an external homepage — a third-party start page localizes itself from the
   visitor's IP/locale and can greet the person in a language they never
   chose. */
const BOOKMARKS_KEY = "selfimpulse.browser.bookmarks.v1";
const BOOKMARKS_BAR_KEY = "selfimpulse.browser.bookmarksBar.v1";

function loadBookmarks(): BookmarkInfo[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(BOOKMARKS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    return parsed
      .filter(
        (raw): raw is BookmarkInfo =>
          Boolean(raw) &&
          typeof (raw as BookmarkInfo).url === "string" &&
          /^https?:\/\//i.test((raw as BookmarkInfo).url),
      )
      .map((raw) => ({
        url: (raw as BookmarkInfo).url,
        title: typeof (raw as BookmarkInfo).title === "string" ? (raw as BookmarkInfo).title : "",
      }))
      /* duplicate rows would collide on the url React key in the bar */
      .filter((bookmark) => {
        if (seen.has(bookmark.url)) return false;
        seen.add(bookmark.url);
        return true;
      })
      .slice(0, 100);
  } catch {
    return [];
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

interface Bridge {
  browserView?: BrowserViewTabsApi;
  openExternal?: (url: string) => Promise<boolean>;
  /* the keyless search cascade door; the dock renders its text-only results
     itself and never loads a third-party search page */
  webSearch?: (query: string, limit?: number) => Promise<WebSearchOutcome>;
}

const BRIDGE_MISSING = "The desktop bridge did not answer.";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : BRIDGE_MISSING;
}

/* the pane canvas the window controls act on */
function measureCanvas(): { w: number; h: number } {
  const el = document.querySelector<HTMLElement>(".os-wincanvas");
  if (!el || el.clientWidth === 0 || el.clientHeight === 0) return DEFAULT_CANVAS;
  return { w: el.clientWidth, h: el.clientHeight };
}

/* ——— address parsing lives in shared/browserAddress: one omnibox rule
   (host navigates, phrase searches), unit-tested there. Re-exported here so
   existing imports of this module keep working. ——— */

export { addressSecurity, normalizeAddress };

/* a tab with no title yet is named by its host, and a fresh tab is just that */
function tabDisplayTitle(tab: BrowserTabInfo): string {
  if (tab.title?.trim()) return tab.title.trim();
  try {
    return new URL(tab.url).hostname || "New tab";
  } catch {
    return "New tab";
  }
}

/* a favicon that fails to load falls back to the globe, never a broken mark */
function TabFavicon({ tab }: { tab: BrowserTabInfo }): JSX.Element {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [tab.faviconUrl]);
  if (!tab.faviconUrl || broken) {
    return (
      <Globe
        className="size-[14px] shrink-0 text-muted-foreground"
        strokeWidth={1.8}
        aria-hidden
      />
    );
  }
  return (
    <img
      src={tab.faviconUrl}
      alt=""
      width={14}
      height={14}
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="size-[14px] shrink-0 rounded-[2px]"
    />
  );
}

type DockView = "browser" | "files" | "tools";

export function BrowserModule({
  workspaceTaskId,
}: { workspaceTaskId?: string } = {}): JSX.Element {
  const activeSessionId = useSelfImpulse((s) => s.activeSessionId);
  /* a live session id can't back the files surface - the session knows its
     real backend task and passes it down; everything else keeps the active
     session as before */
  const taskId = workspaceTaskId ?? activeSessionId;
  const activeModule = useSelfImpulse((s) => s.activeModule);
  const setModule = useSelfImpulse((s) => s.setModule);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);
  const setActiveAppId = useSelfImpulse((s) => s.setActiveAppId);
  const { apps } = useBootData();

  const [tabsState, setTabsState] = useState<BrowserTabsState | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftUrl, setDraftUrl] = useState("");
  const [newTabDraft, setNewTabDraft] = useState("");
  const [newTabError, setNewTabError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /* chrome panels: exactly one strip shows at a time above the page frame,
     so the native page (which covers only the frame) never clips them */
  const [panel, setPanel] = useState<"none" | "history" | "downloads">("none");
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [bookmarks, setBookmarks] = useState<BookmarkInfo[]>(() => loadBookmarks());
  const [showBookmarksBar, setShowBookmarksBar] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(BOOKMARKS_BAR_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const [historyEntries, setHistoryEntries] = useState<BrowserHistoryInfo[]>([]);
  const [historyQuery, setHistoryQuery] = useState("");
  const [downloadEntries, setDownloadEntries] = useState<BrowserDownloadInfo[]>([]);
  /* our own search surface: the cascade's text-only answer, drawn here */
  const [searchOutcome, setSearchOutcome] = useState<WebSearchOutcome | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  /* the dock's own surfaces: browser always, workspace files on demand */
  const [view, setView] = useState<DockView>("browser");
  const [filesOpen, setFilesOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  const frameRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const findTimerRef = useRef(0);
  const addressInputRef = useRef<HTMLInputElement>(null);
  /* every request gets a sequence: a slow answer for the previous session
     must never be applied to the one now on screen */
  const seqRef = useRef(0);
  const busyRef = useRef(false);
  /* the operator's typing owns the address bar until they submit or blur it */
  const draftDirty = useRef(false);
  const addressFocusedRef = useRef(false);
  const activeTabIdRef = useRef<string | null>(null);
  /* rapid zoom shortcuts must step from the last requested level, not from
     whatever the last poll happened to report */
  const zoomRef = useRef(0);

  /* the native page floats above the renderer, so it may only be attached
     while this module's pane is the one actually on top */
  const windowsMode = useWindowStore((s) => s.windowsMode);
  const windows = useWindowStore((s) => s.windows);
  const openWindow = useWindowStore((s) => s.openWindow);
  const setWindowsMode = useWindowStore((s) => s.setWindowsMode);
  const snapWindow = useWindowStore((s) => s.snapWindow);
  const resizeWindow = useWindowStore((s) => s.resizeWindow);
  const toggleMaximize = useWindowStore((s) => s.toggleMaximize);
  const paneOnTop = useMemo(() => {
    if (!windowsMode) return true;
    const browserPanes = windows.filter((w) => w.moduleId === "browser");
    /* no browser pane in the room: this instance is not one of them */
    if (browserPanes.length === 0) return true;
    const liveBrowser = browserPanes.filter((w) => w.kind !== "minimized");
    if (liveBrowser.length === 0) return false;
    const live = windows.filter((w) => w.kind !== "minimized");
    const topZ = live.reduce((above, w) => Math.max(above, w.z), 0);
    return liveBrowser.some((w) => w.z >= topZ);
  }, [windows, windowsMode]);
  /* the pane controls only act on a browser actually living in the pane room */
  const browserPane = useMemo(
    () => (windowsMode ? browserPaneOf(windows) : null),
    [windows, windowsMode],
  );

  const api = useCallback(
    (): BrowserViewTabsApi | undefined =>
      (window.selfimpulse as unknown as Bridge | undefined)?.browserView,
    [],
  );

  const apply = useCallback((next: BrowserTabsState, forceDraft = false) => {
    setTabsState(next);
    const nextActive =
      next.tabs.find((t) => t.tabId === next.activeTabId) ??
      next.tabs.find((t) => t.isActive) ??
      null;
    const switched =
      activeTabIdRef.current !== null &&
      nextActive !== null &&
      activeTabIdRef.current !== nextActive.tabId;
    const hadTab = activeTabIdRef.current !== null;
    activeTabIdRef.current = nextActive?.tabId ?? next.activeTabId ?? null;
    /* Adopt the server's zoom on a tab switch (or first sight of a tab), but
       not on every poll: an in-flight zoom request's optimistic level must
       not be rolled back by a state snapshot taken before it landed. */
    if (switched || !hadTab) zoomRef.current = nextActive?.zoomLevel ?? 0;
    /* the local edit survives a poll while the input is focused; a tab
       switch re-syncs it too, but only once the input lets go */
    if (
      forceDraft ||
      (!addressFocusedRef.current && (!draftDirty.current || switched))
    ) {
      setDraftUrl(nextActive?.url ?? "");
      draftDirty.current = false;
    }
    setBridgeError(null);
  }, []);

  const refresh = useCallback(
    async (options: { quiet?: boolean } = {}) => {
      if (!taskId || busyRef.current) return;
      const bridge = api();
      if (!bridge?.tabsList) {
        if (!options.quiet) setBridgeError(BRIDGE_MISSING);
        return;
      }
      const seq = ++seqRef.current;
      try {
        const next = await bridge.tabsList(taskId);
        if (seq !== seqRef.current) return;
        if (next && Array.isArray(next.tabs)) apply(next);
      } catch (err) {
        if (!options.quiet && seq === seqRef.current) setBridgeError(errorText(err));
      }
    },
    [api, apply, taskId],
  );

  /* a new session gets a fresh read and a detached view; the old page never
     bleeds across */
  useEffect(() => {
    setTabsState(null);
    setBridgeError(null);
    setAddressError(null);
    setDraftUrl("");
    setNewTabDraft("");
    setNewTabError(null);
    setSearchOutcome(null);
    setSearchError(null);
    setSearchBusy(false);
    draftDirty.current = false;
    addressFocusedRef.current = false;
    zoomRef.current = 0;
    window.clearTimeout(findTimerRef.current);
    activeTabIdRef.current = null;
    void refresh();
    return () => {
      window.clearTimeout(findTimerRef.current);
      const bridge = api();
      const tabIdAtCleanup = activeTabIdRef.current;
      if (taskId && tabIdAtCleanup && bridge?.tabSetBounds) {
        void bridge
          .tabSetBounds(taskId, tabIdAtCleanup, null)
          .catch(() => undefined);
      }
    };
  }, [api, refresh, taskId]);

  /* live tab metadata while mounted. No poll read while an action owns the
     sequence, so its answer is not replaced by a stale read. */
  useEffect(() => {
    if (!taskId) return;
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [refresh, taskId]);

  /* find text belongs to one page: switching tabs starts it fresh, and a
     search answer shown over the old blank tab does not follow along */
  const activeTabIdForFind = tabsState?.activeTabId ?? null;
  useEffect(() => {
    /* a debounced search queued for the previous tab must not fire on this one */
    window.clearTimeout(findTimerRef.current);
    setFindText("");
    setFindOpen(false);
    setSearchOutcome(null);
    setSearchError(null);
  }, [activeTabIdForFind]);

  const tabs = tabsState?.tabs ?? [];
  const activeTab =
    tabs.find((t) => t.tabId === tabsState?.activeTabId) ??
    tabs.find((t) => t.isActive) ??
    null;
  const activeTabId = activeTab?.tabId ?? tabsState?.activeTabId ?? null;
  const hasPage = Boolean(activeTab && activeTab.url);

  /* the native view follows the frame: size, scroll, pane drag, all of it.
     Only the active tab is ever placed; switching tabs detaches the old one
     (this cleanup) and places the new one over the same frame. */
  useEffect(() => {
    if (!taskId || !activeTabId || !hasPage || bridgeError || !paneOnTop || view !== "browser") {
      return;
    }
    const bridge = api();
    const frame = frameRef.current;
    if (!bridge?.tabSetBounds || !frame) return;
    let last = "";
    let timer = 0;
    /* a popper already open when this effect mounts must detach the page
       from the first send, not only after the next DOM mutation */
    let popperOpen = Boolean(
      document.querySelector(
        '[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]',
      ),
    );
    const send = (): void => {
      const rect = frame.getBoundingClientRect();
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < window.innerHeight &&
        rect.left < window.innerWidth;
      const bounds: BrowserTabBounds | null = visible && !popperOpen
        ? {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        : null;
      const key = JSON.stringify(bounds);
      if (key === last) return;
      last = key;
      void bridge.tabSetBounds?.(taskId, activeTabId, bounds)?.catch(() => undefined);
    };
    const schedule = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(send, 60);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(frame);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    /* transforms (pane drag, window move) fire neither resize nor scroll */
    const poll = window.setInterval(send, 600);
    send();
    /* Native views always paint above DOM poppers: while any dropdown
       menu is open (app menu, row actions, extensions), detach the page
       so menus and their flyouts are never clipped beneath it; restore
       the frame bounds when the last popper closes. */
    const popperObserver = new MutationObserver(() => {
      const open = Boolean(
        document.querySelector(
          '[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]',
        ),
      );
      if (open !== popperOpen) {
        popperOpen = open;
        send();
      }
    });
    popperObserver.observe(document.body, { childList: true, subtree: true });
    return () => {
      popperObserver.disconnect();
      window.clearTimeout(timer);
      window.clearInterval(poll);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      void bridge.tabSetBounds?.(taskId, activeTabId, null)?.catch(() => undefined);
    };
  }, [activeTabId, api, bridgeError, hasPage, paneOnTop, taskId, view]);

  const run = async (
    action: (bridge: BrowserViewTabsApi, id: string) => Promise<BrowserTabsState>,
    options: { forceDraft?: boolean } = {},
  ): Promise<boolean> => {
    /* busyRef is synchronous where the busy state is not: a second action
       fired before React re-renders (double-click, Enter repeat) must not
       launch a parallel run whose answer races the first. */
    if (busyRef.current) return false;
    const bridge = api();
    if (!taskId || !bridge) {
      if (taskId) setBridgeError(BRIDGE_MISSING);
      return false;
    }
    const seq = ++seqRef.current;
    busyRef.current = true;
    setBusy(true);
    setBridgeError(null);
    setNotice(null);
    let succeeded = false;
    try {
      const next = await action(bridge, taskId);
      if (seq === seqRef.current && next && Array.isArray(next.tabs)) {
        apply(next, options.forceDraft);
        succeeded = true;
      }
    } catch (err) {
      if (seq === seqRef.current) setBridgeError(errorText(err));
    } finally {
      if (seq === seqRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
    /* read the tab list back at once so the strip never waits for the poll */
    if (succeeded) void refresh({ quiet: true });
    return succeeded;
  };

  const createTab = async (url?: string): Promise<boolean> => {
    const created = await run(async (bridge, id) => {
      if (!bridge.tabCreate) throw new Error(BRIDGE_MISSING);
      return bridge.tabCreate(id, url);
    }, { forceDraft: true });
    /* a fresh tab starts on our own surface: drop the previous search answer */
    if (created) {
      setSearchOutcome(null);
      setSearchError(null);
    }
    return created;
  };

  const closeTab = async (tabId: string): Promise<void> => {
    await run(async (bridge, id) => {
      if (!bridge.tabClose) throw new Error(BRIDGE_MISSING);
      return bridge.tabClose(id, tabId);
    });
  };

  /* Close the whole browser surface (every tab) back to the empty
     state — the hover × on the Browser chip. Closing one by one keeps
     the backend's neighbor-activation landing on a valid tab each time. */
  const closeBrowserSurface = async (): Promise<void> => {
    const ids = (tabsState?.tabs ?? []).map((t) => t.tabId);
    if (!ids.length) return;
    await run(async (bridge, id) => {
      if (!bridge.tabClose) throw new Error(BRIDGE_MISSING);
      let last: BrowserTabsState | null = null;
      for (const tabId of ids) {
        try {
          last = await bridge.tabClose(id, tabId);
        } catch {
          /* keep closing the rest */
        }
      }
      if (!last) throw new Error(BRIDGE_MISSING);
      return last;
    });
  };

  const activateTab = async (tabId: string): Promise<void> => {
    if (tabId === activeTabId) return;
    await run(async (bridge, id) => {
      if (!bridge.tabActivate) throw new Error(BRIDGE_MISSING);
      return bridge.tabActivate(id, tabId);
    });
  };

  const goBack = async (): Promise<void> => {
    if (!activeTabId) return;
    const tabId = activeTabId;
    await run(async (bridge, id) => {
      if (!bridge.tabBack) throw new Error(BRIDGE_MISSING);
      return bridge.tabBack(id, tabId);
    }, { forceDraft: true });
  };

  const goForward = async (): Promise<void> => {
    if (!activeTabId) return;
    const tabId = activeTabId;
    await run(async (bridge, id) => {
      if (!bridge.tabForward) throw new Error(BRIDGE_MISSING);
      return bridge.tabForward(id, tabId);
    }, { forceDraft: true });
  };

  const reloadTab = async (): Promise<void> => {
    if (!activeTabId) return;
    const tabId = activeTabId;
    await run(async (bridge, id) => {
      if (!bridge.tabReload) throw new Error(BRIDGE_MISSING);
      return bridge.tabReload(id, tabId);
    });
  };

  const stopTab = async (): Promise<void> => {
    if (!activeTabId) return;
    const tabId = activeTabId;
    await run(async (bridge, id) => {
      if (!bridge.tabStop) throw new Error(BRIDGE_MISSING);
      return bridge.tabStop(id, tabId);
    });
  };

  /* duplicate / reopen / print / clear-browsing-data: the rest of the real
     browser's tab vocabulary, through the same run() lane as navigation */
  const duplicateActiveTab = async (tabId?: string): Promise<void> => {
    const target = tabId ?? activeTabId;
    if (!target) return;
    await run(async (bridge, id) => {
      if (!bridge.tabDuplicate) throw new Error(BRIDGE_MISSING);
      return bridge.tabDuplicate(id, target);
    });
  };

  const reopenClosedTab = async (): Promise<void> => {
    await run(async (bridge, id) => {
      if (!bridge.tabReopen) throw new Error(BRIDGE_MISSING);
      return bridge.tabReopen(id);
    });
  };

  const printActiveTab = async (): Promise<void> => {
    const bridge = api();
    const tabId = activeTabIdRef.current;
    if (!taskId || !tabId || !bridge?.tabPrint) return;
    try {
      const saved = await bridge.tabPrint(taskId, tabId);
      setNotice(`Saved as PDF in Downloads (${saved.filename}).`);
      void loadDownloads();
    } catch (err) {
      setBridgeError(errorText(err));
    }
  };

  const clearBrowsingData = async (): Promise<void> => {
    const bridge = api();
    try {
      if (!bridge?.browsingClear) throw new Error(BRIDGE_MISSING);
      await bridge.browsingClear(taskId ?? undefined);
      setHistoryEntries([]);
      setDownloadEntries([]);
      setPanel("none");
      setNotice("Browsing data cleared. Open pages stay as they are.");
      void refresh({ quiet: true });
    } catch (err) {
      setBridgeError(errorText(err));
    }
  };

  /* find/zoom bypass the busy flag (they are instant, non-navigating ops) but
     still report through the same tab-state channel */
  const applyTabStateQuietly = (next: BrowserTabsState | null | undefined): void => {
    if (next && Array.isArray(next.tabs)) apply(next);
  };

  const doFind = async (text: string, forward: boolean): Promise<void> => {
    const bridge = api();
    // read the live ref, not the render closure: a debounced search queued
    // just before a tab switch must land on the tab now on screen, or not
    // at all (the switch clears the find text and any queued timer)
    const tabId = activeTabIdRef.current;
    if (!taskId || !tabId || !bridge?.tabFind) return;
    try {
      applyTabStateQuietly(await bridge.tabFind(taskId, tabId, text, forward));
    } catch {
      /* the 1.5s poll keeps the match count honest */
    }
  };

  /* every path that closes the find bar goes through here so a queued
     debounced search can never resurrect it after the close */
  const closeFind = (): void => {
    window.clearTimeout(findTimerRef.current);
    setFindOpen(false);
    setFindText("");
    void doFind("", true);
  };

  const setZoom = async (level: number): Promise<void> => {
    const bridge = api();
    const tabId = activeTabIdRef.current;
    if (!taskId || !tabId || !bridge?.tabZoom) return;
    const clamped = Math.min(4, Math.max(-4, Math.round(level * 4) / 4));
    zoomRef.current = clamped;
    try {
      applyTabStateQuietly(await bridge.tabZoom(taskId, tabId, clamped));
    } catch {
      /* zoom is a view preference; failure leaves the page as it was */
    }
  };

  const changeZoom = (delta: number): void => {
    void setZoom(zoomRef.current + delta);
  };

  const loadHistory = async (): Promise<void> => {
    const bridge = api();
    if (!bridge?.historyList) return;
    try {
      const entries = await bridge.historyList();
      if (Array.isArray(entries)) setHistoryEntries(entries);
    } catch {
      /* history panel simply stays empty */
    }
  };

  const loadDownloads = async (): Promise<void> => {
    const bridge = api();
    if (!bridge?.downloadsList) return;
    try {
      const entries = await bridge.downloadsList();
      if (Array.isArray(entries)) setDownloadEntries(entries);
    } catch {
      /* downloads panel simply stays empty */
    }
  };

  const togglePanel = (
    next: "history" | "downloads",
  ): void => {
    /* decide from the rendered state, not inside the updater: updaters must
       stay pure (they can run twice), and the load belongs with the open */
    const opening = panel !== next;
    if (opening && next === "history") void loadHistory();
    if (opening && next === "downloads") void loadDownloads();
    setPanel(opening ? next : "none");
  };

  /* local rows clear only once the main side confirms; clearing optimistically
     on a failed call would show an empty history that resurrects on reopen */
  const clearHistory = async (): Promise<void> => {
    const bridge = api();
    try {
      if (!bridge?.historyClear) throw new Error(BRIDGE_MISSING);
      await bridge.historyClear();
      setHistoryEntries([]);
    } catch (err) {
      setBridgeError(errorText(err));
    }
  };

  /* bookmarks persist locally; the bar preference rides the same store */
  useEffect(() => {
    try {
      window.localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(bookmarks));
    } catch {
      /* private mode: bookmarks live for the session only */
    }
  }, [bookmarks]);

  useEffect(() => {
    try {
      window.localStorage.setItem(BOOKMARKS_BAR_KEY, showBookmarksBar ? "on" : "off");
    } catch {
      /* same as above */
    }
  }, [showBookmarksBar]);

  /* recent sites feed the new-tab page tiles; downloads feed the badge */
  useEffect(() => {
    void loadHistory();
    void loadDownloads();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* live downloads always (the toolbar badge depends on it, not only the
     panel); history refreshes while its panel is open so a page navigated
     behind the panel shows up without a manual refresh */
  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadDownloads();
      if (panel === "history") void loadHistory();
    }, 1500);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);

  /* Home = the built-in start page: a fresh blank tab (which renders this
     pane's own new-tab page with quick sites) replaces the current tab.
     No external homepage is involved, so nothing localizes itself at the
     person. */
  const goHome = async (): Promise<void> => {
    if (!activeTabId) {
      await createTab();
      return;
    }
    const previousTabId = activeTabId;
    /* only drop the current page once its replacement actually exists */
    const created = await createTab();
    if (!created) return;
    await closeTab(previousTabId);
  };

  /* navigate the active tab to an already checked address; with no tab at
     all, the address opens in a fresh one instead */
  const navigateToUrl = async (url: string): Promise<void> => {
    if (activeTabId) {
      const tabId = activeTabId;
      await run(async (bridge, id) => {
        if (!bridge.tabNavigate) throw new Error(BRIDGE_MISSING);
        return bridge.tabNavigate(id, tabId, url);
      }, { forceDraft: true });
    } else {
      await createTab(url);
    }
  };

  /* A phrase runs through our own keyless search cascade and its text-only
     results render in the dock. No third-party search page is ever loaded,
     so no other product's branded landing can appear on this surface. */
  const runSearch = async (query: string): Promise<void> => {
    const q = query.trim();
    if (!q) return;
    const bridge = window.selfimpulse as unknown as Bridge | undefined;
    setAddressError(null);
    setNewTabError(null);
    setSearchError(null);
    setSearchBusy(true);
    /* results belong to a blank tab: a loaded page's native view would sit
       over them, and with no tab at all there is nothing to draw them in */
    if (!activeTab || activeTab.url) {
      const created = await createTab();
      if (!created) {
        setSearchBusy(false);
        return;
      }
    }
    try {
      if (!bridge?.webSearch) throw new Error(BRIDGE_MISSING);
      const outcome = await bridge.webSearch(q, 8);
      setSearchOutcome(outcome);
    } catch (err) {
      setSearchOutcome(null);
      setSearchError(errorText(err));
    } finally {
      setSearchBusy(false);
    }
  };

  const navigate = async (): Promise<void> => {
    const intent = addressIntent(draftUrl);
    if (intent.kind === "error") {
      setAddressError(intent.error);
      return;
    }
    setAddressError(null);
    draftDirty.current = false;
    if (intent.kind === "search") {
      await runSearch(intent.query);
      return;
    }
    await navigateToUrl(intent.url);
  };

  const submitNewTab = async (): Promise<void> => {
    const intent = addressIntent(newTabDraft);
    if (intent.kind === "error") {
      setNewTabError(intent.error);
      return;
    }
    setNewTabError(null);
    if (intent.kind === "search") {
      setNewTabDraft("");
      await runSearch(intent.query);
      return;
    }
    await navigateToUrl(intent.url);
  };

  const openActiveExternal = (): void => {
    const url = activeTab?.url;
    if (!url) return;
    const root = window.selfimpulse as unknown as Bridge | undefined;
    void root?.openExternal?.(url)?.catch(() => undefined);
  };

  /* Keyboard lives on this pane's container (tabIndex 0), not a window
     listener, so these shortcuts only fire while the browser pane itself
     has focus and never hijack the app's own shortcuts. */
  const handleContainerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === "Escape") {
      if (panel !== "none") setPanel("none");
      else if (findOpen) closeFind();
      return;
    }
    if (mod && key === "l") {
      e.preventDefault();
      setView("browser");
      window.setTimeout(() => {
        addressInputRef.current?.focus();
        addressInputRef.current?.select();
      }, 30);
      return;
    }
    /* the workspace files surface owns its own keys */
    if (view !== "browser") return;
    /* Events from the pane's own text inputs bubble here. Editing keys keep
       priority inside an editable target; only the two focus shortcuts
       (address bar, find bar) still fire from inside an input. */
    const target = e.target as HTMLElement | null;
    const inEditable = Boolean(
      target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable),
    );
    if (mod && key === "f") {
      /* no page loaded: there is nothing to search, so do not open an
         empty find bar (the toolbar button is disabled for the same reason) */
      if (!hasPage) return;
      e.preventDefault();
      setFindOpen(true);
      window.setTimeout(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      }, 30);
      return;
    }
    /* tab vocabulary that works even while typing: reopen the last closed
       tab, walk the strip, jump by number, bookmark, print */
    if (mod && e.shiftKey && key === "t") {
      e.preventDefault();
      if (!busy) void reopenClosedTab();
      return;
    }
    if (mod && key === "tab") {
      e.preventDefault();
      const count = tabs.length;
      if (count > 1 && activeTabId) {
        const index = tabs.findIndex((t) => t.tabId === activeTabId);
        const step = e.shiftKey ? -1 : 1;
        const next = tabs[(index + step + count) % count];
        if (next && next.tabId !== activeTabId) void activateTab(next.tabId);
      }
      return;
    }
    if (mod && /^[1-9]$/.test(key)) {
      e.preventDefault();
      const wanted = key === "9" ? tabs.length - 1 : Number(key) - 1;
      const target = tabs[wanted];
      if (target && target.tabId !== activeTabId) void activateTab(target.tabId);
      return;
    }
    if (mod && key === "d") {
      e.preventDefault();
      toggleBookmark();
      return;
    }
    if (mod && key === "p") {
      e.preventDefault();
      if (activeTabId && activeUrl) void printActiveTab();
      return;
    }
    if (inEditable) return;
    if (mod && key === "h") {
      e.preventDefault();
      togglePanel("history");
      return;
    }
    if (mod && key === "j") {
      e.preventDefault();
      togglePanel("downloads");
      return;
    }
    if (mod && (key === "=" || key === "+")) {
      e.preventDefault();
      changeZoom(0.25);
      return;
    }
    if (mod && key === "-") {
      e.preventDefault();
      changeZoom(-0.25);
      return;
    }
    if (mod && key === "0") {
      e.preventDefault();
      void setZoom(0);
      return;
    }
    if (busy) return;
    if (mod && key === "t") {
      e.preventDefault();
      void createTab();
      return;
    }
    if (mod && key === "w") {
      e.preventDefault();
      if (activeTabId) void closeTab(activeTabId);
      return;
    }
    if (e.altKey && e.key === "ArrowLeft") {
      e.preventDefault();
      void goBack();
      return;
    }
    if (e.altKey && e.key === "ArrowRight") {
      e.preventDefault();
      void goForward();
    }
  };

  /* the lock describes the page that is actually loaded, never the typed text:
     a draft URL is validated on submit, not trusted with a lock */
  const security = addressSecurity(activeTab?.url ?? "");
  const canCloseBrowser = !busy && (tabsState?.tabs.length ?? 0) > 0;
  const activeUrl = activeTab?.url ?? "";
  const isBookmarked = Boolean(activeUrl) && bookmarks.some((b) => b.url === activeUrl);
  const zoomPercent = Math.round(Math.pow(1.2, activeTab?.zoomLevel ?? 0) * 100);
  const toggleBookmark = (): void => {
    if (!activeUrl) return;
    setBookmarks((current) =>
      current.some((b) => b.url === activeUrl)
        ? current.filter((b) => b.url !== activeUrl)
        : [
            { url: activeUrl, title: activeTab?.title ?? "" },
            ...current,
          ].slice(0, 100),
    );
  };
  const filteredHistory = historyQuery.trim()
    ? historyEntries.filter(
        (entry) =>
          entry.url.toLowerCase().includes(historyQuery.trim().toLowerCase()) ||
          entry.title.toLowerCase().includes(historyQuery.trim().toLowerCase()),
      )
    : historyEntries;
  /* new-tab quick sites: bookmarks first, then the most visited hosts */
  const quickSites: BookmarkInfo[] = (() => {
    const seen = new Set<string>();
    const sites: BookmarkInfo[] = [];
    for (const bookmark of bookmarks) {
      const host = hostOf(bookmark.url);
      /* an unparseable stored URL yields an empty host; it must not claim
         the dedupe slot and push out every other site */
      if (!host) continue;
      if (!seen.has(host)) {
        seen.add(host);
        sites.push(bookmark);
      }
      if (sites.length >= 8) return sites;
    }
    for (const entry of historyEntries) {
      const host = hostOf(entry.url);
      if (!host) continue;
      if (!seen.has(host)) {
        seen.add(host);
        sites.push({ url: entry.url, title: entry.title });
      }
      if (sites.length >= 8) break;
    }
    return sites;
  })();

  /* — the dock's own controls — */

  const openFilesTab = (): void => {
    setFilesOpen(true);
    setView("files");
  };

  const closeFilesTab = (): void => {
    setFilesOpen(false);
    setView((current) => (current === "files" ? "browser" : current));
  };

  const toggleFilesPanel = (): void => {
    if (filesOpen) closeFilesTab();
    else openFilesTab();
  };

  const openToolsTab = (): void => {
    setToolsOpen(true);
    setView("tools");
  };

  const closeToolsTab = (): void => {
    setToolsOpen(false);
    setView((current) => (current === "tools" ? "browser" : current));
  };

  /* the tools surface hands a URL back to the real browser: switch the dock to
     the browser view and navigate the active tab through the usual lane */
  const openFromTools = async (url: string): Promise<void> => {
    setView("browser");
    await navigateToUrl(url);
  };

  const expandBrowser = (): void => {
    if (browserPane) {
      toggleMaximize(browserPane.id, measureCanvas());
      return;
    }
    if (activeModule !== "browser") setModule("browser");
  };
  const expandDisabled = !browserPane && activeModule === "browser";
  const expandLabel = browserPane
    ? browserPane.kind === "maximized"
      ? "Restore the browser pane"
      : "Maximize the browser pane"
    : activeModule === "browser"
      ? "Already open in the browser module"
      : "Open the browser in the full module";

  const dockBrowser = (): void => {
    const canvas = measureCanvas();
    if (browserPane) {
      if (isDockedRight(browserPane, canvas) && browserPane.restore) {
        resizeWindow(
          browserPane.id,
          browserPane.restore.w,
          browserPane.restore.h,
          browserPane.restore.x,
          browserPane.restore.y,
        );
      } else {
        snapWindow(browserPane.id, "right", canvas);
      }
      return;
    }
    /* no browser pane yet: dock this surface into the pane workspace */
    openWindow("browser", canvas);
    setWindowsMode(true);
    setModule("browser");
  };
  const dockLabel = browserPane
    ? "Dock or undock the browser pane"
    : "Dock the browser into a workspace pane";

  const openFind = (): void => {
    if (!hasPage) return;
    setFindOpen(true);
    window.setTimeout(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }, 30);
  };

  if (!taskId) {
    return (
      <PageScroll>
        <PageBody>
          <PageHeader
            title="Browser"
            subtitle="Your agents open pages here. Sign in to a site once and it stays signed in. They stop and ask before they pay, send, post or delete."
          />
          <StartHere
            title="No page open"
            description="Give an agent something to do on the web and the page it is on appears here."
            starters={[
              { title: "Find the best price", prompt: "Find the best price for [item] from three suppliers that deliver to [city]. Give me a table with the link, price and delivery time." },
              { title: "Fill in a form", prompt: "Open [web address] and fill in the form with [details]. Stop before you send it, so I can check." },
              { title: "Look something up in an account", prompt: "Open [site]. I will sign in. Then find [what you need] and tell me what it says." },
              { title: "Watch a page", prompt: "Look at [web address] every morning and tell me only when [what should change]." },
            ]}
          />
        </PageBody>
      </PageScroll>
    );
  }

  return (
    <div
      tabIndex={0}
      onKeyDown={handleContainerKeyDown}
      aria-label="Browser dock"
      className="relative flex h-full min-h-0 flex-col bg-background text-foreground outline-none"
    >
      {/* ── the strip: surfaces left, dock controls right ── */}
      <div className="flex shrink-0 items-center gap-1.5 px-2.5 pb-1 pt-2">
        <div
          role="tablist"
          aria-label="Browser dock views"
          className="scrollbar-minimal flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          <SurfaceTab
            icon={Globe}
            label="Browser"
            active={view === "browser"}
            onSelect={() => setView("browser")}
            onClose={canCloseBrowser ? () => void closeBrowserSurface() : undefined}
            closeLabel="Close the browser tabs"
            disabled={busy}
          />
          {filesOpen && (
            <SurfaceTab
              icon={Folder}
              label="Workspace files"
              active={view === "files"}
              onSelect={() => setView("files")}
              onClose={closeFilesTab}
              closeLabel="Close workspace files"
            />
          )}
          {toolsOpen && (
            <SurfaceTab
              icon={BookOpen}
              label="Web tools"
              active={view === "tools"}
              onSelect={() => setView("tools")}
              onClose={closeToolsTab}
              closeLabel="Close web tools"
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Open a view or app" title="Open a view or app" className={dockButtonClass()}>
                <Plus className="size-4" strokeWidth={1.9} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={6} className="w-60">
              <DropdownMenuItem
                onSelect={() => requestNewSession()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <MessageSquarePlus className="size-4" strokeWidth={1.8} aria-hidden />
                Open side task
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={openFilesTab}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <FolderOpen className="size-4" strokeWidth={1.8} aria-hidden />
                Open workspace files
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={openToolsTab}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <BookOpen className="size-4" strokeWidth={1.8} aria-hidden />
                Open web tools
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => setView("browser")}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Globe className="size-4" strokeWidth={1.8} aria-hidden />
                Open built-in browser
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => setModule("review")}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <GitPullRequest className="size-4" strokeWidth={1.8} aria-hidden />
                Open review
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => setModule("computer")}
                title="Opens the terminal in the Computer module"
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Terminal className="size-4" strokeWidth={1.8} aria-hidden />
                Open terminal
              </DropdownMenuItem>
              {apps.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Apps</DropdownMenuLabel>
                  {apps.slice(0, 6).map((app) => (
                    <DropdownMenuItem
                      key={app.id}
                      onSelect={() => {
                        setActiveAppId(app.id);
                        setModule("apps");
                      }}
                      className="gap-2 text-[length:var(--t-12)]"
                    >
                      <AppWindow className="size-4" strokeWidth={1.8} aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{app.name}</span>
                    </DropdownMenuItem>
                  ))}
                  {apps.length > 6 && (
                    <DropdownMenuItem
                      onSelect={() => setModule("apps")}
                      className="gap-2 text-[length:var(--t-12)]"
                    >
                      <AppWindow className="size-4" strokeWidth={1.8} aria-hidden />
                      All apps
                    </DropdownMenuItem>
                  )}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <DockButton
            label={expandLabel}
            disabled={expandDisabled}
            onClick={expandBrowser}
          >
            {browserPane?.kind === "maximized" ? (
              <Minimize2 className="size-4" strokeWidth={1.8} aria-hidden />
            ) : (
              <Maximize2 className="size-4" strokeWidth={1.8} aria-hidden />
            )}
          </DockButton>

          <DockButton label={dockLabel} onClick={dockBrowser}>
            <Columns2 className="size-4" strokeWidth={1.8} aria-hidden />
          </DockButton>

          <DockButton
            label={filesOpen ? "Close the workspace files panel" : "Open the workspace files panel"}
            pressed={filesOpen}
            onClick={toggleFilesPanel}
          >
            <PanelRight className="size-4" strokeWidth={1.8} aria-hidden />
          </DockButton>
        </div>
      </div>

      {/* ── browser surface ── */}
      <div className={cn("flex min-h-0 flex-1 flex-col", view !== "browser" && "hidden")}>
        {/* page tabs — the real tab strip, only once there is more than one */}
        {tabs.length > 1 && (
          <div className="flex shrink-0 items-center gap-1 px-2.5 pb-1">
            <div
              role="tablist"
              aria-label="Browser tabs"
              className="scrollbar-minimal flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
            >
              {tabs.map((tab) => (
                <PageTab
                  key={tab.tabId}
                  tab={tab}
                  active={tab.tabId === activeTabId}
                  busy={busy}
                  onSelect={() => void activateTab(tab.tabId)}
                  onClose={() => void closeTab(tab.tabId)}
                />
              ))}
            </div>
            <DockButton label="New tab" disabled={busy} onClick={() => void createTab()}>
              <Plus className="size-3.5" strokeWidth={2} aria-hidden />
            </DockButton>
          </div>
        )}

        {/* address row: history · address · scan · more */}
        <div className="flex shrink-0 items-center gap-1 px-2.5 py-1">
          <DockButton
            label="Back"
            disabled={busy || !activeTab?.canGoBack}
            onClick={() => void goBack()}
          >
            <ArrowLeft className="size-4" strokeWidth={1.8} aria-hidden />
          </DockButton>
          <DockButton
            label="Forward"
            disabled={busy || !activeTab?.canGoForward}
            onClick={() => void goForward()}
          >
            <ArrowRight className="size-4" strokeWidth={1.8} aria-hidden />
          </DockButton>
          <DockButton
            label={activeTab?.loading ? "Stop loading" : "Reload page"}
            disabled={busy || !activeTabId || !activeTab?.url}
            onClick={() => (activeTab?.loading ? void stopTab() : void reloadTab())}
          >
            {activeTab?.loading ? (
              <X className="size-4" strokeWidth={1.8} aria-hidden />
            ) : (
              <RotateCw className="size-4" strokeWidth={1.8} aria-hidden />
            )}
          </DockButton>

          <div
            className={cn(
              "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full border bg-secondary/50 pl-3 pr-1.5",
              "transition-[border-color,background-color] duration-200 ease-out focus-within:border-ring/50 focus-within:bg-secondary/70",
              addressError ? "border-destructive/60" : "border-border",
            )}
          >
            <span className="flex size-4 shrink-0 items-center justify-center">
              {security === "insecure" ? (
                <TriangleAlert className="size-3 text-warning" strokeWidth={2} aria-hidden />
              ) : activeTab?.faviconUrl ? (
                <TabFavicon tab={activeTab} />
              ) : security === "secure" ? (
                <Lock className="size-3 text-success" strokeWidth={2} aria-hidden />
              ) : (
                <Globe className="size-3 text-muted-foreground" strokeWidth={1.8} aria-hidden />
              )}
            </span>
            <input
              ref={addressInputRef}
              value={draftUrl}
              onChange={(e) => {
                draftDirty.current = true;
                setAddressError(null);
                setDraftUrl(e.target.value);
              }}
              onFocus={() => {
                addressFocusedRef.current = true;
              }}
              onBlur={() => {
                addressFocusedRef.current = false;
                if (!draftUrl.trim()) {
                  draftDirty.current = false;
                  setDraftUrl(activeTab?.url ?? "");
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void navigate();
                if (e.key === "Escape") {
                  draftDirty.current = false;
                  setDraftUrl(activeTab?.url ?? "");
                  setAddressError(null);
                  e.currentTarget.blur();
                }
              }}
              placeholder="Search or enter a web address"
              spellCheck={false}
              aria-label="Address bar"
              aria-invalid={addressError ? true : undefined}
              aria-describedby={addressError ? "browser-address-error" : undefined}
              className="min-w-0 flex-1 bg-transparent font-mono text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>

          <DockButton
            label="Find in page"
            disabled={busy || !activeTabId || !activeUrl}
            onClick={openFind}
          >
            <ScanSearch className="size-4" strokeWidth={1.8} aria-hidden />
          </DockButton>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Browser menu" title="Browser menu" className={dockButtonClass()}>
                <MoreHorizontal className="size-4" strokeWidth={1.8} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={6} className="w-64">
              <DropdownMenuItem
                disabled={busy}
                onSelect={() => void createTab()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Plus className="size-4" strokeWidth={1.8} aria-hidden />
                New tab
                <DropdownMenuShortcut>Ctrl+T</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy}
                onSelect={() => void reopenClosedTab()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <History className="size-4" strokeWidth={1.8} aria-hidden />
                Reopen closed tab
                <DropdownMenuShortcut>Ctrl+Shift+T</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy || !activeTabId}
                onSelect={() => void duplicateActiveTab()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <AppWindow className="size-4" strokeWidth={1.8} aria-hidden />
                Duplicate tab
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy || !activeTabId}
                onSelect={() => {
                  if (activeTabId) void closeTab(activeTabId);
                }}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <X className="size-4" strokeWidth={1.8} aria-hidden />
                Close tab
                <DropdownMenuShortcut>Ctrl+W</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy || tabs.length < 2}
                onSelect={() => {
                  const index = tabs.findIndex((t) => t.tabId === activeTabId);
                  const next = tabs[(index + 1) % tabs.length];
                  if (next) void activateTab(next.tabId);
                }}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <ChevronDown className="size-4" strokeWidth={1.8} aria-hidden />
                Next tab
                <DropdownMenuShortcut>Ctrl+Tab</DropdownMenuShortcut>
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              <DropdownMenuItem
                disabled={busy || !activeTabId}
                onSelect={() => void goHome()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Home className="size-4" strokeWidth={1.8} aria-hidden />
                Home
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!activeUrl}
                onSelect={toggleBookmark}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <BookMarked
                  className={cn("size-4", isBookmarked && "fill-current text-warning")}
                  strokeWidth={1.8}
                  aria-hidden
                />
                {isBookmarked ? "Remove bookmark" : "Bookmark this page"}
                <DropdownMenuShortcut>Ctrl+D</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!activeTabId || !activeUrl}
                onSelect={openFind}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Search className="size-4" strokeWidth={1.8} aria-hidden />
                Find in page
                <DropdownMenuShortcut>Ctrl+F</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!activeTabId || !activeUrl}
                onSelect={() => void printActiveTab()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Download className="size-4" strokeWidth={1.8} aria-hidden />
                Print / save as PDF
                <DropdownMenuShortcut>Ctrl+P</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!activeTabId}
                onSelect={() => changeZoom(0.25)}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Search className="size-4" strokeWidth={1.8} aria-hidden />
                Zoom {zoomPercent}%
                <DropdownMenuShortcut>Ctrl +/−</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!activeTabId}
                onSelect={() => void setZoom(0)}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <RefreshCw className="size-4" strokeWidth={1.8} aria-hidden />
                Reset zoom
                <DropdownMenuShortcut>Ctrl+0</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!activeUrl}
                onSelect={openActiveExternal}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <ExternalLink className="size-4" strokeWidth={1.8} aria-hidden />
                Open in external browser
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              <DropdownMenuItem
                onSelect={() => setShowBookmarksBar((value) => !value)}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <BookMarked className="size-4" strokeWidth={1.8} aria-hidden />
                {showBookmarksBar ? "Hide bookmarks bar" : "Show bookmarks bar"}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy}
                onSelect={() => togglePanel("history")}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <History className="size-4" strokeWidth={1.8} aria-hidden />
                History
                <DropdownMenuShortcut>Ctrl+H</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy}
                onSelect={() => togglePanel("downloads")}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Download className="size-4" strokeWidth={1.8} aria-hidden />
                Downloads
                <DropdownMenuShortcut>Ctrl+J</DropdownMenuShortcut>
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              <DropdownMenuItem
                disabled={historyEntries.length === 0}
                onSelect={() => void clearHistory()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Trash2 className="size-4" strokeWidth={1.8} aria-hidden />
                Clear history
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy}
                variant="destructive"
                onSelect={() => void clearBrowsingData()}
                className="gap-2 text-[length:var(--t-12)]"
              >
                <Trash2 className="size-4" strokeWidth={1.8} aria-hidden />
                Clear browsing data
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {addressError && (
          <p
            id="browser-address-error"
            role="alert"
            className="px-4 pb-1 pt-0.5 text-[length:var(--t-11)] text-destructive"
          >
            {addressError}
          </p>
        )}

        {notice && (
          <p
            role="status"
            className="px-4 pb-1 pt-0.5 text-[length:var(--t-11)] text-muted-foreground"
          >
            {notice}
          </p>
        )}

        {/* site chip: the page actually on screen */}
        {activeTab && (activeTab.url || activeTab.title) && (
          <div className="flex shrink-0 items-center px-2.5 pb-1">
            <span className="inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-card/60 px-2.5 text-[length:var(--t-11)] text-muted-foreground">
              <TabFavicon tab={activeTab} />
              <span className="min-w-0 truncate font-medium text-foreground/90">
                {tabDisplayTitle(activeTab)}
              </span>
              {activeUrl && (
                <span className="hidden min-w-0 truncate text-muted-foreground sm:inline">
                  · {hostOf(activeUrl)}
                </span>
              )}
            </span>
          </div>
        )}

        {activeTab?.loading && (
          <div className="shrink-0 px-3 pb-1">
            <InlineActivity label="Loading page" />
          </div>
        )}

        {/* find-in-page bar */}
        {findOpen && (
          <div className="flex shrink-0 items-center gap-1.5 px-2.5 pb-1">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full border border-border bg-secondary/50 px-3 py-1">
              <Search className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
              <input
                ref={findInputRef}
                value={findText}
                onChange={(e) => {
                  const value = e.target.value;
                  setFindText(value);
                  window.clearTimeout(findTimerRef.current);
                  findTimerRef.current = window.setTimeout(() => void doFind(value, true), 250);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void doFind(findText, !e.shiftKey);
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    closeFind();
                  }
                }}
                placeholder="Find in page"
                spellCheck={false}
                aria-label="Find in page"
                className="min-w-0 flex-1 bg-transparent text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
              />
              <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
                {findText
                  ? (activeTab?.findMatches ?? 0) > 0
                    ? `${activeTab?.findActiveOrdinal ?? 0} / ${activeTab?.findMatches ?? 0}`
                    : "0 / 0"
                  : ""}
              </span>
            </div>
            <DockButton
              label="Previous match"
              disabled={!activeTabId || !findText}
              onClick={() => void doFind(findText, false)}
            >
              <ChevronUp className="size-4" strokeWidth={1.8} aria-hidden />
            </DockButton>
            <DockButton
              label="Next match"
              disabled={!activeTabId || !findText}
              onClick={() => void doFind(findText, true)}
            >
              <ChevronDown className="size-4" strokeWidth={1.8} aria-hidden />
            </DockButton>
            <DockButton label="Close find" onClick={closeFind}>
              <X className="size-4" strokeWidth={1.8} aria-hidden />
            </DockButton>
          </div>
        )}

        {/* bookmarks bar: saved pages one click away, removable in place */}
        {showBookmarksBar && bookmarks.length > 0 && (
          <div className="flex shrink-0 items-center gap-1 overflow-x-auto px-2.5 pb-1">
            {bookmarks.map((bookmark) => (
              <span
                key={bookmark.url}
                className="group/bar inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/40 py-0.5 pl-2.5 pr-1 text-[length:var(--t-11)] text-foreground"
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void navigateToUrl(bookmark.url)}
                  className="max-w-[160px] cursor-pointer truncate rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
                  aria-label={`Open bookmark ${bookmark.title || hostOf(bookmark.url)}`}
                >
                  {bookmark.title || hostOf(bookmark.url)}
                </button>
                <button
                  type="button"
                  aria-label={`Remove bookmark ${bookmark.title || hostOf(bookmark.url)}`}
                  onClick={() =>
                    setBookmarks((current) => current.filter((b) => b.url !== bookmark.url))
                  }
                  className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity duration-150 hover:text-destructive focus-visible:opacity-100 group-hover/bar:opacity-100"
                >
                  <X className="size-2.5" strokeWidth={2} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* chrome panels: history / downloads, in normal flow so the
            native page can never paint over them */}
        {panel === "history" && (
          <div className="mx-2.5 mb-1.5 flex max-h-[42%] shrink-0 flex-col rounded-[var(--shape-control)] border border-border bg-card">
            <div className="flex shrink-0 items-center gap-2 px-3 pb-1 pt-2.5">
              <p className="text-[length:var(--t-12)] font-medium text-foreground">History</p>
              <input
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="Search history"
                spellCheck={false}
                aria-label="Search history"
                className="min-w-0 flex-1 rounded-full border border-border bg-secondary/50 px-3 py-1 text-[length:var(--t-12)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring/60"
              />
              <DockButton
                label="Clear history"
                disabled={historyEntries.length === 0}
                onClick={() => void clearHistory()}
              >
                <Trash2 className="size-4" strokeWidth={1.8} aria-hidden />
              </DockButton>
              <DockButton label="Refresh history" disabled={busy} onClick={() => void loadHistory()}>
                <RotateCw className="size-4" strokeWidth={1.8} aria-hidden />
              </DockButton>
            </div>
            <div className="min-h-0 overflow-y-auto px-1.5 pb-2">
              {filteredHistory.length === 0 ? (
                <p className="px-3 py-4 text-[length:var(--t-12)] text-muted-foreground">
                  {historyEntries.length === 0
                    ? "Pages you visit in this browser will appear here."
                    : "No visits match your search."}
                </p>
              ) : (
                filteredHistory.map((entry, index) => (
                  <button
                    key={`${entry.url}-${entry.visitedAt}-${index}`}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setPanel("none");
                      void navigateToUrl(entry.url);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    <Globe className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[length:var(--t-12)] text-foreground">
                        {entry.title || hostOf(entry.url)}
                      </span>
                      <span className="block truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                        {entry.url}
                      </span>
                    </span>
                    <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                      {new Date(entry.visitedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {panel === "downloads" && (
          <div className="mx-2.5 mb-1.5 flex max-h-[42%] shrink-0 flex-col rounded-[var(--shape-control)] border border-border bg-card">
            <div className="flex shrink-0 items-center gap-2 px-3 pb-1 pt-2.5">
              <p className="text-[length:var(--t-12)] font-medium text-foreground">Downloads</p>
              <div className="flex-1" />
              <DockButton label="Refresh downloads" disabled={busy} onClick={() => void loadDownloads()}>
                <RotateCw className="size-4" strokeWidth={1.8} aria-hidden />
              </DockButton>
            </div>
            <div className="min-h-0 overflow-y-auto px-1.5 pb-2">
              {downloadEntries.length === 0 ? (
                <p className="px-3 py-4 text-[length:var(--t-12)] text-muted-foreground">
                  Files downloaded in this browser appear here, saved under the app downloads folder.
                </p>
              ) : (
                downloadEntries.map((entry) => {
                  const percent =
                    entry.totalBytes > 0
                      ? Math.min(100, Math.round((entry.receivedBytes / entry.totalBytes) * 100))
                      : null;
                  return (
                    <div key={entry.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                      <Download className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[length:var(--t-12)] text-foreground">
                          {entry.filename}
                        </span>
                        <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                          {entry.host || "download"} · {entry.state}
                          {entry.state === "progressing"
                            ? ` · ${formatBytes(entry.receivedBytes)}${entry.totalBytes > 0 ? ` / ${formatBytes(entry.totalBytes)}` : ""}`
                            : ` · ${formatBytes(entry.receivedBytes)}`}
                        </span>
                        {percent !== null && entry.state === "progressing" && (
                          <span className="mt-1 block h-1 overflow-hidden rounded-full bg-secondary">
                            <span className="block h-full bg-ring" style={{ width: `${percent}%` }} />
                          </span>
                        )}
                      </span>
                      <DockButton
                        label={`Show ${entry.filename} in folder`}
                        disabled={entry.state === "progressing"}
                        onClick={() => {
                          void api()?.downloadReveal?.(entry.id)?.catch(() => undefined);
                        }}
                      >
                        <FolderOpen className="size-4" strokeWidth={1.8} aria-hidden />
                      </DockButton>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* the page frame: the active tab's native view is placed exactly here */}
        <div className="relative flex min-h-[280px] flex-1 flex-col overflow-hidden bg-background">
          {bridgeError ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-6">
              <EmptyState
                icon={Globe}
                title={bridgeError.startsWith("Blocked") ? "Navigation blocked" : "Browser unavailable"}
                description={bridgeError}
                className="py-10"
                action={
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    className="inline-flex h-8 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97]"
                  >
                    Try again
                  </button>
                }
              />
            </div>
          ) : !tabsState ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-[length:var(--t-13)] text-muted-foreground">
              Reading the browser…
            </div>
          ) : !activeTab ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-6">
              <EmptyState
                icon={Globe}
                title="No tabs open"
                description="Open a new tab and type a web address to browse here, inside the app."
                className="py-10"
                action={
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void createTab()}
                    className="inline-flex h-8 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Open a new tab
                  </button>
                }
              />
            </div>
          ) : !activeTab.url ? (
            /* a fresh tab has no page: the native view stays detached and the
               renderer draws OUR start surface over the frame - never a
               third-party portal */
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              {searchBusy ? (
                <div className="flex flex-1 items-center justify-center px-6 py-10">
                  <InlineActivity label="Searching the web" />
                </div>
              ) : searchError ? (
                <div className="flex flex-1 items-center justify-center px-6">
                  <EmptyState
                    icon={Search}
                    title="Search did not answer"
                    description={searchError}
                    className="py-10"
                    action={
                      <button
                        type="button"
                        onClick={() => setSearchError(null)}
                        className="inline-flex h-8 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97]"
                      >
                        Back to new tab
                      </button>
                    }
                  />
                </div>
              ) : searchOutcome ? (
                /* our own text-only results: the cascade answers, this list
                   draws it. No engine name, logo or branded page is shown. */
                <div className="mx-auto flex w-full max-w-2xl flex-col gap-1 px-4 py-4">
                  <div className="flex items-center gap-2 pb-1">
                    <p className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-muted-foreground">
                      Results for “{searchOutcome.query}”
                    </p>
                    <DockButton
                      label="Back to new tab"
                      onClick={() => {
                        setSearchOutcome(null);
                        setNewTabDraft("");
                      }}
                    >
                      <X className="size-4" strokeWidth={1.8} aria-hidden />
                    </DockButton>
                  </div>
                  {searchOutcome.results.length === 0 ? (
                    <p className="px-1 py-6 text-[length:var(--t-12)] text-muted-foreground">
                      Nothing came back for that. Try different words.
                    </p>
                  ) : (
                    searchOutcome.results.map((result, index) => (
                      <button
                        key={`${result.url}-${index}`}
                        type="button"
                        disabled={busy}
                        onClick={() => void navigateToUrl(result.url)}
                        className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border border-transparent px-3 py-2 text-left transition-colors duration-150 hover:border-border hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span className="min-w-0 truncate text-[length:var(--t-13)] font-medium text-foreground">
                          {result.title || hostOf(result.url)}
                        </span>
                        <span className="min-w-0 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                          {hostOf(result.url)}
                        </span>
                        {result.snippet && (
                          <span className="line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                            {result.snippet}
                          </span>
                        )}
                      </button>
                    ))
                  )}
                </div>
              ) : (
                /* the start surface: our wordmark, one search field, quick sites */
                <div className="flex flex-1 items-center justify-center px-6">
                  <div className="flex w-full max-w-sm flex-col items-center gap-3 py-10 text-center">
                    <SelfImpulseWordmark />
                    <div className="space-y-1">
                      <p className="text-[length:var(--t-14)] font-medium text-foreground">
                        {START_SURFACE.title}
                      </p>
                      <p className="text-balance text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
                        Search the web or type an address. Results and pages stay inside the app.
                      </p>
                    </div>
                    <NewTabSurface
                      draft={newTabDraft}
                      error={newTabError}
                      busy={busy}
                      quickSites={quickSites}
                      onDraftChange={(value) => {
                        setNewTabError(null);
                        setNewTabDraft(value);
                      }}
                      onSubmit={() => void submitNewTab()}
                      onOpenSite={(url) => void navigateToUrl(url)}
                    />
                    <BrowserImportSection
                      scope={taskId}
                      onImported={() => {
                        void loadHistory();
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* this rectangle is what the active tab's native view is told to cover */
            <div ref={frameRef} className="min-h-0 flex-1" aria-hidden />
          )}
        </div>
      </div>

      {/* ── workspace files surface (mounted only once opened) ── */}
      {filesOpen && (
        <div className={cn("flex min-h-0 flex-1 flex-col", view !== "files" && "hidden")}>
          <WorkspaceFilesView taskId={taskId} />
        </div>
      )}

      {/* ── web tools surface: text reader and docs collector (mounted once opened) ── */}
      {toolsOpen && (
        <div className={cn("flex min-h-0 flex-1 flex-col", view !== "tools" && "hidden")}>
          <BrowserWebTools taskId={taskId} activeUrl={activeUrl} onOpenUrl={openFromTools} />
        </div>
      )}
    </div>
  );
}

/* The new-tab page's own controls: one field, its error, and quick sites.
   Submitting a phrase runs the built-in search cascade; submitting an address
   opens it. Nothing here ever renders another product's page. */
function NewTabSurface({
  draft,
  error,
  busy,
  quickSites,
  onDraftChange,
  onSubmit,
  onOpenSite,
}: {
  draft: string;
  error: string | null;
  busy: boolean;
  quickSites: BookmarkInfo[];
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onOpenSite: (url: string) => void;
}): JSX.Element {
  return (
    <>
      <form
        className="flex w-full items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <input
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          placeholder={START_SURFACE.searchPlaceholder}
          spellCheck={false}
          aria-label="Search or address for new tab"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "browser-new-tab-error" : undefined}
          className={cn(
            "min-w-0 flex-1 rounded-[var(--shape-control)] border bg-secondary/50 px-3 py-1.5 font-mono text-[length:var(--t-12)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring/60",
            error ? "border-destructive/60" : "border-border",
          )}
        />
        <button
          type="submit"
          disabled={busy}
          className="inline-flex h-8 shrink-0 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Open
        </button>
      </form>
      {error && (
        <p id="browser-new-tab-error" role="alert" className="text-[length:var(--t-11)] text-destructive">
          {error}
        </p>
      )}
      {quickSites.length > 0 && (
        <div className="grid w-full grid-cols-4 gap-2 pt-2">
          {quickSites.map((site) => (
            <button
              key={site.url}
              type="button"
              disabled={busy}
              onClick={() => onOpenSite(site.url)}
              className={cn(
                "flex min-w-0 cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-border bg-secondary/40 px-2 py-3 transition-colors duration-150",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                busy ? "cursor-not-allowed opacity-50" : "hover:bg-accent/60",
              )}
              aria-label={`Open ${site.title || hostOf(site.url)}`}
            >
              <Globe className="size-4 text-muted-foreground" strokeWidth={1.6} aria-hidden />
              <span className="w-full truncate text-[length:var(--t-11)] text-foreground">
                {site.title || hostOf(site.url)}
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/* ————————————————————————————————————————————————————————
   The dock's small chrome pieces
   ———————————————————————————————————————————————————————— */

/** The dock's round icon button, shared by real buttons and menu triggers. */
function dockButtonClass({
  pressed,
  disabled,
}: { pressed?: boolean; disabled?: boolean } = {}): string {
  return cn(
    "inline-flex size-7 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-200 ease-out",
    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
    disabled
      ? "cursor-not-allowed text-muted-foreground opacity-40"
      : [
          "active:scale-90",
          pressed
            ? "bg-secondary text-foreground"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        ],
  );
}

function DockButton({
  label,
  disabled,
  pressed,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={dockButtonClass({ pressed, disabled })}
    >
      {children}
    </button>
  );
}

function SurfaceTab({
  icon: Icon,
  label,
  active,
  onSelect,
  onClose,
  closeLabel,
  disabled,
}: {
  icon: (props: { className?: string; strokeWidth?: number; "aria-hidden"?: boolean }) => JSX.Element;
  label: string;
  active: boolean;
  onSelect: () => void;
  onClose?: () => void;
  closeLabel?: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <div
      className={cn(
        "group/surface flex h-7 max-w-[210px] shrink-0 items-center rounded-full border text-[length:var(--t-12)]",
        "transition-[background-color,border-color,color] duration-200 ease-out",
        active
          ? "border-border bg-card text-foreground"
          : "border-transparent bg-secondary/40 text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        title={label}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-full min-w-0 items-center gap-1.5 rounded-full pl-2.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
          onClose ? "pr-1" : "pr-2.5",
        )}
      >
        <Icon className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="truncate">{label}</span>
      </button>
      {onClose && (
        <button
          type="button"
          aria-label={closeLabel ?? `Close ${label}`}
          disabled={disabled}
          onClick={onClose}
          className={cn(
            "mr-1 flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/80",
            "transition-[background-color,color] duration-150",
            "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            disabled
              ? "cursor-not-allowed opacity-40"
              : "hover:bg-destructive/10 hover:text-destructive group-hover/surface:text-destructive",
          )}
        >
          <X className="size-3" strokeWidth={2} aria-hidden />
        </button>
      )}
    </div>
  );
}

function PageTab({
  tab,
  active,
  busy,
  onSelect,
  onClose,
}: {
  tab: BrowserTabInfo;
  active: boolean;
  busy: boolean;
  onSelect: () => void;
  onClose: () => void;
}): JSX.Element {
  const label = tabDisplayTitle(tab);
  return (
    <div
      className={cn(
        "group/page flex h-7 max-w-[190px] shrink-0 items-center rounded-full border text-[length:var(--t-12)]",
        "transition-[background-color,border-color,color] duration-200 ease-out",
        active
          ? "border-border bg-card text-foreground"
          : "border-transparent bg-secondary/40 text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        disabled={busy}
        title={label}
        aria-label={`Switch to tab ${label}`}
        aria-current={active ? "true" : undefined}
        className="flex h-full min-w-0 items-center gap-1.5 rounded-full pl-2.5 pr-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        <TabFavicon tab={tab} />
        <span className="truncate">{label}</span>
      </button>
      <button
        type="button"
        aria-label={`Close tab ${label}`}
        disabled={busy}
        onClick={onClose}
        className={cn(
          "mr-1 flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/80",
          "transition-[background-color,color] duration-150",
          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
          busy
            ? "cursor-not-allowed opacity-40"
            : "hover:bg-destructive/10 hover:text-destructive group-hover/page:text-destructive",
        )}
      >
        <X className="size-3" strokeWidth={2} aria-hidden />
      </button>
    </div>
  );
}

export default BrowserModule;
