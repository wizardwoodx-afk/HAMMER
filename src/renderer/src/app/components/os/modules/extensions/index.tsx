"use client";

/* ============================================================================
   EXTENSIONS module — the full-page discovery surface
   ----------------------------------------------------------------------------
   Modeled on the reference layout, wired only to this workspace's real
   bridges (see model.ts for the normalized shapes):

     · Plugins    marketplaceCatalog() rows; "+ Install" calls the real
                  marketplaceInstall(slug) bridge for plugins that declare
                  no authorization. Plugins whose apps require credentials
                  show an honest "Authorization needed" chip — no renderer
                  surface collects plugin credentials today, so there is no
                  fake install to offer. Installed rows show "✓ Installed".
     · Skills     listSkills() — every listed skill is present, so every
                  card carries "✓ Installed". (skillsHubInstall exists for
                  the hub catalog, which is not this page's dataset.)
     · Connectors boot toolkits (useBootData) merged with the MCP servers
                  saved in settings (getSettings().mcpServers + listMcp()
                  live status). Connect actions open the Connectors module,
                  where the real connect flow lives; MCP rows open
                  Settings → Extensions → MCPs, which manages the servers.

   The left rail's counts come from those same datasets: plugins/skills/
   connectors count the rows the user actually has (mine), IM counts the
   settings channels, Agent/Agent teams count the boot roster/departments,
   Hooks count the lifecycle hooks service's records.
   ============================================================================ */

import { PageTitle } from "@/components/os/primitives/page-title";
import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { LiveWord } from "@/components/loaders/fade-glow-text";
import { RingLoader } from "@/components/loaders/ring-loader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import {
  BadgeCheck,
  Bot,
  Cable,
  Check,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  Lock,
  MessagesSquare,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  SearchX,
  Users,
  Webhook,
  Wrench,
  X,
  type LucideIcon,
  BarChart3,
  CalendarDays,
  Code2,
  FileText,
  FolderOpen,
  Lightbulb,
  Mail,
  Palette,
  Zap,
} from "@/components/ui/icons";
import type { McpServerConfig, McpServerStatus, SkillSummary } from "@shared/types";
import { AppLogo } from "@/components/ui/app-logos";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { useSelfImpulse, type SettingsTab } from "@/lib/stores/os-store";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { refreshConnectors } from "@/lib/api/os-bridge";
import { useTeammates } from "../agents/teammates";
import { cn } from "@/lib/utils";
import {
  deriveCategories,
  discoverySubtitle,
  filterItems,
  mineCount,
  normalizeConnectors,
  normalizePlugins,
  normalizeSkills,
  recentInstalled,
  sectionize,
  type ExtChip,
  type ExtItem,
  type ExtKind,
} from "./model";
import { MarketspacePane } from "./marketspace-pane";
import { ConfirmDialog } from "../../shared/vocab";

/* ————————————————————————————————————————————————————————
   Bridge surface (the same reads the settings Extensions tab makes)
   ———————————————————————————————————————————————————————— */

interface ExtBridge {
  listSkills?: () => Promise<SkillSummary[]>;
  marketplaceCatalog?: () => Promise<unknown[]>;
  marketplaceInstall?: (slug: string) => Promise<boolean>;
  marketplaceUninstall?: (slug: string) => Promise<boolean>;
  getSettings?: () => Promise<{ mcpServers?: McpServerConfig[]; channels?: unknown[] }>;
  listMcp?: () => Promise<McpServerStatus[]>;
  agentSystems?: { hooksList?: () => Promise<unknown[]> };
}

type ExtTab = ExtKind | "marketspace";

function extBridge(): ExtBridge {
  if (typeof window === "undefined") return {};
  return (window.selfimpulse ?? {}) as ExtBridge;
}

/* ————————————————————————————————————————————————————————
   Kind chrome
   ———————————————————————————————————————————————————————— */

interface KindMeta {
  id: ExtTab;
  label: string;
  icon: LucideIcon;
  /** Colored hero word class. */
  accentClass: string;
  addLabel: string;
}

const KINDS: KindMeta[] = [
  { id: "plugins", label: "Plugins", icon: Puzzle, accentClass: "text-violet-600 dark:text-violet-300", addLabel: "+ Add Plugins" },
  { id: "skills", label: "Skills", icon: Wrench, accentClass: "text-amber-600 dark:text-amber-300", addLabel: "+ Add Skills" },
  { id: "connectors", label: "Connected apps", icon: Cable, accentClass: "text-foreground", addLabel: "+ Add Connector" },
  { id: "marketspace", label: "Design systems", icon: Palette, accentClass: "text-emerald-600 dark:text-emerald-300", addLabel: "+ New design system" },
];

