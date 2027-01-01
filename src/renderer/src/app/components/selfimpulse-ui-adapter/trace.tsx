/**
 * SelfImpulse - trace adapter.
 *
 * The lightweight inline run timeline: a hairline spine, one status-first dot
 * per span, mono telemetry beside each title and nested groups that indent
 * with their own mini spine. The app's span vocabulary is the observability
 * one (`name`, `durationMs`, `tokens`, statuses like `ok` / `waiting` /
 * `cancelled`), so the adapter maps it onto the catalog's four-state dot and
 * degrades unknown statuses to the neutral hollow ring.
 *
 * Merge rule (UI-CATALOG section 2.6): `TraceWaterfall` and `SpanTree` stay
 * the rich telemetry views - they lay spans on a shared time axis and inspect
 * payloads. This adapter is for places where a lightweight inline trace is
 * enough (an approval card, a message footer, a tool result).
 *
 * A11y: entries are plain content with an aria-hidden dot; expandable entries
 * use a real button with `aria-expanded`. Nothing here invents a role.
 */
import type { ReactNode } from "react";
import {
  Trace,
  TraceEntry,
  TraceGroup,
  TraceSummary,
  TraceTimeline,
  formatTokens,
} from "@renderer/selfimpulse-ui/components/ui/trace";
import type { TraceSpan, TraceStatus } from "@renderer/selfimpulse-ui/components/ui/trace";
import type { SpanStatus } from "@/components/observability/models";
import { SiScope } from "./scope";

/** The app's span statuses plus the catalog's own four trace states. */
export type SiTraceStatus = TraceStatus | SpanStatus;

const STATUS_TO_TRACE: Record<SiTraceStatus, TraceStatus> = {
  pending: "pending",
  running: "running",
  complete: "complete",
  ok: "complete",
  error: "error",
  waiting: "pending",
  cancelled: "pending",
};

/**
 * Normalizes the app's span statuses onto the catalog's dot states. An
 * omitted status means a finished span (the catalog's entry default);
 * unknown runtime values degrade to the neutral pending ring.
 */
export function toTraceStatus(status?: SiTraceStatus): TraceStatus {
  if (status === undefined) return "complete";
  return STATUS_TO_TRACE[status] ?? "pending";
}

/** Telemetry-style token count: `1.2k`, never `1200`. */
export const formatTraceTokens = formatTokens;

/** One span in the app's vocabulary - display fields only. */
export interface SiTraceSpan {
  /** Stable identity; also the React key (duplicates are dropped). */
  id: string;
  /** Span label. */
  name: string;
  /** Lifecycle in the app's span vocabulary. */
  status?: SiTraceStatus;
  /** Span duration in ms. */
  durationMs?: number;
  /** Tokens consumed by the span. */
  tokens?: number;
  /** Child spans, rendered as a nested group. */
  children?: SiTraceSpan[];
}

/**
 * Maps the app's span tree onto the catalog's. `startedAt` is not part of the
 * inline surface (the rich waterfall owns ordering), so it is a constant;
 * already-seen ids are dropped so a malformed cyclic tree terminates.
 */
function toCatalogSpans(spans: readonly SiTraceSpan[], seen: Set<string> = new Set()): TraceSpan[] {
  const out: TraceSpan[] = [];
  for (const span of spans) {
    if (span.id.length === 0 || seen.has(span.id)) continue;
    seen.add(span.id);
    const children =
      span.children !== undefined && span.children.length > 0
        ? toCatalogSpans(span.children, seen)
        : undefined;
    out.push({
      id: span.id,
      label: span.name.length > 0 ? span.name : span.id,
      startedAt: 0,
      duration: span.durationMs,
      tokens: span.tokens,
      status: toTraceStatus(span.status),
      children,
    });
  }
  return out;
}

export interface SiTraceProps {
  /** `SiTraceEntry` / `SiTraceGroup` children, one per row. */
  children?: ReactNode;
  /** Layout-only class pass-through. */
  className?: string;
}

/** The spine every entry hangs from. */
export function SiTrace({ children, className }: SiTraceProps) {
  return (
    <SiScope>
      <Trace className={className}>{children}</Trace>
    </SiScope>
  );
}

export interface SiTraceEntryProps {
  /** Span title. */
  title: string;
  /** Lifecycle in the app's vocabulary; drives the dot fill. */
  status?: SiTraceStatus;
  /** Span duration in ms, rendered as `+120ms`. */
  durationMs?: number;
  /** Token count, rendered as `1.2k tok`. */
  tokens?: number;
  /** Collapse the body behind a Show more toggle. */
  expandable?: boolean;
  /** Initial body state for expandable entries. Default collapsed. */
  defaultExpanded?: boolean;
  /** Body content - telemetry, nested groups, anything. */
  children?: ReactNode;
  /** Layout-only class pass-through. */
  className?: string;
}

/** One row on the spine. */
export function SiTraceEntry({
  title,
  status,
  durationMs,
  tokens,
  expandable,
  defaultExpanded,
  children,
  className,
}: SiTraceEntryProps) {
  return (
    <SiScope>
      <TraceEntry
        title={title}
        status={toTraceStatus(status)}
        duration={durationMs}
        tokens={tokens}
        expandable={expandable}
        defaultExpanded={defaultExpanded}
        className={className}
      >
        {children}
      </TraceEntry>
    </SiScope>
  );
}

export interface SiTraceGroupProps {
  /** `SiTraceEntry` (or nested group) children. */
  children?: ReactNode;
  /** Layout-only class pass-through. */
  className?: string;
}

/** A nested branch of the run: indented, with its own mini spine. */
export function SiTraceGroup({ children, className }: SiTraceGroupProps) {
  return (
    <SiScope>
      <TraceGroup className={className}>{children}</TraceGroup>
    </SiScope>
  );
}

export interface SiTraceTimelineProps {
  /** The span tree; top-level spans render in order. */
  spans: readonly SiTraceSpan[];
  /** Whether spans with children start expanded. Default true. */
  defaultExpanded?: boolean;
  /** Layout-only class pass-through on the spine root. */
  className?: string;
}

/** Renders a span tree through the composed trace parts. */
export function SiTraceTimeline({
  spans,
  defaultExpanded,
  className,
}: SiTraceTimelineProps) {
  return (
    <SiScope>
      <TraceTimeline
        spans={toCatalogSpans(spans)}
        defaultExpanded={defaultExpanded}
        className={className}
      />
    </SiScope>
  );
}

export interface SiTraceSummaryProps {
  /** The span tree to total (same shape the timeline renders). */
  spans: readonly SiTraceSpan[];
  /** Layout-only class pass-through. */
  className?: string;
}

/** Mono run totals: span count, summed duration, summed tokens. */
export function SiTraceSummary({ spans, className }: SiTraceSummaryProps) {
  return (
    <SiScope>
      <TraceSummary spans={toCatalogSpans(spans)} className={className} />
    </SiScope>
  );
}
