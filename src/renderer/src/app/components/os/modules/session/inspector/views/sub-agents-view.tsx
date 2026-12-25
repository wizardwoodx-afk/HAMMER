"use client";

import { useState } from "react";
import { Ban, Check, ChevronDown, CircleAlert } from '@/components/ui/icons';
import {
  ActivityStatusLine,
  formatElapsed,
  useLiveElapsed,
} from "@/components/chat/activity";
import { motion } from "framer-motion";
import { FadeGlowText } from "@/components/loaders/fade-glow-text";
import { SiGeoLoader } from "@/components/loaders/impulse-geo-loader";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { SubagentRun } from "@shared/types";

/* ============================================================================
   SESSION INSPECTOR — sub-agents view
   ----------------------------------------------------------------------------
   The swarm at work: one card per REAL registry run (`SubagentRun` records
   from `subagentsList` / backend push events). Status, instruction, timing
   and result all come from the record itself — this view never derives a
   worker state. Clicking a card opens the run's detail in place: role,
   status, full instruction, started/ended + duration, result or error
   verbatim, and the run's own recorded transcript when the backend kept one.
   The backend run record retains NO tool/step list (see
   `src/main/agent/subagents/runStore.ts` — only the bounded `turns`
   transcript, result and permissions are persisted), so none is shown or
   fabricated here.
   ========================================================================= */

/** A registry run plus display enrichment (avatar identity) from the roster. */
export interface SubAgentWork {
  run: SubagentRun;
  name: string;
  title: string;
  glyph: string;
  accentIndex: number;
}

/** "research" → "Research" — the role id as shown; the id itself stays the datum. */
export function subagentRoleLabel(role: string): string {
  return role ? role.charAt(0).toUpperCase() + role.slice(1) : role;
}

/** The run's own status word, capitalized — never a renamed synonym. */
export function subagentStatusLabel(status: SubagentRun["status"]): string {
  return subagentRoleLabel(status);
}

export function runStartedMs(run: SubagentRun): number | undefined {
  const ms = Date.parse(run.startedAt);
  return Number.isFinite(ms) ? ms : undefined;
}

export function runEndedMs(run: SubagentRun): number | undefined {
  if (!run.endedAt) return undefined;
  const ms = Date.parse(run.endedAt);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Real elapsed span: endedAt−startedAt when both exist; for a running run
    the caller passes the current tick. Undefined when the record lacks the
    timestamps to compute it honestly. */
export function runDurationMs(run: SubagentRun, nowMs?: number): number | undefined {
  const start = runStartedMs(run);
  if (start === undefined) return undefined;
  const end = runEndedMs(run) ?? (run.status === "running" ? nowMs : undefined);
  return end === undefined ? undefined : Math.max(0, end - start);
}

function formatStamp(iso: string | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso;
}

/* ————————————————————————————————————————————————————————
   The glyph square — AgentAvatar's tone ladder on a rounded-xl tile.
   Six house tones, picked by accentIndex so a swarm reads as a roster
   of distinct operators, never as clones.
   ———————————————————————————————————————————————————————— */
const GLYPH_TONES = [
  "border-ring/25 bg-ring/10 text-ring",
  "border-chart-3/25 bg-chart-3/10 text-chart-3",
  "border-chart-4/25 bg-chart-4/10 text-chart-4",
  "border-chart-6/25 bg-chart-6/10 text-chart-6",
  "border-success/25 bg-success/10 text-success",
  "border-warning/25 bg-warning/10 text-warning",
] as const;

function GlyphSquare({ agent }: { agent: SubAgentWork }) {
  const tone = GLYPH_TONES[agent.accentIndex % GLYPH_TONES.length] ?? GLYPH_TONES[0];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "flex size-8 shrink-0 cursor-default items-center justify-center rounded-xl border text-[length:var(--t-12)] font-bold",
            tone,
          )}
        >
          {agent.glyph}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        {agent.name} — {agent.title}
      </TooltipContent>
    </Tooltip>
  );
}

/* ————————————————————————————————————————————————————————
   The status zone — the card's right edge, driven by run.status verbatim:
     running   → fade + glow "Running" + a live mono clock off startedAt
     completed → check in a success-tinted circle + "Completed"
     failed    → alert glyph + "Failed"
     cancelled → ban glyph + "Cancelled"
   ———————————————————————————————————————————————————————— */
