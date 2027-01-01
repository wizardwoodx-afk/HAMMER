"use client";

/* ============================================================================
   LIVE - who is working, on what, and with whom
   ----------------------------------------------------------------------------
   The stage shows one run: the agent, the helpers it called in, the kinds of
   work it is doing, and a thread of light between the hands that are moving.
   A run that is over can be played back, step by step, on the same stage.
   Under it is the score: one line per agent, one note per step, the way
   parts are written for players who share a clock.
   ========================================================================= */

import { PageTitle } from "@/components/os/primitives/page-title";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowRight, Pause, Play } from "@/components/ui/icons";
import { PageBody, PageScroll } from "@/components/os/primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { KIND_COLOR, KIND_LABEL, isLive, type WorkKind, type WorkRun } from "@/lib/work-record";
import { cn } from "@/lib/utils";
import { colourForRegistryHue, fnv1a, shapeForSeed } from "../agents/agent-avatar-data";
import { Face, useCast, useCastRuns, type Person } from "./cast";
import { openChat } from "./open-chat";
import { headline, notesOf, spell, ticksFor, type Note } from "./score";
import { TablePanel } from "./table-panel";
import "./live.css";

const RANGES = [
  { id: "15m", label: "15 min", ms: 900_000 },
  { id: "1h", label: "1 hour", ms: 3_600_000 },
  { id: "1d", label: "1 day", ms: 86_400_000 },
  { id: "7d", label: "7 days", ms: 604_800_000 },
  { id: "30d", label: "30 days", ms: 2_592_000_000 },
] as const;

export function LiveModule() {
  const { runs, ready, who } = useCastRuns();
  const [chosen, setChosen] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const live = runs.filter(isLive).sort((a, b) => b.at - a.at);
  const busy = live.length > 0;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), busy ? 1000 : 20_000);
    return () => window.clearInterval(timer);
  }, [busy]);

  const shown = [...live, ...runs.filter((run) => !isLive(run) && run.steps.length > 0)];
  /* what you are watching stays until it ends; new work never takes the stage
     away from you, it waits on the shelf */
  const [held, setHeld] = useState<string | null>(null);
  const run =
    shown.find((entry) => entry.id === chosen) ?? live.find((entry) => entry.id === held) ?? live[0] ?? shown[0];
  const watching = run && isLive(run) ? run.id : null;
  useEffect(() => setHeld(watching), [watching]);
  const asking = live.filter((entry) => entry.status === "waiting").length;
  const completedCount = runs.filter((entry) => entry.status === "done").length;
  const { people } = useCast();
  const [cursor, setCursor] = useState<{ run: string; at: number } | null>(null);

  /* Real 24-hour bucketed cadence from actual run timestamps — zero mocks */
  const cadenceBuckets = useMemo(() => {
    const bins = 12;
    const windowMs = 86_400_000;
    const stepMs = windowMs / bins;
    const counts = new Array<number>(bins).fill(0);
    for (const entry of runs) {
      const age = now - (entry.updated || entry.at);
      if (age < 0 || age > windowMs) continue;
      const idx = Math.min(bins - 1, Math.max(0, bins - 1 - Math.floor(age / stepMs)));
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
    return counts;
  }, [runs, now]);

  if (!ready && runs.length === 0) return <LiveSkeleton />;

  return (
    <PageScroll>
      <PageBody>
        <div className="space-y-6">
          <header className="space-y-5">
            <div>
              <PageTitle className="si-editorial-title text-[2.25rem] leading-[1.08] text-foreground">
                {headline(live.map((entry) => who(entry.agentId).name))}
              </PageTitle>
              <p className="mt-1.5 text-[length:var(--t-13)] text-muted-foreground">
                {asking > 0
                  ? `${asking < live.length ? `${asking} waiting` : asking === 1 ? "Waiting" : "All waiting"} for your answer.`
                  : busy
                  ? "Follow the work as it happens, or open a chat to step in."
                  : shown.length > 0
                    ? "Play back anything your agents have finished."
                    : "When an agent starts on something, you will see it here."}
              </p>
            </div>

            <TelemetryRibbon
              active={live.length}
              waiting={asking}
              completed={completedCount}
              agents={people.length}
              buckets={cadenceBuckets}
            />
          </header>

          {run ? (
            <>
              <Stage
                key={run.id}
                run={run}
                person={who(run.agentId)}
                now={now}
                start={cursor?.run === run.id ? cursor.at : undefined}
              />
              <Shelf runs={shown.slice(0, 12)} chosen={run.id} who={who} onChoose={(id) => { setCursor(null); setChosen(id); }} />
              <Score
                runs={runs}
                who={who}
                now={now}
                chosen={run.id}
                onNote={(note) => {
                  setChosen(note.run);
                  setCursor({ run: note.run, at: note.index });
                }}
              />
            </>
          ) : (
            <EmptyStage />
          )}

          <TablePanel />
        </div>
      </PageBody>
    </PageScroll>
  );
}

