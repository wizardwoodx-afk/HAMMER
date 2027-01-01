"use client";

import { flushSync } from "react-dom";
import { create } from "zustand";
import type {
  ModuleId,
  SessionStatus,
  SessionSource,
} from "@/lib/types/selfimpulse";
import type { ThemeId } from "@/lib/types";
import type { AttachmentRef, TaskMode } from "@shared/types";
import type { EngineId } from "@shared/engines/schema";
import {
  SCOPE_GROUPS,
  canShare,
  effectiveScope,
  isScopeChoice,
  type ScopeChoice,
  type ScopeGroupId,
} from "@shared/engines/scope";
import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  isLightTheme,
  isThemeId,
  nextTheme,
} from "@/lib/themes";
import { revealThemeChange } from "@/lib/theme-transition";
import { recordModuleVisit } from "@/lib/stores/recents-store";

/* ============================================================================
   SELFIMPULSE — Workspace store
   The single source of truth for navigation, layout, and view state in the
   one-route workspace shell. Data lives in the data layer; this store holds
   what the UI is looking at right now.
   ========================================================================= */

/* ——— the module view transition ————————————————————————————————————————
   Every module change rides the View Transitions API when the browser
   opens that door: the old surface drifts up and fades while the new one
   settles in (see MODULE VIEW TRANSITION in globals.css — the named
   `module-outlet` pair, never colliding with the theme bloom on `root`).
   flushSync forces the DOM mutation INSIDE the transition's update
   callback, before the snapshot — without it React's async render would
   land after the capture and the "new" snapshot would be the old state.
   The floors: no API, or reduced motion, or a server — the plain switch
   every OS always had. ——— */

interface ViewTransitionDocument {
  startViewTransition?: (cb: () => void) => {
    ready: Promise<void>;
    finished: Promise<void>;
    skipTransition: () => void;
  };
}

/* Reentrancy guard: module switches can arrive from effects that run
   DURING a view transition's flushSync commit (the pane-focus bridge
   tells the rail where the operator stands). Nesting a second
   startViewTransition+flushSync inside that commit is what produced
   intermittent React #185 (maximum update depth) cold-launch crashes —
   the inner flushSync re-enters a render already in flight. While one
   transition is in flight, later switches mutate directly: the visible
   result is identical, minus a second animation for a switch nobody
   could see yet anyway. */
let viewTransitionInFlight = false;

/* setModule circuit-breaker state (see the guard in setModule) */
const navBreaker: { windowStart: number; count: number; trace: string[] } = {
  windowStart: 0,
  count: 0,
  trace: [],
};

function switchModuleViewed(mutate: () => void): void {
  if (typeof document === "undefined") {
    mutate();
    return;
  }
  const doc = document as Document & ViewTransitionDocument;
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced || !doc.startViewTransition || viewTransitionInFlight) {
    mutate();
    return;
  }
  viewTransitionInFlight = true;
  let ran = false;
  try {
    const transition = doc.startViewTransition(() => {
      ran = true;
      flushSync(mutate);
    });
    void transition.finished.finally(() => {
      viewTransitionInFlight = false;
    });
  } catch {
    viewTransitionInFlight = false;
    if (!ran) mutate();
  }
}

/* ——— module history (bounded, in memory) —————————————————————————————
   Every normal navigation records where the operator was, so the back
   control and Escape can walk it. The stack is capped and never repeats
   the module just left twice in a row (a no-op pop would eat a press).
   In memory only: a relaunch starts fresh. */

export const MODULE_HISTORY_LIMIT = 20;

function pushModuleHistory(history: ModuleId[], previous: ModuleId): ModuleId[] {
  if (history[history.length - 1] === previous) return history;
  const next = [...history, previous];
  return next.length > MODULE_HISTORY_LIMIT
    ? next.slice(-MODULE_HISTORY_LIMIT)
    : next;
}

/* ——— session board filters ——— */

export type SessionGroupMode = "time" | "space" | "agent" | "status";
export type SessionViewMode = "list" | "board";

