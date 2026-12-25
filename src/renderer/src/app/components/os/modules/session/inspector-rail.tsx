"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AppWindow,
  Bot,
  CalendarDays,
  ChevronDown,
  FileDiff,
  FolderOpen,
  GitPullRequest,
  Globe,
  Link2,
  MessageSquarePlus,
  Package,
  Plug,
  Sparkles,
  SquareTerminal,
  Wrench,
  X,
  type LucideIcon,
} from '@/components/ui/icons';
import { FadeGlowText } from "@/components/loaders/fade-glow-text";
import { formatBytes } from "@/components/os/primitives";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useBootData } from "@/lib/stores/os-boot-store";
import {
  isLiveSessionId,
  persistedToSummary,
  useChatHistoryStore,
} from "@/lib/stores/chat-history-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import type {
  OsAgent,
  OsDriveNode,
  OsSessionDetail,
} from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { rovingTabKeyDown } from "@/lib/roving-tabs";
import { toolCallInput } from "@/lib/tool-call-facts";
import type { McpServerConfig, McpServerStatus, SubagentRun } from "@shared/types";
import type { LiveTurn } from "./use-live-session";
import { ArtifactsView, type ArtifactItem } from "./inspector/views/artifacts-view";
import { McpSkillsView } from "./inspector/views/mcps-skills-view";
import { deriveSkillEntries } from "./inspector/views/mcp-entries";
import { SourcesView, type SourceRef } from "./inspector/views/sources-view";
import { SubAgentsView, type SubAgentWork } from "./inspector/views/sub-agents-view";
import { ReviewPane, lastTurnChangedPaths } from "./inspector/views/review-pane";
import { TerminalView } from "./inspector/views/terminal-view";
import { ContextView } from "./inspector/views/context-view";

/* ============================================================================
   SESSION MODULE — inspector rail (the right column)
   ----------------------------------------------------------------------------
   The session's side panel, one classifier over two views:
     · Context   (default when opened) — the model's actual input: every turn
                 in the log as role · id · timestamp, expandable to a preview
                 and its honest meta (see ./inspector/views/context-view).
     · Inspector — the workbench: the session's quick tools plus one
                 scrollable outline of everything the session touches.
                 Sub-agents come first (the one section open by default),
                 then the review pane (the last turn's file changes as
                 stacked diffs), sources, skills, artifacts, and the browser
                 and terminal sandboxes. Sections with nothing to show and
                 no action to take are not rendered at all.
   Every section's data is DERIVED here — sub-agents from the
   `subagentsList` registry (the same source the thread card reads), the
   rest from the live turn log and the boot data — then handed to the view
   components (which own their own rendering).
   The rail is width-agnostic: the parent docks it (xl+) or rides it in a
   Sheet (below xl) and its single scroll region never leaks into the thread.
   ========================================================================= */

export interface SessionInspectorRailProps {
  session: OsSessionDetail;
  /** the full turn log (seeded + live) — sources/skills/context derive from it */
  turns: LiveTurn[];
  isStreaming: boolean;
  /**
   * Live registry runs for this session, when the caller already holds them
   * (e.g. from the live-session hook). When absent, the rail polls
   * `subagentsList` itself — the same single registry source the thread
   * card reads, so rail and card can never disagree.
   */
  runs?: SubagentRun[];
  /** backend task id for the `subagentsList` poll (derived from the session
      and turn log when the caller does not pass it) */
  taskId?: string;
  /** summon the file explorer dock on this session's workspace */
  onOpenExplorer?: () => void;
  /** toggle the split browser beside the thread; absent → open the browser module */
  onOpenBrowserSplit?: () => void;
  browserOpen?: boolean;
  /** dismiss the rail (dock and sheet share this); absent → no close control */
  onClose?: () => void;
}

const PANEL_TABS = [
  { id: "context", label: "Context" },
  { id: "inspector", label: "Inspector" },
] as const;

type PanelTab = (typeof PANEL_TABS)[number]["id"];

/* ——— small helpers ——— */

/** ISO string → epoch millis, falling back to "now" for malformed stamps */
function toMillis(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Date.now() : t;
}

/* ————————————————————————————————————————————————————————
   Sub-agents — the crew the session dispatched
   ———————————————————————————————————————————————————————— */

