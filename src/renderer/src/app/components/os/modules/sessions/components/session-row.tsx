"use client";

/* ============================================================================
   SESSIONS — Row
   ----------------------------------------------------------------------------
   One session, one row, everything scannable in a single line: status, title,
   agent, source, space, labels on the left; turns / tokens / cost / age on
   the right; jump icons (change request, computer) and the pin last.

   Interaction law: the ROW itself is a <button> (an inset overlay hit-area
   beneath the content layer, so keyboard tab order reads naturally and the
   action icons stay real <button>s instead of nested inside another one).
   ========================================================================= */

import { memo, useState } from "react";
import { GitPullRequest, Monitor, Pin, RotateCcw } from '@/components/ui/icons';
import {
  formatCost,
  formatTokens,
  StatusBadge,
  TagChip,
  timeAgo,
} from "@/components/os/primitives";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsSessionSummary, OsSpace, SessionSource } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { useSessionAgent } from "@/components/os/modules/session/local-agent";
import { humanizeProviderErrorText } from "@shared/errorText";
import { toast } from "@/lib/orbit-toast";
import {
  displayStatus,
  SESSION_DISPLAY_LABELS,
  sessionMeta,
  useSessionFacts,
} from "./session-facts";
import type { SessionDensity } from "./toolbar";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* ————————————————————————————————————————————————————————
   Metadata separator — hairline middot between the numeric columns
   ———————————————————————————————————————————————————————— */

function MetaSep() {
  return <span aria-hidden className="text-border">·</span>;
}

/* ————————————————————————————————————————————————————————
   Compact status dot (density = compact) — a 6px status dot with
   the same semantic color the StatusBadge pill would carry. Calm:
   nothing pulses from the list; motion lives in the open session.
   ———————————————————————————————————————————————————————— */

const DOT_TONES: Record<string, string> = {
  running: "bg-ring",
  waiting: "bg-warning",
  sleeping: "bg-muted-foreground/50",
  done: "bg-success",
  error: "bg-destructive",
  queued: "bg-muted-foreground/50",
  empty: "bg-muted-foreground/40",
  unfinished: "bg-warning",
};

function CompactStatus({ status }: { status: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="relative flex size-2.5 shrink-0 items-center justify-center" tabIndex={-1}>
          <span
            aria-hidden
            className={cn("size-2 rounded-full", DOT_TONES[status] ?? "bg-muted-foreground/50")}
          />
          <span className="sr-only">{status}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">Status: {status.replace(/_/g, " ")}</TooltipContent>
    </Tooltip>
  );
}

/* ————————————————————————————————————————————————————————
   Inbound channel — what the old Globe badge actually meant
   -----------------------------------------------------------------
   `source` is the channel a session arrived through, not a provider,
   workspace or model. The app's own surface ("web") is the default
   ingress and earns no badge; any other channel is a real distinction
   and is named in words instead of a glyph.
   ———————————————————————————————————————————————————————— */

const SOURCE_LABELS: Record<SessionSource, string> = {
  web: "Web",
  slack: "Slack",
  teams: "Teams",
  email: "Email",
  trigger: "Trigger",
  webhook: "Webhook",
  loop: "Loop",
  handoff: "Handoff",
  api: "API",
};