function StatusZone({ agent }: { agent: SubAgentWork }) {
  const { status } = agent.run;
  /* live clock for running runs only — the hook is hydration-stable
     (it seeds from startedAt, never Date.now, on the first render) */
  const elapsed = useLiveElapsed(
    status === "running" ? runStartedMs(agent.run) : undefined,
    status === "running",
  );

  if (status === "running") {
    return (
      <span className="flex shrink-0 items-center gap-1.5">
        <SiGeoLoader size={13} label="Running" tone="accent" />
        <span className="flex items-center text-[length:var(--t-11)] font-medium text-foreground/85">
          <FadeGlowText text="Running" />
          {elapsed !== undefined && (
            <span className="ml-1 font-mono tabular-nums text-muted-foreground">
              {formatElapsed(elapsed)}
            </span>
          )}
        </span>
      </span>
    );
  }

  if (status === "completed") {
    return (
      <span className="flex shrink-0 items-center gap-1.5">
        <span
          className="flex size-[18px] items-center justify-center rounded-[var(--shape-control)] border border-success/25 bg-success/12"
          aria-hidden
        >
          <Check className="size-2.5 text-success" strokeWidth={2.5} />
        </span>
        <span className="text-[length:var(--t-11)] font-medium text-success">Completed</span>
      </span>
    );
  }

  if (status === "failed") {
    return (
      <span className="flex shrink-0 items-center gap-1.5">
        <CircleAlert className="size-3.5 text-destructive" strokeWidth={1.8} aria-hidden />
        <span className="text-[length:var(--t-11)] font-medium text-destructive">Failed</span>
      </span>
    );
  }

  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <Ban className="size-3 text-muted-foreground/80" strokeWidth={1.8} aria-hidden />
      <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">Cancelled</span>
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   The running track — one calm breathing rule under a run whose
   record says running. Same 1.8s opacity breathe as every skeleton.
   ———————————————————————————————————————————————————————— */
function WorkTrack() {
  return (
    <div
      className="si-shimmer-rail relative mt-2 h-0.5 overflow-hidden rounded-full"
      role="progressbar"
      aria-label="Running"
    />
  );
}

/* ————————————————————————————————————————————————————————
   The run detail — everything the record actually holds, verbatim:
   role, status, full instruction, started/ended + duration, result
   (summary, findings, artifacts) or error, turns count, and the
   persisted transcript turns when present. No step/tool list exists
   on the record, so none is rendered.
   ———————————————————————————————————————————————————————— */
function DetailRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="w-[4.5rem] shrink-0 text-[length:var(--t-11)] text-muted-foreground">
        {label}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 text-foreground/85",
          mono && "font-mono text-[length:var(--t-11)] tabular-nums",
        )}
      >
        {value}
      </span>
    </div>
  );
}

