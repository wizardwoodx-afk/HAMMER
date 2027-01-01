"use client";

/* ============================================================================
   SESSION — Extensions hub
   ----------------------------------------------------------------------------
   One menu beside the inspector toggle listing everything the agent can
   reach beyond its built-ins: MCP servers (with live status dots and
   enable switches backed by the same settings write-back the Connections
   page uses), the plugin catalog, and the skill library. Counts ride on
   the root rows; each category opens a flyout with its full list.
   ========================================================================= */

import { useCallback, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { FileText, LayoutGrid, Package, Plug, Wrench } from "@/components/ui/icons";
import type { McpServerConfig, McpServerStatus, SkillSummary } from "@shared/types";
import { useSelfImpulse, type SettingsTab } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";

interface ExtensionsBridge {
  listMcp?: () => Promise<McpServerStatus[]>;
  listSkills?: () => Promise<SkillSummary[]>;
  marketplaceCatalog?: () => Promise<unknown[]>;
  getSettings?: () => Promise<{ mcpServers?: McpServerConfig[] }>;
  saveSettings?: (patch: { mcpServers: McpServerConfig[] }) => Promise<unknown>;
}

function bridge(): ExtensionsBridge {
  return (window.selfimpulse ?? {}) as ExtensionsBridge;
}

function pluginName(entry: unknown): string {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    const rec = entry as Record<string, unknown>;
    for (const key of ["name", "slug", "id", "title"]) {
      const v = rec[key];
      if (typeof v === "string" && v.trim()) return v;
    }
  }
  return "Plugin";
}

function pluginInstalled(entry: unknown): boolean {
  return Boolean(
    entry && typeof entry === "object" && (entry as Record<string, unknown>).installed === true,
  );
}

function statusDot(status: McpServerStatus["status"] | undefined): string {
  switch (status) {
    case "ready":
      return "bg-success";
    case "error":
      return "bg-destructive";
    case "starting":
      return "bg-warning animate-pulse";
    default:
      return "bg-muted-foreground/50";
  }
}

