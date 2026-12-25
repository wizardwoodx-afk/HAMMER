/* ============================================================================
   SESSION · TASK MONITOR DATA
   ----------------------------------------------------------------------------
   Pure derivations for the Task monitor pane, kept out of the component so
   every list stays testable and sourced from real records only:
     · runs       the subagentsList registry merged with live backend pushes
     · artifacts  live artifact events merged with the task snapshot
     · skills     the skills this run actually loaded (read_skill calls)
     · sources    the web pages this run actually read (web/browser calls)
     · memory     durable notes this run actually saved (remember calls)
     · summary    the newest running line the task/step record holds
   Nothing here invents a state: empty input yields an empty list, and a run
   record without a transcript stays without one.
   ========================================================================= */

import type { Artifact, SubagentRun, Task } from "@shared/types";
import { toolCallInput } from "@/lib/tool-call-facts";
import type { LiveTurn } from "./use-live-session";

/* ——— shared text helpers ——— */

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, " ").trim();
}

/** "mcp:web_search" / "web.search" → "web_search" */
function shortTool(tool: string): string {
  const lower = tool.toLowerCase();
  return (lower.split(/[.:]/).pop() ?? lower).trim();
}

function urlFromText(text: string): string | undefined {
  return /https?:\/\/[^\s"'<>)]+/.exec(text)?.[0];
}

function domainFromText(text: string): string | undefined {
  const url = urlFromText(text);
  if (url) {
    try {
      return new URL(url).host;
    } catch {
      /* fall through to the bare host match */
    }
  }
  return /\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i.exec(text)?.[1];
}

/* ——— sub-agent runs: registry + live pushes, one record per id ——— */

/**
 * Merge the polled registry list with the live `onSubagent` pushes. The same
 * run can appear in both; a settled record always wins over a stale running
 * one, otherwise the live push is the newer read. Newest first.
 */
export function mergeRuns(
  registry: SubagentRun[] | null | undefined,
  live: SubagentRun[] | null | undefined,
): SubagentRun[] {
  const byId = new Map<string, SubagentRun>();
  for (const run of registry ?? []) byId.set(run.id, run);
  for (const run of live ?? []) {
    const prev = byId.get(run.id);
    if (!prev) {
      byId.set(run.id, run);
      continue;
    }
    const prevSettled = prev.status !== "running";
    const nextSettled = run.status !== "running";
    byId.set(run.id, prevSettled && !nextSettled ? prev : run);
  }
  return [...byId.values()].sort(
    (a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id),
  );
}

/* ——— artifacts: live events + the task snapshot, newest first ——— */

export function mergeArtifacts(
  live: Artifact[] | null | undefined,
  task: Artifact[] | null | undefined,
): Artifact[] {
  const byId = new Map<string, Artifact>();
  for (const artifact of [...(task ?? []), ...(live ?? [])]) {
    const prev = byId.get(artifact.id);
    if (!prev || artifact.createdAt >= prev.createdAt) byId.set(artifact.id, artifact);
  }
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/* ——— skills actually loaded by this run ——— */

const SKILL_USE_TOOLS = new Set(["read_skill", "skill_use"]);

export function skillsUsedFromTurns(turns: LiveTurn[]): string[] {
  const seen = new Set<string>();
  const used: string[] = [];
  for (const turn of turns) {
    for (const call of turn.toolCalls ?? []) {
      if (!SKILL_USE_TOOLS.has(shortTool(call.tool))) continue;
      const name = oneLine(toolCallInput(call.input));
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      used.push(name);
    }
  }
  return used;
}

/* ——— web sources actually read by this run ——— */

export interface MonitorSource {
  id: string;
  kind: "web" | "browser";
  title: string;
  detail: string;
  at: number;
  url?: string;
}

const WEB_READ_TOOLS = new Set([
  "web_search",
  "web_fetch",
  "browser_open",
  "browser_extract",
  "browser_stealth_search",
  "browser_show",
]);

export function sourcesFromTurns(turns: LiveTurn[]): MonitorSource[] {
  const seen = new Set<string>();
  const sources: MonitorSource[] = [];
  for (const turn of turns) {
    const at = Date.parse(turn.startedAt);
    for (const call of turn.toolCalls ?? []) {
      const tool = shortTool(call.tool);
      if (!WEB_READ_TOOLS.has(tool)) continue;
      const input = oneLine(toolCallInput(call.input));
      const url = urlFromText(input);
      const title =
        url ??
        (input || (tool === "web_search" ? "web search" : tool.replace(/_/g, " ")));
      const detail =
        tool === "web_search"
          ? (domainFromText(call.output ?? "") ?? "web search")
          : url
            ? "page"
            : "browser";
      const key = `${tool}:${title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({
        id: call.id,
        kind: tool.startsWith("browser") ? "browser" : "web",
        title,
        detail,
        at: Number.isFinite(at) ? at : 0,
        ...(url ? { url } : {}),
      });
    }
  }
  return sources;
}

/* ——— durable memory actually written by this run ——— */

export interface MemoryUpdate {
  count: number;
  lastAt?: string;
}

const SAVED_NOTE = /^Saved\./;

export function memoryUpdatesFromTurns(turns: LiveTurn[]): MemoryUpdate {
  let count = 0;
  let lastAt: string | undefined;
  for (const turn of turns) {
    for (const call of turn.toolCalls ?? []) {
      if (shortTool(call.tool) !== "remember") continue;
      if (call.status !== "done") continue;
      if (!SAVED_NOTE.test((call.output ?? "").trim())) continue;
      count += 1;
      lastAt = turn.startedAt;
    }
  }
  return { count, ...(lastAt ? { lastAt } : {}) };
}

/* ——— the summary card: the newest running line the record holds ——— */

export function latestSummary(
  task: Task | null,
  turns: LiveTurn[],
): string | undefined {
  const runningStep = [...(task?.steps ?? [])]
    .reverse()
    .find((step) => step.status === "running");
  if (runningStep) {
    return oneLine(runningStep.title || runningStep.detail || runningStep.tool);
  }

  const lastAgent = [...turns].reverse().find((turn) => turn.role === "agent");
  const note = lastAgent?.notes?.at(-1);
  if (note) return oneLine(note);
  const runningCall = lastAgent?.toolCalls?.findLast((call) => call.status === "running");
  if (runningCall) {
    return oneLine(runningCall.title || runningCall.input || runningCall.tool);
  }
  const planItem =
    task?.status === "running"
      ? [...(task?.plan ?? [])].reverse().find((item) => item.status !== "done")
      : undefined;
  if (planItem) return oneLine(planItem.text);
  const lastCall = lastAgent?.toolCalls?.at(-1);
  if (lastCall) return oneLine(lastCall.title || lastCall.tool);
  return undefined;
}

/** The newest real timestamp the monitor can date its read with. */
export function latestUpdatedAt(
  task: Task | null,
  turns: LiveTurn[],
): string | undefined {
  let best: { iso: string; ms: number } | undefined;
  for (const iso of [task?.updatedAt, turns.at(-1)?.startedAt]) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) continue;
    if (!best || ms > best.ms) best = { iso, ms };
  }
  return best?.iso;
}

/* ——— the elapsed pill's clock: 42 → "0:42", 3725 → "1:02:05" ——— */

export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}
