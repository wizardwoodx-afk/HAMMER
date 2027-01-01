"use client";

/* ============================================================================
   SESSION · CONTEXT PANE
   ----------------------------------------------------------------------------
   What the running session's context window is made of, read from the main
   process (`context:breakdown`): the real transcript plus the real catalogs
   the next request carries (system prompt, tool catalog, skill index, MCP
   instructions, project rules, and the engine's compaction budget).
     · header   the percent of the budget used, the used/budget pair, the
                cache hit share only when a real source reported one, exact
                counts on demand, and the reading as a file
     · bar      one segment per category against the limit, which is marked
     · map      every category as a tile, its area its share
     · series   what each message added, or the running total
     · rows     Session sources and Setup & rules; a row opens to the largest
                single things inside it
   One category is in hand at a time. Point at it anywhere and it lights up
   everywhere while the rest step back; click and it stays, open.
   Everything is an estimate from the app's char/4 token estimator except a
   provider measurement when one exists; nothing here manufactures a number.
   ========================================================================= */

import { formatTokens as compactTokens } from "@/components/agent-ui/format";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { ContextBreakdownCategory, ContextBreakdownCategoryId, ContextBreakdownView } from "@shared/types";
import {
  Bot,
  Brain,
  ChevronRight,
  Download,
  FileText,
  FolderOpen,
  Layers,
  MessageSquare,
  Plug,
  ReceiptText,
  ScrollText,
  Sparkles,
  Terminal,
  Wrench,
  type LucideIcon,
} from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { layoutMap, timeBars, type TimeBar } from "./context-map";

/** A calmer beat than the live surface's 1.5s: every read rebuilds the tool
 *  catalog and the prompt in main, so the pane trades freshness for cost. */
const DEFAULT_REFRESH_MS = 15000;

/** Session sources: the transcript itself, in reading order. */
const SESSION_IDS: readonly ContextBreakdownCategoryId[] = [
  "messages",
  "subagents",
  "files",
  "toolResults",
  "thinking",
  "checkpoint",
];

/** Setup sources: what rides beside the transcript on the next request. */
const SETUP_IDS: readonly ContextBreakdownCategoryId[] = [
  "system",
  "tools",
  "skills",
  "mcp",
  "rules",
];

const CATEGORY_ICON: Record<ContextBreakdownCategoryId, LucideIcon> = {
  messages: MessageSquare,
  subagents: Bot,
  files: FolderOpen,
  toolResults: Terminal,
  thinking: Brain,
  checkpoint: ReceiptText,
  system: ScrollText,
  tools: Wrench,
  skills: Sparkles,
  mcp: Plug,
  rules: FileText,
  unattributed: Layers,
};

/* One colour per category, the same in the bar, the map, the chart and the
   rows. Setup sources sit closer to grey: they are the room, not the talk. */
const CATEGORY_COLOUR: Record<ContextBreakdownCategoryId, string> = {
  messages: "var(--chart-1)",
  toolResults: "var(--success)",
  files: "var(--chart-3)",
  thinking: "var(--chart-4)",
  subagents: "var(--chart-6)",
  checkpoint: "color-mix(in oklab, var(--chart-1) 55%, var(--muted-foreground))",
  system: "color-mix(in oklab, var(--chart-1) 30%, var(--muted-foreground))",
  tools: "color-mix(in oklab, var(--chart-6) 45%, var(--muted-foreground))",
  skills: "color-mix(in oklab, var(--chart-2) 60%, var(--muted-foreground))",
  mcp: "color-mix(in oklab, var(--success) 40%, var(--muted-foreground))",
  rules: "color-mix(in oklab, var(--chart-4) 40%, var(--muted-foreground))",
  unattributed: "color-mix(in oklab, var(--muted-foreground) 55%, transparent)",
};

const colourOf = (id: ContextBreakdownCategoryId): CSSProperties =>
  ({ "--cat": CATEGORY_COLOUR[id] }) as CSSProperties;

/* ── formatting ─────────────────────────────────────────────────────────── */

