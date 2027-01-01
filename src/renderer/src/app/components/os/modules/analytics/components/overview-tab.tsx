"use client";

/* ============================================================================
   ANALYTICS - Overview
   ----------------------------------------------------------------------------
   Drawn from the work itself: what each agent did, in which chat, at which
   hour, and what kind of work it was. Tokens come from the usage the app
   records. Nothing here is a placeholder, so with no work there is one line
   that says so.
   ========================================================================= */

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { UsageSummary } from "@shared/types";
import { Treemap, type TreemapGroup } from "@/components/charts/treemap";
import { WeekHeat } from "@/components/charts/week-heat";
import { formatTokens } from "@/components/os/primitives";
import { KIND_COLOR, KIND_LABEL, type WorkKind, type WorkRun } from "@/lib/work-record";
import { avatarColour } from "../../agents/agent-avatar-data";
import { useFaces } from "../../agents/faces/face-store";
import { DYES, readFace } from "../../agents/faces/spec";
import { Face, useCastRuns } from "../../live/cast";
import { openChat } from "../../live/open-chat";
import { spell } from "../../live/score";
import "../../live/live.css";
import "./overview.css";

const DAY = 86_400_000;
const WINDOW = 30;

const worked = (run: WorkRun): number =>
  run.steps.reduce((sum, step) => sum + Math.max(0, (step.end ?? step.at) - step.at), 0);

const MEASURES = [
  { id: "steps", label: "Steps", of: (run: WorkRun) => run.steps.length, say: (value: number) => `${value} ${value === 1 ? "step" : "steps"}` },
  { id: "time", label: "Time", of: worked, say: spell },
  { id: "tokens", label: "Tokens", of: (run: WorkRun) => run.tokens, say: (value: number) => formatTokens(value) },
] as const;

export function OverviewTab() {
  const { runs, ready, who } = useCastRuns();
  const faces = useFaces((state) => state.faces);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [measure, setMeasure] = useState<(typeof MEASURES)[number]>(MEASURES[0]);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    let here = true;
    void window.selfimpulse
      ?.getUsageSummary?.()
      .then((value) => here && setUsage(value))
      .catch(() => undefined);
    return () => {
      here = false;
    };
  }, []);

  const recent = useMemo(() => runs.filter((run) => run.updated > now - WINDOW * DAY), [runs, now]);
  const steps = useMemo(() => recent.flatMap((run) => run.steps), [recent]);
  const has = (id: string) => id !== "tokens" || recent.some((run) => run.tokens > 0);

  const groups = useMemo<TreemapGroup[]>(() => {
    const byAgent = new Map<string, WorkRun[]>();
    for (const run of recent) byAgent.set(run.agentId, [...(byAgent.get(run.agentId) ?? []), run]);
    return [...byAgent].map(([agentId, list]) => {
      const person = who(agentId);
      const worn = readFace(faces[agentId]);
      return {
        key: agentId || "assistant",
        label: person.name,
        color: worn ? DYES[worn.dye].hex : avatarColour(person.colour).hex,
        mark: <Face person={person} size={24} />,
        leaves: list.map((run) => ({ key: run.id, label: run.title, value: measure.of(run) })),
      };
    });
  }, [recent, measure, who, faces]);

  if (!ready && runs.length === 0) {
    return (
      <div role="status" aria-label="Loading" className="space-y-6">
        <span className="si-wait block h-16 rounded-2xl" />
        <span className="si-wait block h-80 rounded-[20px]" style={{ "--at": 1 } as CSSProperties} />
      </div>
    );
  }
  if (steps.length === 0) {
    return (
      <div className="py-16 text-center">
        <p className="font-serif text-[1.375rem] text-foreground">No work in the last 30 days</p>
        <p className="mt-1 text-[length:var(--t-13)] text-muted-foreground">Once your agents do something, it is counted here.</p>
      </div>
    );
  }

  const tokens = (usage?.days ?? []).slice(-WINDOW).reduce((sum, day) => sum + day.total, 0);
  const failed = steps.filter((step) => step.state === "error").length;
  const figures = [
    { label: "Time worked", value: spell(recent.reduce((sum, run) => sum + worked(run), 0)) },
    { label: "Steps taken", value: steps.length.toLocaleString() },
    ...(tokens > 0 ? [{ label: "Tokens used", value: formatTokens(tokens) }] : []),
    { label: "Went smoothly", value: `${Math.round(((steps.length - failed) / steps.length) * 100)}%` },
  ];

  return (
    <div className="space-y-11">
      <dl className="si-figures">
        {figures.map((figure) => (
          <div key={figure.label}>
            <dd>{figure.value}</dd>
            <dt>{figure.label}</dt>
          </div>
        ))}
      </dl>

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-4">
          <h2 className="font-serif text-[1.25rem] text-foreground">Where the work went</h2>
          <div role="group" aria-label="Measure by" className="flex">
            {MEASURES.filter((entry) => has(entry.id)).map((entry) => (
              <button key={entry.id} type="button" aria-pressed={entry.id === measure.id} onClick={() => setMeasure(entry)} className="h-7 rounded-lg px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground">
                {entry.label}
              </button>
            ))}
          </div>
        </div>
        <Treemap groups={groups} format={measure.say} onPick={(leaf) => openChat(leaf.key)} label="Work by agent and chat, last 30 days" height={340} />
      </section>

      <div className="si-overview-pair">
        <section className="space-y-3">
          <h2 className="font-serif text-[1.25rem] text-foreground">When they work</h2>
          <WeekHeat moments={steps.map((step) => step.at)} label="Steps by weekday and hour" />
        </section>
        <section className="space-y-3">
          <h2 className="font-serif text-[1.25rem] text-foreground">What they do</h2>
          <KindBars steps={steps} now={now} />
        </section>
      </div>
    </div>
  );
}

