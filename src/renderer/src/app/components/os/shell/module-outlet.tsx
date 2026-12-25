"use client";

import {
  Activity,
  Component,
  Suspense,
  memo,
  useDeferredValue,
  useEffect,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from "react";
import type { ModuleId } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { PageSkeleton, type PageSkeletonKind } from "@/components/skeletons/PageSkeleton";

/* ============================================================================
   SELFIMPULSE — Module outlet
   The main area's switch. Each module is loaded on demand so the first
   paint of the shell stays instant.

   Two layers, each with exactly one job:
   - ROUTE (this file, `ModuleOutlet`): the page switch, described below.
   - STAGE (ModuleStage): a cold chunk shows NOTHING for a moment and then the
     page's own shape (PageSkeleton, on the same delayed-loading law as every
     indicator). A warm chunk (already imported this session) paints its
     content at once.

   No React.lazy: lazy always suspends once on its first render even when its
   chunk is already in the ESM cache, which re-showed the fallback at the
   exact moment the content landed. The host below resolves the component
   into state first, so the arriving render is the real module.
   ========================================================================= */

type ModuleComponent = ComponentType;
type ModuleLoader = () => Promise<{ default: ModuleComponent }>;

const MODULE_LOADS: Record<ModuleId, ModuleLoader> = {
  home: () => import("@/components/os/modules/home"),
  sessions: () => import("@/components/os/modules/sessions"),
  session: () => import("@/components/os/modules/session"),
  agents: () => import("@/components/os/modules/agents"),
  organizations: () => import("@/components/os/modules/organizations"),
  assemblers: () => import("@/components/os/modules/assemblers"),
  apps: () => import("@/components/os/modules/apps"),
  goals: () => import("@/components/os/modules/goals"),
  review: () => import("@/components/os/modules/review"),
  inbox: () => import("@/components/os/modules/inbox"),
  schedule: () => import("@/components/os/modules/schedule"),
  support: () => import("@/components/os/modules/support"),
  memory: () => import("@/components/os/modules/memory"),
  drive: () => import("@/components/os/modules/drive"),
  connectors: () => import("@/components/os/modules/connectors"),
  channels: () => import("@/components/os/modules/channels"),
  extensions: () => import("@/components/os/modules/extensions"),
  computer: () => import("@/components/os/modules/computer"),
  browser: () => import("@/components/os/modules/browser"),
  proceeder: () => import("@/components/os/modules/proceeder"),
  analytics: () => import("@/components/os/modules/analytics"),
  enterprise: () => import("@/components/os/modules/enterprise"),
  live: () => import("@/components/os/modules/live"),
  desk: () => import("@/components/os/modules/desk"),
  proof: () => import("@/components/os/modules/proof"),
  activity: () => import("@/components/os/modules/activity"),
  people: () => import("@/components/os/modules/people"),
  roadmap: () => import("@/components/os/modules/roadmap"),
  billing: () => import("@/components/os/modules/billing"),
  security: () => import("@/components/os/modules/security"),
  docs: () => import("@/components/os/modules/docs"),
  spaces: () => import("@/components/os/modules/spaces"),
  settings: () => import("@/components/os/modules/settings"),
  guide: () => import("@/components/os/modules/guide"),
  whatsnew: () => import("@/components/os/modules/whatsnew"),
  profile: () => import("@/components/os/modules/profile"),
  durable: () => import("@/components/os/modules/sovereign/durable-view"),
  finops: () => import("@/components/os/modules/sovereign/finops-view"),
  fleet: () => import("@/components/os/modules/sovereign/fleet-view"),
  kernel: () => import("@/components/os/modules/sovereign/kernel-view"),
  a11y: () => import("@/components/os/modules/sovereign/a11y-view"),
};

/** Chunks imported this session. Warm modules paint their content at once. */
const moduleCache = new Map<ModuleId, ModuleComponent>();

/** The word a loading region announces: "sessions" → "Sessions". */
function moduleLabel(moduleId: ModuleId): string {
  return moduleId.charAt(0).toUpperCase() + moduleId.slice(1);
}

/* ============================================================================
   THE PAGE SWITCH
   ----------------------------------------------------------------------------
   Three rules make it feel instant.
   1. A page you leave stays where it was. The last few stay mounted inside
      React's <Activity>: hidden pages give up their effects (no timers, no
      listeners) and keep their scroll, their open row and their half-typed
      search. Going back costs one frame.
   2. The press answers first. The sidebar marks the new place at once; the
      page itself is drawn as deferred work and never holds up the pointer.
   3. The old page does not perform on its way out. Only the new one moves, a
      few pixels, from the side it lies on. A CSS animation does it, because it
      starts again by itself each time a hidden page is shown and runs off the
      main thread.
   ========================================================================= */

/** How many pages wait behind the one on screen. */
const KEEP = 5;

/** Pages that start over each time: a chat re-reads its transcript, and the
 *  browser and the computer hold a real window that must not stay behind. */
const FRESH: ReadonlySet<ModuleId> = new Set(["session", "browser", "computer"]);

/** The places at the foot of the sidebar, left to right. */
const DOCK_ORDER: readonly ModuleId[] = ["home", "desk", "live", "schedule", "sessions", "proof"];

/**
 * Which way a page change travels: 1 to the right along the dock, -1 to the
 * left, 0 when either end is not on the dock (that page rises instead).
 */
export function routeDirection(from: ModuleId, to: ModuleId): -1 | 0 | 1 {
  const a = DOCK_ORDER.indexOf(from);
  const b = DOCK_ORDER.indexOf(to);
  if (a < 0 || b < 0 || a === b) return 0;
  return b > a ? 1 : -1;
}

/** The pages to keep after moving to `next`, newest first. */
export function keptAfter(kept: readonly ModuleId[], next: ModuleId): ModuleId[] {
  return [next, ...kept.filter((id) => id !== next && !FRESH.has(id))].slice(0, KEEP + 1);
}

/** Load the everyday pages while nothing else is going on, so the first visit
 *  does not wait for a file either. */
function useWarmPages(): void {
  useEffect(() => {
    if (typeof window.requestIdleCallback !== "function") return;
    let handle = 0;
    const queue: ModuleId[] = ["session", "desk", "live", "schedule", "sessions", "settings", "agents"];
    const next = () => {
      const id = queue.shift();
      if (!id) return;
      const done = () => {
        handle = window.requestIdleCallback(next, { timeout: 4000 });
      };
      if (moduleCache.has(id)) return done();
      void MODULE_LOADS[id]().then((loaded) => {
        moduleCache.set(id, loaded.default);
        done();
      }, done);
    };
    handle = window.requestIdleCallback(next, { timeout: 4000 });
    return () => {
      queue.length = 0;
      window.cancelIdleCallback(handle);
    };
  }, []);
}

/**
 * Per-module error boundary so a runtime crash inside one module stays
 * isolated to that module's stage instead of taking down the whole shell.
 */
class ModuleErrorBoundary extends Component<
  { moduleId: ModuleId; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ModuleErrorBoundary:${this.props.moduleId}]`, error, info);
  }

  componentDidUpdate(prevProps: { moduleId: ModuleId }): void {
    if (prevProps.moduleId !== this.props.moduleId && this.state.error !== null) {
      this.setState({ error: null });
    }
  }

  private readonly reset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex h-full w-full items-center justify-center p-6" role="alert">
        <div className="panel-surface flex max-w-sm flex-col items-center p-6 text-center">
          <p className="text-[length:var(--t-14)] font-semibold text-foreground">
            This page stopped working
          </p>
          <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            The rest of the app is fine and nothing was lost. Try again, or open another page.
          </p>
          <button
            type="button"
            onClick={this.reset}
            className="mt-4 inline-flex h-8 items-center justify-center rounded-[var(--shape-control)] bg-foreground px-4 text-[length:var(--t-13)] font-medium text-background transition-[opacity,transform] duration-200 ease-out hover:opacity-85 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }
}

/** Which shape a page waits in. A page not listed opens on a heading and rows. */
const MODULE_SHAPE: Partial<Record<ModuleId, PageSkeletonKind>> = {
  home: "home",
  session: "thread",
  agents: "page-people",
  apps: "page-cards",
  connectors: "page-cards",
  extensions: "page-cards",
  analytics: "page-tiles",
  enterprise: "page-tiles",
  settings: "settings",
};

/** The stage's wait: nothing, then the page's own shape. */
function ModuleLoading({ moduleId }: { moduleId: ModuleId }) {
  return (
    <PageSkeleton kind={MODULE_SHAPE[moduleId] ?? "page"} label={`Loading ${moduleLabel(moduleId)}`} />
  );
}

function ModuleStage({ moduleId }: { moduleId: ModuleId }) {
  const [Module, setModule] = useState<ModuleComponent | null>(
    () => moduleCache.get(moduleId) ?? null,
  );
  const [failed, setFailed] = useState(false);
  /* a retry is in flight: the failure panel stays on screen, its own button
     reports the wait. The stage is never blanked to paint a loader. */
  const [retrying, setRetrying] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    const cached = moduleCache.get(moduleId);
    if (cached) {
      setModule(() => cached);
      return;
    }
    let cancelled = false;

    void MODULE_LOADS[moduleId]()
      .then((loaded) => {
        moduleCache.set(moduleId, loaded.default);
        if (cancelled) return;
        setFailed(false);
        setRetrying(false);
        setModule(() => loaded.default);
      })
      .catch(() => {
        /* a failed chunk is not an eternal wait: say so here, in place,
           with a retry — throwing to the root boundary would blank the
           whole shell for one module's bad chunk */
        if (!cancelled) {
          setFailed(true);
          setRetrying(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [moduleId, retryNonce]);

  const retry = (): void => {
    if (retrying) return;
    setRetrying(true);
    setRetryNonce((n) => n + 1);
  };

  if (failed) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6" role="alert">
        <div className="panel-surface flex max-w-sm flex-col items-center p-6 text-center">
          <p className="text-[length:var(--t-14)] font-semibold text-foreground">
            This page could not be loaded
          </p>
          <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            The rest of the app is fine. Try again, or open another page from the sidebar.
          </p>
          <button
            type="button"
            onClick={retry}
            disabled={retrying}
            aria-busy={retrying || undefined}
            className="mt-4 inline-flex h-8 items-center justify-center rounded-[var(--shape-control)] bg-foreground px-4 text-[length:var(--t-13)] font-medium text-background transition-[opacity,transform] duration-200 ease-out hover:opacity-85 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-70"
          >
            {retrying ? "Retrying…" : "Try again"}
          </button>
        </div>
      </div>
    );
  }

  return (
    /* the Suspense net covers a module that lazily splits its own children;
       its fallback is the same shape */
    <Suspense fallback={<ModuleLoading moduleId={moduleId} />}>
      <ModuleErrorBoundary moduleId={moduleId}>
        {Module ? <Module /> : <ModuleLoading moduleId={moduleId} />}
      </ModuleErrorBoundary>
    </Suspense>
  );
}

export function ModuleOutlet() {
  const asked = useSelfImpulse((s) => s.activeModule);
  const route = useDeferredValue(asked);
  useWarmPages();

  /* adjusted during render: the new page's first frame needs both */
  const [trip, setTrip] = useState<{ route: ModuleId; direction: -1 | 0 | 1; kept: ModuleId[]; moved: boolean }>({
    route,
    direction: 0,
    kept: [route],
    moved: false,
  });
  let now = trip;
  if (trip.route !== route) {
    now = { route, direction: routeDirection(trip.route, route), kept: keptAfter(trip.kept, route), moved: true };
    setTrip(now);
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className={cn("relative min-h-0 flex-1 overflow-hidden bg-background outline-none")}
    >
      {/* a fixed order, so keeping a page never moves its place in the tree */}
      {[...now.kept].sort().map((id) => (
        <Activity key={id} mode={id === route ? "visible" : "hidden"}>
          <div
            data-module-route={id}
            data-arrives={id === route && now.moved ? (now.direction === 0 ? "up" : now.direction === 1 ? "right" : "left") : undefined}
            className="h-full"
          >
            <ModuleStage moduleId={id} />
          </div>
        </Activity>
      ))}
    </main>
  );
}

/* ============================================================================
   SELFIMPULSE — Module surface (the window manager's tenant)
   A module rendered inside a workspace pane rather than the outlet. Same
   lazy registry, same wait law, same load-driven hand-off — a pane is a
   room, not a different building. Exported here so windows can never drift
   out of sync with the outlet's own map of the company.

   A pane keeps the plain switch: the window frame owns the opening motion,
   and a route transition inside it would animate a second time.
   ========================================================================= */

/* memo: the window frame around a pane re-renders on every window-store
   change (a resize drag commits geometry each animation frame); the module
   inside only ever depends on its moduleId, so it must not re-render with
   the chrome. One pane, one module, one stable identity. */
export const ModuleSurface = memo(function ModuleSurface({
  moduleId,
}: {
  moduleId: ModuleId;
}) {
  return (
    <div className="h-full">
      <ModuleStage key={moduleId} moduleId={moduleId} />
    </div>
  );
});
