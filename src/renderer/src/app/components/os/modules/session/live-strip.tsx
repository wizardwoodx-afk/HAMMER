"use client";

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, Bot, FileCode2, Target, Terminal, type LucideIcon } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TextReveal } from "@/components/loaders/text-reveal";
import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import type { SubagentRun, TerminalSessionInfo } from "@shared/types";
import { BackgroundActivityStrip } from "./background-activity-strip";
import { SubAgentsPopover } from "./sub-agents-popover";

/* ============================================================================
   SESSION MODULE — the live strip (the ONE pill above the composer)
   ----------------------------------------------------------------------------
   One slot, one owner, one pill at a time. The strip has exactly two states:

     reading-old  the reader scrolled up into older turns → ONLY the
                  "Jump to latest" pill (it is the one action that matters)
     live         the reader is at the live edge → the activity/status pill
                  (or nothing when it has nothing to say)

   The state is derived from the thread pin and rendered here, never by two
   sibling branches in the view: `liveStripMode` names the state and
   `liveStripPill` decides the one pill it shows. The hand-off between them is
   a short leave-then-enter swap on a fixed pill frame (opacity + a 2px lift),
   so the composer never jumps and the two pills are never on stage together.
   Reduced motion keeps the opacity fade and drops the travel.

   The status pill folds the running counts in only when they exist:
   subagents, shells, changed files (+added −removed) and the clock. The
   sub-agent count opens the compact roster popover anchored to the pill; a
   pill with any other count opens the Task monitor; a state with nothing to
   open stays plain text, so nothing looks clickable that is not.
   ========================================================================= */

/** One swap's clock: the outgoing pill leaves, then the incoming one settles. */
export const LIVE_STRIP_SWAP_MS = 150;

/** The slot's explicit state: reading old turns, or living at the edge. */
export type LiveStripMode = "reading-old" | "live";

export function liveStripMode(pinned: boolean): LiveStripMode {
  return pinned ? "live" : "reading-old";
}

/** What the one slot shows. Never two of these at once. */
export type LiveStripPill = "jump" | "status" | "none";

export function liveStripPill(
  pinned: boolean,
  statusVisible: boolean,
): LiveStripPill {
  if (!pinned) return "jump";
  return statusVisible ? "status" : "none";
}

/** The leaving pill's classes (exported so the reduced-motion branch is
 *  testable without reading animated inline styles). */
export function liveStripLeaveClasses(leaving: boolean, reduced: boolean): string {
  if (!leaving) return "";
  return reduced ? "opacity-0" : "-translate-y-0.5 opacity-0";
}

/** The arriving pill's classes: the hand-off leaves upward, so the newcomer
 *  rises from 2px below. The fade stays in both modes; only the travel is
 *  dropped under reduced motion. Runs once per swap (the pill is keyed by
 *  state, so a re-render never restarts it). */
export function liveStripEnterClasses(entering: boolean, reduced: boolean): string {
  if (!entering) return "";
  return reduced
    ? "animate-in fade-in-0 duration-150 ease-out"
    : "animate-in fade-in-0 slide-in-from-bottom-[2px] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]";
}

/* ——— the pill frame both states wear: same height, radius, type and lift.
       The visible 1px theme border keeps the pill legible over a busy
       transcript, while a tight contact shadow and a wide, low-alpha
       diffusion in the theme's own neutral shade supply the elevation. ——— */

/** Two-layer neutral elevation (contact + diffusion), exported for the tests. */
export const PILL_ELEVATION =
  "shadow-[0_1px_2px_-1px_var(--elev-shade),0_10px_28px_-12px_var(--elev-shade)]";

export const PILL_FRAME =
  `inline-flex h-7 max-w-full items-center gap-2 rounded-full border border-border bg-card px-3 text-[length:var(--t-12)] leading-normal text-foreground ${PILL_ELEVATION}`;


/** What it is doing is said on the page, not in a floating capsule. */
/* Round eleven: the island is a bordered pill now, never bare text on the
   canvas ("Goal reached" is the house shape). Opaque-enough surface so the
   words stay legible over any theme; a hairline ring + soft tinted shadow
   carry the depth (Apple deference: chrome floats, content leads). */
export const STATUS_FRAME =
  "inline-flex h-8 max-w-full items-center gap-2 rounded-full border border-border bg-card/90 px-3 text-[length:var(--t-13)] leading-normal text-foreground shadow-[0_2px_10px_-4px_var(--elev-shade),inset_0_1px_0_light-dark(oklch(1_0_0/_0.6),oklch(1_0_0/_0.05))] backdrop-blur-sm";