/* ——— radiance — the bright tuning —————————————————————————————————————
   Every theme ships two calibrations: "standard" (the base blocks in
   globals.css) and "bright" (the RADIANCE overrides — surfaces a stop
   lighter, ink toward white, the accent with more light and chroma).
   Bright is the default; one attribute on <html> swaps the whole layer,
   laid pre-paint by the layout bootstrap exactly the way the theme is. */

export type Radiance = "standard" | "bright";

export const RADIANCE_STORAGE_KEY = "selfimpulse.radiance";

export const DEFAULT_RADIANCE: Radiance = "bright";

function isRadiance(value: string | null | undefined): value is Radiance {
  return value === "standard" || value === "bright";
}

/* ——— timeline & activity preferences ————————————————————————————————————
   How session turns present themselves. Detailed is today's behavior:
   tool cards keep their caller's default expansion and sub-agents ride
   their own card; compact collapses tool cards by default. Long-message
   collapsing and the floating background-activity pills are opt-in/out
   around the same defaults. Persisted on this device, each under its
   own key, in the same guarded localStorage pattern as the radiance. */

export type TimelineDetail = "compact" | "detailed";

export const TIMELINE_DETAIL_STORAGE_KEY = "selfimpulse.timeline-detail";
export const COLLAPSE_LONG_MESSAGES_STORAGE_KEY =
  "selfimpulse.collapse-long-messages";
export const SHOW_BACKGROUND_ACTIVITY_STORAGE_KEY =
  "selfimpulse.show-background-activity";

export const DEFAULT_TIMELINE_DETAIL: TimelineDetail = "detailed";
export const DEFAULT_COLLAPSE_LONG_MESSAGES = false;
export const DEFAULT_SHOW_BACKGROUND_ACTIVITY = true;

function isTimelineDetail(
  value: string | null | undefined,
): value is TimelineDetail {
  return value === "compact" || value === "detailed";
}

function readStoredPreference(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    /* private mode — the preference lives for this page only */
    return null;
  }
}

function persistPreference(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode — the preference lives for this page only */
  }
}

function initialTimelineDetail(): TimelineDetail {
  const stored = readStoredPreference(TIMELINE_DETAIL_STORAGE_KEY);
  return isTimelineDetail(stored) ? stored : DEFAULT_TIMELINE_DETAIL;
}

function initialCollapseLongMessages(): boolean {
  const stored = readStoredPreference(COLLAPSE_LONG_MESSAGES_STORAGE_KEY);
  return stored === "true"
    ? true
    : stored === "false"
      ? false
      : DEFAULT_COLLAPSE_LONG_MESSAGES;
}

function initialShowBackgroundActivity(): boolean {
  const stored = readStoredPreference(SHOW_BACKGROUND_ACTIVITY_STORAGE_KEY);
  return stored === "true"
    ? true
    : stored === "false"
      ? false
      : DEFAULT_SHOW_BACKGROUND_ACTIVITY;
}

/* ——— engine settings scope —————————————————————————————————————————————
   The per-group scope matrix behind Settings -> Engines: which settings
   groups belong to one space and which are one value for both. Persisted on
   this device like the other preferences. The main-process resolver
   (`src/main/engines/scopeResolver.ts`) is the enforcement copy; this one
   keeps the settings surface live and records which engine a shared group
   was seeded from until the scope bridge lands. A never-share group can
   never read back as shared, even from a tampered value. */

export const ENGINE_SCOPE_STORAGE_KEY = "selfimpulse.engine-scope";

export interface EngineScopePrefs {
  scopes: Partial<Record<ScopeGroupId, ScopeChoice>>;
  shared: Partial<Record<ScopeGroupId, unknown>>;
  /** The engine whose value a shared group was seeded from. */
  seededFrom: Partial<Record<ScopeGroupId, EngineId>>;
}

export const DEFAULT_ENGINE_SCOPE: EngineScopePrefs = {
  scopes: {},
  shared: {},
  seededFrom: {},
};