/**
 * The backend task behind this session, for the registry read. The crew
 * call the live-session hook plants in the turn log carries it in its id
 * (`subagents:<taskId>`); a persisted session's own id IS the task id. A
 * live session with no dispatch yet has no task to read — the section then
 * honestly shows its empty state instead of polling every task's runs.
 */
function taskIdFromTurns(turns: LiveTurn[]): string | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    for (const call of turns[i]?.toolCalls ?? []) {
      if (call.id.startsWith("subagents:")) {
        const taskId = call.id.slice("subagents:".length);
        if (taskId) return taskId;
      }
    }
  }
  return undefined;
}

const EMPTY_RUNS: SubagentRun[] = [];

/**
 * The session's registry runs, polled on the same 1.5s beat the session
 * view uses (`useLiveCounts`) — fail-soft: a failed read keeps the last
 * known runs rather than flickering to empty. Without a task id there is
 * nothing to poll and the roster is honestly empty.
 */
function usePolledSubagents(taskId: string | undefined): SubagentRun[] {
  const [runs, setRuns] = useState<SubagentRun[]>(EMPTY_RUNS);
  useEffect(() => {
    if (!taskId) return;
    let active = true;
    let held: SubagentRun[] | null = null;
    let first = true;
    const poll = async () => {
      try {
        const api = window.selfimpulse;
        const list = await api?.subagentsList?.(taskId);
        if (!active) return;
        const next = list ?? EMPTY_RUNS;
        /* fresh objects every beat: unchanged data must not repaint */
        if (!first && JSON.stringify(next) === JSON.stringify(held)) return;
        first = false;
        held = next;
        setRuns(next);
      } catch {
        /* counts are a hint, never a correctness input — keep the last read */
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 1500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [taskId]);
  return taskId ? runs : EMPTY_RUNS;
}

/**
 * Registry runs → view entries. The run record is carried through whole
 * (status, instruction, timestamps, result, transcript all render from it);
 * the roster lookup only supplies avatar identity — an unmatched role
 * renders as its capitalized role id with a fallback glyph. No state is
 * derived here: every entry's status IS its run's status.
 */
function deriveSubAgents(runs: SubagentRun[], agents: OsAgent[]): SubAgentWork[] {
  return [...runs]
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id))
    .map((run, i) => {
      const agent = agents.find(
        (a) => a.slug === run.role || a.name.toLowerCase() === run.role,
      );
      const label = run.role.charAt(0).toUpperCase() + run.role.slice(1);
      return {
        run,
        name: agent?.name ?? label,
        title: agent?.title ?? "sub-agent",
        glyph: agent?.glyph ?? label.slice(0, 1),
        accentIndex: agent?.accentIndex ?? i,
      };
    });
}

/* ————————————————————————————————————————————————————————
   Sources — the web pages, files and memories the log drew from
   ———————————————————————————————————————————————————————— */

/** "1. The state of agentic tooling — tradeoffs.md (example.org)" → example.org */
function firstDomain(output: string): string {
  const firstLine =
    output
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  return firstLine.match(/\(([^()\s]+)\)/)?.[1] ?? "web";
}

/**
 * Every web.search / file.read / memory.store call in the log becomes a
 * source reference. Nothing cited → an empty list (the section's empty
 * state), never an invented source.
 */
function deriveSources(turns: LiveTurn[]): SourceRef[] {
  const refs: SourceRef[] = [];
  turns.forEach((turn) => {
    const at = toMillis(turn.startedAt);
    for (const call of turn.toolCalls ?? []) {
      if (call.tool === "web.search") {
        refs.push({
          id: call.id,
          kind: "web",
          title: toolCallInput(call.input) || "web search",
          detail: firstDomain(call.output),
          at,
        });
      } else if (call.tool === "file.read") {
        const path = toolCallInput(call.input);
        const filename = path.split("/").pop() ?? path;
        refs.push({
          id: call.id,
          kind: "file",
          title: filename || path || "workspace file",
          detail: path,
          at,
        });
      } else if (call.tool === "memory.store") {
        refs.push({
          id: call.id,
          kind: "memory",
          title: toolCallInput(call.input) || "memory",
          detail: "memory slot",
          at,
        });
      }
    }
  });
  return refs;
}

/* ————————————————————————————————————————————————————————
   MCPs & skills — the plugboard the session can reach
   (the pure derivation lives in ./inspector/views/mcp-entries)
   ———————————————————————————————————————————————————————— */

/**
 * The MCP servers this workspace actually has saved, with their live status.
 * The same two bridge reads the Extensions page and the session extensions
 * menu make (getSettings().mcpServers + listMcp()), so the plugboard lists
 * the real servers instead of borrowing connector toolkits.
 */
function useMcpServers(): {
  servers: McpServerConfig[];
  statuses: Map<string, McpServerStatus>;
  reload: () => void;
} {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [statuses, setStatuses] = useState<Map<string, McpServerStatus>>(new Map());
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    let active = true;
    void Promise.allSettled([
      api?.getSettings?.() ?? Promise.resolve(null),
      api?.listMcp?.() ?? Promise.resolve([]),
    ]).then(([settings, list]) => {
      if (!active) return;
      if (settings.status === "fulfilled" && settings.value) {
        setServers(settings.value.mcpServers ?? []);
      }
      if (list.status === "fulfilled" && Array.isArray(list.value)) {
        setStatuses(new Map(list.value.map((status) => [status.id, status])));
      }
    });
    return () => {
      active = false;
    };
  }, [version]);

  return { servers, statuses, reload: () => setVersion((value) => value + 1) };
}