/** Two weeks as columns; each column is that day's mix of work. */
function KindBars({ steps, now }: { steps: WorkRun["steps"]; now: number }) {
  const [held, setHeld] = useState<WorkKind | null>(null);
  const start = new Date(now).setHours(0, 0, 0, 0) - 13 * DAY;
  const totals = new Map<WorkKind, number>();
  const days = Array.from({ length: 14 }, () => new Map<WorkKind, number>());
  for (const step of steps) {
    totals.set(step.kind, (totals.get(step.kind) ?? 0) + 1);
    const day = Math.round((new Date(step.at).setHours(0, 0, 0, 0) - start) / DAY);
    days[day]?.set(step.kind, (days[day]!.get(step.kind) ?? 0) + 1);
  }
  const kinds = [...totals].sort((a, b) => b[1] - a[1]);
  const most = Math.max(1, ...days.map((day) => [...day.values()].reduce((sum, count) => sum + count, 0)));
  return (
    <div>
      <div className="si-kinds" aria-hidden>
        {days.map((day, index) => (
          <span key={index} title={new Date(start + index * DAY).toLocaleDateString(undefined, { day: "numeric", month: "short" })}>
            {kinds.map(([kind]) =>
              day.has(kind) ? (
                <i key={kind} data-dim={(held !== null && held !== kind) || undefined} style={{ height: `${(day.get(kind)! / most) * 100}%`, background: KIND_COLOR[kind] }} />
              ) : null,
            )}
          </span>
        ))}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-6" onPointerLeave={() => setHeld(null)}>
        {kinds.map(([kind, count]) => (
          <li key={kind} onPointerEnter={() => setHeld(kind)} className="flex h-7 items-center gap-2 text-[length:var(--t-12)] text-muted-foreground transition-colors hover:text-foreground">
            <i aria-hidden className="h-2.5 w-[5px] rounded-full" style={{ background: KIND_COLOR[kind] }} />
            <span className="flex-1">{KIND_LABEL[kind]}</span>
            <span className="tabular-nums text-foreground">{count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
