"use client";

/* ============================================================================
   SETTINGS · EXTENSIONS — MCP servers, plugins and skills in one place
   ----------------------------------------------------------------------------
   A read-only index over the three extension surfaces this workspace already
   owns; managing stays where it lives today (a row opens its home section):

     · MCPs    the same settings list Connections manages (useSettings →
               getSettings().mcpServers), with the live status listMcp()
               reports merged in when the bridge answers — the same merge
               the session extensions menu makes. McpServerConfig carries
               no scope/project field, so no per-project grouping is claimed.
     · Plugins marketplaceCatalog() entries the main process has marked
               installed — the catalog's own `installed` flag, nothing
               inferred. With none installed this is an honest empty state.
     · Skills  listSkills() bridge results (SkillSummary), ranked bundled
               core first exactly like the composer's modes menu. Every
               listed skill is available to load, so every dot is green.
   ============================================================================ */

import { useCallback, useEffect, useMemo, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { ChevronRight, Plug, Puzzle, Search, Wrench } from "@/components/ui/icons";
import { toast } from "@/lib/orbit-toast";
import { Switch } from "@/components/ui/switch";
import type { McpServerConfig, McpServerStatus, SkillSummary } from "@shared/types";
import { EmptyState } from "@/components/os/primitives";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { rovingTabKeyDown } from "@/lib/roving-tabs";
import { ConfirmDialog, GhostButton, InfoChip, PanelCard, PrimaryButton, TabIntro } from "./shared";
import { useSettings } from "./use-settings";
import { McpServerDialog } from "./mcp-server-dialog";

type ExtensionsSubTab = "mcps" | "plugins" | "skills";

const SUB_TABS: { id: ExtensionsSubTab; label: string; icon: typeof Plug }[] = [
  { id: "mcps", label: "MCPs", icon: Plug },
  { id: "plugins", label: "Plugins", icon: Puzzle },
  { id: "skills", label: "Skills", icon: Wrench },
];

/** The desktop bridge, or a plain refusal the action handlers can show. */
function bridge(): NonNullable<typeof window.selfimpulse> {
  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  if (!api) throw new Error("The desktop bridge is unavailable in this window.");
  return api;
}

/** One installed marketplace plugin, narrowed from the catalog's rows. */
interface InstalledPlugin {
  slug: string;
  name: string;
  description: string;
}

function installedPlugins(catalog: unknown[]): InstalledPlugin[] {
  const out: InstalledPlugin[] = [];
  for (const entry of catalog) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    /* Only rows the main process itself marked installed — an uninstalled
       catalog entry is a marketplace listing, not an installed plugin. */
    if (rec.installed !== true) continue;
    const slug = typeof rec.slug === "string" && rec.slug.trim() ? rec.slug : "";
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name
        : slug || "Plugin";
    const description =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description
        : typeof rec.tagline === "string"
          ? rec.tagline
          : "";
    out.push({ slug: slug || name, name, description });
  }
  return out;
}

/* The composer's modes-menu ranking (home/composer-controls): the app's own
   bundled skills lead, transplanted si-* bundles follow, then local skills,
   then installed ones; alphabetical within a rank. */
function skillRank(skill: SkillSummary): number {
  return skill.source === "bundled"
    ? skill.id.startsWith("si-")
      ? 1
      : 0
    : skill.source === "local"
      ? 2
      : 3;
}

function skillSourceTag(skill: SkillSummary): string {
  return skill.source === "bundled"
    ? "Built-in"
    : skill.source === "local"
      ? "Yours"
      : "Installed";
}

interface McpRowStatus {
  dotClass: string;
  label: string;
  labelClass: string;
}

/* Live status wins when listMcp answered; otherwise the saved config's own
   enabled flag decides, exactly as Connections presents it. */