const KIND_BY_ID: Record<ExtTab, KindMeta> = {
  plugins: KINDS[0]!,
  skills: KINDS[1]!,
  connectors: KINDS[2]!,
  marketspace: KINDS[3]!,
};

/* What a thing is for, drawn where it has no mark of its own. */
const CATEGORY_MARKS: Record<string, LucideIcon> = {
  Coding: Code2,
  Productivity: CalendarDays,
  Research: Search,
  Design: Palette,
  "Data Analytics": BarChart3,
  Automation: Zap,
};

/* Skills carry no category, so their own words decide. */
const SKILL_MARKS: [RegExp, LucideIcon][] = [
  [/mail|message/i, Mail],
  [/spreadsheet|table|financ/i, BarChart3],
  [/presentation|deck|design|color|theme|illustrat|visual/i, Palette],
  [/research|fact|search|market|source/i, Search],
  [/meeting|plan|focus/i, CalendarDays],
  [/code|stack|frontend|security/i, Code2],
  [/idea|perspective/i, Lightbulb],
  [/folder|file/i, FolderOpen],
];

function markOf(item: ExtItem): LucideIcon {
  if (item.kind === "skills") return SKILL_MARKS.find(([words]) => words.test(item.name))?.[1] ?? FileText;
  return CATEGORY_MARKS[item.categoryLabel ?? ""] ?? KIND_BY_ID[item.kind].icon;
}

const SECTION_PREVIEW = 4;

/* ————————————————————————————————————————————————————————
   The module
   ———————————————————————————————————————————————————————— */