/* ————————————————————————————————————————————————————————
   Artifacts — the files the session's work lands in
   ———————————————————————————————————————————————————————— */

interface DriveFileRef {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  updatedAt: string;
  content: string;
}

/** the drive tree flattened to files (path = /Folder/…/name), newest first */
function driveFiles(roots: OsDriveNode[]): DriveFileRef[] {
  const out: DriveFileRef[] = [];
  const walk = (nodes: OsDriveNode[], prefix: string) => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        walk(node.children ?? [], `${prefix}/${node.name}`);
      } else {
        out.push({
          id: node.id,
          name: node.name,
          path: `${prefix}/${node.name}`,
          sizeBytes: node.sizeBytes ?? 0,
          updatedAt: node.updatedAt ?? "",
          content: node.content ?? "",
        });
      }
    }
  };
  walk(roots, "");
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** code / doc / data — by file extension, defaulting to doc */
function artifactKind(name: string): ArtifactItem["kind"] {
  if (/\.(tsx?|jsx?|py|rs)$/.test(name)) return "code";
  if (/\.(csv|json)$/.test(name)) return "data";
  return "doc"; // md, txt, pdf — and anything unrecognized
}

/** the eight newest workspace files the session touches */
function deriveArtifacts(driveRoots: OsDriveNode[]): ArtifactItem[] {
  return driveFiles(driveRoots)
    .slice(0, 8)
    .map((file) => ({
      id: file.id,
      name: file.name,
      kind: artifactKind(file.name),
      path: file.path,
      size: formatBytes(file.sizeBytes),
      at: toMillis(file.updatedAt),
      content: file.content,
    }));
}

/* ————————————————————————————————————————————————————————
   A section — compact disclosure header + content underneath
   ———————————————————————————————————————————————————————— */

interface InspectorSectionProps {
  /** stable slug for the header id, e.g. "sub-agents" */
  id: string;
  label: string;
  icon: LucideIcon;
  /** the real number of entries rendered below, when the section has a list */
  count?: number;
  /** a live signal rides the count (ring dot) */
  live?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}

/**
 * One stacked section. The header is a single disclosure button (the h2's
 * only child, so nothing nests inside it) carrying the label, the count and
 * the chevron; Radix owns aria-expanded / aria-controls and unmounts the
 * content when closed, so the browser and terminal never mount until opened.
 */