function initialEngineScope(): EngineScopePrefs {
  const stored = readStoredPreference(ENGINE_SCOPE_STORAGE_KEY);
  if (!stored) return DEFAULT_ENGINE_SCOPE;
  try {
    const parsed = JSON.parse(stored) as {
      scopes?: unknown;
      shared?: unknown;
      seededFrom?: unknown;
    };
    if (!parsed || typeof parsed !== "object") return DEFAULT_ENGINE_SCOPE;
    const scopes: EngineScopePrefs["scopes"] = {};
    const shared: EngineScopePrefs["shared"] = {};
    const seededFrom: EngineScopePrefs["seededFrom"] = {};
    const storedScopes =
      parsed.scopes && typeof parsed.scopes === "object"
        ? (parsed.scopes as Record<string, unknown>)
        : {};
    const storedShared =
      parsed.shared && typeof parsed.shared === "object"
        ? (parsed.shared as Record<string, unknown>)
        : {};
    const storedSeeds =
      parsed.seededFrom && typeof parsed.seededFrom === "object"
        ? (parsed.seededFrom as Record<string, unknown>)
        : {};
    for (const group of SCOPE_GROUPS) {
      const choice = storedScopes[group.id];
      if (isScopeChoice(choice)) scopes[group.id] = effectiveScope(group.id, choice);
      if (!canShare(group.id)) continue;
      if (storedShared[group.id] !== undefined) shared[group.id] = storedShared[group.id];
      const seed = storedSeeds[group.id];
      if (seed === "personal" || seed === "work") seededFrom[group.id] = seed;
    }
    return { scopes, shared, seededFrom };
  } catch {
    return DEFAULT_ENGINE_SCOPE;
  }
}

export interface SessionFilters {
  query: string;
  status: SessionStatus | "all";
  source: SessionSource | "all";
  starredOnly: boolean;
  spaceId: string | null;
  groupMode: SessionGroupMode;
  viewMode: SessionViewMode;
}

export const DEFAULT_SESSION_FILTERS: SessionFilters = {
  query: "",
  status: "all",
  source: "all",
  starredOnly: false,
  spaceId: null,
  groupMode: "time",
  viewMode: "list",
};

/* ——— settings tab ——— */

export type SettingsTab =
  | "general"
  | "members"
  | "models"
  | "engines"
  | "providers"
  | "connections"
  | "skills"
  | "extensions"
  | "marketplace"
  | "triggers"
  | "hooks"
  | "proactive"
  | "recovery"
  | "secrets"
  | "policies"
  | "billing"
  | "shortcuts"
  | "browser";

export type AgentsTab = "roster" | "departments";
export type AnalyticsTab =
  | "overview"
  | "usage"
  | "cost"
  | "departments"
  | "audit"
  | "models"
  | "reliability"
  | "activity";
export type SecurityTab = "posture" | "audit" | "policies" | "keys";

/* ——— composer route —————————————————————————————————————————————————
   What the next message runs as: the task mode (chat or cowork), the
   provider/model it talks to, and the permission law. The composers write
   here; the chat transport reads it when it creates a task, and the session
   module publishes the open task's real values back so the controls always
   show what the backend actually holds. */

/** the permission vocabulary the composer controls speak (mapped to the
    backend's PermissionMode at the transport edge) */
export type ComposerPermission = "ask" | "auto" | "read" | "full";

/** one provider/model pair, as the composer picks it */
export interface ComposerModel {
  providerId: string;
  model: string;
}

/** the backend task the open session talks to, as the composer sees it */
export interface ActiveTaskRoute {
  id: string;
  mode: TaskMode;
  providerId: string | null;
  model: string | null;
}

/* ——— state ——— */

interface SelfImpulseState {
  /* — theme — */
  theme: ThemeId;
  setTheme: (theme: ThemeId, persist?: boolean) => void;
  toggleTheme: () => void;

  /* — radiance: the bright tuning, layered over whichever theme is live — */
  radiance: Radiance;
  setRadiance: (radiance: Radiance, persist?: boolean) => void;