/* ——— the stage ——— */

interface Hand {
  key: string;
  label: string;
  detail: string;
  person?: Person;
  color: string;
  moving: boolean;
  failed: boolean;
}

function Stage({ run, person, now, start }: { run: WorkRun; person: Person; now: number; start?: number | undefined }) {
  const live = isLive(run);
  const last = Math.max(0, run.steps.length - 1);
  const [at, setAt] = useState(start ?? last);
  const [playing, setPlaying] = useState(false);
  const following = live && start === undefined && !playing;
  const cursor = following ? last : Math.min(at, last);
  const reduced = useAppReducedMotion();

  useEffect(() => {
    if (start !== undefined) {
      setPlaying(false);
      setAt(start);
    }
  }, [start]);
  useEffect(() => {
    if (!playing) return;
    if (at >= last) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setAt((value) => value + 1), 620);
    return () => window.clearTimeout(timer);
  }, [playing, at, last]);

  const seen = run.steps.slice(0, cursor + 1);
  const step = run.steps[cursor];
  const moment = following ? now : (step?.at ?? run.updated);
  const moving = following || playing;

  const hands = useMemo<Hand[]>(() => {
    const helpers = run.helpers
      .filter((helper) => helper.at <= moment + 1000)
      .slice(-3)
      .map<Hand>((helper) => ({
        key: helper.id,
        label: helper.role.charAt(0).toUpperCase() + helper.role.slice(1),
        detail: helper.job,
        person: helperFace(helper.role),
        color: "var(--lumen-b)",
        moving: helper.end === null || helper.end > moment,
        failed: helper.state === "error",
      }));
    const kinds = new Map<WorkKind, { count: number; last: number; title: string; failed: boolean }>();
    seen.forEach((entry, index) => {
      const before = kinds.get(entry.kind);
      kinds.set(entry.kind, { count: (before?.count ?? 0) + 1, last: index, title: entry.title, failed: entry.state === "error" });
    });
    const work = [...kinds]
      .sort((a, b) => b[1].last - a[1].last)
      .slice(0, 5 - helpers.length)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map<Hand>(([kind, entry]) => ({
        key: kind,
        label: KIND_LABEL[kind],
        detail: entry.count === 1 ? entry.title : `${entry.count} steps`,
        color: KIND_COLOR[kind],
        moving: entry.last === cursor && (moving || (step?.end === null && live)),
        failed: entry.failed,
      }));
    return [...helpers, ...work];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, cursor, moment, moving, live]);

  const open = () => openChat(run.id);
  const waiting = run.status === "waiting";

  return (
    <section aria-label={`${person.name}: ${run.title}`} className={cn("si-scene si-grain", (moving || live) && "si-rim")} data-live={moving || undefined}>
      <div className="si-scene-top">
        <p className="min-w-0 truncate text-[length:var(--t-13)] font-medium text-foreground">{run.title}</p>
        <button type="button" onClick={open} className="si-key flex h-8 shrink-0 items-center gap-1.5 px-3 text-[length:var(--t-12)] font-medium focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30">
          {waiting ? "Answer" : "Open chat"}
          <ArrowRight className="size-3.5" strokeWidth={1.8} aria-hidden />
        </button>
      </div>

      <Threads person={person} hands={hands} moving={moving && !reduced} working={moving} />

      <div className="si-scene-foot">
        <p className="si-scene-line" key={step?.id ?? "none"} data-failed={step?.state === "error" || undefined}>
          {waiting && following ? "Waiting for your answer" : (step?.title ?? "Thinking it through")}
        </p>
        <div className="flex items-center gap-3">
          {run.steps.length > 1 && (
            <button
              type="button"
              aria-label={playing ? "Pause" : "Play this run back"}
              onClick={() => {
                if (!playing && at >= last) setAt(0);
                setPlaying((value) => !value);
              }}
              className="si-key grid size-8 shrink-0 place-items-center rounded-full! focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              {playing ? <Pause className="size-3.5" strokeWidth={2} aria-hidden /> : <Play className="size-3.5 translate-x-px" strokeWidth={2} aria-hidden />}
            </button>
          )}
          <Beads run={run} cursor={cursor} onPick={(index) => { setPlaying(false); setAt(index); }} />
          <span className="shrink-0 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
            {spell((following ? now : (step?.end ?? step?.at ?? run.updated)) - run.at)}
          </span>
        </div>
      </div>
    </section>
  );
}

