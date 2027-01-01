"use client";

/* ============================================================================
   APPS — Module root
   ----------------------------------------------------------------------------
   The registry of everything agents build and host on the app mesh. Owns
   three pieces of LOCAL view state that never touch the data layer:
     · the filter window (query / status / framework / sort) — kept in
       module-scope memory so it survives remounts, reset on hard reload
     · nothing else — focus lives in the store's activeAppId
   Data flows from useBootData(); every count in the header is computed from
   that data, never hardcoded.
   ========================================================================= */

import { useDeferredValue, useMemo, useState } from "react";
import { Activity, Plus, SearchX } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import {
  EmptyState,
  Grid,
  PageBody,
  PageHeader,
  PageScroll,
  formatNumber,
} from "@/components/os/primitives";
import { AppCard } from "./app-card";
import { AppDetail } from "./app-detail";
import { AppsToolbar, DEFAULT_APP_FILTERS, type AppFilters } from "./toolbar";
import { MetaItem, type AppFramework, frameworkLabel } from "./shared";
import { toast } from "@/lib/orbit-toast";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsAgent, OsApp } from "@/lib/types/selfimpulse";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { StartHere, type Starter } from "@/components/os/start-here";

/* jobs worth giving an agent while this page is empty */
const STARTERS: Starter[] = [
  {
    title: "A quote calculator",
    prompt: "Build a small app that works out a quote from material, machine hours and margin, and gives me a page I can print.",
  },
  {
    title: "A stock counter",
    prompt: "Build a small app where I can add and subtract stock and see at once what is running low.",
  },
  {
    title: "A job board",
    prompt: "Build a small app that shows every job, who has it and when it is due.",
  },
  {
    title: "A visitor form",
    prompt: "Build a small form for visitors: name, company, who they are meeting and the time.",
  },
];

/* ————————————————————————————————————————————————————————
   Module-scope memory — the filter window survives the
   module's unmount/remount while the workspace stays open
   ———————————————————————————————————————————————————————— */

let filtersMemory: AppFilters | null = null;

/* ————————————————————————————————————————————————————————
   The module
   ———————————————————————————————————————————————————————— */