  /* — timeline & activity preferences — */
  timelineDetail: TimelineDetail;
  setTimelineDetail: (detail: TimelineDetail) => void;
  collapseLongMessages: boolean;
  setCollapseLongMessages: (collapse: boolean) => void;
  showBackgroundActivity: boolean;
  setShowBackgroundActivity: (show: boolean) => void;

  /* — engine settings scope (Settings -> Engines) — */
  engineScope: EngineScopePrefs;
  setEngineScope: (
    group: ScopeGroupId,
    scope: ScopeChoice,
    seedFrom?: EngineId,
  ) => void;

  /* — navigation — */
  activeModule: ModuleId;
  setModule: (id: ModuleId) => void;

  /** focused session (session module) */
  activeSessionId: string | null;
  openSession: (id: string) => void;
  closeSession: () => void;

  /* — blank-session requests (⌘⇧O, the rail's New chat, the palette) —
     requestNewSession() plants a request in the store and routes to the
     session module; the SessionModule adopts it during render (so a request
     that crossed the module mount still lands) and clears it once it has
     taken it in. */
  newSessionRequest: number;
  requestNewSession: () => void;
  clearNewSessionRequest: () => void;

  /** focused agent (agents module + customize rail) */
  activeAgentId: string | null;
  setActiveAgentId: (id: string | null) => void;

  /** focused app / goal / message / cr for detail views */
  activeAppId: string | null;
  setActiveAppId: (id: string | null) => void;
  activeGoalId: string | null;
  setActiveGoalId: (id: string | null) => void;
  activeMessageId: string | null;
  setActiveMessageId: (id: string | null) => void;
  activeChangeRequestId: string | null;
  setActiveChangeRequestId: (id: string | null) => void;
  activeConnectorId: string | null;
  setActiveConnectorId: (id: string | null) => void;
  activeComputerId: string | null;
  setActiveComputerId: (id: string | null) => void;

  /* — module sub-tabs — */
  settingsTab: SettingsTab;
  setSettingsTab: (tab: SettingsTab) => void;
  agentsTab: AgentsTab;
  setAgentsTab: (tab: AgentsTab) => void;
  analyticsTab: AnalyticsTab;
  setAnalyticsTab: (tab: AnalyticsTab) => void;
  securityTab: SecurityTab;
  setSecurityTab: (tab: SecurityTab) => void;

  /* — session board — */
  sessionFilters: SessionFilters;
  setSessionFilter: <K extends keyof SessionFilters>(
    key: K,
    value: SessionFilters[K],
  ) => void;
  resetSessionFilters: () => void;

  /* — layout: rail + sidebar — */
  /** icon rail expanded (desktop) */
  railExpanded: boolean;
  toggleRail: () => void;
  setRailExpanded: (open: boolean) => void;
  /** mobile sidebar sheet */
  mobileNavOpen: boolean;
  setMobileNavOpen: (open: boolean) => void;
  /** the sidebar's agent-first navigator: null is level 0 (every agent),
      an agent id is level 1 (that agent's chats only) */
  sidebarAgentId: string | null;
  drillIntoAgent: (id: string) => void;
  exitAgentDrill: () => void;

  /* — overlays — */
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;
  themeMenuOpen: boolean;
  setThemeMenuOpen: (open: boolean) => void;

  /* — session runtime (chat composer state) — */
  composerDraft: string;
  setComposerDraft: (draft: string) => void;

  /** home-page composer picks the agent for a new session */
  draftAgentId: string | null;
  setDraftAgentId: (id: string | null) => void;

  /** files the home composer staged for the draft's first send — they ride
      the draft into the session and land on its first user turn */
  draftAttachments: AttachmentRef[] | null;
  setDraftAttachments: (files: AttachmentRef[] | null) => void;