function mcpRowStatus(
  server: McpServerConfig,
  statuses: Map<string, McpServerStatus>,
): McpRowStatus {
  const live = statuses.get(server.id);
  if (live?.status === "ready") {
    return { dotClass: "bg-success", label: "Connected", labelClass: "text-success" };
  }
  if (live?.status === "error") {
    return { dotClass: "bg-destructive", label: "Error", labelClass: "text-destructive" };
  }
  if (live?.status === "starting") {
    return {
      dotClass: "bg-warning animate-pulse",
      label: "Starting",
      labelClass: "text-muted-foreground",
    };
  }
  if (live?.status === "stopped") {
    return {
      dotClass: "bg-muted-foreground/50",
      label: server.enabled ? "Disconnected" : "Paused",
      labelClass: "text-muted-foreground",
    };
  }
  return server.enabled
    ? { dotClass: "bg-success", label: "Enabled", labelClass: "text-success" }
    : { dotClass: "bg-muted-foreground/50", label: "Paused", labelClass: "text-muted-foreground" };
}

export function ExtensionsTab() {
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const [subTab, setSubTab] = useState<ExtensionsSubTab>("mcps");
  const [query, setQuery] = useState("");

  /* ——— MCPs: the settings manifest plus the live status list. This section
         is the MCP management surface: add, edit, pause, restart, remove. ——— */
  const { settings, loading: settingsLoading, error: settingsError, reload } = useSettings();
  const [mcpStatuses, setMcpStatuses] = useState<Map<string, McpServerStatus>>(new Map());
  const [mcpDialog, setMcpDialog] = useState<{ server: McpServerConfig | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadMcpStatuses = useCallback(async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    try {
      const list = await api?.listMcp?.();
      if (Array.isArray(list)) {
        setMcpStatuses(new Map(list.map((status) => [status.id, status])));
      }
    } catch {
      /* No live status: rows fall back to the saved enabled flag. */
    }
  }, []);

  /* one write path for enable/pause, edit, restart and remove */
  const act = useCallback(
    async (key: string, action: () => Promise<unknown>, done: string) => {
      setBusyId(key);
      try {
        await action();
        toast(done);
        await reload();
        await loadMcpStatuses();
      } catch (err) {
        toast.error("That MCP change did not take", {
          description: err instanceof Error ? err.message : "the desktop app refused it",
        });
      } finally {
        setBusyId(null);
      }
    },
    [loadMcpStatuses, reload],
  );

  /* ——— Skills & Plugins: one lazy bridge read each, on mount ——— */
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [plugins, setPlugins] = useState<InstalledPlugin[] | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let active = true;
    const api = window.selfimpulse;

    void loadMcpStatuses();

    void api
      ?.listSkills?.()
      .then(
        (list) => {
          if (active) setSkills(Array.isArray(list) ? list : []);
        },
        () => {
          if (active) setSkills([]);
        },
      );

    void api
      ?.marketplaceCatalog?.()
      .then(
        (catalog) => {
          if (active) setPlugins(installedPlugins(Array.isArray(catalog) ? catalog : []));
        },
        () => {
          if (active) setPlugins([]);
        },
      );

    return () => {
      active = false;
    };
  }, [loadMcpStatuses]);

  const sortedSkills = useMemo(
    () =>
      [...(skills ?? [])].sort(
        (a, b) => skillRank(a) - skillRank(b) || a.name.localeCompare(b.name),
      ),
    [skills],
  );

  const mcpServers = useMemo(() => settings?.mcpServers ?? [], [settings]);

  /* one search box filters whichever sub-tab is open, over exactly the
     fields each row shows */
  const q = query.trim().toLowerCase();
  const filteredMcps = useMemo(
    () =>
      q
        ? mcpServers.filter(
            (server) =>
              server.name.toLowerCase().includes(q) ||
              (server.url ?? "").toLowerCase().includes(q) ||
              [server.command, ...server.args].join(" ").toLowerCase().includes(q),
          )
        : mcpServers,
    [mcpServers, q],
  );
  const filteredPlugins = useMemo(
    () =>
      q
        ? (plugins ?? []).filter(
            (plugin) =>
              plugin.name.toLowerCase().includes(q) ||
              plugin.slug.toLowerCase().includes(q) ||
              plugin.description.toLowerCase().includes(q),
          )
        : (plugins ?? []),
    [plugins, q],
  );
  const filteredSkills = useMemo(
    () =>
      q
        ? sortedSkills.filter(
            (skill) =>
              skill.name.toLowerCase().includes(q) ||
              (skill.description ?? "").toLowerCase().includes(q),
          )
        : sortedSkills,
    [sortedSkills, q],
  );

  const counts: Record<ExtensionsSubTab, number | null> = {
    mcps: settings ? mcpServers.length : null,
    plugins: plugins ? plugins.length : null,
    skills: skills ? sortedSkills.length : null,
  };
  const matchingCount =
    subTab === "mcps"
      ? filteredMcps.length
      : subTab === "plugins"
        ? filteredPlugins.length
        : filteredSkills.length;

  return (
    <div className="space-y-5">
      <TabIntro
        title="Extensions"
        description="MCP servers, plugins and skills in one place. Each row opens the section that manages it."
      />

      {/* ————————————————— header: sub-tabs + search — the reference's
          tab row with the search box riding the same line ————————————————— */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Extensions" className="flex flex-wrap gap-1.5">
          {SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            const count = counts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`extensions-tab-${tab.id}`}
                aria-selected={active}
                aria-controls={`extensions-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                onKeyDown={rovingTabKeyDown}
                onClick={() => setSubTab(tab.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border px-3 py-1.5 text-[length:var(--t-13)] font-medium transition-colors duration-150",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  active
                    ? "border-ring/25 bg-ring/10 text-foreground"
                    : "border-border/60 bg-secondary/40 text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                )}
              >
                <Icon className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                {tab.label}
                {count !== null && (
                  <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="relative min-w-48 flex-1 sm:max-w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.8}
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search names, descriptions…"
            aria-label="Search extensions"
            className="h-8 w-full rounded-[var(--shape-control)] border border-border/60 bg-secondary/40 pl-8 pr-3 text-[length:var(--t-12)] text-foreground placeholder:text-muted-foreground focus-visible:border-ring/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </div>
      </div>

      {/* ————————————————— discovery intro: what this sub-tab holds,
          the counts, and the way into its managing page ————————————————— */}
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-border/60 bg-secondary/20 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">
            Discovery{" "}
            <span className="text-muted-foreground">
              · {SUB_TABS.find((tab) => tab.id === subTab)?.label}
            </span>
          </p>
          <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
            {subTab === "mcps"
              ? "Model Context Protocol servers saved in this workspace."
              : subTab === "plugins"
                ? "Marketplace plugins installed on this device."
                : "SKILL.md procedures available to load in this workspace."}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <InfoChip>{counts[subTab] ?? "–"} total</InfoChip>
          <InfoChip>{q ? `${matchingCount} matching` : "no filter"}</InfoChip>
        </div>
      </div>

      {/* ————————————————— MCPs: the management surface ————————————————— */}
      {subTab === "mcps" && (
        <div role="tabpanel" id="extensions-panel-mcps" aria-labelledby="extensions-tab-mcps">
          <PanelCard
            title="MCP servers"
            description="The servers saved in this workspace, with live status where the desktop bridge reports it. Add, edit, pause, restart or remove one here; credentials stay sealed in the main process."
            actions={
              <PrimaryButton
                onClick={() => setMcpDialog({ server: null })}
                disabled={!settings}
              >
                Add server
              </PrimaryButton>
            }
          >
            {settingsError && (
              <p className="mb-3 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
                Could not read settings: {settingsError}
              </p>
            )}
            {!settings ? (
              <EmptyState
                icon={Plug}
                title={settingsLoading ? "Reading servers…" : "Settings unavailable"}
                description={settingsLoading ? undefined : "The desktop bridge did not answer."}
                className="py-8"
              />
            ) : filteredMcps.length === 0 ? (
              <EmptyState
                icon={Plug}
                title={q ? "No server matches the search" : "No MCP servers configured"}
                description={
                  q
                    ? `Nothing saved matches “${query.trim()}”. Clear the search to see all ${mcpServers.length}.`
                    : "Add a stdio command or a remote URL with “Add server”. Only servers saved in settings are listed here."
                }
                className="py-8"
                actionLabel={q ? "Clear search" : undefined}
                onAction={q ? () => setQuery("") : undefined}
              />
            ) : (
              <div className="divide-y divide-border">
                {filteredMcps.map((server) => {
                  const status = mcpRowStatus(server, mcpStatuses);
                  const live = mcpStatuses.get(server.id);
                  const remote = server.transport === "http" || server.transport === "sse";
                  const commandLine = remote
                    ? (server.url ?? "no URL")
                    : [server.command, ...server.args].join(" ");
                  const busy =
                    busyId === `toggle:${server.id}` ||
                    busyId === `restart:${server.id}` ||
                    busyId === `remove:${server.id}`;
                  return (
                    <div
                      key={server.id}
                      className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center"
                    >
                      <span
                        className={cn("size-2 shrink-0 rounded-full", status.dotClass)}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                            {server.name}
                          </span>
                          <InfoChip>{server.transport ?? "stdio"}</InfoChip>
                          {server.preset && (
                            <InfoChip className="capitalize">{server.preset}</InfoChip>
                          )}
                          {!server.enabled && <InfoChip>paused</InfoChip>}
                        </span>
                        {status.label === "Error" && live?.error ? (
                          <span
                            className="mt-0.5 block truncate text-[length:var(--t-11)] text-destructive"
                            title={live.error}
                          >
                            {live.error}
                          </span>
                        ) : (
                          <span
                            className="mt-0.5 block truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
                            title={commandLine}
                          >
                            {commandLine}
                          </span>
                        )}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 text-[length:var(--t-12)] font-medium",
                          status.labelClass,
                        )}
                      >
                        {status.label}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Switch
                          aria-label={`${server.enabled ? "Pause" : "Enable"} ${server.name}`}
                          checked={server.enabled}
                          disabled={busy || busyId !== null}
                          onCheckedChange={(enabled) =>
                            void act(
                              `toggle:${server.id}`,
                              () => bridge().upsertMcp({ ...server, enabled }),
                              enabled ? `${server.name} enabled` : `${server.name} paused`,
                            )
                          }
                        />
                        <GhostButton
                          className="h-7 px-2 text-[length:var(--t-12)]"
                          disabled={busy || busyId !== null}
                          onClick={() => setMcpDialog({ server })}
                        >
                          Edit
                        </GhostButton>
                        <GhostButton
                          className="h-7 px-2 text-[length:var(--t-12)]"
                          disabled={busy || busyId !== null}
                          onClick={() =>
                            void act(
                              `restart:${server.id}`,
                              () => bridge().restartMcp(server.id),
                              `${server.name} restarted`,
                            )
                          }
                        >
                          Restart
                        </GhostButton>
                        <ConfirmDialog
                          trigger={
                            <GhostButton
                              tone="danger"
                              className="h-7 px-2 text-[length:var(--t-12)]"
                              disabled={busy || busyId !== null}
                            >
                              Remove
                            </GhostButton>
                          }
                          title={`Remove ${server.name}?`}
                          description="The server entry is deleted from settings and disconnected; its tools leave the catalog. Installed files stay on disk."
                          confirmLabel="Remove server"
                          onConfirm={() =>
                            void act(
                              `remove:${server.id}`,
                              () => bridge().removeMcp(server.id),
                              `${server.name} removed`,
                            )
                          }
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </PanelCard>
        </div>
      )}

      {mcpDialog && (
        <McpServerDialog
          server={mcpDialog.server}
          onClose={() => setMcpDialog(null)}
          onSaved={() => {
            void reload();
            void loadMcpStatuses();
          }}
        />
      )}

      {/* ————————————————— Plugins ————————————————— */}
      {subTab === "plugins" && (
        <div role="tabpanel" id="extensions-panel-plugins" aria-labelledby="extensions-tab-plugins">
          <PanelCard
            title="Plugins"
            description="Marketplace plugins the main process marks installed on this device. Catalog listings that are not installed stay in the marketplace."
          >
            {plugins === null ? (
              <div className="flex items-center justify-center py-10">
                <OsLoader label="Reading plugins" />
              </div>
            ) : filteredPlugins.length === 0 ? (
              <EmptyState
                icon={Puzzle}
                title={q ? "No plugin matches the search" : "No plugins installed"}
                description={
                  q
                    ? `Nothing installed matches “${query.trim()}”.`
                    : "No plugins installed — craft apps and connectors live under Connections and Skills."
                }
                className="py-8"
              />
            ) : (
              <div className="divide-y divide-border">
                {filteredPlugins.map((plugin) => (
                  <div
                    key={plugin.slug}
                    className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
                        {plugin.name}
                      </span>
                      {plugin.description && (
                        <span
                          className="mt-0.5 block truncate text-[length:var(--t-12)] text-muted-foreground"
                          title={plugin.description}
                        >
                          {plugin.description}
                        </span>
                      )}
                    </span>
                    <InfoChip>Installed</InfoChip>
                    <span className="shrink-0 text-[length:var(--t-12)] font-medium text-success">
                      Installed
                    </span>
                  </div>
                ))}
              </div>
            )}
          </PanelCard>
        </div>
      )}

      {/* ————————————————— Skills ————————————————— */}
      {subTab === "skills" && (
        <div role="tabpanel" id="extensions-panel-skills" aria-labelledby="extensions-tab-skills">
          <PanelCard
            title="Skills"
            description="Every skill the bridge lists, bundled core first. Open a row to manage it in Skills."
          >
            {skills === null ? (
              <div className="flex items-center justify-center py-10">
                <OsLoader label="Reading skills" />
              </div>
            ) : filteredSkills.length === 0 ? (
              <EmptyState
                icon={Wrench}
                title={q ? "No skill matches the search" : "No skills available"}
                description={
                  q
                    ? `Nothing available matches “${query.trim()}”.`
                    : "Skills are SKILL.md procedures in the bundled library or in this workspace. Add one there and it appears here."
                }
                className="py-8"
                actionLabel={q ? undefined : "Open Skills"}
                onAction={q ? undefined : () => setSettingsTab("skills")}
              />
            ) : (
              <div className="divide-y divide-border">
                {filteredSkills.map((skill) => (
                  <button
                    key={skill.id}
                    type="button"
                    onClick={() => setSettingsTab("skills")}
                    aria-label={`${skill.name} — Available. Open Skills.`}
                    className="flex w-full items-center gap-3 py-2.5 text-left transition-colors duration-150 first:pt-0 last:pb-0 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                          {skill.name}
                        </span>
                        <InfoChip>{skillSourceTag(skill)}</InfoChip>
                      </span>
                      {skill.description && (
                        <span
                          className="mt-0.5 block truncate text-[length:var(--t-12)] text-muted-foreground"
                          title={skill.description}
                        >
                          {skill.description}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-[length:var(--t-12)] font-medium text-success">
                      Available
                    </span>
                    <ChevronRight
                      className="size-3.5 shrink-0 text-muted-foreground/70"
                      strokeWidth={1.8}
                      aria-hidden
                    />
                  </button>
                ))}
              </div>
            )}
          </PanelCard>
        </div>
      )}
    </div>
  );
}
