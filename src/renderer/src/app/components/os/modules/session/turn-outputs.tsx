"use client";

/* ============================================================================
   SESSION · TURN OUTPUTS
   ----------------------------------------------------------------------------
   What an agent turn left behind, rendered between the run trace and the
   answer:
     · EditedFilesCard   — the per-file line counts the file tools actually
                           reported (see ./edit-stats), with a Review door.
     · BackgroundTaskRows — one row per background job observed through a
                           real `job_output` tool result: the command, its
                           honest status (Running with elapsed, Completed,
                           Failed, Stopped) and the output it returned.
   Nothing here is invented: a job row exists only when a `job_output` call
   returned the job's own report, and the card only shows files whose stats
   were derived from the tool's args + output.
   ========================================================================= */

import { useMemo, useState } from "react";
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleStop,
  FileCode2,
  SquareTerminal,
} from "@/components/ui/icons";
import { SoftRadar } from "@/components/loaders/soft-radar";
import { cn } from "@/lib/utils";
import type { FileEditStat } from "./edit-stats";
import { useElapsedSeconds } from "./run-ledger";
import type { LiveToolCall } from "./use-live-session";

/* ——— edited files — the header totals and one honest row per file ——— */

function splitPath(path: string): { dir: string; name: string } {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (cut < 0) return { dir: "", name: path };
  return { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) };
}

/** Every file-changing call's honest stats merged per path, first-seen order. */
export function aggregateEdits(calls: LiveToolCall[]): FileEditStat[] {
  const byPath = new Map<string, FileEditStat>();
  for (const call of calls) {
    for (const edit of call.edits ?? []) {
      const prev = byPath.get(edit.path);
      byPath.set(edit.path, {
        path: edit.path,
        added: (prev?.added ?? 0) + edit.added,
        removed: (prev?.removed ?? 0) + edit.removed,
      });
    }
  }
  return [...byPath.values()];
}