  /* — composer route: what the next task runs as, and what the open one is — */
  /** the chosen task mode; a new task is created with it */
  composerMode: TaskMode;
  setComposerMode: (mode: TaskMode) => void;
  /** the chosen provider/model (null → the workspace default) */
  composerModel: ComposerModel | null;
  setComposerModel: (model: ComposerModel | null) => void;
  /** the chosen permission law, carried from Home into the session */
  composerPermission: ComposerPermission;
  setComposerPermission: (permission: ComposerPermission) => void;
  /** the open session's backend task, published by the session module and
      the chat transport so the composer can show and change its real route */
  activeTask: ActiveTaskRoute | null;
  setActiveTask: (task: ActiveTaskRoute | null) => void;

  /* — history for back navigation within modules — */
  moduleHistory: ModuleId[];
  moduleForwardHistory: ModuleId[];
  goBack: () => void;
  goForward: () => void;

  /* — new-*, open-* quick actions — */
  openNewAgentModal: boolean;
  setOpenNewAgentModal: (open: boolean) => void;
  agentsCreateOpen: boolean;
  setAgentsCreateOpen: (open: boolean) => void;
  openNewSpaceModal: boolean;
  setOpenNewSpaceModal: (open: boolean) => void;
  openNewTriggerModal: boolean;
  setOpenNewTriggerModal: (open: boolean) => void;
  openNewGoalModal: boolean;
  setOpenNewGoalModal: (open: boolean) => void;
}

/* ——— theme side-effect ——— */

function applyTheme(theme: ThemeId, persist: boolean) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const radiance = useSelfImpulse.getState().radiance;
  const wantsDark = !isLightTheme(theme);
  /* Only a swap that actually changes the surface may bloom: re-applying
     the live one (the boot sync, the active row in the picker, a radiance
     already set) would pay a full-page View Transition for identical
     pixels. The attributes are the source of truth, so compare them. */
  if (
    root.getAttribute("data-theme") !== theme ||
    root.getAttribute("data-radiance") !== radiance ||
    root.classList.contains("dark") !== wantsDark
  ) {
    /* the swap blooms out of the operator's last touch — see lib/theme-transition */
    revealThemeChange(() => {
      root.setAttribute("data-theme", theme);
      root.classList.toggle("dark", wantsDark);
      /* the glaze rides along: a theme swap re-asserts the live radiance,
         so the bright tuning survives anything that touched the attribute */
      if (root.getAttribute("data-radiance") !== radiance) {
        root.setAttribute("data-radiance", radiance);
      }
    });
  }
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* private mode — theme lives for this page only */
    }
  }
}

/* ——— radiance side-effect ———
   One attribute, one bloom: the bright tuning settles in the same way a
   theme swap does, light coming up instead of a glaze changing. */

function applyRadiance(radiance: Radiance, persist: boolean) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  /* same law as the theme: no bloom for a calibration already worn */
  if (root.getAttribute("data-radiance") !== radiance) {
    revealThemeChange(() => {
      root.setAttribute("data-radiance", radiance);
    });
  }
  if (persist) {
    try {
      localStorage.setItem(RADIANCE_STORAGE_KEY, radiance);
    } catch {
      /* private mode — the tuning lives for this page only */
    }
  }
}

/* ——— initial theme ———
    The FIRST client render must match the server, and the server always
    renders the default — localStorage is read only after hydration
    (see the post-mount sync below the store). ——— */
function initialTheme(): ThemeId {
  return DEFAULT_THEME;
}

/* ——— initial radiance ———
    Same law as the theme: the first client render must match the server,
    and the server renders the default (bright). localStorage is read only
    after hydration — the <html> attribute was already painted pre-paint
    by the layout bootstrap; syncStoredRadiance only syncs React state. */

function initialRadiance(): Radiance {
  return DEFAULT_RADIANCE;
}

/* ——— rehydrate the stored theme after hydration ———
    Called from an effect (post-commit), never at module scope and never
    from a timer: both would race the hydration render and re-create the
    very mismatch this exists to prevent. The <html> visuals were already
    painted pre-paint by the layout bootstrap script; this only syncs React
    state so labels/icons agree with what the user sees. ——— */
