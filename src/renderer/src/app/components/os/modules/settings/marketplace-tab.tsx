"use client";

/* ============================================================================
   SETTINGS · MARKETPLACE — ready-made agents, installed in one click
   ----------------------------------------------------------------------------
   The catalog arrives from the main process over the marketplaceAgents
   bridge: every card is one pre-built role with its department, playbook and
   KPI counts. Search is local; install is a real write, so the button holds
   an in-flight state until the bridge answers and the installed badge flips
   only on success. A build without the bridge says so instead of pretending.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import type {
  MarketplaceAgentInstallResult,
  MarketplaceAgentView,
} from "@shared/marketplaceAgents";
import { Loader2, Package, RefreshCw, Search, SearchX, X } from "@/components/ui/icons";
import { EmptyState } from "@/components/os/primitives";
import { QuietLoader } from "@/components/loaders/os-loader";
import { GhostButton, InfoChip, SettingRow, StatusPill } from "./shared";

/* The bridge is optional: while the preload does not expose it (or a build
   never ships it), this tab still renders and says so honestly. */
interface MarketplaceAgentsBridge {
  list?: () => Promise<MarketplaceAgentView[]>;
  install?: (id: string) => Promise<MarketplaceAgentInstallResult>;
}

function marketplaceBridge(): MarketplaceAgentsBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse as unknown as
    | { marketplaceAgents?: MarketplaceAgentsBridge }
    | undefined;
  return api?.marketplaceAgents;
}

type CatalogState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; agents: MarketplaceAgentView[] };

/** The tags a card still needs to state: the department already has its chip,
 *  so a tag that merely repeats it is dropped instead of saying it twice. */
export function cardTags(
  agent: Pick<MarketplaceAgentView, "department" | "tags">,
): string[] {
  const department = agent.department.trim().toLowerCase();
  return agent.tags.filter((tag) => tag.trim().toLowerCase() !== department);
}