export function EditedFilesCard({
  files,
  onReview,
}: {
  files: FileEditStat[];
  /** opens the review surface for this session's changes */
  onReview?: () => void;
}) {
  if (files.length === 0) return null;
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <div
      data-testid="edited-files-card"
      className="rounded-2xl border border-border bg-card/45 p-2.5 shadow-sm"
    >
      <div className="flex items-center gap-2.5 px-1.5 pb-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-secondary/70 text-muted-foreground">
          <FileCode2 className="size-4" strokeWidth={1.7} aria-hidden />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">
            Edited {files.length} file{files.length === 1 ? "" : "s"}
          </span>
          <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-success">
            +{added}
          </span>
          <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-destructive">
            −{removed}
          </span>
        </span>
        {onReview && (
          <button
            type="button"
            onClick={onReview}
            aria-label="Review edited files"
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-secondary/50 px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            Review
          </button>
        )}
      </div>
      <ul className="space-y-px">
        {files.map((file) => {
          const { dir, name } = splitPath(file.path);
          return (
            <li
              key={file.path}
              title={file.path}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors duration-150 hover:bg-accent/40"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-12)]">
                <span className="text-muted-foreground">{dir}</span>
                <span className="text-foreground">{name}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 font-mono text-[length:var(--t-11)] tabular-nums">
                <span className="text-success">+{file.added}</span>
                <span className="text-destructive">−{file.removed}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ——— background jobs — parsed from real job_output results only ——— */

export type BackgroundJobStatus = "running" | "done" | "failed" | "stopped" | "timed_out";

export interface BackgroundJob {
  id: string;
  command: string;
  status: BackgroundJobStatus;
  exitCode: number | null;
  /** ISO timestamp the backend reported for the job's start */
  startedAt: string;
  output: string;
}

/* The exact job_output report (src/main/agent/tools/shell.ts):
   `Job <id> [<status>] exit N · started <iso> · N output chars`
   `Command: <command>` / blank line / output. Anything else is not a
   job report and yields undefined. */
const JOB_REPORT =
  /^Job (.+?) \[(running|done|failed|stopped|timed_out)\](?: exit (-?\d+))? · started (.+?) · \d+ output chars\r?\nCommand: ([^\r\n]*)(?:\r?\n\r?\n([\s\S]*))?$/;

export function parseJobOutput(output: string): BackgroundJob | undefined {
  if (!output) return undefined;
  const match = JOB_REPORT.exec(output.trim());
  if (!match) return undefined;
  const rest = match[6] ?? "";
  return {
    id: match[1]!,
    status: match[2] as BackgroundJobStatus,
    exitCode: match[3] !== undefined ? Number(match[3]) : null,
    startedAt: match[4]!,
    command: match[5]!,
    output: rest === "(no output yet)" ? "" : rest,
  };
}

/** The latest honest report per background job across a turn's tool calls.
    A job polled several times collapses to its most recent report; calls
    that are not job_output (or whose output is not a job report) are skipped. */
export function jobsFromCalls(calls: LiveToolCall[]): BackgroundJob[] {
  const byId = new Map<string, BackgroundJob>();
  for (const call of calls) {
    const short = (call.tool.toLowerCase().split(/[.:]/).pop() ?? "").trim();
    if (short !== "job_output") continue;
    const job = parseJobOutput(call.output ?? "");
    if (job) byId.set(job.id, job);
  }
  return [...byId.values()];
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

const JOB_STATUS_TONE: Record<BackgroundJobStatus, string> = {
  running: "text-[var(--live)]",
  done: "text-success",
  failed: "text-destructive",
  timed_out: "text-destructive",
  stopped: "text-muted-foreground",
};

function jobStatusText(job: BackgroundJob, elapsed: number): string {
  switch (job.status) {
    case "running":
      return elapsed > 0 ? `Running · ${formatElapsed(elapsed)}` : "Running";
    case "done":
      return "Completed";
    case "failed":
      return job.exitCode !== null ? `Failed · exit ${job.exitCode}` : "Failed";
    case "timed_out":
      return "Failed · timed out";
    case "stopped":
      return "Stopped";
  }
}

function JobStatusGlyph({ status }: { status: BackgroundJobStatus }) {
  if (status === "running") {
    return <SoftRadar size={12} className="text-[var(--live)]" label="Running" />;
  }
  if (status === "done") {
    return <CircleCheck className="size-3 text-success/85" strokeWidth={1.8} role="img" aria-label="Completed" />;
  }
  if (status === "stopped") {
    return <CircleStop className="size-3 text-muted-foreground" strokeWidth={1.8} role="img" aria-label="Stopped" />;
  }
  return <CircleAlert className="size-3 text-destructive" strokeWidth={1.9} role="img" aria-label="Failed" />;
}

function BackgroundTaskRow({ job, live }: { job: BackgroundJob; live: boolean }) {
  const [open, setOpen] = useState(false);
  const running = job.status === "running";
  /* the elapsed clock only ticks while the turn streams — a settled turn
     shows the last reported state without pretending it is still moving */
  const elapsed = useElapsedSeconds(job.startedAt, running && live);
  const statusText = jobStatusText(job, elapsed);
  return (
    <div
      data-testid="background-task"
      className="rounded-2xl border border-border bg-card/45 p-2.5 shadow-sm"
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-secondary/70 text-muted-foreground">
          <SquareTerminal className="size-4" strokeWidth={1.7} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
            Background task result{" "}
            <span className="font-normal text-muted-foreground">·</span>{" "}
            <span className="font-mono text-[length:var(--t-12)] font-normal text-foreground/85">
              {job.command}
            </span>
          </span>
          <span
            className={cn(
              "mt-0.5 flex items-center gap-1.5 text-[length:var(--t-11)]",
              JOB_STATUS_TONE[job.status],
            )}
          >
            <JobStatusGlyph status={job.status} />
            <span>{statusText}</span>
          </span>
        </span>
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-90",
          )}
          strokeWidth={1.8}
          aria-hidden
        />
      </button>
      {open && (
        <pre className="scrollbar-minimal mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border/60 bg-secondary/30 px-2.5 py-2 font-mono text-[length:var(--t-11)] leading-relaxed text-foreground/85">
          {job.output || "(no output yet)"}
        </pre>
      )}
    </div>
  );
}

export function BackgroundTaskRows({ calls, live }: { calls: LiveToolCall[]; live?: boolean }) {
  const jobs = useMemo(() => jobsFromCalls(calls), [calls]);
  if (jobs.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {jobs.map((job) => (
        <BackgroundTaskRow key={job.id} job={job} live={!!live} />
      ))}
    </div>
  );
}