/* ============================================================================
   Jump to latest
   ========================================================================= */

export function JumpToLatest({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Jump to latest"
      className={cn(
        PILL_FRAME,
        "font-medium tabular-nums text-foreground",
        "transition-[background-color,transform] duration-150 ease-out hover:bg-secondary/80 active:scale-[0.97] active:duration-100",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "motion-reduce:transition-none motion-reduce:active:scale-100",
      )}
    >
      <ArrowDown className="size-3.5" strokeWidth={1.8} aria-hidden />
      Jump to latest
    </button>
  );
}

/* ============================================================================
   The activity island (the live state's content)
   ========================================================================= */

export interface IslandView {
  /** the run follows a goal: the island shows that alone */
  goal: boolean;
  subagents: number;
  shells: number;
  /** files the running turn changed */
  files: number;
  added: number;
  removed: number;
  /** the running clock, when a real start time is known */
  clock: string | null;
}

/* ============================================================================
   The step the island speaks
   ----------------------------------------------------------------------------
   A running pill never says a bare "Working": it names the step in -ing form,
   taken from the counts the run really carries (sub-agents dispatched, shells
   running, files edited) and falls back to "Thinking" when nothing more
   specific is known yet. Settled and person-blocked states keep the view's own
   word: those are outcomes, not a spinner that has to justify itself.
   ========================================================================= */

export type IslandPhase = "goal" | "thinking" | "working" | "waiting" | "settled";

type IslandSignal = Pick<IslandView, "goal" | "subagents" | "shells" | "files">;

/** thinking = live but no named step yet · working = a named step is running */
export function islandPhase(
  statusText: string,
  isStreaming: boolean,
  view: IslandSignal,
): IslandPhase {
  if (view.goal) return "goal";
  if (isStreaming) {
    return view.subagents + view.shells + view.files > 0 ? "working" : "thinking";
  }
  return statusText === "Waiting" ? "waiting" : "settled";
}

/** The -ing step a running pill shows; settled words pass through untouched. */
export function islandStepLabel(
  statusText: string,
  isStreaming: boolean,
  view: IslandSignal,
): string {
  if (!isStreaming || view.goal) return statusText;
  if (view.subagents > 0) {
    return `Dispatching ${view.subagents} sub-agent${view.subagents === 1 ? "" : "s"}`;
  }
  if (view.shells > 0) {
    return `Running ${view.shells} command${view.shells === 1 ? "" : "s"}`;
  }
  if (view.files > 0) {
    return `Editing ${view.files} file${view.files === 1 ? "" : "s"}`;
  }
  return statusText === "Working" || statusText.trim() === "" ? "Thinking" : statusText;
}