function InspectorSection({
  id,
  label,
  icon: Icon,
  count,
  live = false,
  defaultOpen = false,
  children,
}: InspectorSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const headingId = `inspector-${id}-heading`;

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="overflow-hidden rounded-xl border border-border/60 bg-foreground/[0.02]"
    >
      <h2 className="m-0">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            id={headingId}
            className={cn(
              "group flex h-9 w-full select-none items-center gap-2 px-3 text-left",
              "transition-colors duration-150 ease-out hover:bg-accent/25",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
            )}
          >
            <Icon
              className="size-3.5 shrink-0 text-muted-foreground/80 transition-colors duration-150 group-hover:text-foreground/80"
              strokeWidth={1.8}
              aria-hidden
            />
            <span className="text-micro truncate text-foreground/65 transition-colors duration-150 group-hover:text-foreground/85">
              {label}
            </span>
            {typeof count === "number" && count > 0 && (
              <span
                className={cn(
                  "flex shrink-0 items-center gap-1 font-mono text-[length:var(--t-11)] tabular-nums",
                  live ? "text-ring" : "text-muted-foreground",
                )}
              >
                {live && (
                  <span className="size-1.5 rounded-full bg-ring" aria-hidden />
                )}
                <span aria-hidden>{count}</span>
                <span className="sr-only">
                  {count === 1 ? "1 item" : `${count} items`}
                  {live ? ", working" : ""}
                </span>
              </span>
            )}
            <ChevronDown
              className={cn(
                "ml-auto size-3 shrink-0 text-muted-foreground/80 transition-transform duration-200 ease-out",
                !open && "-rotate-90",
              )}
              strokeWidth={1.8}
              aria-hidden
            />
          </button>
        </CollapsibleTrigger>
      </h2>
      <CollapsibleContent>
        <div
          role="region"
          aria-labelledby={headingId}
          className="animate-fade-in border-t border-border/40"
        >
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/* ——— quick tools — the session's one-tap workbench, wired to real surfaces ——— */

interface ToolTileProps {
  icon: LucideIcon;
  label: string;
  hint: string;
  onClick: () => void;
  expanded?: boolean;
}

function ToolTile({ icon: Icon, label, hint, onClick, expanded }: ToolTileProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      title={hint}
      className={cn(
        "group flex min-h-[62px] flex-col items-start justify-between gap-2 rounded-xl border border-border/60 bg-foreground/[0.02] p-2.5 text-left",
        "transition-colors duration-150 ease-out hover:border-border hover:bg-accent/40",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        expanded && "border-border bg-accent/50",
      )}
    >
      <Icon
        className="size-4 shrink-0 text-muted-foreground/80 transition-colors duration-150 ease-out group-hover:text-foreground"
        strokeWidth={1.7}
        aria-hidden
      />
      <span className="min-w-0 w-full">
        <span className="block truncate text-[length:var(--t-12)] font-medium text-foreground/90">
          {label}
        </span>
        <span className="mt-0.5 block truncate text-[length:var(--t-11)] text-muted-foreground">
          {hint}
        </span>
      </span>
    </button>
  );
}

const MORE_TOOLS = [
  { icon: Bot, label: "Agents", hint: "Manage the crew", go: "agents" },
  { icon: Sparkles, label: "Memory", hint: "Saved context", go: "memory" },
  { icon: CalendarDays, label: "Automations", hint: "Scheduled runs", go: "schedule" },
  { icon: Plug, label: "Extensions", hint: "Skills and add-ons", go: "extensions" },
] as const;