function groupDigits(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Raw shows the exact grouped count; the default is the compact form. */
export function formatTokens(value: number, raw: boolean): string {
  return raw ? groupDigits(value) : compactTokens(value);
}

/** Percent with the honest under-one case; the view already rounds. */
export function formatPercent(value: number): string {
  if (value > 0 && value < 1) return "<1%";
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}

/* ── the bridge read (fail-soft; the last good view survives an error) ──── */

function useContextBreakdown(taskId: string | null, refreshMs: number) {
  const [view, setView] = useState<ContextBreakdownView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!taskId) {
      setView(null);
      setError(null);
      return;
    }
    let active = true;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await window.selfimpulse?.contextBreakdown?.(taskId);
        if (!active) return;
        if (next) {
          setView(next);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      } finally {
        inFlight = false;
      }
    };
    void load();
    if (refreshMs <= 0) return () => { active = false; };
    const id = window.setInterval(() => void load(), refreshMs);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [taskId, refreshMs]);
  return { view, error };
}

/* ── the category in hand, shared by every part of the pane ─────────────── */

interface Hand {
  /** the one lit now: what the pointer is on, else what was clicked */
  lit: ContextBreakdownCategoryId | null;
  /** the one that was clicked and stays */
  held: ContextBreakdownCategoryId | null;
  point: (id: ContextBreakdownCategoryId | null, words?: string) => void;
  hold: (id: ContextBreakdownCategoryId) => void;
}

function stance(hand: Hand, id: ContextBreakdownCategoryId | undefined): "lit" | "back" | undefined {
  if (!hand.lit) return undefined;
  return hand.lit === id ? "lit" : "back";
}

/* ── small shared pieces ───────────────────────────────────────────────── */

function ContextRing({ percent }: { percent: number }) {
  const share = Math.min(100, Math.max(0, percent));
  return (
    <svg
      role="img"
      aria-label={`${percent} percent of the context budget used`}
      viewBox="0 0 20 20"
      className="size-5 shrink-0 -rotate-90"
    >
      <circle cx="10" cy="10" r="7.5" fill="none" strokeWidth="2.5" className="stroke-foreground/12" />
      <circle
        cx="10"
        cy="10"
        r="7.5"
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        pathLength={100}
        strokeDasharray={`${share} 100`}
        className={cn(
          "transition-[stroke-dasharray,stroke] duration-500 ease-out motion-reduce:transition-none",
          percent >= 90 ? "stroke-destructive" : percent >= 75 ? "stroke-warning" : "stroke-foreground",
        )}
      />
    </svg>
  );
}

function SectionTitle({ children, total }: { children: ReactNode; total?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 pb-1.5 text-[length:var(--t-12)] text-muted-foreground">
      <h3 className="font-medium">{children}</h3>
      {total && <span className="text-[length:var(--t-11)] tabular-nums">{total}</span>}
    </div>
  );
}

function QuietLine({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 py-10 text-center">
      <p className="text-[length:var(--t-12)] text-muted-foreground">{title}</p>
      {detail && (
        <p className="max-w-[28ch] truncate text-[length:var(--t-11)] text-muted-foreground">{detail}</p>
      )}
    </div>
  );
}

const QUIET_KEY =
  "inline-flex h-6 items-center rounded-md px-1.5 text-[length:var(--t-11)] font-medium transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40";

/* ── the map ───────────────────────────────────────────────────────────── */

const MAP_ASPECT = 3.4;