function SourceMark({ source }: { source: SessionSource }) {
  if (source === "web") return null;
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-border bg-secondary/60 px-2 text-[length:var(--t-11)] font-medium text-muted-foreground">
      {SOURCE_LABELS[source] ?? source}
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   The row
   ———————————————————————————————————————————————————————— */

function SessionRowImpl({
  session,
  space,
  starred,
  onToggleStar,
  density,
}: {
  session: OsSessionSummary;
  space: OsSpace | undefined;
  starred: boolean;
  onToggleStar: (session: OsSessionSummary) => void;
  density: SessionDensity;
}) {
  const openSession = useSelfImpulse((s) => s.openSession);
  const setModule = useSelfImpulse((s) => s.setModule);
  const setActiveChangeRequestId = useSelfImpulse((s) => s.setActiveChangeRequestId);
  const setActiveComputerId = useSelfImpulse((s) => s.setActiveComputerId);

  /* The row names its agent exactly as the session header does: the live
     teammate registry first, the manifest roster second, and the id itself
     only when nothing knows it. `agent-local` is an internal id, never a
     name to show. */
  const agent = useSessionAgent(session.agentId).agent;
  const agentName = agent.name?.trim() || agent.title?.trim() || "Agent";

  const compact = density === "compact";
  /* the row reads the task record for the real turn/token totals and the
     stored failure reason; until it answers (or without a task bridge) the
     summary stands and no number is invented */
  const facts = useSessionFacts(session);
  const status = displayStatus(session.status, facts);
  const meta = sessionMeta(session, facts);
  const [retried, setRetried] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const shownStatus = retried ? "running" : status;
  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  const canRetry =
    (shownStatus === "error" || shownStatus === "unfinished") &&
    typeof api?.retryTask === "function";
  const cause =
    shownStatus === "error"
      ? facts?.error
        ? humanizeProviderErrorText(facts.error)
        : "No error detail was recorded for this run."
      : null;
  const metaParts: string[] = [];
  if (meta.turns !== null) {
    metaParts.push(`${meta.turns} turn${meta.turns === 1 ? "" : "s"}`);
  }
  if (meta.tokens !== null) metaParts.push(`${formatTokens(meta.tokens)} tok`);
  if (meta.cost !== null) metaParts.push(formatCost(meta.cost));
  const visibleLabels = (session.labels ?? []).slice(0, 2);
  const labelOverflow = (session.labels?.length ?? 0) - visibleLabels.length;

  const retry = () => {
    if (!api?.retryTask || retrying) return;
    setRetrying(true);
    void api
      .retryTask(session.id)
      .then(() => {
        setRetried(true);
        toast.success("Retrying", { description: session.title });
      })
      .catch((err: unknown) => {
        toast.error("Retry did not start", {
          description: err instanceof Error ? err.message : undefined,
        });
      })
      .finally(() => setRetrying(false));
  };

  return (
    <div
      className={cn(
        "group relative isolate flex items-center gap-3 pr-2 pl-3 transition-colors duration-150 hover:bg-accent/40",
        compact ? "py-1.5" : "py-3",
      )}
    >
      {/* the row itself — one hit-area button under the content layer */}
      <button
        type="button"
        onClick={() => openSession(session.id)}
        className="absolute inset-0 z-0 text-left focus-visible:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
      >
        <span className="sr-only">
          Open session: {session.title} — {shownStatus}, {meta.turns ?? session.turns} turns
        </span>
      </button>

      {/* ——— status — the record's word, corrected by what the run really
          did: an unused chat is Empty, a run without a reply is Unfinished,
          never a "Done" the record cannot back. Calm from the list: the tint
          carries the state. */}
      {compact ? (
        <CompactStatus status={shownStatus} />
      ) : (
        <span className="flex w-[84px] shrink-0">
          <StatusBadge
            status={shownStatus}
            label={SESSION_DISPLAY_LABELS[shownStatus]}
            pulse={false}
            className="shrink-0"
          />
        </span>
      )}

      {/* ——— title + the honest failure cause under it ——— */}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--t-13)] font-medium tracking-tight text-foreground">
          {session.title}
        </span>
        {cause && (
          <span
            title={cause}
            className="mt-0.5 block truncate text-[length:var(--t-11)] text-destructive/80"
          >
            {cause}
          </span>
        )}
      </span>

      {/* ——— agent — the resolved coworker identity, never a raw id ——— */}
      <span className="hidden min-w-0 items-center gap-1.5 md:inline-flex md:w-32">
        <AgentFace agent={agent} size={18} />
        <span className="truncate text-[length:var(--t-12)] text-muted-foreground">
          {agentName}
        </span>
      </span>

      {/* ——— inbound channel — named only when it is not the app itself ——— */}
      <SourceMark source={session.source} />

      {/* ——— space ——— */}
      {space && (
        <span className="hidden shrink-0 lg:inline-flex">
          <TagChip colorToken={space.colorToken}>{space.name}</TagChip>
        </span>
      )}

      {/* ——— labels ——— */}
      {!compact && visibleLabels.length > 0 && (
        <span className="hidden shrink-0 items-center gap-1 xl:inline-flex">
          {visibleLabels.map((label) => (
            <TagChip key={label.name} colorToken={label.colorToken}>
              {label.name}
            </TagChip>
          ))}
          {labelOverflow > 0 && (
            <TagChip>+{labelOverflow}</TagChip>
          )}
        </span>
      )}

      {/* ——— numeric meta (turns · tokens · cost · age) — only what was
          really measured: a placeholder zero renders nothing, not "0 turns
          · 0 tok · $0.00" ——— */}
      <span className="ml-auto flex shrink-0 items-center gap-2 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
        {metaParts.length > 0 && (
          <span className="hidden items-center gap-2 sm:flex">
            {metaParts.map((part, i) => (
              <span key={part} className="inline-flex items-center gap-2">
                {i > 0 && <MetaSep />}
                <span>{part}</span>
              </span>
            ))}
          </span>
        )}
        {meta.cost !== null && (
          <span className="sm:hidden">{formatCost(meta.cost)}</span>
        )}
        {meta.cost !== null && (
          <span className="sm:hidden">
            <MetaSep />
          </span>
        )}
        {metaParts.length > 0 && (
          <span className="hidden sm:inline">
            <MetaSep />
          </span>
        )}
        <span>{timeAgo(session.updatedAt)}</span>
      </span>

      {/* ——— jump + pin actions (real buttons above the overlay) ——— */}
      <span className="relative z-10 flex shrink-0 items-center gap-0.5">
        {session.changeRequestId && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => {
                  setActiveChangeRequestId(session.changeRequestId);
                  setModule("review");
                }}
                aria-label="Open attached change request"
                className="flex size-6 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color,box-shadow,transform] duration-200 ease-out hover:bg-secondary hover:text-foreground active:scale-90"
              >
                <GitPullRequest className="size-3.5" strokeWidth={1.7} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">Open change request {session.changeRequestId}</TooltipContent>
          </Tooltip>
        )}

        {session.computerId && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => {
                  setActiveComputerId(session.computerId);
                  setModule("computer");
                }}
                aria-label="Open session computer"
                className="flex size-6 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color,box-shadow,transform] duration-200 ease-out hover:bg-secondary hover:text-foreground active:scale-90"
              >
                <Monitor className="size-3.5" strokeWidth={1.7} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">Open computer {session.computerId}</TooltipContent>
          </Tooltip>
        )}

        {canRetry && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={retry}
                disabled={retrying}
                aria-label={`Retry ${session.title}`}
                className="flex h-6 items-center gap-1 rounded-[var(--shape-control)] px-1.5 text-[length:var(--t-11)] font-medium text-destructive transition-[background-color,color,transform] duration-200 ease-out hover:bg-destructive/10 active:scale-90 disabled:opacity-50"
              >
                <RotateCcw
                  className={cn("size-3", retrying && "animate-spin")}
                  strokeWidth={1.8}
                />
                Retry
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">Answer the last question again</TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => onToggleStar(session)}
              aria-label={starred ? "Unpin chat" : "Pin chat"}
              aria-pressed={starred}
              className={cn(
                "flex size-6 items-center justify-center rounded-[var(--shape-control)] transition-[background-color,color,box-shadow,transform] duration-200 ease-out active:scale-90",
                starred
                  ? "text-ring hover:text-ring"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              <Pin
                className={cn("size-3.5", starred && "fill-current")}
                strokeWidth={1.7}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">{starred ? "Unpin" : "Pin"} chat</TooltipContent>
        </Tooltip>
      </span>
    </div>
  );
}

export const SessionRow = memo(SessionRowImpl);