function SessionQuickTools({
  onOpenExplorer,
  onOpenBrowserSplit,
  browserOpen,
}: {
  onOpenExplorer?: () => void;
  onOpenBrowserSplit?: () => void;
  browserOpen?: boolean;
}) {
  const setModule = useSelfImpulse((s) => s.setModule);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);
  const [moreOpen, setMoreOpen] = useState(false);

  return (
    <section aria-label="Quick tools" className="px-1 pt-1">
      <div className="grid grid-cols-2 gap-1.5">
        <ToolTile
          icon={FolderOpen}
          label="Workspace files"
          hint="Browse session files"
          onClick={() => onOpenExplorer?.()}
        />
        <ToolTile
          icon={MessageSquarePlus}
          label="Side task"
          hint="Start a fresh thread"
          onClick={() => requestNewSession()}
        />
        <ToolTile
          icon={Globe}
          label="Built-in browser"
          hint={browserOpen ? "Close the browser split" : "Split a browser beside"}
          expanded={Boolean(browserOpen)}
          onClick={() => {
            if (onOpenBrowserSplit) onOpenBrowserSplit();
            else setModule("browser");
          }}
        />
        <ToolTile
          icon={GitPullRequest}
          label="Review"
          hint="Changes and requests"
          onClick={() => setModule("review")}
        />
        <ToolTile
          icon={SquareTerminal}
          label="Terminal"
          hint="Open the computer"
          onClick={() => setModule("computer")}
        />
        <ToolTile
          icon={Wrench}
          label="More tools"
          hint="Agents, memory, more"
          expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
        />
      </div>
      {moreOpen && (
        <div className="mt-1.5 grid animate-fade-in grid-cols-2 gap-1.5">
          {MORE_TOOLS.map(({ icon, label, hint, go }) => (
            <ToolTile
              key={go}
              icon={icon}
              label={label}
              hint={hint}
              onClick={() => setModule(go)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/* ——— the rail ——— */

export function SessionInspectorRail({
  session,
  turns,
  isStreaming,
  runs: runsProp,
  taskId: taskIdProp,
  onOpenExplorer,
  onOpenBrowserSplit,
  browserOpen,
  onClose,
}: SessionInspectorRailProps) {
  const { agents, skills, driveRoots } = useBootData();
  const mcp = useMcpServers();
  /* two views, one classifier: Context first (what the model sees),
     Inspector second (what the session touches) */
  const [panel, setPanel] = useState<PanelTab>("context");

  /* sub-agents read the one registry source (`subagentsList`), exactly like
     the thread card — never the turn log's tool-output text */
  const resolvedTaskId =
    taskIdProp ??
    taskIdFromTurns(turns) ??
    (isLiveSessionId(session.id) ? undefined : session.id);
  const polledRuns = usePolledSubagents(runsProp ? undefined : resolvedTaskId);
  const effectiveRuns = runsProp ?? polledRuns;
  const subAgents = useMemo(
    () => deriveSubAgents(effectiveRuns, agents),
    [effectiveRuns, agents],
  );
  const sources = useMemo(() => deriveSources(turns), [turns]);
  const skillEntries = useMemo(
    () => deriveSkillEntries(skills, agents, mcp.servers, mcp.statuses),
    [skills, agents, mcp.servers, mcp.statuses],
  );
  const artifacts = useMemo(() => deriveArtifacts(driveRoots), [driveRoots]);
  /* review count reads the turn log synchronously (the pane itself loads
     the snapshot trail async and owns the authoritative scope/counts) */
  const reviewCount = useMemo(() => lastTurnChangedPaths(turns).length, [turns]);
  const workingAgents = effectiveRuns.filter((r) => r.status === "running").length;

  return (
    <aside
      aria-label="Session inspector"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
    >
      {/* — header: the two-view classifier (Context · Inspector), the flat
          live line while the stream runs, and the real close control — */}
      <div className="flex h-10 shrink-0 items-center gap-2 px-3">
        <div
          role="tablist"
          aria-label="Session side panel"
          className="inline-flex shrink-0 rounded-[var(--shape-control)] border border-border/60 bg-secondary/30 p-0.5"
        >
          {PANEL_TABS.map((tab) => {
            const on = panel === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                onKeyDown={rovingTabKeyDown}
                onClick={() => setPanel(tab.id)}
                className={cn(
                  "h-6 rounded-[var(--shape-chip)] px-2.5 text-[length:var(--t-11)] font-medium transition-colors duration-150",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  on
                    ? "bg-card text-foreground shadow-[var(--shadow-tint)]"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        {isStreaming && (
          <FadeGlowText
            text="Live"
            className="text-[length:var(--t-11)] font-medium text-ring"
          />
        )}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            title="Close"
            className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <X className="size-3.5" strokeWidth={1.8} aria-hidden />
          </button>
        )}
      </div>

      {panel === "context" && (
        /* — Context: the model's actual input, one scroll region — */
        <div
          role="tabpanel"
          aria-label="Context"
          className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <ContextView turns={turns} />
        </div>
      )}

      {panel === "inspector" && (
        /* — Inspector: the stacked sections, one scroll region for the whole
            rail, so a long source list never traps the wheel in a nested pane.
            Browser and terminal are disclosures too (closed until asked for):
            they mount real sandboxes and should not run in the background of
            every session. Embedded surfaces get a bounded height in the flow. */
        <div
          role="tabpanel"
          aria-label="Inspector"
          className="scrollbar-minimal min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-2"
        >
          <SessionQuickTools
            onOpenExplorer={onOpenExplorer}
            onOpenBrowserSplit={onOpenBrowserSplit}
            browserOpen={browserOpen}
          />
        <InspectorSection
          id="sub-agents"
          label="Sub-agents"
          icon={Bot}
          count={subAgents.length}
          live={workingAgents > 0}
          defaultOpen
        >
          <SubAgentsView agents={subAgents} streaming={isStreaming} />
        </InspectorSection>

        <InspectorSection
          id="review"
          label="Review"
          icon={FileDiff}
          count={reviewCount}
        >
          <ReviewPane taskId={resolvedTaskId} turns={turns} />
        </InspectorSection>

        {sources.length > 0 && (
          <InspectorSection
            id="sources"
            label="Sources"
            icon={Link2}
            count={sources.length}
          >
            <SourcesView sources={sources} />
          </InspectorSection>
        )}

        {skillEntries.length > 0 && (
          <InspectorSection
            id="skills"
            label="Skills"
            icon={Plug}
            count={skillEntries.length}
          >
            <McpSkillsView entries={skillEntries} onInstalled={mcp.reload} />
          </InspectorSection>
        )}

        {artifacts.length > 0 && (
          <InspectorSection
            id="artifacts"
            label="Artifacts"
            icon={Package}
            count={artifacts.length}
          >
            <ArtifactsView artifacts={artifacts} />
          </InspectorSection>
        )}

        <InspectorSection
          id="browser"
          label="Browser"
          icon={AppWindow}
        >
          {/* The fake sandbox browser that used to live here (a catalog of
              invented pages behind a fake chrome) is retired: the session has a
              REAL browser pane backed by the desktop shell's page views, and
              this section now only points at it. */}
          <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-border px-3 py-6 text-center">
            <p className="max-w-[40ch] text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              The browser is a real pane in this session — live pages from the
              desktop shell, not a preview.
            </p>
            {onOpenBrowserSplit && (
              <button
                type="button"
                onClick={onOpenBrowserSplit}
                className="inline-flex h-7 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                {browserOpen ? "Close the browser pane" : "Open the browser pane"}
              </button>
            )}
          </div>
        </InspectorSection>

        <InspectorSection
          id="terminal"
          label="Terminal"
          icon={SquareTerminal}
        >
          <div className="h-[320px] min-h-0">
            <TerminalView taskId={session.id} />
          </div>
        </InspectorSection>
        </div>
      )}

      {/* — WORKING: live/waiting sessions moved to the bottom of the right rail — */}
      <RightWorkingPanel currentId={session.id} />
    </aside>
  );
}

function RightWorkingPanel({ currentId }: { currentId: string }) {
  const deleted = useSessionListStore((s) => s.deleted);
  const persistedRaw = useChatHistoryStore((s) => s.sessions);
  const { sessions } = useBootData();
  const openSession = useSelfImpulse((s) => s.openSession);

  const working = useMemo(() => {
    const persisted = persistedRaw.map(persistedToSummary);
    const dynamicIds = new Set(persisted.map((s) => s.id));
    const now = Date.now();
    return [...persisted, ...sessions.filter((s) => !dynamicIds.has(s.id))]
      .filter(
        (s) =>
          !deleted[s.id] &&
          (s.status === "running" || s.status === "waiting") &&
          (Number.isFinite(Date.parse(s.updatedAt))
            ? now - Date.parse(s.updatedAt) < 5 * 60 * 1000
            : true),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [deleted, persistedRaw, sessions]);

  return (
    <div className="shrink-0 px-2 pb-2 pt-1">
      <div className="rounded-xl border border-border/60 bg-foreground/[0.02] px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">
          Working
        </span>
        <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {working.length}
        </span>
      </div>
      {working.length === 0 ? (
        <p className="text-[length:var(--t-11)] text-muted-foreground">
          No active runs
        </p>
      ) : (
        <ul className="max-h-36 space-y-1 overflow-y-auto scrollbar-minimal">
          {working.map((item) => {
            const active = item.id === currentId;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => openSession(item.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-[var(--shape-chip)] px-2 py-1.5 text-left text-[length:var(--t-12)] transition-colors hover:bg-accent/50",
                    active && "bg-accent/70 font-medium text-foreground",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      item.status === "waiting" ? "bg-warning" : "os-status-pulse bg-ring",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {item.status}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      </div>
    </div>
  );
}
