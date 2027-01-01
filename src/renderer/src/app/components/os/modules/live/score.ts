/* The arithmetic behind the Live page. No React in here. */

import { isLive, type WorkKind, type WorkRun } from "@/lib/work-record";

export interface Note {
  key: string;
  run: string;
  runTitle: string;
  index: number;
  title: string;
  kind: WorkKind;
  failed: boolean;
  open: boolean;
  left: number;
  width: number;
  /** Which line of the stave: kinds sit on their own height. */
  row: number;
}
export interface Part {
  agentId: string;
  notes: Note[];
  latest: number;
}

const ROWS: Record<WorkKind, number> = { ask: 0, plan: 0, web: 1, read: 1, other: 2, write: 2, run: 3 };

export function notesOf(runs: readonly WorkRun[], from: number, to: number): Part[] {
  const span = Math.max(1, to - from);
  const parts = new Map<string, Part>();
  for (const run of runs) {
    run.steps.forEach((step, index) => {
      const end = step.end ?? (isLive(run) ? to : step.at);
      if (end < from || step.at > to) return;
      const start = Math.max(from, step.at);
      const part = parts.get(run.agentId) ?? { agentId: run.agentId, notes: [], latest: 0 };
      /* by when the work began, so rows hold still while it goes on */
      part.latest = Math.max(part.latest, run.at);
      part.notes.push({
        key: `${run.id}:${step.id}`,
        run: run.id,
        runTitle: run.title,
        index,
        title: step.title,
        kind: step.kind,
        failed: step.state === "error",
        open: step.end === null && isLive(run),
        left: ((start - from) / span) * 100,
        width: ((Math.min(end, to) - start) / span) * 100,
        row: ROWS[step.kind],
      });
      parts.set(run.agentId, part);
    });
  }
  return [...parts.values()].sort((a, b) => b.latest - a.latest);
}

/** "4 m 12 s", "2 h 05 m". */
export function spell(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} m ${String(seconds % 60).padStart(2, "0")} s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${String(minutes % 60).padStart(2, "0")} m`;
  return `${Math.floor(hours / 24)} days`;
}

const COUNT = ["", "", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

export function headline(names: readonly string[]): string {
  const people = [...new Set(names)];
  if (people.length === 0) return "It is quiet right now";
  if (people.length === 1) return `${people[0]} is working`;
  if (people.length === 2) return `${people[0]} and ${people[1]} are working`;
  return `${COUNT[people.length] ?? people.length} agents are working`;
}

/** Round clock marks across a span, five or so of them. */
export function ticksFor(from: number, to: number): { left: number; label: string }[] {
  const span = to - from;
  const hour = 3_600_000;
  const step = [hour / 6, hour / 4, hour, 2 * hour, 4 * hour, 24 * hour, 48 * hour, 168 * hour].find((size) => span / size <= 7) ?? span / 5;
  const zone = new Date(to).getTimezoneOffset() * 60_000;
  const ticks: { left: number; label: string }[] = [];
  for (let at = Math.ceil((from - zone) / step) * step + zone; at < to; at += step) {
    const left = ((at - from) / span) * 100;
    if (left < 3 || left > 94) continue;
    ticks.push({
      left,
      label: new Date(at).toLocaleString(undefined, step >= 24 * hour ? { day: "numeric", month: "short" } : { hour: "numeric", minute: "2-digit" }),
    });
  }
  return ticks;
}