/** One bead per step; the row is also the scrubber. */
function Beads({ run, cursor, onPick }: { run: WorkRun; cursor: number; onPick: (index: number) => void }) {
  if (run.steps.length === 0) return <span className="flex-1" />;
  return (
    <div className="si-steps">
      {run.steps.map((step, index) => (
        <i key={step.id} data-on={index <= cursor || undefined} data-here={index === cursor || undefined} data-failed={step.state === "error" || undefined} style={{ "--k": KIND_COLOR[step.kind] } as CSSProperties} />
      ))}
      <input
        type="range"
        min={0}
        max={run.steps.length - 1}
        value={cursor}
        aria-label="Step"
        aria-valuetext={`Step ${cursor + 1} of ${run.steps.length}: ${run.steps[cursor]?.title ?? ""}`}
        onChange={(event) => onPick(Number(event.target.value))}
      />
    </div>
  );
}

/** A helper has no face of its own to keep, so its role grows one. */
function helperFace(role: string): Person {
  return {
    id: `helper-${role}`,
    name: role,
    colour: colourForRegistryHue(fnv1a(role) % 360).id,
    shape: shapeForSeed(role),
  };
}

/** The agent at the left, its hands at the right, and the threads between. */
function Threads({ person, hands, moving, working }: { person: Person; hands: Hand[]; moving: boolean; working: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const height = 268;
  const from = { x: Math.max(96, width * 0.24), y: height / 2 };
  const right = Math.min(width - 236, width * 0.62);
  const gap = Math.min(56, (height - 40) / Math.max(1, hands.length));
  const spots = hands.map((_, index) => {
    const offset = index - (hands.length - 1) / 2;
    return { x: right - Math.abs(offset) * 16, y: height / 2 + offset * gap };
  });
  return (
    <div ref={ref} className="relative" style={{ height }}>
      <svg aria-hidden width={width} height={height} className="absolute inset-0 overflow-visible">
        {spots.map((spot, index) => {
          const hand = hands[index]!;
          const mid = (spot.x - from.x) * 0.5;
          const path = `M${from.x + 46} ${from.y}C${from.x + 46 + mid * 0.7} ${from.y} ${spot.x - mid} ${spot.y} ${spot.x - 8} ${spot.y}`;
          return (
            <g key={hand.key} style={{ color: hand.failed ? "var(--destructive)" : hand.color }}>
              <path className="si-thread" d={path} data-moving={hand.moving || undefined} />
              {hand.moving && moving && (
                <>
                  <path className="si-thread-light" d={path} pathLength={100} />
                  <circle r="2.6" fill="currentColor">
                    <animateMotion dur="1.5s" repeatCount="indefinite" path={path} calcMode="spline" keyTimes="0;1" keySplines=".45 0 .55 1" />
                  </circle>
                </>
              )}
            </g>
          );
        })}
      </svg>
      <div className="si-lead" data-working={working || undefined} style={{ left: from.x, top: from.y }}>
        <Face person={person} size={104} />
        <span className="si-lead-name">{person.name}</span>
      </div>
      {spots.map((spot, index) => {
        const hand = hands[index]!;
        return (
          <div key={hand.key} className="si-hand" data-moving={hand.moving || undefined} data-failed={hand.failed || undefined} style={{ left: spot.x, top: spot.y, "--k": hand.color, maxWidth: width - spot.x - 12 } as CSSProperties}>
            {hand.person ? <Face person={hand.person} size={44} /> : <i aria-hidden />}
            <span className="min-w-0">
              <b>{hand.label}</b>
              <span>{hand.failed && !hand.moving ? "Ran into a problem" : hand.detail}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function TelemetryRibbon({
  active,
  waiting,
  completed,
  agents,
  buckets,
}: {
  active: number;
  waiting: number;
  completed: number;
  agents: number;
  buckets: readonly number[];
}) {
  const max = Math.max(1, ...buckets);
  const w = 112;
  const h = 24;
  const step = buckets.length > 1 ? w / (buckets.length - 1) : w;
  const points = buckets
    .map((v, i) => `${(i * step).toFixed(1)},${(h - 3 - (v / max) * (h - 6)).toFixed(1)}`)
    .join(" ");
  const hasActivity = buckets.some((v) => v > 0);
  return (
    <div role="group" aria-label="Live telemetry summary" className="si-telemetry-ribbon">
      <div className="si-telemetry-cell">
        <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
          01 · Active runs
        </span>
        <span className={cn("si-telemetry text-[20px] font-medium leading-tight", active > 0 ? "text-[var(--accent-signal,var(--primary))]" : "text-foreground")}>
          {active}
        </span>
      </div>
      <div className="si-telemetry-cell">
        <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
          02 · Waiting
        </span>
        <span className={cn("si-telemetry text-[20px] font-medium leading-tight", waiting > 0 ? "text-[var(--accent-signal,var(--warning))]" : "text-foreground")}>
          {waiting}
        </span>
      </div>
      <div className="si-telemetry-cell">
        <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
          03 · Completed
        </span>
        <span className="si-telemetry text-[20px] font-medium leading-tight text-foreground">
          {completed}
        </span>
      </div>
      <div className="si-telemetry-cell">
        <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
          04 · Agents · 24h
        </span>
        <div className="flex items-end justify-between gap-3">
          <span className="si-telemetry text-[20px] font-medium leading-tight text-foreground">
            {agents}
          </span>
          <svg
            width={w}
            height={h}
            viewBox={`0 0 ${w} ${h}`}
            fill="none"
            aria-hidden
            className="shrink-0 overflow-visible"
          >
            <line
              x1="0"
              y1={h - 3}
              x2={w}
              y2={h - 3}
              stroke="currentColor"
              strokeOpacity="0.12"
              strokeWidth="1"
            />
            {hasActivity && (
              <polyline
                points={points}
                fill="none"
                stroke="var(--accent-signal, currentColor)"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </div>
      </div>
    </div>
  );
}

function EmptyStage() {
  const requestNewSession = useSelfImpulse((state) => state.requestNewSession);
  const { people } = useCast();
  return (
    <section className="si-scene si-grain grid place-items-center px-6 py-16 text-center">
      {people.length > 0 ? (
        <div className="flex justify-center -space-x-3">
          {people.slice(0, 4).map((person) => (
            <Face key={person.id} person={person} size={64} />
          ))}
        </div>
      ) : (
        <svg width="88" height="88" viewBox="0 0 88 88" fill="none" aria-hidden className="text-foreground">
          <circle cx="44" cy="44" r="38" stroke="currentColor" strokeOpacity="0.14" strokeWidth="1" />
          <circle cx="44" cy="44" r="24" stroke="currentColor" strokeOpacity="0.1" strokeWidth="1" strokeDasharray="3 4" />
          <line x1="44" y1="2" x2="44" y2="12" stroke="currentColor" strokeOpacity="0.3" />
          <line x1="44" y1="76" x2="44" y2="86" stroke="currentColor" strokeOpacity="0.3" />
          <line x1="2" y1="44" x2="12" y2="44" stroke="currentColor" strokeOpacity="0.3" />
          <line x1="76" y1="44" x2="86" y2="44" stroke="currentColor" strokeOpacity="0.3" />
          <circle cx="44" cy="44" r="4" fill="var(--accent-signal, currentColor)" fillOpacity="0.7" />
        </svg>
      )}
      <p className="si-editorial-title mt-5 text-[1.5rem] text-foreground">Everyone is standing by</p>
      <p className="mt-1.5 max-w-[38ch] text-[length:var(--t-13)] text-muted-foreground">
        Start a session to observe live tool calls, sub-agent threads, and step playback here.
      </p>
      <button
        type="button"
        onClick={() => requestNewSession()}
        className="mt-5 inline-flex h-9 items-center gap-2 rounded-[var(--shape-control)] bg-[var(--accent-signal,var(--primary))] px-4 text-[length:var(--t-13)] font-medium text-[var(--accent-ink,var(--primary-foreground))] transition-[opacity,transform] duration-150 hover:opacity-92 active:scale-[0.985] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      >
        Start session
      </button>
    </section>
  );
}

/* ——— the runs to choose from ——— */

function Shelf({ runs, chosen, who, onChoose }: { runs: WorkRun[]; chosen: string; who: (id: string) => Person; onChoose: (id: string) => void }) {
  if (runs.length < 2) return null;
  return (
    <div role="group" aria-label="Runs" className="si-shelf scrollbar-none">
      {runs.map((run) => (
        <button key={run.id} type="button" aria-pressed={run.id === chosen} data-live={isLive(run) || undefined} onClick={() => onChoose(run.id)}>
          <Face person={who(run.agentId)} size={30} {...(isLive(run) ? { status: run.status === "waiting" ? "attention" : "running" } as const : {})} />
          <span className="min-w-0 text-left">
            <b>{run.title}</b>
            <span>
              {run.status === "waiting" ? "Waiting for you" : isLive(run) ? "Now" : run.status === "error" ? "Stopped by a problem" : `${run.steps.length} ${run.steps.length === 1 ? "step" : "steps"}`}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

/* ——— the score ——— */

function Score({ runs, who, now, chosen, onNote }: { runs: WorkRun[]; who: (id: string) => Person; now: number; chosen: string; onNote: (note: Note) => void }) {
  const newest = runs[0]?.updated ?? now;
  /* open on the shortest range where several agents can be read together,
     or failing that, the shortest with anything in it */
  const [range, setRange] = useState<(typeof RANGES)[number]>(
    () =>
      RANGES.find((entry) => new Set(runs.filter((run) => now - run.updated < entry.ms).map((run) => run.agentId)).size > 2) ??
      RANGES.find((entry) => now - newest < entry.ms * 0.9) ??
      RANGES[4],
  );
  const from = now - range.ms;
  const parts = useMemo(() => notesOf(runs, from, now), [runs, from, now]);
  const [over, setOver] = useState<Note | null>(null);
  const kinds = [...new Set(parts.flatMap((part) => part.notes.map((note) => note.kind)))];
  const ticks = ticksFor(from, now);

  return (
    <section aria-label="Timeline" className="space-y-3">
      <div className="flex items-end justify-between gap-4">
        <h2 className="font-serif text-[1.25rem] text-foreground">The day in parts</h2>
        <div role="group" aria-label="Range" className="flex">
          {RANGES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={entry.id === range.id}
              onClick={() => setRange(entry)}
              className="h-7 rounded-lg px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground"
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      <div className="si-score" onPointerLeave={() => setOver(null)}>
        {parts.length === 0 && (
          <p className="px-4 py-9 text-center text-[length:var(--t-13)] text-muted-foreground">No work in the last {range.label.replace("1 ", "")}.</p>
        )}
        {parts.map((part) => {
          const person = who(part.agentId);
          return (
            <div key={part.agentId} className="si-part">
              <span className="si-part-name">
                <Face person={person} size={24} />
                <span className="truncate">{person.name}</span>
              </span>
              <span className="si-stave">
                {part.notes.map((note) => (
                  <button
                    key={note.key}
                    type="button"
                    tabIndex={-1}
                    aria-label={note.title}
                    data-row={note.row}
                    data-dim={(over ? over.run !== note.run : false) || undefined}
                    data-chosen={note.run === chosen || undefined}
                    data-failed={note.failed || undefined}
                    data-open={note.open || undefined}
                    onPointerEnter={() => setOver(note)}
                    onClick={() => onNote(note)}
                    style={{ left: `${note.left}%`, width: `max(4px, ${note.width}%)`, "--k": KIND_COLOR[note.kind] } as CSSProperties}
                  />
                ))}
              </span>
            </div>
          );
        })}
        {parts.length > 0 && (
          <div aria-hidden className="si-score-clock">
            {ticks.map((tick) => (
              <span key={tick.left} style={{ left: `${tick.left}%` }}>
                {tick.label}
              </span>
            ))}
            <i className="si-now" />
          </div>
        )}
      </div>

      <div className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--t-12)] text-muted-foreground">
        {over ? (
          <span className="truncate text-foreground">
            {over.title}
            <span className="text-muted-foreground"> · {over.runTitle}</span>
          </span>
        ) : (
          kinds.map((kind) => (
            <span key={kind} className="flex items-center gap-1.5">
              <i aria-hidden className="h-2.5 w-[5px] rounded-full" style={{ background: KIND_COLOR[kind] }} />
              {KIND_LABEL[kind]}
            </span>
          ))
        )}
      </div>
    </section>
  );
}


function LiveSkeleton() {
  return (
    <PageScroll>
      <PageBody>
        <div className="space-y-7" aria-label="Loading" role="status">
          <span className="si-wait block h-9 w-72 rounded-xl" />
          <span className="si-wait block h-[392px] rounded-[26px]" style={{ "--at": 1 } as CSSProperties} />
          <span className="si-wait block h-40 rounded-[20px]" style={{ "--at": 2 } as CSSProperties} />
        </div>
      </PageBody>
    </PageScroll>
  );
}

export default LiveModule;
