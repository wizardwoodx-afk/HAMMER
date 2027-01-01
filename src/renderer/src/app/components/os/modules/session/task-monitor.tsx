"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  Bot,
  ChevronDown,
  Clock,
  Globe,
  Package,
  Pin,
  Plug,
  Sparkles,
  X,
  type LucideIcon,
} from "@/components/ui/icons";
import { formatBytes, formatTime } from "@/components/os/primitives";
import { SoftRadar } from "@/components/loaders/soft-radar";
import { useBootData } from "@/lib/stores/os-boot-store";
import { cn } from "@/lib/utils";
import type { Artifact, SkillSummary, SubagentRun, Task } from "@shared/types";
import type { LiveTurn } from "./use-live-session";
import { RunRecordRow } from "./run-record-row";
import {
  latestSummary,
  latestUpdatedAt,
  memoryUpdatesFromTurns,
  mergeArtifacts,
  skillsUsedFromTurns,
  sourcesFromTurns,
  type MonitorSource,
} from "./task-monitor-data";

/* ============================================================================
   SESSION · TASK MONITOR
   ----------------------------------------------------------------------------
   The right-hand dock's monitor: what this task is doing and what it has
   touched, every section read from a real record and rendered only when it
   has one.
     · summary     "Updated at <time>" + the newest running line from the
                   task/step record (getTask) or the live turn log
     · subagents   one row per SubagentRun (registry + live pushes), each a
                   disclosure over its persisted record
     · skills & MCP the skills this run loaded (read_skill calls), installed
                   skills (listSkills bridge) and connectors (boot roster)
     · artifacts   artifact rows from the task snapshot + live artifact events
     · web reading the web/browser calls the run actually made
     · footer      memory updated, only when a `remember` call really saved
   Section counts are the length of the list they title; "Show more" only
   appears when there is more. Nothing is synthesized.
   ========================================================================= */

const POLL_MS = 1500;

/* A task record's cheap revision: the fields the monitor's derivations read.
   Equal revisions mean the poll learned nothing new and must not repaint. */
function taskRevision(task: Task | null): string {
  if (!task) return "";
  return [
    task.id,
    task.status,
    task.updatedAt,
    task.messages.length,
    task.steps.length,
    task.artifacts.length,
    task.plan.length,
  ].join("|");
}

/* — the task record, polled on the same beat as the rest of the live surface — */

