"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  FileCode2,
  FolderOpen,
  Globe,
  MoreHorizontal,
  Plug,
  Terminal,
  Target,
  Activity,
  Bot,
  Users,
} from "@/components/ui/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useWorkRuns } from "@/lib/work-record";
import { useTeammates } from "@/components/os/modules/agents/teammates";
import { cn } from "@/lib/utils";

/* ============================================================================
   SHELL · Overview Menu (desktop compact, real counts only)
   ----------------------------------------------------------------------------
   Click-triggered workspace overview dropdown:
     Review · Files · Terminal · Browser · Plugins ›
     ────────────────────────────────────────────────
     Coworkers          <n>  (persistent roster members, e.g. NEW LANDS, FOJ)
     Subagents          <n>  (real event-driven / delegated spawned helpers)
     Background Tasks   <n>
     Goals              <n>
   ========================================================================= */

export function OverviewMenu({
  onOpenInspectorTab,
  className,
}: {
  onOpenInspectorTab?: (tab: "files" | "terminal" | "browser" | "review") => void;
  className?: string;
}) {
  const setModule = useSelfImpulse((s) => s.setModule);
  const data = useBootData();
  const { runs } = useWorkRuns();
  const { teammates } = useTeammates();
  const [spawnedSubagents, setSpawnedSubagents] = useState(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const refresh = async () => {
      let total = 0;
      try {
        const list = await api?.subagentsList?.();
        if (Array.isArray(list)) {
          total += list.filter((r) => r.status === "running").length;
        }
      } catch {
        /* ignore bridge errors */
      }
      try {
        const spawns = await api?.proactive?.listSpawns?.({ limit: 50 });
        if (Array.isArray(spawns)) {
          total += spawns.filter((s) => s.status === "running" || s.status === "queued").length;
        }
      } catch {
        /* ignore bridge errors */
      }
      if (active) setSpawnedSubagents(total);
    };
    void refresh();
    return () => {
      active = false;
    };
  }, [open]);

  const counts = useMemo(() => {
    const runningTasks = runs.filter((r) => r.status === "running").length;
    const activeGoals = data.goals?.length ?? 0;
    return {
      coworkers: teammates.length,
      subagents: spawnedSubagents,
      backgroundTasks: runningTasks,
      goals: activeGoals,
    };
  }, [runs, data.goals, teammates.length, spawnedSubagents]);

  const go = (tab: "files" | "terminal" | "browser" | "review", fallbackMod: Parameters<typeof setModule>[0]) => {
    if (onOpenInspectorTab) {
      onOpenInspectorTab(tab);
    } else {
      setModule(fallbackMod);
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Workspace overview"
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-2 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/[0.08] data-[state=open]:text-foreground [-webkit-app-region:no-drag]",
            className,
          )}
        >
          <span>Overview</span>
          <MoreHorizontal className="size-3.5 opacity-85" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={6}
        className="w-[248px] rounded-[14px] border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
      >
        <div className="flex items-center justify-between px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-muted-foreground">
          <span>Overview</span>
        </div>
        <DropdownMenuItem
          onSelect={() => go("review", "review")}
          className="flex h-8 cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-[length:var(--t-13)] font-medium"
        >
          <FileCode2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>Review</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => go("files", "drive")}
          className="flex h-8 cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-[length:var(--t-13)] font-medium"
        >
          <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>Files</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => go("terminal", "computer")}
          className="flex h-8 cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-[length:var(--t-13)] font-medium"
        >
          <Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>Terminal</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => go("browser", "browser")}
          className="flex h-8 cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-[length:var(--t-13)] font-medium"
        >
          <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>Browser</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => setModule("extensions")}
          className="flex h-8 cursor-pointer items-center justify-between rounded-[8px] px-2.5 text-[length:var(--t-13)] font-medium"
        >
          <span className="flex items-center gap-2.5">
            <Plug className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span>Plugins</span>
          </span>
          <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />
        </DropdownMenuItem>

        <DropdownMenuSeparator className="my-1.5 bg-border" />

        <DropdownMenuItem
          onSelect={() => setModule("agents")}
          className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground"
        >
          <Users className="size-3.5 shrink-0 opacity-75" aria-hidden />
          <span>Coworkers</span>
          <span className="ml-auto inline-flex min-w-[20px] items-center justify-center rounded-full bg-secondary px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-foreground">
            {counts.coworkers}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => setModule("agents")}
          className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground"
        >
          <Bot className="size-3.5 shrink-0 opacity-75" aria-hidden />
          <span>Subagents</span>
          <span className="ml-auto inline-flex min-w-[20px] items-center justify-center rounded-full bg-secondary px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-foreground">
            {counts.subagents}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => setModule("live")}
          className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground"
        >
          <Activity className="size-3.5 shrink-0 opacity-75" aria-hidden />
          <span>Background Tasks</span>
          <span className="ml-auto inline-flex min-w-[20px] items-center justify-center rounded-full bg-secondary px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-foreground">
            {counts.backgroundTasks}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => setModule("goals")}
          className="flex h-8 cursor-pointer items-center gap-2 rounded-[8px] px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground"
        >
          <Target className="size-3.5 shrink-0 opacity-75" aria-hidden />
          <span>Goals</span>
          <span className="ml-auto inline-flex min-w-[20px] items-center justify-center rounded-full bg-secondary px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-foreground">
            {counts.goals}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