function ContextMap({
  categories,
  hand,
  raw,
}: {
  categories: ContextBreakdownCategory[];
  hand: Hand;
  raw: boolean;
}) {
  const tiles = useMemo(
    () => layoutMap(categories, (category) => category.tokens, MAP_ASPECT),
    [categories],
  );
  return (
    <div className="si-map relative w-full" style={{ aspectRatio: MAP_ASPECT }}>
      {tiles.map(({ item, left, top, width, height }) => {
        const Icon = CATEGORY_ICON[item.id];
        const roomy = width >= 17 && height >= 40;
        const wordy = width >= 24 && height >= 40;
        /* a sliver has no room for its own padding, let alone an icon */
        const bare = width < 8 || height < 14;
        /* translate by tile-relative percentages so movement stays on the
           compositor instead of animating left/top/width/height */
        const tx = width > 0 ? (left / width) * 100 : 0;
        const ty = height > 0 ? (top / height) * 100 : 0;
        return (
          <button
            key={item.id}
            type="button"
            aria-label={`${item.label}, ${formatTokens(item.tokens, raw)} tokens, ${formatPercent(item.percent)}`}
            aria-pressed={hand.held === item.id}
            data-stance={stance(hand, item.id)}
            onPointerEnter={() =>
              hand.point(item.id, `${item.label} · ${formatTokens(item.tokens, raw)} (${formatPercent(item.percent)})`)
            }
            onFocus={() => hand.point(item.id)}
            onBlur={() => hand.point(null)}
            onClick={() => hand.hold(item.id)}
            className="si-map-tile"
            data-bare={bare || undefined}
            style={{
              ...colourOf(item.id),
              width: `${width}%`,
              height: `${height}%`,
              transform: `translate(${tx}%, ${ty}%)`,
            }}
          >
            <span className="si-map-face">
              <span className="flex min-w-0 items-center gap-1.5">
                {!bare && (
                  <Icon className="size-3.5 shrink-0 text-[var(--cat)]" strokeWidth={1.8} aria-hidden />
                )}
                {wordy && <span className="truncate font-medium">{item.label}</span>}
              </span>
              {roomy && (
                <span className="flex min-w-0 items-baseline gap-1.5 tabular-nums">
                  <span className="text-[length:var(--t-14)] font-semibold">{formatPercent(item.percent)}</span>
                  {wordy && (
                    <span className="truncate text-[length:var(--t-11)] text-muted-foreground">
                      {formatTokens(item.tokens, raw)}
                    </span>
                  )}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ── added over time ───────────────────────────────────────────────────── */

type TimeView = "added" | "total";

function TimeChart({ bars, hand, raw }: { bars: TimeBar[]; hand: Hand; raw: boolean }) {
  const [mode, setMode] = useState<TimeView>("added");
  const valueOf = (bar: TimeBar) => (mode === "added" ? bar.added : bar.total);
  const peak = bars.reduce((max, bar) => Math.max(max, valueOf(bar)), 0);
  /* the first bar holds what was there before the first word, so the peak
     that means something is the biggest one after it */
  const addedPeak = bars.slice(bars.length > 1 ? 1 : 0).reduce((max, bar) => Math.max(max, bar.added), 0);
  const first = bars[0]!;
  const last = bars[bars.length - 1]!;
  return (
    <section className="mt-4" aria-label="Added over time">
      <div className="flex items-baseline justify-between gap-2 pb-1.5">
        <h3 className="text-[length:var(--t-12)] font-medium text-muted-foreground">Added over time</h3>
        <div role="group" aria-label="Chart shows" className="flex items-center gap-0.5">
          {(["added", "total"] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => setMode(id)}
              className={cn(
                QUIET_KEY,
                mode === id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {id === "added" ? "Added" : "Total"}
            </button>
          ))}
        </div>
      </div>
      <div className="si-chart rounded-lg px-2 pb-1.5 pt-2.5">
        <div className="flex h-14 items-end gap-[2px]">
          {bars.map((bar) => {
            const name = bar.from === bar.to ? `Message ${bar.from}` : `Messages ${bar.from}-${bar.to}`;
            const setup = mode === "added" && bar.from === 1;
            return (
              <button
                key={bar.key}
                type="button"
                tabIndex={-1}
                aria-label={`${name}, ${formatTokens(valueOf(bar), raw)} tokens`}
                data-stance={stance(hand, bar.category)}
                onPointerEnter={() =>
                  hand.point(
                    bar.category ?? null,
                    `${name} · ${mode === "added" ? "+" : ""}${formatTokens(valueOf(bar), raw)}${setup ? " with setup" : ""}`,
                  )
                }
                onClick={() => bar.category && hand.hold(bar.category)}
                className="si-bar flex h-full min-w-0 flex-1 items-end"
                style={bar.category ? colourOf(bar.category) : undefined}
              >
                <span
                  className={cn("si-bar-fill", setup && "si-bar-setup")}
                  style={{ transform: `scaleY(${(peak > 0 ? Math.max(4, (valueOf(bar) / peak) * 100) : 4) / 100})` }}
                />
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between gap-2 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          <span>
            #{first.from} · {formatTokens(first.total, raw)}
          </span>
          <span>
            peak{" "}
            {mode === "added" ? `+${formatTokens(addedPeak, raw)}` : formatTokens(peak, raw)}
          </span>
          <span>
            #{last.to} · {formatTokens(last.total, raw)}
          </span>
        </div>
      </div>
    </section>
  );
}

/* ── the rows ──────────────────────────────────────────────────────────── */

/** Enough to see the pattern; the rest is one click further. */
const ITEMS_AT_FIRST = 8;

function CategoryRow({
  category,
  largest,
  raw,
  hand,
}: {
  category: ContextBreakdownCategory;
  /** Tokens of the biggest row: the mini bar normalizes to it. */
  largest: number;
  raw: boolean;
  hand: Hand;
}) {
  const Icon = CATEGORY_ICON[category.id];
  const width = largest > 0 ? Math.max(2, (category.tokens / largest) * 100) : 0;
  const items = category.items ?? [];
  const open = hand.held === category.id;
  const [all, setAll] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const shown = all || raw ? items : items.slice(0, ITEMS_AT_FIRST);
  const count = category.itemCount ?? items.length;

  /* a click on the map can open a row that is out of sight */
  useEffect(() => {
    if (!open) {
      setAll(false);
      return;
    }
    const raf = window.requestAnimationFrame(() =>
      rowRef.current?.scrollIntoView?.({ block: "nearest" }),
    );
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  return (
    <li
      ref={rowRef}
      data-stance={stance(hand, category.id)}
      data-open={open || undefined}
      className="si-row"
      style={colourOf(category.id)}
    >
      <button
        type="button"
        aria-expanded={items.length > 0 ? open : undefined}
        onPointerEnter={() => hand.point(category.id)}
        onClick={() => hand.hold(category.id)}
        className="flex h-8 w-full items-center gap-2.5 px-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
      >
        <Icon className="size-3.5 shrink-0 text-[var(--cat)]" strokeWidth={1.8} aria-hidden />
        <span className="min-w-0 shrink-0 truncate text-[length:var(--t-12)] font-medium text-foreground">
          {category.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-11)] text-muted-foreground">
          {category.meta}
        </span>
        <span aria-hidden className="h-[3px] w-[22%] shrink-0 overflow-hidden rounded-full bg-foreground/8">
          <span
            className="block h-full w-full origin-left rounded-full bg-[var(--cat)] transition-transform duration-300 ease-out motion-reduce:transition-none"
            style={{ transform: `scaleX(${width / 100})` }}
          />
        </span>
        <span className="min-w-10 shrink-0 text-right text-[length:var(--t-12)] font-medium tabular-nums text-foreground">
          {formatTokens(category.tokens, raw)}
        </span>
        <span className="w-10 shrink-0 text-right text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {formatPercent(category.percent)}
        </span>
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-out motion-reduce:transition-none",
            open && "rotate-90",
            items.length === 0 && "opacity-0",
          )}
          strokeWidth={2}
          aria-hidden
        />
      </button>

      <div className="si-unfold" data-open={open && items.length > 0 ? "" : undefined}>
        <div inert={!open} className="min-h-0 overflow-hidden">
          <ul className="space-y-px pb-1 pl-[34px] pr-2.5">
            {shown.map((item, index) => (
              <li
                key={`${index}-${item.label}`}
                className="flex h-6 items-center gap-3 text-[length:var(--t-11)]"
              >
                <span className="min-w-0 flex-1 truncate text-foreground/85" title={item.label}>
                  {item.label}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatTokens(item.tokens, raw)}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-2 pb-2 pl-[28px] pr-2.5 text-[length:var(--t-11)] text-muted-foreground">
            {items.length > shown.length && (
              <button
                type="button"
                onClick={() => setAll(true)}
                className={cn(QUIET_KEY, "hover:bg-foreground/[0.06] hover:text-foreground")}
              >
                Show {items.length - shown.length} more
              </button>
            )}
            {count > items.length && (
              <span className="px-1.5">
                Largest {items.length} of {count}
              </span>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

/* ── the pane ──────────────────────────────────────────────────────────── */

export interface ContextPaneProps {
  /** The backend task whose context this reads; null on a session with none. */
  taskId: string | null;
  /** Poll beat in ms; 0 reads once (tests, or a frozen surface). */
  refreshMs?: number;
}

export function ContextPane({ taskId, refreshMs = DEFAULT_REFRESH_MS }: ContextPaneProps) {
  const { view, error } = useContextBreakdown(taskId, refreshMs);
  const [raw, setRaw] = useState(false);
  const [pointed, setPointed] = useState<ContextBreakdownCategoryId | null>(null);
  const [held, setHeld] = useState<ContextBreakdownCategoryId | null>(null);
  const [words, setWords] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  const point = useCallback((id: ContextBreakdownCategoryId | null, next?: string) => {
    setPointed(id);
    setWords(next ?? null);
  }, []);
  const hold = useCallback(
    (id: ContextBreakdownCategoryId) => setHeld((current) => (current === id ? null : id)),
    [],
  );
  const hand: Hand = { lit: pointed ?? held, held, point, hold };

  /* the label follows the pointer without a render per move */
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const body = bodyRef.current;
    const tip = tipRef.current;
    if (!body || !tip) return;
    const box = body.getBoundingClientRect();
    const half = tip.offsetWidth / 2 + 8;
    const x = Math.min(box.width - half, Math.max(half, event.clientX - box.left));
    tip.style.transform = `translate3d(${x}px, ${event.clientY - box.top + 18}px, 0) translateX(-50%)`;
  };

  const byId = useMemo(() => {
    const map = new Map<ContextBreakdownCategoryId, ContextBreakdownCategory>();
    for (const category of view?.categories ?? []) map.set(category.id, category);
    return map;
  }, [view]);

  const painted = useMemo(
    () => (view?.categories ?? []).filter((category) => category.tokens > 0),
    [view],
  );
  const largest = painted.reduce((max, category) => Math.max(max, category.tokens), 0);
  const bars = useMemo(() => timeBars(view?.series ?? []), [view]);
  const cacheHit = view?.cacheHitPercent ?? null;

  /* tool descriptions are sent beside the conversation and never fill its
     limit, so they are on the map but not in the gauge (the same rule the
     meter at the top of the window follows) */
  const beside = byId.get("tools")?.tokens ?? 0;
  const used = view ? Math.max(0, view.total - beside) : 0;
  const budget = view?.budget ?? 0;
  const percent = budget > 0 ? Math.round((used / budget) * 100) : 0;
  const span = Math.max(used, budget) || 1;

  /* what the last reading added, said once and then gone */
  const lastUsed = useRef<{ taskId: string; used: number } | null>(null);
  const [grew, setGrew] = useState<{ by: number; key: number } | null>(null);
  useEffect(() => {
    if (!view) return;
    const before = lastUsed.current;
    lastUsed.current = { taskId: view.taskId, used };
    if (before?.taskId === view.taskId && used > before.used) {
      setGrew((current) => ({ by: used - before.used, key: (current?.key ?? 0) + 1 }));
    }
  }, [view, used]);

  const rowsFor = (ids: readonly ContextBreakdownCategoryId[]): ContextBreakdownCategory[] =>
    ids
      .map((id) => byId.get(id))
      .filter((category): category is ContextBreakdownCategory => Boolean(category && category.tokens > 0))
      .sort((a, b) => b.tokens - a.tokens);
  const sumOf = (rows: ContextBreakdownCategory[]) =>
    formatTokens(rows.reduce((sum, row) => sum + row.tokens, 0), raw);

  const sessionRows = rowsFor(SESSION_IDS);
  const setupRows = rowsFor(SETUP_IDS);
  const unattributed = byId.get("unattributed");

  const save = () => {
    if (!view) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(view, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `context-${view.taskId}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const row = (category: ContextBreakdownCategory) => (
    <CategoryRow key={category.id} category={category} largest={largest} raw={raw} hand={hand} />
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      {/* ── the gauge: percent, used/budget, cache hit, raw, save ── */}
      <header className="shrink-0 px-4 pb-3 pt-3.5">
        <div className="flex items-center gap-2">
          <ContextRing percent={percent} />
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
            <span className="text-[length:var(--t-16)] font-semibold tracking-[-0.01em] text-foreground">
              {percent}%
            </span>
            <span className="truncate">
              {view
                ? `${formatTokens(used, raw)} / ${formatTokens(budget, raw)} tokens`
                : "No reading yet"}
            </span>
            {cacheHit !== null && <span>Cache hit {formatPercent(cacheHit)}</span>}
            {grew && (
              <span key={grew.key} aria-hidden className="si-grew font-medium text-foreground">
                +{formatTokens(grew.by, raw)}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-pressed={raw}
            title="Exact counts, and every item"
            onClick={() => setRaw((value) => !value)}
            className={cn(
              QUIET_KEY,
              raw
                ? "bg-foreground/[0.09] text-foreground"
                : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
            )}
          >
            Raw
          </button>
          <button
            type="button"
            aria-label="Save this reading as a file"
            title="Save this reading as a file"
            disabled={!view}
            onClick={save}
            className={cn(
              QUIET_KEY,
              "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-40",
            )}
          >
            <Download className="size-3.5" strokeWidth={1.8} aria-hidden />
          </button>
        </div>
        {view && view.total > 0 && (
          <div
            className="relative mt-3 flex h-1 gap-px rounded-full bg-foreground/8"
            onPointerLeave={() => point(null)}
            aria-hidden
          >
            {painted
              .filter((category) => category.id !== "tools")
              .map((category) => (
                <span
                  key={category.id}
                  data-stance={stance(hand, category.id)}
                  onPointerEnter={() => point(category.id)}
                  onClick={() => hold(category.id)}
                  className="si-segment"
                  style={{
                    ...colourOf(category.id),
                    width: `${(category.tokens / span) * 100}%`,
                  }}
                />
              ))}
            <span
              title="The limit: older messages are folded into a summary here"
              className="absolute -inset-y-[3px] w-px bg-foreground/50"
              style={{ left: `calc(${(budget / span) * 100}% - 1px)` }}
            />
          </div>
        )}
      </header>

      {/* ── body ── */}
      <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
        {!taskId ? (
          <QuietLine title="Context is measured once this session has a task." />
        ) : error && !view ? (
          <QuietLine title="The context reading did not arrive." detail={error} />
        ) : !view ? (
          <QuietLine title="Reading the context…" />
        ) : view.total === 0 ? (
          <QuietLine title="Nothing is in context yet." />
        ) : (
          <div
            ref={bodyRef}
            className="relative"
            onPointerMove={onPointerMove}
            onPointerLeave={() => point(null)}
          >
            <SectionTitle>Context used</SectionTitle>
            <div onPointerLeave={() => point(null)}>
              <ContextMap categories={painted} hand={hand} raw={raw} />
            </div>

            {bars.length > 0 && <TimeChart bars={bars} hand={hand} raw={raw} />}

            {sessionRows.length > 0 && (
              <section className="mt-4" aria-label="Session">
                <SectionTitle total={sumOf(sessionRows)}>Session</SectionTitle>
                <ul className="si-rows">{sessionRows.map(row)}</ul>
              </section>
            )}
            {setupRows.length > 0 && (
              <section className="mt-4" aria-label="Setup & rules">
                <SectionTitle total={sumOf(setupRows)}>Setup &amp; rules</SectionTitle>
                <ul className="si-rows">{setupRows.map(row)}</ul>
              </section>
            )}
            {/* the remainder is only a row when it is real */}
            {unattributed && unattributed.tokens > 0 && (
              <section className="mt-4" aria-label="Unattributed">
                <ul className="si-rows">{row(unattributed)}</ul>
              </section>
            )}

            <p className="mt-4 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              Sizes are estimates.
              {beside > 0 && " The tool catalog is sent beside the chat, so the gauge leaves it out."}
            </p>

            <div ref={tipRef} aria-hidden data-on={words ? "" : undefined} className="si-tip">
              {words}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