export function MarketplaceTab() {
  const [state, setState] = useState<CatalogState>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [installingIds, setInstallingIds] = useState<string[]>([]);
  const [installError, setInstallError] = useState<{ id: string; message: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const load = useCallback(async () => {
    const bridge = marketplaceBridge();
    if (typeof bridge?.list !== "function") {
      setState({ kind: "unavailable" });
      return;
    }
    setState({ kind: "loading" });
    try {
      const agents = await bridge.list();
      setState({ kind: "ready", agents: Array.isArray(agents) ? agents : [] });
    } catch (err) {
      setState({
        kind: "error",
        message: err instanceof Error ? err.message : "the marketplace did not answer",
      });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const install = async (agent: MarketplaceAgentView) => {
    const bridge = marketplaceBridge();
    if (installingIds.includes(agent.id)) return;
    if (!bridge?.install) {
      setInstallError({ id: agent.id, message: "Installing isn't available in this build." });
      setAnnouncement("Installing isn't available in this build.");
      return;
    }
    setInstallingIds((ids) => [...ids, agent.id]);
    setInstallError(null);
    setAnnouncement(`Installing ${agent.name}…`);
    try {
      const result = await bridge.install(agent.id);
      const installedId = result?.agentId ?? agent.id;
      setState((prev) =>
        prev.kind === "ready"
          ? {
              kind: "ready",
              agents: prev.agents.map((entry) =>
                entry.id === installedId || entry.id === agent.id
                  ? { ...entry, installed: true }
                  : entry,
              ),
            }
          : prev,
      );
      setAnnouncement(`${agent.name} installed.`);
    } catch (err) {
      setInstallError({
        id: agent.id,
        message: err instanceof Error ? err.message : "the install did not complete",
      });
      setAnnouncement(`Could not install ${agent.name}.`);
    } finally {
      setInstallingIds((ids) => ids.filter((id) => id !== agent.id));
    }
  };

  const agents = state.kind === "ready" ? state.agents : [];
  const q = query.trim().toLowerCase();
  const filtered = q
    ? agents.filter((agent) =>
        [agent.name, agent.title, agent.department, ...agent.tags]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : agents;

  return (
    <div className="space-y-5">
      {/* install and load feedback for assistive tech */}
      <p role="status" className="sr-only">
        {announcement}
      </p>

      {state.kind === "loading" ? (
        <QuietLoader label="Loading ready-made agents" className="rounded-xl border border-border/50 bg-card/50 py-10" />
      ) : state.kind === "unavailable" ? (
        <div className="rounded-xl border border-dashed border-border/60 bg-card/40 px-4 py-5">
          <p className="flex items-center gap-2 text-[length:var(--t-13)] font-medium text-foreground">
            <Package className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
            The marketplace isn't available in this build.
          </p>
          <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            Ready-made agents are installed by the desktop app; this window has no bridge for them.
          </p>
        </div>
      ) : state.kind === "error" ? (
        <div className="rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3">
          <p className="text-[length:var(--t-12)] leading-relaxed text-destructive">
            Could not load ready-made agents: {state.message}
          </p>
          <GhostButton icon={RefreshCw} className="mt-2.5" onClick={() => void load()}>
            Retry
          </GhostButton>
        </div>
      ) : (
        <>
          {agents.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1 sm:max-w-[320px]">
                <label htmlFor="marketplace-search" className="sr-only">
                  Search ready-made agents
                </label>
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
                  strokeWidth={1.8}
                  aria-hidden
                />
                <input
                  id="marketplace-search"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => event.key === "Escape" && setQuery("")}
                  placeholder="Search by name, team, or tag"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-8 w-full rounded-lg border border-border bg-secondary/50 pl-8 pr-8 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setQuery("")}
                    className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <X className="size-3" strokeWidth={2} aria-hidden />
                  </button>
                )}
              </div>
              <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {filtered.length} of {agents.length}
              </span>
            </div>
          )}

          {agents.length === 0 ? (
            <div className="rounded-xl border border-border/50 bg-card/50">
              <EmptyState
                icon={Package}
                title="No ready-made agents yet"
                description="The catalog is empty. When role packs ship with the desktop app, they appear here ready to install."
              />
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-xl border border-border/50 bg-card/50">
              <EmptyState
                icon={SearchX}
                title="No agents match"
                description="Try a name, a team, or a tag."
                actionLabel="Show all agents"
                onAction={() => setQuery("")}
              />
            </div>
          ) : (
            <ul
              aria-label="Ready-made agents"
              className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/50 bg-card/50"
            >
              {filtered.map((agent) => {
                const installing = installingIds.includes(agent.id);
                const tags = cardTags(agent);
                return (
                  <li key={agent.id}>
                    <SettingRow title={
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span aria-hidden className="flex size-6 items-center justify-center rounded-full bg-accent text-[length:var(--t-11)] font-semibold text-foreground">{(agent.title || agent.name).slice(0, 1).toUpperCase()}</span><span className="truncate">{agent.title}</span>
                          <span className="truncate text-[length:var(--t-12)] font-normal text-muted-foreground">
                            {agent.name}
                          </span>
                          <InfoChip>{agent.department}</InfoChip>
                          {agent.installed && <StatusPill tone="success">Installed</StatusPill>}
                        </span>
                      }
                      description={
                        <span className="block">
                          <span className="block">{agent.description}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground/80">
                            <span>{agent.playbooks} playbooks</span>
                            <span aria-hidden>·</span>
                            <span>{agent.kpis} KPIs</span>
                            {tags.length > 0 && (
                              <>
                                <span aria-hidden>·</span>
                                <span className="truncate" title={tags.join(", ")}>
                                  {tags.join(", ")}
                                </span>
                              </>
                            )}
                          </span>
                          {installError?.id === agent.id && (
                            <span className="mt-1 block text-[length:var(--t-11)] leading-relaxed text-destructive">
                              {installError.message}
                            </span>
                          )}
                        </span>
                      }
                      control={
                        agent.installed ? undefined : (
                          <GhostButton
                            aria-label={`Install ${agent.name}`}
                            aria-busy={installing || undefined}
                            disabled={installing}
                            onClick={() => void install(agent)}
                          >
                            {installing ? (
                              <>
                                <Loader2
                                  className="size-3.5 animate-spin motion-reduce:animate-none"
                                  strokeWidth={1.8}
                                  aria-hidden
                                />
                                Installing…
                              </>
                            ) : (
                              "Install"
                            )}
                          </GhostButton>
                        )
                      }
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
