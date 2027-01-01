"use client";

/* ============================================================================
   BACKGROUND ACTIVITY — running sub-agents and shells, listed behind the
   chips above the composer: one compact row per running item (Bot +
   role + instruction snippet + status word for a sub-agent; Terminal +
   title snippet + status + running time for a shell). A row click opens
   the inspector. Renders nothing while both lists are empty. Purely
   presentational — the session view owns the polling (useLiveCounts'
   running lists) and the showBackgroundActivity preference gate.
   ============================================================================ */

import { Bot, Terminal } from "@/components/ui/icons";
import { formatElapsed } from "@/components/chat/activity";
import type { SubagentRun, TerminalSessionInfo } from "@shared/types";
import { SoftRadar } from "@/components/loaders/soft-radar";

export interface BackgroundActivityStripProps {
  /** Running sub-agent runs for this task (SubagentRun[] from subagentsList). */
  subagents: SubagentRun[];
  /** Running terminal sessions for this task (TerminalSessionInfo[]). */
  shells: TerminalSessionInfo[];
  /** opens the Task monitor on the sub-agent roster */
  onOpenTaskMonitor: () => void;
  /** opens the inspector on the shell sessions */
  onOpenInspector: () => void;
}

const ROW_CLASS =
  "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

const TILE_CLASS =
  "flex size-7 shrink-0 items-center justify-center rounded-md border border-border/60 bg-secondary/70 text-muted-foreground";

const TITLE_CLASS =
  "block truncate text-[length:var(--t-13)] font-semibold text-foreground";

const SNIPPET_CLASS =
  "block truncate text-[length:var(--t-11)] text-muted-foreground";

const STATUS_CLASS =
  "inline-flex shrink-0 items-center gap-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground";

function capitalize(word: string): string {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

/* TerminalSessionInfo carries no command text — the session title is the
   snippet it has; the shell program's basename is the secondary line. */
function shellBasename(shell: string): string {
  return shell.split(/[\\/]/).pop() || shell;
}

function shellElapsed(shell: TerminalSessionInfo): string | undefined {
  const startedAt = Date.parse(shell.startedAt);
  return shell.status === "running" && Number.isFinite(startedAt)
    ? formatElapsed(Date.now() - startedAt)
    : undefined;
}

export function BackgroundActivityStrip({
  subagents,
  shells,
  onOpenTaskMonitor,
  onOpenInspector,
}: BackgroundActivityStripProps) {
  if (subagents.length === 0 && shells.length === 0) return null;
  return (
    <section
      aria-label="Background activity"
      className="min-w-0"
    >
      <div className="space-y-0.5">
        {subagents.map((run) => {
          const title = `${capitalize(run.role)} subagent`;
          const snippet = run.instruction.trim();
          return (
            <button
              key={run.id}
              type="button"
              onClick={onOpenTaskMonitor}
              title={snippet || title}
              aria-label={`Open task monitor — ${title}`}
              className={ROW_CLASS}
            >
              <span className={TILE_CLASS} aria-hidden>
                <Bot className="size-4" strokeWidth={1.7} aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className={TITLE_CLASS}>{title}</span>
                {snippet && <span className={SNIPPET_CLASS}>{snippet}</span>}
              </span>
              <span className={STATUS_CLASS}>
                <SoftRadar size={11} className="text-ring" />
                {capitalize(run.status)}
              </span>
            </button>
          );
        })}
        {shells.map((shell) => {
          const basename = shellBasename(shell.shell);
          const title = shell.title.trim() || basename || "Shell";
          const elapsed = shellElapsed(shell);
          return (
            <button
              key={shell.id}
              type="button"
              onClick={onOpenInspector}
              title={title}
              aria-label={`Open inspector — ${title}`}
              className={ROW_CLASS}
            >
              <span className={TILE_CLASS} aria-hidden>
                <Terminal className="size-4" strokeWidth={1.7} aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className={TITLE_CLASS}>{title}</span>
                {basename !== title && (
                  <span className={SNIPPET_CLASS}>{basename}</span>
                )}
              </span>
              <span className={STATUS_CLASS}>
                {shell.status === "running" && <SoftRadar size={11} className="text-ring" />}
                {capitalize(shell.status)}
                {elapsed && (
                  <span className="ml-1 font-mono tabular-nums text-muted-foreground">
                    {elapsed}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