export function SubagentRunDetail({ run }: { run: SubagentRun }) {
  const running = run.status === "running";
  const startMs = runStartedMs(run);
  const liveElapsed = useLiveElapsed(running ? startMs : undefined, running);
  const duration = runDurationMs(
    run,
    running && liveElapsed !== undefined && startMs !== undefined ? startMs + liveElapsed : undefined,
  );
  const turns = run.turns ?? [];

  return (
    <div className="mt-2.5 space-y-2.5 border-t border-border/50 pt-2.5 text-[length:var(--t-12)]">
      <div className="space-y-1">
        <DetailRow label="Role" value={run.role} />
        <DetailRow label="Status" value={run.status} />
        <DetailRow label="Started" value={formatStamp(run.startedAt)} mono />
        <DetailRow
          label="Ended"
          value={run.endedAt ? formatStamp(run.endedAt) : running ? "still running" : "not recorded"}
          mono
        />
        <DetailRow
          label="Duration"
          value={duration !== undefined ? formatElapsed(duration) : "—"}
          mono
        />
        <DetailRow label="Turns" value={`${turns.length} recorded`} mono />
      </div>

      <div>
        <p className="mb-1 text-[length:var(--t-11)] font-medium text-muted-foreground">
          Instruction
        </p>
        <p className="whitespace-pre-wrap break-words leading-relaxed text-foreground/90">
          {run.instruction || "—"}
        </p>
      </div>

      {run.error && (
        <div className="rounded-md border border-destructive/25 bg-destructive/[0.06] px-2 py-1.5">
          <p className="mb-0.5 text-[length:var(--t-11)] font-medium text-destructive">Error</p>
          <p className="whitespace-pre-wrap break-words leading-relaxed text-destructive/90">
            {run.error}
          </p>
        </div>
      )}

      {run.result && (
        <div>
          <p className="mb-1 text-[length:var(--t-11)] font-medium text-muted-foreground">
            Result
          </p>
          <p className="whitespace-pre-wrap break-words leading-relaxed text-foreground/90">
            {run.result.summary}
          </p>
          {run.result.findings.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed text-foreground/85">
              {run.result.findings.map((finding, i) => (
                <li key={i} className="break-words">
                  {finding}
                </li>
              ))}
            </ul>
          )}
          {run.result.artifacts && run.result.artifacts.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
              {run.result.artifacts.map((artifact, i) => (
                <li key={i} className="break-all">
                  {artifact}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div>
        <p className="mb-1 text-[length:var(--t-11)] font-medium text-muted-foreground">
          Transcript
        </p>
        {turns.length === 0 ? (
          <p className="text-muted-foreground">No transcript recorded for this run.</p>
        ) : (
          <ol className="space-y-2">
            {turns.map((turn, i) => (
              <li key={i} className="rounded-md bg-secondary/50 px-2 py-1.5">
                <p className="mb-0.5 flex items-baseline gap-2 text-[length:var(--t-11)] text-muted-foreground">
                  <span className="font-medium text-foreground/75">{turn.role}</span>
                  <span className="font-mono tabular-nums">{formatStamp(turn.at)}</span>
                </p>
                <p className="whitespace-pre-wrap break-words leading-relaxed text-foreground/90">
                  {turn.content}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   One card — identity row (glyph, name, title, status), the task line
   in mono, the shimmer track while running, and the run detail one
   click below the header.
   ———————————————————————————————————————————————————————— */
function SubAgentCard({ agent, index }: { agent: SubAgentWork; index: number }) {
  const [open, setOpen] = useState(false);
  const running = agent.run.status === "running";
  const instruction = agent.run.instruction.replace(/\s+/g, " ").trim();
  return (
    <motion.article
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.18,
        ease: [0.23, 1, 0.32, 1],
        delay: Math.min(index, 6) * 0.025,
      }}
      className={cn(
        "px-3 py-2.5 transition-colors duration-200",
        running && "bg-ring/[0.035]",
        open && "bg-accent/15",
      )}
    >
      {/* identity row — the toggle for the run detail */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`${agent.name} — ${subagentStatusLabel(agent.run.status)}. ${open ? "Hide" : "Show"} run detail`}
        className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors duration-150 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
      >
        <GlyphSquare agent={agent} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[length:var(--t-13)] font-medium leading-tight text-foreground">
            {agent.name}
          </span>
          <span className="block truncate text-[length:var(--t-11)] leading-tight text-muted-foreground">
            {agent.title}
          </span>
        </span>
        <StatusZone agent={agent} />
        <ChevronDown
          className={cn(
            "size-3 shrink-0 text-muted-foreground/80 transition-transform duration-200",
            !open && "-rotate-90",
          )}
          strokeWidth={1.8}
          aria-hidden
        />
      </button>
      {/* instruction line — mono micro, one clipped line (full text in the detail) */}
      <p
        className="mt-1.5 truncate pl-[2.625rem] font-mono text-[length:var(--t-11)] leading-relaxed text-muted-foreground"
        title={agent.run.instruction}
      >
        {instruction}
      </p>
      {running && <WorkTrack />}
      {open && (
        <div className="pl-[2.625rem]">
          <SubagentRunDetail run={agent.run} />
        </div>
      )}
    </motion.article>
  );
}

/* ————————————————————————————————————————————————————————
   The empty swarm — a calm, static glyph trio (no perpetual
   pulsing: an empty roster is a settled state, and settled
   states stay quiet) instead of a bare blank.
   ———————————————————————————————————————————————————————— */
function EmptySwarm() {
  return (
    <div className="animate-fade-in flex flex-col items-center justify-center gap-3 px-6 py-6 text-center">
      <div className="flex flex-col items-center gap-1" aria-hidden>
        <span className="size-1.5 rounded-full bg-ring/70" />
        <span className="flex gap-1.5">
          <span className="size-1.5 rounded-full bg-ring/30" />
          <span className="size-1.5 rounded-full bg-ring/30" />
        </span>
      </div>
      <div className="space-y-0.5">
        <p className="text-[length:var(--t-12)] font-medium text-foreground">
          No sub-agents yet
        </p>
        <p className="text-[length:var(--t-11)] text-muted-foreground">
          Ask the agent to delegate work
        </p>
      </div>
    </div>
  );
}

export function SubAgentsView({
  agents,
  streaming,
}: {
  agents: SubAgentWork[];
  streaming?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2.5 p-3">
      {/* while the session streams, a live dispatch headline rides above the
          swarm — even while it is empty ("dispatching…" before the roster) */}
      {streaming && (
        <div className="animate-fade-in px-0.5">
          <ActivityStatusLine kind="sub-agents" live />
        </div>
      )}
      {agents.length === 0 ? (
        <EmptySwarm />
      ) : (
        <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/70 bg-card">
          {agents.map((agent, i) => (
            <SubAgentCard key={agent.run.id} agent={agent} index={i} />
          ))}
        </div>
      )}
    </div>
  );
}