export function syncStoredTheme(): void {
  if (typeof window === "undefined") return;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    /* private mode */
  }
  if (!isThemeId(stored) || stored === DEFAULT_THEME) return;
  if (stored !== useSelfImpulse.getState().theme) {
    applyTheme(stored, false);
    useSelfImpulse.setState({ theme: stored });
  }
}

/* ——— rehydrate the stored radiance after hydration ———
    Mirrors syncStoredTheme: called from the same post-commit effect in the
    shell. The attribute was already set pre-paint by the layout bootstrap;
    this only syncs React state so the picker's toggle agrees with what the
    user is looking at. Anything missing or unknown falls back to bright. */

export function syncStoredRadiance(): void {
  if (typeof window === "undefined") return;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(RADIANCE_STORAGE_KEY);
  } catch {
    /* private mode */
  }
  const next = isRadiance(stored) ? stored : DEFAULT_RADIANCE;
  if (next !== useSelfImpulse.getState().radiance) {
    applyRadiance(next, false);
    useSelfImpulse.setState({ radiance: next });
  }
}

/* ——— store ——— */

export const useSelfImpulse = create<SelfImpulseState>((set, get) => ({
  /* — theme — */
  theme: initialTheme(),
  setTheme: (theme, persist = true) => {
    applyTheme(theme, persist);
    set({ theme });
  },
  toggleTheme: () => {
    /* the quick toggle walks the whole registry — every press is a new glaze */
    const next = nextTheme(get().theme);
    applyTheme(next, true);
    set({ theme: next });
  },

  /* — radiance — */
  radiance: initialRadiance(),
  setRadiance: (radiance, persist = true) => {
    applyRadiance(radiance, persist);
    set({ radiance });
  },

  /* — timeline & activity preferences — */
  timelineDetail: initialTimelineDetail(),
  setTimelineDetail: (detail) => {
    persistPreference(TIMELINE_DETAIL_STORAGE_KEY, detail);
    set({ timelineDetail: detail });
  },
  collapseLongMessages: initialCollapseLongMessages(),
  setCollapseLongMessages: (collapse) => {
    persistPreference(
      COLLAPSE_LONG_MESSAGES_STORAGE_KEY,
      collapse ? "true" : "false",
    );
    set({ collapseLongMessages: collapse });
  },
  showBackgroundActivity: initialShowBackgroundActivity(),
  setShowBackgroundActivity: (show) => {
    persistPreference(
      SHOW_BACKGROUND_ACTIVITY_STORAGE_KEY,
      show ? "true" : "false",
    );
    set({ showBackgroundActivity: show });
  },

  /* — engine settings scope: the group matrix behind Settings -> Engines.
     "shared" keeps (or takes) the seed engine's value; leaving shared drops
     the shared value so each engine falls back to its own. Never-share
     groups are refused here too, not only in the main resolver. */
  engineScope: initialEngineScope(),
  setEngineScope: (group, scope, seedFrom) => {
    if (!canShare(group)) return;
    const current = get().engineScope;
    const scopes = { ...current.scopes, [group]: scope };
    const shared = { ...current.shared };
    const seededFrom = { ...current.seededFrom };
    if (scope === "shared") {
      if (seedFrom) seededFrom[group] = seedFrom;
    } else {
      delete shared[group];
      delete seededFrom[group];
    }
    const next = { scopes, shared, seededFrom };
    persistPreference(ENGINE_SCOPE_STORAGE_KEY, JSON.stringify(next));
    set({ engineScope: next });
  },

  /* — navigation — */
  activeModule: "home",
  setModule: (id) => {
    const { activeModule } = get();
    if (id === activeModule) return;
    /* Circuit breaker (permanent #185 protection): no human switches
       modules 12+ times in one second. If effects ever conspire to
       ping-pong setModule (bridge tells rail, steering focuses, bridge
       tells…), the loop is starved here — the one choke point every
       switch passes through — and the caller trace is persisted to
       selfimpulse.nav-trace.v1 so the culprit is named, not guessed.
       Legitimate rapid navigation is unaffected: the window resets
       every second and only the excess calls inside it are dropped. */
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now - navBreaker.windowStart > 1000) {
      navBreaker.windowStart = now;
      navBreaker.count = 0;
      navBreaker.trace = [];
    }
    navBreaker.count += 1;
    navBreaker.trace.push(
      `${id} ← ${new Error().stack?.split("\n").slice(2, 5).join(" | ").slice(0, 300) ?? "?"}`,
    );
    if (navBreaker.trace.length > 40) navBreaker.trace.shift();
    if (navBreaker.count > 12) {
      try {
        window.localStorage.setItem(
          "selfimpulse.nav-trace.v1",
          JSON.stringify({ at: new Date().toISOString(), dropped: id, trace: navBreaker.trace }),
        );
      } catch {
        /* storage unavailable — the breaker still holds */
      }
      return;
    }
    /* every taken path becomes memory — the palette opens remembering */
    recordModuleVisit(id);
    switchModuleViewed(() =>
      set({
        activeModule: id,
        /* words waiting to be sent open a chat of their own: the chat that was
           open before is no longer the one on screen */
        ...(id === "session" && get().composerDraft.trim() ? { activeSessionId: null } : {}),
        moduleHistory: pushModuleHistory(get().moduleHistory, activeModule),
        /* A fresh navigation invalidates the forward stack (browser law). */
        moduleForwardHistory: [],
        mobileNavOpen: false,
      }),
    );
  },

  activeSessionId: null,
  openSession: (id) =>
    switchModuleViewed(() =>
      set({
        activeSessionId: id,
        activeModule: "session",
        mobileNavOpen: false,
      }),
    ),
  closeSession: () =>
    switchModuleViewed(() =>
      set({ activeModule: "sessions", activeSessionId: null }),
    ),

  newSessionRequest: 0,
  requestNewSession: () =>
    switchModuleViewed(() =>
      set({
        newSessionRequest: Date.now(),
        activeSessionId: null,
        activeModule: "session",
        mobileNavOpen: false,
      }),
    ),
  clearNewSessionRequest: () => set({ newSessionRequest: 0 }),

  activeAgentId: null,
  setActiveAgentId: (id) => set({ activeAgentId: id }),

  activeAppId: null,
  setActiveAppId: (id) => set({ activeAppId: id }),
  activeGoalId: null,
  setActiveGoalId: (id) => set({ activeGoalId: id }),
  activeMessageId: null,
  setActiveMessageId: (id) => set({ activeMessageId: id }),
  activeChangeRequestId: null,
  setActiveChangeRequestId: (id) => set({ activeChangeRequestId: id }),
  activeConnectorId: null,
  setActiveConnectorId: (id) => set({ activeConnectorId: id }),
  activeComputerId: null,
  setActiveComputerId: (id) => set({ activeComputerId: id }),

  /* — module sub-tabs — */
  settingsTab: "general",
  setSettingsTab: (tab) => set({ settingsTab: tab }),
  agentsTab: "roster",
  setAgentsTab: (tab) => set({ agentsTab: tab }),
  analyticsTab: "overview",
  setAnalyticsTab: (tab) => set({ analyticsTab: tab }),
  securityTab: "posture",
  setSecurityTab: (tab) => set({ securityTab: tab }),

  /* — session board — */
  sessionFilters: DEFAULT_SESSION_FILTERS,
  setSessionFilter: (key, value) =>
    set((s) => ({ sessionFilters: { ...s.sessionFilters, [key]: value } })),
  resetSessionFilters: () => set({ sessionFilters: DEFAULT_SESSION_FILTERS }),

  /* — layout — */
  railExpanded: true,
  toggleRail: () => set((s) => ({ railExpanded: !s.railExpanded })),
  setRailExpanded: (open) => set({ railExpanded: open }),
  mobileNavOpen: false,
  setMobileNavOpen: (open) => set({ mobileNavOpen: open }),
  sidebarAgentId: null,
  drillIntoAgent: (id) => set({ sidebarAgentId: id }),
  exitAgentDrill: () => set({ sidebarAgentId: null }),

  /* — overlays — */
  searchOpen: false,
  setSearchOpen: (open) => set({ searchOpen: open }),
  shortcutsOpen: false,
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  helpOpen: false,
  setHelpOpen: (open) => set({ helpOpen: open }),
  themeMenuOpen: false,
  setThemeMenuOpen: (open) => set({ themeMenuOpen: open }),

  /* — session runtime — */
  composerDraft: "",
  setComposerDraft: (draft) => set({ composerDraft: draft }),
  draftAgentId: null,
  setDraftAgentId: (id) => set({ draftAgentId: id }),
  draftAttachments: null,
  setDraftAttachments: (files) => set({ draftAttachments: files }),

  /* — composer route — */
  composerMode: "chat",
  setComposerMode: (mode) => set({ composerMode: mode }),
  composerModel: null,
  setComposerModel: (model) => set({ composerModel: model }),
  composerPermission: "auto",
  setComposerPermission: (permission) => set({ composerPermission: permission }),
  activeTask: null,
  setActiveTask: (task) => set({ activeTask: task }),

  /* — history — */
  moduleHistory: [],
  moduleForwardHistory: [],
  goBack: () => {
    const { activeModule, moduleHistory } = get();
    /* walk past entries that would land on the module we are already on
       (a no-op back would otherwise swallow the press) */
    let history = moduleHistory;
    let previous: ModuleId | undefined;
    while (history.length > 0) {
      const candidate = history[history.length - 1]!;
      history = history.slice(0, -1);
      if (candidate !== activeModule) {
        previous = candidate;
        break;
      }
    }
    const target = previous ?? "home";
    if (target === activeModule) return;
    switchModuleViewed(() =>
      set({
        activeModule: target,
        moduleHistory: history,
        moduleForwardHistory: pushModuleHistory(
          get().moduleForwardHistory,
          activeModule,
        ),
      }),
    );
  },
  goForward: () => {
    const forward = get().moduleForwardHistory;
    if (forward.length === 0) return;
    const next = forward[forward.length - 1]!;
    switchModuleViewed(() =>
      set({
        activeModule: next,
        moduleForwardHistory: forward.slice(0, -1),
        moduleHistory: pushModuleHistory(
          get().moduleHistory,
          get().activeModule,
        ),
      }),
    );
  },

  /* — quick action modals — */
  openNewAgentModal: false,
  setOpenNewAgentModal: (open) => set({ openNewAgentModal: open }),
  agentsCreateOpen: false,
  setAgentsCreateOpen: (open) => set({ agentsCreateOpen: open }),
  openNewSpaceModal: false,
  setOpenNewSpaceModal: (open) => set({ openNewSpaceModal: open }),
  openNewTriggerModal: false,
  setOpenNewTriggerModal: (open) => set({ openNewTriggerModal: open }),
  openNewGoalModal: false,
  setOpenNewGoalModal: (open) => set({ openNewGoalModal: open }),
}));

/* the stored theme and radiance are synced from an effect after hydration —
   see syncStoredTheme()/syncStoredRadiance() and the calls in the shell */

/* ——— selectors (pure helpers over the state) ——— */

export const selectActiveModule = (s: SelfImpulseState) => s.activeModule;

/** Which modules show an unread-style badge in the rail. */
export const NAV_BADGES: Partial<Record<ModuleId, (s: SelfImpulseState) => number>> = {};

/* ——— imperative helpers (keyboard law, event buses) ——— */

export function openModule(id: ModuleId) {
  useSelfImpulse.getState().setModule(id);
}

export function openSessionById(id: string) {
  useSelfImpulse.getState().openSession(id);
}

/** Global event names used across the shell (composer focus, etc). */
export const OS_EVENTS = {
  focusComposer: "selfimpulse:focus-composer",
  openSearch: "selfimpulse:open-search",
  /** detail: the right pane's id. The open chat listens. */
  openPane: "selfimpulse:open-pane",
} as const;

export function emitOsEvent(name: string, detail?: unknown) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}