export function AppsModule() {
  const data = useBootData();
  const appsLoaded = useOsBoot((s) => !!s.loaded.apps);
  const activeAppId = useSelfImpulse((s) => s.activeAppId);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);

  const [filters, setFilters] = useState<AppFilters>(() => filtersMemory ?? DEFAULT_APP_FILTERS);
  const patchFilters = (patch: Partial<AppFilters>) => {
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      filtersMemory = next;
      return next;
    });
  };
  const resetFilters = () => {
    filtersMemory = DEFAULT_APP_FILTERS;
    setFilters(DEFAULT_APP_FILTERS);
  };

  const deferredQuery = useDeferredValue(filters.query);

  /* ——— agent lookup (owner rows on cards + detail) ——— */
  const agentById = useMemo(() => {
    const map = new Map<string, OsAgent>();
    for (const a of data.agents) map.set(a.id, a);
    return map;
  }, [data.agents]);

  /* ——— frameworks actually in the registry — keeps the select honest ——— */
  const frameworksInUse = useMemo(() => {
    const set = new Set<AppFramework>();
    for (const app of data.apps) set.add(app.framework);
    return set;
  }, [data.apps]);

  /* ——— the filtered window ——— */
  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = data.apps.filter((app) => {
      if (filters.status !== "all" && app.status !== filters.status) return false;
      if (filters.framework !== "all" && app.framework !== filters.framework) return false;
      if (q) {
        const agent = agentById.get(app.agentId);
        const haystack = [
          app.name,
          app.description,
          app.url,
          app.repoPath,
          frameworkLabel(app.framework),
          agent?.name ?? "",
          agent?.slug ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    switch (filters.sort) {
      case "deployed":
        return list.sort((a, b) => b.deployedAt.localeCompare(a.deployedAt));
      case "requests":
        return list.sort((a, b) => b.requestsLast7d - a.requestsLast7d);
      case "name":
      default:
        return list.sort((a, b) => a.name.localeCompare(b.name));
    }
  }, [data.apps, deferredQuery, filters.status, filters.framework, filters.sort, agentById]);

  /* ——— header meta — computed from boot data, never hardcoded ——— */
  const meta = useMemo(() => {
    let running = 0;
    let building = 0;
    let requests7d = 0;
    for (const app of data.apps) {
      if (app.status === "running") running += 1;
      if (app.status === "building") building += 1;
      requests7d += app.requestsLast7d;
    }
    return { running, building, requests7d, total: data.apps.length };
  }, [data.apps]);

  /* ——— new app — a session, not a form ——— */
  const newApp = () => {
    toast("New apps start as a session", {
      description: "Describe what to build in a session; it lands in review as a change request before anything hosts.",
    });
    requestNewSession();
  };

  /* ——— detail routing ——— */
  const activeApp: OsApp | undefined = useMemo(
    () => (activeAppId ? data.apps.find((a) => a.id === activeAppId) : undefined),
    [activeAppId, data.apps],
  );

  /* ——— the registry view (no app focused) ——— */
  if (!activeApp) {
    const noApps = appsLoaded && data.apps.length === 0;
    const noMatches = appsLoaded && data.apps.length > 0 && filtered.length === 0;

    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="shrink-0">
          <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
            <PageHeader
              title="Apps"
              subtitle="Apps your agents built for you."
              meta={meta.total === 0 ? undefined : (
                <>
                  <MetaItem>
                    <span aria-hidden className="os-status-pulse size-1.5 rounded-full bg-ring" />
                    <span className="text-foreground/80">{meta.running}</span> running
                  </MetaItem>
                  <MetaItem>
                    <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/50" />
                    {meta.building} building
                  </MetaItem>
                  <MetaItem>
                    <Activity className="size-3 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
                    {formatNumber(meta.requests7d)} requests · 7d
                  </MetaItem>
                </>
              )}
              actions={
                <button
                  type="button"
                  onClick={newApp}
                  className={cn(
                    "inline-flex h-9 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground",
                    "transition duration-200 ease-out hover:bg-ring/90 active:scale-[0.97]",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  )}
                >
                  <Plus className="size-3.5" strokeWidth={1.7} aria-hidden />
                  New app
                </button>
              }
            />

            {!noApps && (
              <div className="mt-4">
                <AppsToolbar
                  filters={filters}
                  onChange={patchFilters}
                  onReset={resetFilters}
                  frameworksInUse={frameworksInUse}
                />
              </div>
            )}

            {meta.total > 0 && filtered.length !== meta.total && (
              <p className="mt-3.5 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
                Showing {filtered.length} of {meta.total}
              </p>
            )}
          </div>
        </div>

        <PageScroll>
          <PageBody className="pt-3.5 pb-10">
            {!appsLoaded && data.apps.length === 0 ? (
              /* a genuine first load: the shape of what is coming. A refresh keeps the registry on screen. */
              <PageSkeleton kind="cards" label="Loading apps" />
            ) : noApps ? (
              <StartHere
                title="No apps yet"
                description="Small tools your agents build for you. Say what you need and one appears here."
                starters={STARTERS}
              />
            ) : noMatches ? (
              <EmptyState
                icon={SearchX}
                title="No apps match"
                description="The current filters narrow the registry to zero. Loosen a filter or reset the window."
                className="py-10"
                action={
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-3.5 text-[length:var(--t-12)] font-medium text-foreground transition duration-200 ease-out hover:bg-accent/60 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    Reset filters
                  </button>
                }
              />
            ) : (
              <div role="list" aria-label="App registry">
                <Grid cols={3}>
                  {filtered.map((app) => (
                    <div role="listitem" key={app.id} className="min-w-0">
                      <AppCard app={app} agent={agentById.get(app.agentId)} />
                    </div>
                  ))}
                </Grid>
              </div>
            )}
          </PageBody>
        </PageScroll>
      </div>
    );
  }

  /* ——— the detail view (an app focused) ———
     activeApp exists only when the registry already holds it, so the detail
     is painted from real data even while the domain rehydrates: a refresh
     never blanks it for a loader. */
  return (
    <PageScroll>
      <PageBody className="pb-10">
        <AppDetail
          app={activeApp}
          agent={agentById.get(activeApp.agentId)}
          changeRequests={data.changeRequests}
          agentById={agentById}
        />
      </PageBody>
    </PageScroll>
  );
}

export default AppsModule;