export function ExtensionsMenu({
  nested = false,
}: {
  /** a row inside another menu instead of a button of its own */
  nested?: boolean;
}) {
  const setModule = useSelfImpulse((s) => s.setModule);
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [configs, setConfigs] = useState<McpServerConfig[]>([]);
  const [statuses, setStatuses] = useState<Map<string, McpServerStatus["status"]>>(new Map());
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [plugins, setPlugins] = useState<unknown[]>([]);

  const load = useCallback(async () => {
    const api = bridge();
    const [mcpList, skillList, catalog, settings] = await Promise.allSettled([
      api.listMcp?.() ?? Promise.resolve([]),
      api.listSkills?.() ?? Promise.resolve([]),
      api.marketplaceCatalog?.() ?? Promise.resolve([]),
      api.getSettings?.() ?? Promise.resolve(undefined),
    ]);
    if (settings.status === "fulfilled" && settings.value) {
      setConfigs(settings.value.mcpServers ?? []);
    }
    if (mcpList.status === "fulfilled") {
      setStatuses(new Map(mcpList.value.map((s) => [s.id, s.status])));
    }
    if (skillList.status === "fulfilled") {
      setSkills(skillList.value);
    }
    if (catalog.status === "fulfilled") {
      setPlugins(Array.isArray(catalog.value) ? catalog.value : []);
    }
    setLoaded(true);
  }, []);

  const toggleMcp = useCallback(
    async (id: string, enabled: boolean) => {
      const server = configs.find((c) => c.id === id);
      const next = configs.map((c) => (c.id === id ? { ...c, enabled } : c));
      setConfigs(next);
      const save = bridge().saveSettings;
      if (!save) {
        /* no write door: putting the switch back is the only honest state */
        setConfigs((current) => current.map((c) => (c.id === id ? { ...c, enabled: !enabled } : c)));
        toast.error(`Could not ${enabled ? "enable" : "disable"} ${server?.name ?? id}`, {
          description: "This window does not expose the settings write.",
        });
        return;
      }
      try {
        await save({ mcpServers: next });
      } catch (error) {
        /* revert just this server: a newer toggle of another one must survive */
        setConfigs((current) => current.map((c) => (c.id === id ? { ...c, enabled: !enabled } : c)));
        toast.error(`Could not ${enabled ? "enable" : "disable"} ${server?.name ?? id}`, {
          description: error instanceof Error ? error.message : "The settings write failed.",
        });
      }
    },
    [configs],
  );

  const go = useCallback(
    (module: "settings" | "apps" | "extensions", settingsTab?: SettingsTab) => {
      setOpen(false);
      if (settingsTab) setSettingsTab(settingsTab);
      setModule(module);
    },
    [setModule, setSettingsTab],
  );

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next && !loaded) void load();
  };

  const rows = (
    <>
        {/* ——— MCP servers ——— */}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="text-[length:var(--t-13)]">
            <Plug className="mr-2 size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            <span className="flex-1">MCP</span>
            <span className="mr-1 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {configs.length}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-[min(420px,75vh)] w-64 overflow-y-auto p-1.5">
            {configs.length === 0 ? (
              <p className="px-2 py-1.5 text-[length:var(--t-12)] text-muted-foreground">
                No MCP servers configured.
              </p>
            ) : (
              configs.map((server) => (
                <div
                  key={server.id}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[length:var(--t-13)]"
                >
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", statusDot(statuses.get(server.id)))}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-foreground">{server.name}</span>
                  <Switch
                    checked={server.enabled}
                    onCheckedChange={(checked) => void toggleMcp(server.id, checked)}
                    aria-label={`Enable ${server.name}`}
                  />
                </div>
              ))
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => go("settings", "extensions")}
              className="text-[length:var(--t-13)]"
            >
              <Wrench className="mr-2 size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
              Manage MCP servers
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        {/* ——— Plugins ——— */}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="text-[length:var(--t-13)]">
            <Package className="mr-2 size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            <span className="flex-1">Plugins</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-64 p-1.5">
            <div className="max-h-72 overflow-y-auto scrollbar-minimal">
              {plugins.length === 0 ? (
                <p className="px-2 py-1.5 text-[length:var(--t-12)] text-muted-foreground">
                  No plugins in the catalog yet.
                </p>
              ) : (
                plugins.map((entry, i) => (
                  <div
                    key={`${pluginName(entry)}-${i}`}
                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[length:var(--t-13)]"
                  >
                    <Package className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-foreground">{pluginName(entry)}</span>
                    {pluginInstalled(entry) && (
                      <span className="shrink-0 text-[length:var(--t-11)] font-medium text-success">
                        Installed
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => go("extensions")} className="text-[length:var(--t-13)]">
              <Package className="mr-2 size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
              Browse marketplace
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        {/* ——— Skills ——— */}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="text-[length:var(--t-13)]">
            <FileText className="mr-2 size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            <span className="flex-1">Skills</span>
            <span className="mr-1 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {skills.length}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-64 p-1.5">
            <p className="px-2 py-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              {skills.length} skill{skills.length === 1 ? "" : "s"} installed in the library. Open
              it to browse, enable, or create skills.
            </p>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => go("settings", "skills")}
              className="text-[length:var(--t-13)]"
            >
              <span className="mr-2 text-base leading-none text-muted-foreground" aria-hidden>
                +
              </span>
              New skill
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => go("settings", "skills")}
              className="text-[length:var(--t-13)]"
            >
              <Wrench className="mr-2 size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
              Configuration file
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
    </>
  );

  if (nested) {
    return (
      <DropdownMenuSub open={open} onOpenChange={onOpenChange}>
        <DropdownMenuSubTrigger className="gap-2.5">
          <LayoutGrid className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
          Extensions
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-56 p-1.5">{rows}</DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={onOpenChange}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Extensions"
          title="Extensions"
          className="flex size-8 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color] duration-200 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <LayoutGrid className="size-4" strokeWidth={1.8} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-56 p-1.5">
        <DropdownMenuLabel className="px-2 text-[length:var(--t-12)] font-medium text-muted-foreground">
          Extensions
        </DropdownMenuLabel>

        {rows}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