/** One quiet count inside the island: glyph + number, spelled for AT */
function IslandCount({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  /** what the count means, read by assistive tech */
  label: string;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
      <Icon className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
      <span className="tabular-nums" aria-hidden>
        {children}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** The run clock: visual mono time + the same span spelled once for AT.
    Deliberately OUTSIDE the island's live region, so a clock that ticks
    every second is never re-announced. */
function RunClock({ clock }: { clock: string | null }) {
  if (!clock) return null;
  return (
    <>
      <span
        className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground"
        aria-hidden
      >
        {clock}
      </span>
      <span className="sr-only">Running for {clock}</span>
    </>
  );
}

export function ActivityIsland({
  statusText,
  isStreaming,
  view,
  monitorOpen,
  onPressMonitor,
  runs,
  onOpenRun,
}: {
  statusText: string;
  isStreaming: boolean;
  view: IslandView;
  /** the Task monitor tab is frontmost */
  monitorOpen: boolean;
  /** the monitor opener: opens, or closes an unpinned frontmost monitor */
  onPressMonitor: () => void;
  /** the session's real registry runs behind the sub-agent count */
  runs: SubagentRun[];
  /** open the Task monitor focused on one run */
  onOpenRun: (runId: string) => void;
}) {
  const [rosterOpen, setRosterOpen] = useState(false);
  const reduced = useAppReducedMotion();
  const { goal, subagents, shells, files, added, removed, clock } = view;
  const phase = islandPhase(statusText, isStreaming, view);
  const step = islandStepLabel(statusText, isStreaming, view);
  const hasCounts = subagents > 0 || shells > 0 || files > 0;
  /* the count opens the roster only when the roster really has rows */
  const hasRoster = subagents > 0 && runs.length > 0;
  /* the clock is excluded: it changes every second and must not re-fade */
  const countsKey = `${subagents}|${shells}|${files}`;

  const body = (
    <span
      data-activity-phase={phase}
      className="inline-flex min-w-0 items-center gap-2"
    >
      {goal ? (
        <>
          <Target className="size-3.5 shrink-0 text-ring" strokeWidth={1.8} aria-hidden />
          <span className="truncate font-medium text-foreground">Following goal</span>
          <RunClock clock={clock} />
        </>
      ) : (
        <>
          {/* thinking keeps the subtle pulsing dot; a named step holds it
              steady (the step + clock carry the liveness); reduced motion
              freezes the dot but never removes the words */}
          <span
            aria-hidden
            data-activity-dot
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              phase === "thinking" && "bg-ring",
              phase === "thinking" && !reduced && "animate-pulse-dot",
              phase === "working" && "bg-ring",
              (phase === "waiting" || phase === "settled") &&
                "bg-muted-foreground/60",
              statusText === "Done" && phase === "settled" && "size-3.5 bg-transparent",
            )}
          >
            {statusText === "Done" && phase === "settled" && (
              <svg viewBox="0 0 14 14" fill="none" className="si-tick size-full text-success">
                <path
                  d="M2.8 7.4 5.7 10.2 11.2 4"
                  pathLength={1}
                  stroke="currentColor"
                  strokeWidth={1.7}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </span>
          {/* the one polite live region: only the step word lives inside it,
              so a status change is announced and a clock tick is not */}
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            data-activity-label
            className={cn(
              "truncate font-medium",
              phase === "thinking" ? "text-foreground/85" : "text-foreground",
            )}
          >
            {/* a running step is set letter by letter and breathes while it
                works; the settled word wipes in once and stands still */}
            {isStreaming ? (
              <LiveWord text={step} />
            ) : (
              <TextReveal text={step} growOnly={false} />
            )}
          </span>
          {hasCounts && (
            <span
              key={countsKey}
              className="flex min-w-0 shrink-0 animate-fade-in items-center gap-2 motion-reduce:animate-none"
            >
              {subagents > 0 && (
                <IslandCount
                  icon={Bot}
                  label={`${subagents} running subagent${subagents === 1 ? "" : "s"}`}
                >
                  {subagents}
                </IslandCount>
              )}
              {shells > 0 && (
                <IslandCount
                  icon={Terminal}
                  label={`${shells} running shell${shells === 1 ? "" : "s"}`}
                >
                  {shells}
                </IslandCount>
              )}
              {files > 0 && (
                <IslandCount
                  icon={FileCode2}
                  label={`${files} changed file${files === 1 ? "" : "s"}, ${added} lines added, ${removed} removed`}
                >
                  {files}
                  <span className="pl-1 text-success">+{added}</span>
                  <span className="pl-1 text-destructive">−{removed}</span>
                </IslandCount>
              )}
            </span>
          )}
          <RunClock clock={clock} />
        </>
      )}
    </span>
  );

  const interactive = cn(
    STATUS_FRAME,
    "transition-colors duration-200 ease-out hover:bg-secondary/80",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    "motion-reduce:transition-none",
  );

  /* the goal speaks for itself and has nothing to open; a count does */
  if (goal || !hasCounts) {
    return <div className={STATUS_FRAME}>{body}</div>;
  }
  /* the sub-agent count opens its compact roster, anchored to this pill;
     every other count keeps the Task monitor shortcut */
  if (hasRoster) {
    return (
      <Popover open={rosterOpen} onOpenChange={setRosterOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={interactive}>
            {body}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="center"
          sideOffset={8}
          aria-label="Sub-agent runs"
          className="w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-border/70 bg-card p-0 text-foreground shadow-[var(--shadow-tint)] motion-reduce:animate-none"
        >
          <SubAgentsPopover
            runs={runs}
            onOpenRun={(runId) => {
              setRosterOpen(false);
              onOpenRun(runId);
            }}
            onOpenMonitor={() => {
              setRosterOpen(false);
              onPressMonitor();
            }}
          />
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <button
      type="button"
      onClick={onPressMonitor}
      aria-expanded={monitorOpen}
      aria-label={
        monitorOpen
          ? "Hide the task monitor"
          : "Open the task monitor for the running work"
      }
      className={interactive}
    >
      {body}
    </button>
  );
}

/* ============================================================================
   The slot itself
   ========================================================================= */

/** What keeps running behind the chat, once the reply itself is done. */
export interface BackgroundWork {
  subagents: SubagentRun[];
  shells: TerminalSessionInfo[];
}

/** One chip per kind of running work; pressing it lists the real rows. */
function BackgroundChips({
  work,
  onOpenMonitor,
  onOpenShells,
}: {
  work: BackgroundWork;
  onOpenMonitor: () => void;
  onOpenShells: () => void;
}) {
  const [open, setOpen] = useState<"helpers" | "shells" | null>(null);
  const kinds = [
    { id: "helpers" as const, icon: Bot, count: work.subagents.length, one: "helper", many: "helpers" },
    { id: "shells" as const, icon: Terminal, count: work.shells.length, one: "shell", many: "shells" },
  ].filter((kind) => kind.count > 0);
  return kinds.map(({ id, icon: Icon, count, one, many }) => (
    <Popover key={id} open={open === id} onOpenChange={(next) => setOpen(next ? id : null)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-background-chip={id}
          className={cn(
            STATUS_FRAME,
            "gap-1.5 text-muted-foreground transition-[color,background-color,transform] duration-150 ease-out hover:text-foreground active:scale-[0.97] data-[state=open]:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none",
          )}
        >
          <Icon className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
          <span className="tabular-nums">
            {count} {count === 1 ? one : many}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" sideOffset={8} className="w-[min(22rem,calc(100vw-2rem))] p-1.5">
        <BackgroundActivityStrip
          subagents={id === "helpers" ? work.subagents : []}
          shells={id === "shells" ? work.shells : []}
          onOpenTaskMonitor={() => {
            setOpen(null);
            onOpenMonitor();
          }}
          onOpenInspector={() => {
            setOpen(null);
            onOpenShells();
          }}
        />
      </PopoverContent>
    </Popover>
  ));
}

export interface LiveStripProps {
  /** work that outlives the reply; its chips show only while no reply runs,
      because the running pill already names the same counts */
  background?: BackgroundWork;
  onOpenShells?: () => void;
  /** the reader is at (or near) the live edge of the thread */
  pinned: boolean;
  /** the status pill has something to say (the view's own derivation) */
  statusVisible: boolean;
  statusText: string;
  isStreaming: boolean;
  view: IslandView;
  monitorOpen: boolean;
  onPressMonitor: () => void;
  runs: SubagentRun[];
  onOpenRun: (runId: string) => void;
  onJumpToLatest: () => void;
}

/**
 * The single owner of the slot above the composer. It renders exactly one
 * pill: Jump to latest while reading old turns, the activity island at the
 * live edge (when it has something to say), nothing otherwise. The hand-off
 * leaves first and enters after, so the two never coexist.
 */
export function LiveStrip({
  pinned,
  statusVisible,
  statusText,
  isStreaming,
  view,
  monitorOpen,
  onPressMonitor,
  runs,
  onOpenRun,
  onJumpToLatest,
  background,
  onOpenShells,
}: LiveStripProps) {
  const reduced = useAppReducedMotion();
  const slot = liveStripPill(pinned, statusVisible);
  const [shown, setShown] = useState<LiveStripPill>(slot);
  const [leaving, setLeaving] = useState(false);
  /* true once a hand-off has completed: the very first pill (session open)
     is history and must not animate, every later one enters */
  const swapped = useRef(false);

  useEffect(() => {
    if (slot === shown) {
      setLeaving(false);
      return;
    }
    setLeaving(true);
    const timer = window.setTimeout(
      () => {
        swapped.current = true;
        setShown(slot);
        setLeaving(false);
      },
      reduced ? 0 : LIVE_STRIP_SWAP_MS,
    );
    return () => window.clearTimeout(timer);
  }, [slot, shown, reduced]);

  return (
    <div
      data-thread-anchor="live"
      data-live-strip={liveStripMode(pinned)}
      className="mx-auto mb-3 flex w-full max-w-3xl flex-wrap items-center justify-center gap-1.5"
    >
      <div
        key={shown}
        data-live-strip-pill={shown === "none" ? undefined : shown}
        className={cn(
          "transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
          liveStripLeaveClasses(leaving, reduced),
          leaving
            ? "pointer-events-none"
            : liveStripEnterClasses(swapped.current, reduced),
        )}
      >
        {shown === "jump" ? (
          <JumpToLatest onClick={onJumpToLatest} />
        ) : shown === "status" ? (
          <ActivityIsland
            statusText={statusText}
            isStreaming={isStreaming}
            view={view}
            monitorOpen={monitorOpen}
            onPressMonitor={onPressMonitor}
            runs={runs}
            onOpenRun={onOpenRun}
          />
        ) : null}
      </div>
      {background && !isStreaming && pinned && (
        <BackgroundChips
          work={background}
          onOpenMonitor={onPressMonitor}
          onOpenShells={onOpenShells ?? onPressMonitor}
        />
      )}
    </div>
  );
}