function usePolledTask(taskId: string | null): Task | null {
  const [task, setTask] = useState<Task | null>(null);
  useEffect(() => {
    if (!taskId) {
      setTask(null);
      return;
    }
    let active = true;
    let held: Task | null = null;
    let first = true;
    const poll = async () => {
      try {
        const next = await window.selfimpulse?.getTask?.(taskId);
        if (!active) return;
        /* a fresh object every poll would invalidate every memo downstream */
        if (!first && taskRevision(next ?? null) === taskRevision(held)) return;
        first = false;
        held = next ?? null;
        setTask(held);
      } catch {
        /* a failed read keeps the last known record, never empties it */
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [taskId]);
  return task;
}

/* — installed skills, straight from the skills bridge (read once) — */

function useInstalledSkills(): SkillSummary[] {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  useEffect(() => {
    let active = true;
    void window.selfimpulse
      ?.listSkills?.()
      .then(
        (list) => {
          if (active) setSkills(Array.isArray(list) ? list : []);
        },
        () => undefined,
      );
    return () => {
      active = false;
    };
  }, []);
  return skills;
}

/* ————————————————————————————————————————————————————————
   One monitor section: header with the honest count, the first few real
   rows, and the Show more / Show less expander when more exist.
   ———————————————————————————————————————————————————————— */

function MonitorSection({
  label,
  icon: Icon,
  live = false,
  initial = 4,
  items,
}: {
  label: string;
  icon: LucideIcon;
  /** a live signal rides the count (running work) */
  live?: boolean;
  initial?: number;
  /** real rows only — an empty list removes the whole section */
  items: ReactNode[];
}) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;
  const shown = expanded ? items : items.slice(0, initial);
  const hidden = items.length - shown.length;

  return (
    <section
      aria-label={label}
      className="overflow-hidden rounded-xl border border-border/60 bg-foreground/[0.02]"
    >
      <div className="flex h-8 items-center gap-2 px-2.5">
        <Icon
          className="size-3.5 shrink-0 text-muted-foreground/80"
          strokeWidth={1.8}
          aria-hidden
        />
        <h3 className="truncate text-[length:var(--t-11)] font-medium text-muted-foreground">
          {label}
        </h3>
        <span
          className={cn(
            "ml-auto flex shrink-0 items-center gap-1 font-mono text-[length:var(--t-11)] tabular-nums",
            live ? "text-ring" : "text-muted-foreground",
          )}
        >
          {live && <span className="size-1.5 rounded-full bg-ring" aria-hidden />}
          <span aria-hidden>{items.length}</span>
          <span className="sr-only">
            {items.length === 1 ? "1 item" : `${items.length} items`}
            {live ? ", working" : ""}
          </span>
        </span>
      </div>
      <div className="space-y-0.5 border-t border-border/40 p-1.5">
        {shown}
        {items.length > initial && (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            className="flex h-7 w-full items-center justify-center gap-1 rounded-md text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30 motion-reduce:transition-none"
          >
            {expanded ? "Show less" : `Show ${hidden} more`}
            <ChevronDown
              className={cn(
                "size-3 transition-transform duration-200 ease-out motion-reduce:transition-none",
                expanded && "rotate-180",
              )}
              strokeWidth={1.8}
              aria-hidden
            />
          </button>
        )}
      </div>
    </section>
  );
}

/* — one list row: glyph, title, detail, meta (static or a real action) — */

const ROW_CLASS =
  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[length:var(--t-12)] transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30 motion-reduce:transition-none";

function MonitorRow({
  icon: Icon,
  title,
  detail,
  meta,
  onClick,
  titleAttr,
}: {
  icon: LucideIcon;
  title: string;
  detail?: string;
  meta?: string;
  onClick?: () => void;
  titleAttr?: string;
}) {
  const body = (
    <>
      <Icon
        className="size-3.5 shrink-0 text-muted-foreground/80"
        strokeWidth={1.8}
        aria-hidden
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-foreground/85">{title}</span>
        {detail && (
          <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
      {meta && (
        <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {meta}
        </span>
      )}
    </>
  );
  if (!onClick) {
    return (
      <div className={cn(ROW_CLASS, "hover:bg-transparent")} title={titleAttr}>
        {body}
      </div>
    );
  }
  return (
    <button type="button" onClick={onClick} className={ROW_CLASS} title={titleAttr}>
      {body}
    </button>
  );
}

/* ————————————————————————————————————————————————————————
   The pane
   ———————————————————————————————————————————————————————— */

export interface TaskMonitorProps {
  /** backend task this session reads and writes (null → nothing to poll) */
  taskId: string | null;
  /** registry runs merged with the live pushes (newest first) */
  runs: SubagentRun[];
  /** the full turn log (seeded + live) */
  turns: LiveTurn[];
  /** artifact events the live session has seen */
  artifacts: Artifact[];
  isStreaming: boolean;
  /** pinned monitors stay open when their pill is pressed again */
  pinned: boolean;
  onTogglePin: () => void;
  /** dismiss control; the Sheet mount omits it (the sheet owns its close) */
  onClose?: () => void;
  /** the run the sub-agent roster last asked to see */
  focusRunId?: string | null;
  /** changes on every focus request, so re-choosing the same run reopens it */
  focusSignal?: number;
}

export function TaskMonitor({
  taskId,
  runs,
  turns,
  artifacts,
  isStreaming,
  pinned,
  onTogglePin,
  onClose,
  focusRunId,
  focusSignal = 0,
}: TaskMonitorProps) {
  const headingId = useId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const task = usePolledTask(taskId);
  const installedSkills = useInstalledSkills();
  const { connectors } = useBootData();

  /* a roster choice scrolls its record into view (the row opens itself
     through openSignal); the read is by attribute, so no id needs escaping */
  useEffect(() => {
    if (!focusRunId) return;
    const rows = listRef.current?.querySelectorAll("[data-run-id]");
    if (!rows) return;
    for (const row of rows) {
      if (row.getAttribute("data-run-id") !== focusRunId) continue;
      const el = row as HTMLElement;
      if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
      return;
    }
  }, [focusRunId, focusSignal]);

  const mergedArtifacts = useMemo(
    () => mergeArtifacts(artifacts, task?.artifacts),
    [artifacts, task?.artifacts],
  );
  const skillsUsed = useMemo(() => skillsUsedFromTurns(turns), [turns]);
  const sources = useMemo(() => sourcesFromTurns(turns), [turns]);
  const memory = useMemo(() => memoryUpdatesFromTurns(turns), [turns]);
  const summary = latestSummary(task, turns);
  const updatedAt = latestUpdatedAt(task, turns);
  const runningCount = runs.filter((run) => run.status === "running").length;

  /* one flat skills & MCP list: used first, then installed skills the run
     has not loaded, then the connectors the roster reports */
  const skillEntries = useMemo(() => {
    const entries: ReactNode[] = [];
    const usedLower = new Set(skillsUsed.map((name) => name.toLowerCase()));
    for (const name of skillsUsed) {
      entries.push(
        <MonitorRow
          key={`used-${name}`}
          icon={Sparkles}
          title={name}
          detail="loaded by this run"
          meta="used"
        />,
      );
    }
    for (const skill of installedSkills) {
      if (usedLower.has(skill.name.toLowerCase())) continue;
      entries.push(
        <MonitorRow
          key={`skill-${skill.id}`}
          icon={Sparkles}
          title={skill.name}
          detail={skill.description || "installed skill"}
          meta={skill.source}
        />,
      );
    }
    for (const connector of connectors) {
      entries.push(
        <MonitorRow
          key={`mcp-${connector.id}`}
          icon={Plug}
          title={connector.name}
          detail={connector.description || "MCP server"}
          meta={connector.status}
        />,
      );
    }
    return entries;
  }, [skillsUsed, installedSkills, connectors]);

  const artifactRows = useMemo(
    () =>
      mergedArtifacts.map((artifact) => (
        <MonitorRow
          key={artifact.id}
          icon={Package}
          title={artifact.name}
          detail={artifact.relPath}
          meta={formatBytes(artifact.size)}
          titleAttr={artifact.relPath}
          onClick={
            taskId
              ? () => void window.selfimpulse?.openArtifact?.(taskId, artifact.relPath)
              : undefined
          }
        />
      )),
    [mergedArtifacts, taskId],
  );

  const sourceRows = useMemo(
    () =>
      sources.map((source: MonitorSource) => (
        <MonitorRow
          key={source.id}
          icon={Globe}
          title={source.title}
          detail={source.kind === "browser" ? "browser" : source.detail}
          meta={
            source.at > 0
              ? formatTime(new Date(source.at).toISOString())
              : undefined
          }
          onClick={
            source.url
              ? () => void window.selfimpulse?.openExternal?.(source.url as string)
              : undefined
          }
        />
      )),
    [sources],
  );

  const runRows = useMemo(
    () =>
      runs.map((run) => {
        const focused = run.id === focusRunId;
        return (
          <RunRecordRow
            key={run.id}
            run={run}
            defaultOpen={focused}
            openSignal={focused ? focusSignal : undefined}
            className={focused ? "border-ring/40" : undefined}
          />
        );
      }),
    [runs, focusRunId, focusSignal],
  );

  const empty =
    !updatedAt && runRows.length === 0 && skillEntries.length === 0 &&
    artifactRows.length === 0 && sourceRows.length === 0 && memory.count === 0;

  return (
    <aside
      aria-labelledby={headingId}
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-card"
    >
      <header className="flex h-10 shrink-0 items-center gap-2 px-3">
        <Activity
          className="size-3.5 shrink-0 text-muted-foreground/80"
          strokeWidth={1.8}
          aria-hidden
        />
        <h2
          id={headingId}
          className="min-w-0 truncate text-[length:var(--t-12)] font-semibold text-foreground"
        >
          Task monitor
        </h2>
        {runningCount > 0 && <SoftRadar size={12} className="text-ring" />}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onTogglePin}
            aria-pressed={pinned}
            aria-label={pinned ? "Unpin task monitor" : "Pin task monitor open"}
            title={pinned ? "Pinned open" : "Pin open"}
            className={cn(
              "flex size-6 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              pinned && "bg-secondary text-foreground",
            )}
          >
            <Pin
              className={cn("size-3.5", pinned && "fill-current")}
              strokeWidth={1.8}
              aria-hidden
            />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close task monitor"
              title="Close"
              className="flex size-6 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <X className="size-3.5" strokeWidth={1.8} aria-hidden />
            </button>
          )}
        </div>
      </header>

      <div
        ref={listRef}
        className="scrollbar-minimal min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-2"
      >
        {updatedAt && (
          <section
            aria-label="Latest activity"
            className="rounded-xl border border-border/60 bg-foreground/[0.02] p-2.5"
          >
            <p className="flex items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
              {isStreaming ? (
                <SoftRadar size={11} className="text-ring" />
              ) : (
                <Clock className="size-3" strokeWidth={1.8} aria-hidden />
              )}
              <span>
                Updated at{" "}
                <span
                  className="font-mono tabular-nums text-foreground/70"
                  title={new Date(updatedAt).toLocaleString()}
                >
                  {formatTime(updatedAt)}
                </span>
              </span>
            </p>
            {summary && (
              <p className="mt-1 break-words text-[length:var(--t-12)] leading-relaxed text-foreground/85">
                {summary}
              </p>
            )}
          </section>
        )}

        <MonitorSection
          label="Subagents"
          icon={Bot}
          live={runningCount > 0}
          /* a focused run must be on screen to open: the section expands
             just far enough to include it (the scroll effect then finds it) */
          initial={Math.max(4, runs.findIndex((run) => run.id === focusRunId) + 1)}
          items={runRows}
        />
        <MonitorSection label="Skills & MCP" icon={Plug} items={skillEntries} />
        <MonitorSection label="Artifacts" icon={Package} items={artifactRows} />
        <MonitorSection label="Web reading" icon={Globe} items={sourceRows} />

        {empty && (
          <div className="flex flex-col items-center justify-center gap-1.5 px-6 py-10 text-center">
            <p className="text-[length:var(--t-12)] font-medium text-foreground">
              Nothing to monitor yet
            </p>
            <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              Subagents, skills, artifacts and sources appear here as the run
              produces them.
            </p>
          </div>
        )}
      </div>

      {memory.count > 0 && (
        <footer className="flex shrink-0 items-center gap-1.5 border-t border-border/50 px-3 py-2 text-[length:var(--t-11)] text-muted-foreground">
          <Sparkles className="size-3 text-success" strokeWidth={1.8} aria-hidden />
          <span>
            Memory updated
            {memory.count > 1 ? ` · ${memory.count} notes` : ""}
          </span>
          {memory.lastAt && (
            <span className="ml-auto font-mono tabular-nums text-muted-foreground">
              {formatTime(memory.lastAt)}
            </span>
          )}
        </footer>
      )}
    </aside>
  );
}