export function ExtensionsModule() {
  const setModule = useSelfImpulse((s) => s.setModule);
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const setAgentsTab = useSelfImpulse((s) => s.setAgentsTab);
  const setActiveConnectorId = useSelfImpulse((s) => s.setActiveConnectorId);
  const { connectors: bootConnectors, agents, departments } = useBootData();
  /* the live coworker registry beside the boot manifest: the Agents module
     reads the same snapshot, so the rail count matches what it can open */
  const { teammates } = useTeammates();
  const agentCount = useMemo(
    () => new Set([...agents.map((a) => a.id), ...teammates.map((t) => t.id)]).size,
    [agents, teammates],
  );
  const bootConnectorsReady = useOsBoot((s) => !!s.loaded.connectors);

  const [tab, setTab] = useState<ExtTab>("plugins");
  const [chip, setChip] = useState<ExtChip>("new");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const paneRef = useRef<HTMLDivElement | null>(null);

  /* ——— bridge datasets (null = not read yet) ——— */
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [catalog, setCatalog] = useState<unknown[] | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [mcpStatuses, setMcpStatuses] = useState<ReadonlyMap<string, McpServerStatus>>(new Map());
  const [channelsCount, setChannelsCount] = useState<number | null>(null);
  const [hooksCount, setHooksCount] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [uninstallingSlug, setUninstallingSlug] = useState<string | null>(null);
  /* a rejected read is UNKNOWN, not empty: it gets its own row and a retry,
     and the rail hides the count it could not verify */
  const [loadErrors, setLoadErrors] = useState<
    Partial<Record<"plugins" | "skills" | "connectors" | "channels" | "hooks", string>>
  >({});
  const bootDomainErrors = useOsBoot((s) => s.domainErrors);
  const reloadBoot = useOsBoot((s) => s.reload);

  const loadAll = useCallback(async (refreshBoot: boolean) => {
    const api = extBridge();
    const [skillList, catalogList, settingsRes, mcpList, hooksRes] = await Promise.allSettled([
      api.listSkills?.() ?? Promise.resolve([]),
      api.marketplaceCatalog?.() ?? Promise.resolve([]),
      api.getSettings?.() ?? Promise.resolve(undefined),
      api.listMcp?.() ?? Promise.resolve([]),
      api.agentSystems?.hooksList?.() ?? Promise.resolve([]),
    ]);
    const reasonOf = (result: PromiseSettledResult<unknown>): string =>
      result.status === "rejected"
        ? result.reason instanceof Error && result.reason.message
          ? result.reason.message
          : "the desktop bridge did not answer"
        : "";
    const errors: Partial<
      Record<"plugins" | "skills" | "connectors" | "channels" | "hooks", string>
    > = {};
    if (skillList.status === "rejected") errors.skills = reasonOf(skillList);
    if (catalogList.status === "rejected") errors.plugins = reasonOf(catalogList);
    if (settingsRes.status === "rejected") errors.channels = reasonOf(settingsRes);
    if (mcpList.status === "rejected") errors.connectors = reasonOf(mcpList);
    if (hooksRes.status === "rejected") errors.hooks = reasonOf(hooksRes);

    setSkills(skillList.status === "fulfilled" && Array.isArray(skillList.value) ? skillList.value : []);
    setCatalog(catalogList.status === "fulfilled" && Array.isArray(catalogList.value) ? catalogList.value : []);
    if (settingsRes.status === "fulfilled" && settingsRes.value) {
      setMcpServers(settingsRes.value.mcpServers ?? []);
      setChannelsCount(Array.isArray(settingsRes.value.channels) ? settingsRes.value.channels.length : 0);
    } else {
      setMcpServers([]);
      /* rejected or absent: the channel count is unknown, never 0 */
      setChannelsCount(null);
    }
    setMcpStatuses(
      mcpList.status === "fulfilled" && Array.isArray(mcpList.value)
        ? new Map(mcpList.value.map((status) => [status.id, status]))
        : new Map(),
    );
    setHooksCount(hooksRes.status === "fulfilled" && Array.isArray(hooksRes.value) ? hooksRes.value.length : null);

    if (refreshBoot) {
      try {
        const next = await refreshConnectors();
        if (next) useOsBoot.setState((s) => ({ data: { ...s.data, connectors: next } }));
      } catch (err) {
        errors.connectors =
          err instanceof Error && err.message ? err.message : "the connector registry did not answer";
      }
    }
    setLoadErrors(errors);
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  /* ——— normalized items per tab ——— */
  const pluginsItems = useMemo(() => normalizePlugins(catalog ?? []), [catalog]);
  const skillsItems = useMemo(() => normalizeSkills(skills ?? []), [skills]);
  const connectorsItems = useMemo(
    () => normalizeConnectors(bootConnectors, mcpServers, mcpStatuses),
    [bootConnectors, mcpServers, mcpStatuses],
  );
  const isMarketspace = tab === "marketspace";
  const items = useMemo<ExtItem[]>(
    () =>
      tab === "plugins"
        ? pluginsItems
        : tab === "skills"
          ? skillsItems
          : tab === "connectors"
            ? connectorsItems
            : [],
    [tab, pluginsItems, skillsItems, connectorsItems],
  );
  const categories = useMemo(() => deriveCategories(items), [items]);
  const queryFiltered = useMemo(() => filterItems(items, query, "all"), [items, query]);
  const sections = useMemo(() => sectionize(queryFiltered), [queryFiltered]);
  const flat = useMemo(() => filterItems(items, query, chip), [items, query, chip]);
  const featuredCount = useMemo(() => items.filter((i) => i.featured).length, [items]);

  const loading =
    tab === "plugins"
      ? catalog === null
      : tab === "skills"
        ? skills === null
        : tab === "connectors"
          ? !bootConnectorsReady
          : false;

  const recent = useMemo(
    () => recentInstalled([...pluginsItems, ...skillsItems, ...connectorsItems]),
    [pluginsItems, skillsItems, connectorsItems],
  );

  const kindMeta = KIND_BY_ID[tab];
  const installable = pluginsItems.some((i) => i.action.type === "install");

  /* the current tab's read failure: its own bridge read, or the boot read
     that feeds the same dataset (connectors/skills). A rejected read hides
     the rail count and replaces the empty state with an error row. */
  const bootErrorFor = (kind: ExtKind): string | undefined =>
    kind === "connectors"
      ? bootDomainErrors.connectors
      : kind === "skills"
        ? bootDomainErrors.skills
        : undefined;
  const activeError = tab === "marketspace" ? null : (loadErrors[tab] ?? bootErrorFor(tab) ?? null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadAll(true);
    } finally {
      setRefreshing(false);
    }
  }, [loadAll]);

  const retryActive = useCallback(() => {
    void refresh();
    if (tab !== "marketspace" && bootErrorFor(tab)) void reloadBoot();
    // bootErrorFor reads the current boot errors for this tab
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, reloadBoot, tab, bootDomainErrors]);

  /* ——— navigation helpers (every rail row lands on a real surface) ——— */
  const goSettings = useCallback(
    (settingsTab: SettingsTab) => {
      setSettingsTab(settingsTab);
      setModule("settings");
    },
    [setModule, setSettingsTab],
  );

  const switchTab = useCallback((next: ExtTab) => {
    setTab(next);
    setChip("new");
    setExpanded({});
    paneRef.current?.scrollTo({ top: 0 });
  }, []);

  const discover = useCallback(() => {
    setChip("new");
    setQuery("");
    setExpanded({});
    paneRef.current?.scrollTo({ top: 0 });
  }, []);

  /* ——— plugin install and uninstall, both through the real marketplace bridge ——— */
  const installPlugin = useCallback(
    async (item: ExtItem) => {
      if (item.action.type !== "install") return;
      const api = extBridge();
      if (typeof api.marketplaceInstall !== "function") {
        toast.error("Desktop bridge unavailable", {
          description: "Plugins are installed by the desktop app.",
        });
        return;
      }
      setBusySlug(item.action.slug);
      try {
        const ok = await api.marketplaceInstall(item.action.slug);
        if (ok === false) throw new Error("the marketplace declined the install");
        toast.success(`${item.name} installed`);
        await loadAll(false);
      } catch (err) {
        toast.error(`Could not install ${item.name}`, {
          description: err instanceof Error ? err.message : "the marketplace did not answer",
        });
      } finally {
        setBusySlug(null);
      }
    },
    [loadAll],
  );

  const uninstallPlugin = useCallback(
    async (item: ExtItem) => {
      const api = extBridge();
      if (typeof api.marketplaceUninstall !== "function") {
        toast.error("Desktop bridge unavailable", {
          description: "Plugins are uninstalled by the desktop app.",
        });
        return;
      }
      const slug = item.id.startsWith("plugin:") ? item.id.slice("plugin:".length) : item.id;
      setUninstallingSlug(slug);
      try {
        const ok = await api.marketplaceUninstall(slug);
        if (ok === false) throw new Error("the marketplace declined the uninstall");
        toast.success(`${item.name} uninstalled`);
        await loadAll(false);
      } catch (err) {
        toast.error(`Could not uninstall ${item.name}`, {
          description: err instanceof Error ? err.message : "the marketplace did not answer",
        });
      } finally {
        setUninstallingSlug(null);
      }
    },
    [loadAll],
  );

  /* ——— per-card actions ——— */
  const openConnector = useCallback(
    (id: string) => {
      setActiveConnectorId(id);
      setModule("connectors");
    },
    [setActiveConnectorId, setModule],
  );

  /* ——— the green Add button: real destinations only ——— */
  const onAdd = useCallback(() => {
    if (tab === "skills") {
      goSettings("skills");
      return;
    }
    if (tab === "connectors") {
      setModule("connectors");
      return;
    }
    /* Plugins: the catalog card IS the add flow — jump to the first plugin
       that can be installed without authorization and focus its button. */
    setChip("all");
    setQuery("");
    window.setTimeout(() => {
      const btn = paneRef.current?.querySelector<HTMLElement>("[data-ext-install]");
      btn?.scrollIntoView({ behavior: "smooth", block: "center" });
      btn?.focus({ preventScroll: true });
    }, 60);
  }, [goSettings, setModule, tab]);

  const addDisabled = tab === "plugins" && !installable;
  const addTitle =
    tab === "skills"
      ? "Open Settings → Skills"
      : tab === "connectors"
        ? "Open the Connectors catalog"
        : installable
          ? "Jump to the first plugin you can install"
          : "No plugin is waiting to be installed — the rest need authorization";

  const searching = query.trim().length > 0;
  const showSections = chip === "new" && !loading;

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-background">
      {/* ————————————————— left rail ————————————————— */}
      <aside
        aria-label="Extensions navigation"
        className="hidden w-56 shrink-0 flex-col overflow-y-auto border-r border-border/70 bg-sidebar/60 px-2.5 py-4 md:flex lg:w-64"
      >
        <PageTitle className="px-2 text-[length:var(--t-15)] font-semibold tracking-tight text-foreground">
          Extensions
        </PageTitle>

        <nav aria-label="Extensions" className="mt-4 space-y-0.5">
          <RailRow
            icon={LayoutGrid}
            label="Discover"
            active={chip === "new" && !searching}
            onClick={discover}
          />
        </nav>

        <p className="px-2 pb-1 pt-5 text-[length:var(--t-11)] font-medium text-muted-foreground">
          My extensions
        </p>
        <nav aria-label="My extensions" className="space-y-0.5">
          <RailRow
            icon={Puzzle}
            label="Plugins"
            count={loadErrors.plugins ? null : mineCount(pluginsItems)}
            active={tab === "plugins"}
            onClick={() => switchTab("plugins")}
          />
          <RailRow
            icon={Wrench}
            label="Skills"
            count={loadErrors.skills || bootDomainErrors.skills ? null : mineCount(skillsItems)}
            active={tab === "skills"}
            onClick={() => switchTab("skills")}
          />
          <RailRow
            icon={Cable}
            label="Connected apps"
            count={
              loadErrors.connectors || bootDomainErrors.connectors
                ? null
                : mineCount(connectorsItems)
            }
            active={tab === "connectors"}
            onClick={() => switchTab("connectors")}
          />
          <RailRow
            icon={Palette}
            label="Design systems"
            active={tab === "marketspace"}
            onClick={() => switchTab("marketspace")}
          />
          <RailRow
            icon={MessagesSquare}
            label="IM"
            count={channelsCount}
            onClick={() => goSettings("connections")}
          />
          <RailRow
            icon={Bot}
            label="Agent"
            count={agentCount}
            onClick={() => {
              setAgentsTab("roster");
              setModule("agents");
            }}
          />
          <RailRow
            icon={Users}
            label="Agent teams"
            count={departments.length}
            onClick={() => {
              setAgentsTab("departments");
              setModule("agents");
            }}
          />
          <RailRow
            icon={Webhook}
            label="Hooks"
            count={hooksCount}
            onClick={() => goSettings("hooks")}
          />
        </nav>

        <p className="px-2 pb-1 pt-5 text-[length:var(--t-11)] font-medium text-muted-foreground">
          Recent
        </p>
        {recent.length === 0 ? (
          <p className="px-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            Nothing dated yet — installed or updated extensions appear here with their date.
          </p>
        ) : (
          <ul className="space-y-0.5">
            {recent.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => switchTab(item.kind)}
                  className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors duration-150 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  <AppLogo name={item.name} icon={markOf(item)} className="size-6 rounded-md" />
                  <span className="min-w-0 flex-1 truncate text-[length:var(--t-13)] text-foreground">
                    {item.name}
                  </span>
                  {item.date && (
                    <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                      {timeAgo(item.date)}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      {/* ————————————————— main pane ————————————————— */}
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Discovery">
        {/* toolbar: kind tabs | refresh · search · add */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/70 px-4 py-3 sm:px-6">
          <ViewTabs panels idPrefix="ext-tab-" label="Extension kinds" tabs={KINDS} value={tab} onChange={switchTab} />

          {!isMarketspace && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              aria-label="Refresh extensions"
              title="Refresh"
              className="flex size-8 items-center justify-center rounded-lg border border-border/70 bg-secondary/50 text-muted-foreground transition duration-150 ease-out hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90 disabled:opacity-60"
            >
              {refreshing ? (
                <span className="shine-text text-[length:var(--t-11)] leading-none">···</span>
              ) : (
                <RefreshCw className="size-4" strokeWidth={1.8} aria-hidden />
              )}
            </button>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
                strokeWidth={1.7}
                aria-hidden
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setQuery("")}
                placeholder="Search names, descriptions…"
                aria-label={`Search ${kindMeta.label.toLowerCase()}`}
                className="h-8 w-44 rounded-lg border border-border bg-secondary/50 pl-8 pr-7 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground transition-colors focus:border-ring/40 focus:outline-none sm:w-56 lg:w-64"
              />
              {searching && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <X className="size-3" strokeWidth={1.8} aria-hidden />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onAdd}
              disabled={addDisabled}
              title={addTitle}
              aria-label={kindMeta.addLabel}
              className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3.5 text-[length:var(--t-13)] font-medium text-primary-foreground transition duration-150 ease-out hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
            >
              <Plus className="size-4 shrink-0" strokeWidth={2} aria-hidden />
              {kindMeta.addLabel.replace("+ ", "")}
            </button>
          </div>
          )}
        </div>

        {/* scrollable discovery body */}
        <div
          ref={paneRef}
          role="tabpanel"
          id={`ext-panel-${tab}`}
          aria-labelledby={`ext-tab-${tab}`}
          className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {tab === "marketspace" ? (
            <MarketspacePane />
          ) : (
          <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
            {/* hero */}
            <div className="relative">
              <h2 className="text-[length:var(--t-20)] font-semibold tracking-tight text-foreground sm:text-[length:var(--t-24)]">
                {kindMeta.label}
              </h2>
              <p className="mt-1.5 text-[length:var(--t-13)] text-muted-foreground">
                {discoverySubtitle(tab, items)}
              </p>
              {items.length > 0 && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute -top-2 right-0 hidden items-start gap-2 xl:flex"
                >
                  {items.slice(0, 5).map((item, i) => (
                    <AppLogo
                      key={item.id}
                      name={item.name}
                      icon={markOf(item)}
                      className={i % 2 === 0 ? "translate-y-1 -rotate-6" : "rotate-6"}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* category chips */}
            <div className="mt-6 flex flex-wrap gap-1.5" role="group" aria-label="Discovery filters">
              <Chip
                label="New & noteworthy"
                count={sectionize(items).noteworthy.length}
                active={chip === "new"}
                onClick={() => setChip("new")}
              />
              <Chip
                label="Featured"
                count={featuredCount}
                active={chip === "featured"}
                onClick={() => setChip("featured")}
              />
              <Chip
                label="All"
                count={items.length}
                active={chip === "all"}
                onClick={() => setChip("all")}
              />
              {categories.map((cat) => (
                <Chip
                  key={cat.label}
                  label={cat.label}
                  count={cat.count}
                  active={chip === cat.label}
                  onClick={() => setChip(cat.label)}
                />
              ))}
            </div>

            {/* body */}
            <div className="mt-6 pb-4">
              {activeError && (
                <div
                  role="alert"
                  className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5"
                >
                  <span className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">
                    Could not read {kindMeta.label.toLowerCase()}: {activeError}
                  </span>
                  <button
                    type="button"
                    onClick={retryActive}
                    className="inline-flex h-7 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    Retry
                  </button>
                </div>
              )}
              {loading ? (
                <div className="flex items-center justify-center rounded-xl border border-border/60 bg-card/40 py-20">
                  <OsLoader label={`Reading ${kindMeta.label.toLowerCase()}`} />
                </div>
              ) : items.length === 0 ? (
                activeError ? null : (
                  <EmptyState
                    icon={kindMeta.icon}
                    title={`No ${kindMeta.label.toLowerCase()} yet`}
                    description={
                      tab === "plugins"
                        ? "The marketplace catalog reports no plugins on this device."
                        : tab === "skills"
                          ? "No skills are available — bundled and local SKILL.md procedures appear here."
                          : "The connector registry reports no toolkits, and no MCP servers are saved in settings."
                    }
                    className="py-16"
                  />
                )
              ) : showSections ? (
                <div className="space-y-10">
                  <Section
                    title="New & noteworthy"
                    items={sections.noteworthy}
                    expanded={!!expanded.new}
                    onToggle={() => setExpanded((prev) => ({ ...prev, new: !prev.new }))}
                    renderCard={(item) => (
                      <ExtCard
                        key={item.id}
                        item={item}
                        busy={busySlug !== null && item.action.type === "install" && item.action.slug === busySlug}
                        onInstall={() => void installPlugin(item)}
                        uninstalling={uninstallingSlug === (item.id.startsWith("plugin:") ? item.id.slice("plugin:".length) : item.id)}
                        onUninstall={() => void uninstallPlugin(item)}
                        onOpenConnector={openConnector}
                        onManageMcp={() => goSettings("extensions")}
                      />
                    )}
                  />
                  {sections.featured.length > 0 && (
                    <Section
                      title="Featured"
                      items={sections.featured}
                      expanded={!!expanded.featured}
                      onToggle={() => setExpanded((prev) => ({ ...prev, featured: !prev.featured }))}
                      renderCard={(item) => (
                        <ExtCard
                          key={item.id}
                          item={item}
                          busy={busySlug !== null && item.action.type === "install" && item.action.slug === busySlug}
                          onInstall={() => void installPlugin(item)}
                          uninstalling={uninstallingSlug === (item.id.startsWith("plugin:") ? item.id.slice("plugin:".length) : item.id)}
                          onUninstall={() => void uninstallPlugin(item)}
                          onOpenConnector={openConnector}
                          onManageMcp={() => goSettings("extensions")}
                        />
                      )}
                    />
                  )}
                  {queryFiltered.length === 0 && (
                    <EmptyState
                      icon={SearchX}
                      title="Nothing matches"
                      description={`No ${kindMeta.label.toLowerCase()} match “${query.trim()}”.`}
                      className="py-14"
                      actionLabel="Clear search"
                      onAction={() => setQuery("")}
                    />
                  )}
                </div>
              ) : flat.length === 0 ? (
                <EmptyState
                  icon={chip === "featured" ? kindMeta.icon : SearchX}
                  title={chip === "featured" ? "No featured items" : "Nothing matches"}
                  description={
                    chip === "featured"
                      ? "The catalog data carries no featured flag for these rows yet."
                      : searching
                        ? `No ${kindMeta.label.toLowerCase()} match “${query.trim()}”.`
                        : `No ${kindMeta.label.toLowerCase()} in this category yet.`
                  }
                  className="py-14"
                  {...(searching
                    ? { actionLabel: "Clear search", onAction: () => setQuery("") }
                    : {})}
                />
              ) : (
                <section aria-label={chip === "featured" ? "Featured" : kindMeta.label}>
                  <h3 className="mb-3 text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
                    {chip === "featured"
                      ? "Featured"
                      : chip === "all"
                        ? `All ${kindMeta.label.toLowerCase()}`
                        : chip}
                    <span className="ml-2 text-[length:var(--t-12)] font-normal tabular-nums text-muted-foreground">
                      {flat.length}
                    </span>
                  </h3>
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {flat.map((item) => (
                      <ExtCard
                        key={item.id}
                        item={item}
                        busy={busySlug !== null && item.action.type === "install" && item.action.slug === busySlug}
                        onInstall={() => void installPlugin(item)}
                        uninstalling={uninstallingSlug === (item.id.startsWith("plugin:") ? item.id.slice("plugin:".length) : item.id)}
                        onUninstall={() => void uninstallPlugin(item)}
                        onOpenConnector={openConnector}
                        onManageMcp={() => goSettings("extensions")}
                      />
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>
          )}
        </div>
      </section>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Rail row
   ———————————————————————————————————————————————————————— */

function RailRow({
  icon: Icon,
  label,
  count,
  active = false,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  count?: number | null;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-[length:var(--t-13)] transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        active
          ? "bg-foreground/[0.07] font-medium text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
      <span className="flex-1 truncate text-left">{label}</span>
      {count != null && (
        <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </button>
  );
}

/* ————————————————————————————————————————————————————————
   Category chip
   ———————————————————————————————————————————————————————— */

function Chip({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "shrink-0 rounded-full border px-3 py-1.5 text-[length:var(--t-12)] transition duration-150 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
        active
          ? "border-ring/30 bg-ring/10 font-medium text-foreground"
          : "border-border/70 bg-secondary/40 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {label}
      <span className="ml-1.5 tabular-nums text-muted-foreground">{count}</span>
    </button>
  );
}

/* ————————————————————————————————————————————————————————
   Discovery section (with its View more expander)
   ———————————————————————————————————————————————————————— */

function Section({
  title,
  items,
  expanded,
  onToggle,
  renderCard,
}: {
  title: string;
  items: ExtItem[];
  expanded: boolean;
  onToggle: () => void;
  renderCard: (item: ExtItem, index: number) => React.ReactNode;
}) {
  if (items.length === 0) return null;
  const visible = expanded ? items : items.slice(0, SECTION_PREVIEW);
  return (
    <section aria-label={title}>
      <h3 className="mb-3 text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
        {title}
      </h3>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {visible.map((item, i) => renderCard(item, i))}
      </div>
      {items.length > SECTION_PREVIEW && (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="mt-3 inline-flex items-center gap-1 rounded-md text-[length:var(--t-13)] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          {expanded ? "Show less" : "View more"}
          <ChevronDown
            className={cn("size-3.5 transition-transform duration-200", expanded && "rotate-180")}
            strokeWidth={1.8}
            aria-hidden
          />
        </button>
      )}
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   One discovery card
   ———————————————————————————————————————————————————————— */

function ExtCard({
  item,
  busy,
  onInstall,
  uninstalling,
  onUninstall,
  onOpenConnector,
  onManageMcp,
}: {
  item: ExtItem;
  busy: boolean;
  onInstall: () => void;
  uninstalling: boolean;
  onUninstall: () => void;
  onOpenConnector: (id: string) => void;
  onManageMcp: () => void;
}) {
  const meta = [
    item.categoryLabel,
    item.date ? timeAgo(item.date) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <article className="panel-surface flex min-w-0 items-start gap-3 rounded-xl border border-border/70 bg-card p-3.5 transition-colors duration-150 hover:border-foreground/20">
      <AppLogo name={item.name} icon={markOf(item)} className="size-11" />

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <h4 className="truncate text-[length:var(--t-13)] font-medium text-foreground" title={item.name}>
            {item.name}
          </h4>
          {item.verified && (
            <span className="inline-flex items-center gap-1 rounded-full border border-success/25 bg-success/10 px-1.5 py-px text-[length:var(--t-11)] font-medium text-success">
              <BadgeCheck className="size-3" strokeWidth={2} aria-hidden />
              Verified
            </span>
          )}
          {item.badge && (
            <span className="inline-flex items-center rounded-full border border-border/70 bg-secondary/60 px-1.5 py-px text-[length:var(--t-11)] text-muted-foreground">
              {item.badge}
            </span>
          )}
        </div>
        {item.description ? (
          <p className="mt-0.5 truncate text-[length:var(--t-12)] text-muted-foreground" title={item.description}>
            {item.description}
          </p>
        ) : (
          <p className="mt-0.5 text-[length:var(--t-12)] italic text-muted-foreground">
            No description reported
          </p>
        )}
        {meta && (
          <p className="mt-1 truncate text-[length:var(--t-11)] text-muted-foreground">{meta}</p>
        )}
      </div>

      <CardAction
        item={item}
        busy={busy}
        onInstall={onInstall}
        uninstalling={uninstalling}
        onUninstall={onUninstall}
        onOpenConnector={onOpenConnector}
        onManageMcp={onManageMcp}
      />
    </article>
  );
}

function CardAction({
  item,
  busy,
  onInstall,
  uninstalling,
  onUninstall,
  onOpenConnector,
  onManageMcp,
}: {
  item: ExtItem;
  busy: boolean;
  onInstall: () => void;
  uninstalling: boolean;
  onUninstall: () => void;
  onOpenConnector: (id: string) => void;
  onManageMcp: () => void;
}) {
  const action = item.action;

  if (action.type === "installed") {
    if (item.kind !== "plugins") {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 self-center rounded-full border border-success/25 bg-success/10 px-2 py-1 text-[length:var(--t-11)] font-medium text-success">
          <Check className="size-3" strokeWidth={2.4} aria-hidden />
          {item.statusLabel ?? "Installed"}
        </span>
      );
    }
    return (
      <div className="flex shrink-0 flex-col items-end gap-1.5 self-center">
        <span className="inline-flex items-center gap-1 rounded-full border border-success/25 bg-success/10 px-2 py-1 text-[length:var(--t-11)] font-medium text-success">
          <Check className="size-3" strokeWidth={2.4} aria-hidden />
          {item.statusLabel ?? "Installed"}
        </span>
        <ConfirmDialog
          trigger={
            <button
              type="button"
              disabled={uninstalling}
              aria-label={`Uninstall ${item.name}`}
              className="inline-flex items-center gap-1 rounded-lg border border-destructive/25 px-2 py-1 text-[length:var(--t-11)] font-medium text-destructive transition duration-150 ease-out hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95] disabled:cursor-wait disabled:opacity-60"
            >
              {uninstalling ? "Uninstalling…" : "Uninstall"}
            </button>
          }
          title={`Uninstall ${item.name}?`}
          description="The plugin leaves this workspace and the MCP servers it added are removed. Its catalog entry stays available for reinstalling."
          confirmLabel="Uninstall plugin"
          onConfirm={onUninstall}
        />
      </div>
    );
  }

  if (action.type === "auth") {
    return (
      <span
        title="This plugin asks for credentials before it can be added; no surface collects them yet."
        className="inline-flex shrink-0 items-center gap-1 self-center rounded-full border border-warning/30 bg-warning/10 px-2 py-1 text-[length:var(--t-11)] font-medium text-warning"
      >
        <Lock className="size-3" strokeWidth={2.2} aria-hidden />
        Authorization needed
      </span>
    );
  }

  if (action.type === "status") {
    return (
      <span className="inline-flex shrink-0 items-center self-center rounded-full border border-destructive/30 bg-destructive/10 px-2 py-1 text-[length:var(--t-11)] font-medium text-destructive">
        {item.statusLabel ?? "Error"}
      </span>
    );
  }

  if (action.type === "install") {
    return (
      <button
        type="button"
        data-ext-install
        onClick={onInstall}
        disabled={busy}
        aria-label={`Install ${item.name}`}
        className="inline-flex shrink-0 items-center gap-1 self-center rounded-lg border border-border/80 bg-secondary/60 px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-foreground transition duration-150 ease-out hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95] disabled:cursor-wait disabled:opacity-70"
      >
        {!busy && <Plus className="size-3.5" strokeWidth={2.2} aria-hidden />}
        {busy ? <><RingLoader size={14} /><LiveWord text="Installing…" /></> : "Install"}
      </button>
    );
  }

  if (action.type === "open-connector") {
    return (
      <button
        type="button"
        onClick={() => onOpenConnector(action.id)}
        aria-label={`Connect ${item.name} in Connectors`}
        title="Connect in the Connectors catalog"
        className="group inline-flex shrink-0 items-center gap-1 self-center rounded-lg border border-border/80 bg-secondary/60 px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-foreground transition duration-150 ease-out hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95]"
      >
        <Plus className="size-3.5" strokeWidth={2.2} aria-hidden />
        Connect
        <ChevronRight
          className="size-3 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5"
          strokeWidth={2}
          aria-hidden
        />
      </button>
    );
  }

  /* manage-mcp: the status chip is the way into Settings → Extensions → MCPs */
  return (
    <button
      type="button"
      onClick={onManageMcp}
      aria-label={`${item.name} — ${item.statusLabel ?? "configured"}. Manage in Extensions → MCPs.`}
      title="Manage in Settings → Extensions → MCPs"
      className={cn(
        "group inline-flex shrink-0 items-center gap-1 self-center rounded-full border px-2 py-1 text-[length:var(--t-11)] font-medium transition duration-150 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95]",
        item.statusLabel === "Connected" || item.statusLabel === "Enabled"
          ? "border-success/25 bg-success/10 text-success"
          : item.statusLabel === "Error"
            ? "border-destructive/30 bg-destructive/10 text-destructive"
            : "border-border/70 bg-secondary/50 text-muted-foreground hover:text-foreground",
      )}
    >
      {item.statusLabel ?? "Configured"}
      <ChevronRight
        className="size-3 transition-transform duration-150 group-hover:translate-x-0.5"
        strokeWidth={2.2}
        aria-hidden
      />
    </button>
  );
}

export default ExtensionsModule;
