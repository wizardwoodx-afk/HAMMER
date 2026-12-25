"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUp,
  Clock3,
  FolderKey,
  MessageCircleQuestion,
  ShieldAlert,
  ShieldCheck,
} from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import { Button } from "@/components/ui/button";
import { SiToolCard, SiTrace, SiTraceEntry } from "@/components/selfimpulse-ui-adapter";
import type { SiTraceStatus } from "@/components/selfimpulse-ui-adapter";
import { cn } from "@/lib/utils";
import { onSettled, openRequests, useWaitingStore } from "@/lib/stores/waiting-store";
import type { ApprovalDecision, ApprovalRequest } from "@shared/types";
import type { CoWorkRunView } from "@shared/coworkEngine";

/* ============================================================================
   SESSION MODULE — the approval gate
   ----------------------------------------------------------------------------
   A turn that reaches a mutating tool parks on the main process's approval
   broker: the task goes "waiting" and nothing continues until a person
   answers. This is that person's surface. It subscribes once to the bridge's
   approval channel, keeps one card per pending request (the broker re-sends
   the same id as escalation state accumulates, so rows replace, never pile),
   and answers with the exact ApprovalDecision the broker consumes:

     permission → { id, approved, always? }
     question   → { id, approved: true, answer }

   The request carries its own lifetime: the countdown is real, and a request
   past `expiresAt` is answered "denied" by the broker itself, so the card
   says so instead of pretending the buttons still work.
   ========================================================================= */

/* ——— risk vocabulary: one honest tint per tier ——— */

const RISK_META: Record<
  ApprovalRequest["risk"],
  { label: string; chip: string; edge: string }
> = {
  low: {
    label: "low risk",
    chip: "border-success/25 bg-success/10 text-success",
    edge: "border-border/70",
  },
  medium: {
    label: "medium risk",
    chip: "border-warning/30 bg-warning/10 text-warning",
    edge: "border-warning/25",
  },
  high: {
    label: "high risk",
    chip: "border-destructive/30 bg-destructive/10 text-destructive",
    edge: "border-destructive/30",
  },
};

/** a question rather than a permission: it wants words, not a yes/no */
function isQuestion(request: ApprovalRequest): boolean {
  return (request.options?.length ?? 0) > 0 || request.tool === "clarify";
}

/** m:ss left, honest to the second */
function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/* ——— the queue: one subscription, many pending requests ——— */

function usePendingApprovals() {
  const [requests, setRequests] = useState<ApprovalRequest[]>(() =>
    /* asked before this chat was opened: the shell has been listening */
    openRequests(useWaitingStore.getState().items),
  );
  /* one answer per request at a time: a double click must not send the same
     decision twice (the second would race the broker's own dismissal) */
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const resolvingRef = useRef<string | null>(null);

  useEffect(
    () => onSettled((gone) => setRequests((prev) => prev.filter((r) => !gone.has(r.id)))),
    [],
  );

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    const subscribe = api?.onApprovalRequest;
    if (typeof subscribe !== "function") return;
    return subscribe((request) => {
      setRequests((prev) => {
        const idx = prev.findIndex((r) => r.id === request.id);
        if (idx === -1) return [...prev, request];
        /* escalation republishes the same id with accumulated decisions */
        const next = [...prev];
        next[idx] = request;
        return next;
      });
    });
  }, []);

  const dismiss = useCallback((id: string) => {
    setRequests((prev) => prev.filter((r) => r.id !== id));
    /* the shell's waiting chip counts the same ask: a card answered or
       dismissed by hand is no longer pending for anyone */
    useWaitingStore.getState().settle(id);
  }, []);

  const resolve = useCallback(
    async (request: ApprovalRequest, decision: Omit<ApprovalDecision, "id">) => {
      const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
      if (!api?.respondApproval) {
        toast.error("The approval channel is unavailable", {
          description: "This window has no desktop bridge.",
        });
        return;
      }
      /* the ref is the synchronous guard: the state alone re-renders too late
         for a double click landing in the same frame */
      if (resolvingRef.current === request.id) return;
      resolvingRef.current = request.id;
      setResolvingId(request.id);
      try {
        await api.respondApproval({ id: request.id, ...decision });
        dismiss(request.id);
      } catch (err) {
        /* a dropped answer would park the task in "waiting" forever: keep
           the card so the decision can be retried */
        toast.error("The answer didn't reach the agent", {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        if (resolvingRef.current === request.id) resolvingRef.current = null;
        /* only clear the id that just settled: another request may still be
           in flight and must stay locked */
        setResolvingId((current) => (current === request.id ? null : current));
      }
    },
    [dismiss],
  );

  return { requests, resolve, dismiss, resolvingId };
}

/* ——— the review the broker attached (a diff or a library page) ——— */

function ReviewPane({ review }: { review: NonNullable<ApprovalRequest["review"]> }) {
  if (review.kind === "outgoing") {
    /* where it goes, what happens, and every value that leaves */
    return (
      <div className="mt-2 rounded-xl border border-border/70 px-3 py-2.5">
        <p className="text-[length:var(--t-13)] text-foreground">
          <span className="font-medium">{review.action}</span>
          <span className="text-muted-foreground"> in {review.place}</span>
        </p>
        {review.fields.length > 0 ? (
          <dl className="scrollbar-minimal mt-2 grid max-h-56 grid-cols-[minmax(72px,auto)_1fr] gap-x-4 gap-y-1.5 overflow-auto text-[length:var(--t-12)]">
            {review.fields.map((field, i) => (
              <Fragment key={i}>
                <dt className="max-w-[16ch] break-words text-muted-foreground">{field.label}</dt>
                <dd className="whitespace-pre-wrap break-words text-foreground">{field.value}</dd>
              </Fragment>
            ))}
          </dl>
        ) : (
          <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">Nothing is filled in.</p>
        )}
      </div>
    );
  }

  if (review.kind === "library-page") {
    return (
      <div className="mt-2 overflow-hidden rounded-xl border border-border/70">
        <div className="flex items-center gap-2 border-b border-border/60 bg-secondary/30 px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground/80">
            {review.title}
          </span>
          <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
            {review.destination}
          </span>
        </div>
        <pre className="scrollbar-minimal max-h-48 overflow-auto px-3 py-2 font-mono text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          <span className="whitespace-pre-wrap break-words">{review.content}</span>
        </pre>
      </div>
    );
  }

  return (
    <div className="mt-2 overflow-hidden rounded-xl border border-border/70">
      <div className="flex items-center gap-2 border-b border-border/60 bg-secondary/30 px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-11)] text-foreground/80">
          {review.path}
        </span>
        <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-success/80">
          +{review.added}
        </span>
        <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-destructive/80">
          −{review.removed}
        </span>
      </div>
      {review.note && (
        <p className="border-b border-border/60 px-3 py-1.5 text-[length:var(--t-11)] text-muted-foreground">
          {review.note}
        </p>
      )}
      <pre className="scrollbar-minimal max-h-56 overflow-auto py-1 font-mono text-[length:var(--t-11)] leading-relaxed">
        {review.lines.map((line, i) => (
          <div
            key={i}
            className={cn(
              "px-3",
              line.sign === "+"
                ? "bg-success/8 text-success"
                : line.sign === "-"
                  ? "bg-destructive/8 text-destructive"
                  : "text-muted-foreground",
            )}
          >
            <span className="whitespace-pre-wrap break-words">
              {line.sign}
              {line.text}
            </span>
          </div>
        ))}
      </pre>
      {review.truncated && (
        <p className="border-t border-border/60 px-3 py-1 font-mono text-[length:var(--t-11)] text-muted-foreground">
          …diff truncated
        </p>
      )}
    </div>
  );
}

/* ——— one pending request ——— */

interface ApprovalCardProps {
  request: ApprovalRequest;
  /** the session task, when known: other tasks' requests say whose they are */
  taskId?: string;
  /** ticking clock for the expiry readout */
  now: number;
  /** this request's answer is in flight: every verb stays disabled */
  resolving: boolean;
  onResolve: (
    request: ApprovalRequest,
    decision: Omit<ApprovalDecision, "id">,
  ) => void;
  onDismiss: (id: string) => void;
}

function ApprovalCard({ request, taskId, now, resolving, onResolve, onDismiss }: ApprovalCardProps) {
  const question = isQuestion(request);
  const risk = RISK_META[request.risk];
  const [always, setAlways] = useState(false);
  const [answer, setAnswer] = useState("");
  /* NOTE: a budget/allotment adjustment UI lived here, reading
   * `request.args.budgetCents` through a cast. No producer ever sent that
   * field (ApprovalRequest has no `args`; the broker never populated it)
   * and nothing parsed an `allotmentCents` answer — the control could
   * never render. Removed rather than left as a cast-masked dead end;
   * reintroduce it only with a real shared contract field + broker parse. */

  const expiresAt = request.expiresAt ? Date.parse(request.expiresAt) : NaN;
  const remaining = Number.isFinite(expiresAt) ? expiresAt - now : NaN;
  const expired = Number.isFinite(remaining) && remaining <= 0;
  const expiring = Number.isFinite(remaining) && !expired && remaining < 60_000;

  /* an escalated request needs a verified approver identity, which only the
     main process can supply: the renderer's Allow would resolve as denied */
  const escalated = !!request.escalation;
  const canAllow = !expired && !escalated;

  const submitAnswer = () => {
    const text = answer.trim();
    if (!text || !canAllow) return;
    onResolve(request, { approved: true, answer: text });
    setAnswer("");
  };

  return (
    <motion.section
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.24, ease: [0.22, 0.8, 0.2, 1] }}
      aria-label={question ? "The agent needs one answer" : "The agent needs your approval"}
      aria-busy={resolving}
      className={cn(
        "relative overflow-hidden rounded-2xl border bg-secondary/25 shadow-[0_1px_0_0_rgb(255_255_255/0.04)_inset]",
        risk.edge,
      )}
    >
      {/* the mirror edge */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-foreground/12 to-transparent"
      />

      {/* header — what this is, and how risky it is */}
      <header className="flex items-center gap-2 px-3.5 pb-1 pt-3">
        {question ? (
          <MessageCircleQuestion className="size-3.5 shrink-0 text-warning" strokeWidth={1.8} />
        ) : (
          <ShieldAlert
            className={cn(
              "size-3.5 shrink-0",
              request.risk === "high" ? "text-destructive" : "text-warning",
            )}
            strokeWidth={1.8}
          />
        )}
        <p className="text-[length:var(--t-11)] font-medium text-foreground/70">
          {question ? "A question for you" : "Waiting on your approval"}
        </p>
        {/* a question changes nothing by itself, so it carries no risk */}
        {!question && (
          <span
            className={cn(
              "ml-auto shrink-0 rounded-[var(--shape-control)] border px-2 py-0.5 text-[length:var(--t-11)] font-medium",
              risk.chip,
            )}
          >
            {risk.label}
          </span>
        )}
      </header>

      {/* the ask itself */}
      <div className="space-y-1 px-3.5 pb-1">
        <p className="text-[length:var(--t-14)] font-medium leading-snug text-foreground">
          {request.title}
        </p>
        {request.summary && (
          <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {request.summary}
          </p>
        )}
        {request.actionLabel && (
          <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">
            {request.actionLabel}
          </p>
        )}
        {request.grantFolder && (
          <p className="flex items-center gap-1.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
            <FolderKey className="size-3 shrink-0" strokeWidth={1.8} aria-hidden />
            <span className="min-w-0 truncate">{request.grantFolder}</span>
          </p>
        )}
      </div>

      {/* what exactly will happen */}
      {request.details && request.details.trim() !== request.summary?.trim() && (
        <pre className="scrollbar-minimal mx-3.5 mt-1 max-h-44 overflow-auto rounded-xl border border-border/70 bg-secondary/30 px-3 py-2 font-mono text-[length:var(--t-11)] leading-relaxed text-foreground/85">
          <span className="whitespace-pre-wrap break-words">{request.details}</span>
        </pre>
      )}
      {request.review && (
        <div className="mx-3.5">
          <ReviewPane review={request.review} />
        </div>
      )}

      {/* escalation is honest about who can actually answer */}
      {request.escalation && (
        <p className="mx-3.5 mt-2 flex items-start gap-1.5 rounded-xl border border-warning/25 bg-warning/10 px-2.5 py-1.5 text-[length:var(--t-11)] leading-relaxed text-warning">
          <ShieldCheck className="mt-0.5 size-3 shrink-0" strokeWidth={1.8} aria-hidden />
          <span className="min-w-0">
            This action needs {request.escalation.requiredApprovers} approval
            {request.escalation.requiredApprovers === 1 ? "" : "s"} from a{" "}
            {request.escalation.requiredRole.replace(/_/g, " ")}. Approve it from the
            main app, where your identity is verified.
          </span>
        </p>
      )}

      {/* the routes out */}
      {question ? (
        <div className="flex flex-col gap-1 px-3.5 pt-2">
          {(request.options ?? []).map((option, i) => (
            <button
              key={`${i}-${option}`}
              type="button"
              disabled={!canAllow || resolving}
              onClick={() => onResolve(request, { approved: true, answer: option })}
              className="group/opt flex items-center gap-2.5 rounded-xl border border-border/70 bg-background/40 px-3 py-2 text-left transition-[background-color,border-color,transform] duration-150 ease-out hover:border-ring/30 hover:bg-accent/50 active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border/80 bg-secondary/40 font-mono text-[length:var(--t-11)] font-semibold text-muted-foreground transition-colors duration-150 group-hover/opt:border-ring/40 group-hover/opt:text-foreground">
                {String.fromCharCode(65 + i)}
              </span>
              <span className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground/90">
                {option}
              </span>
            </button>
          ))}

          <div className="flex items-center gap-1.5 pt-0.5">
            <input
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitAnswer();
                }
              }}
              maxLength={280}
              disabled={!canAllow || resolving}
              placeholder="…or type your own answer"
              aria-label="Type your own answer"
              className="h-8 min-w-0 flex-1 rounded-xl border border-border/60 bg-background/40 px-3 text-[length:var(--t-12)] text-foreground outline-none composer-quiet transition-[border-color] duration-150 placeholder:text-muted-foreground/80 focus:border-ring/40 disabled:opacity-50"
            />
            <button
              type="button"
              onClick={submitAnswer}
              disabled={!canAllow || resolving || !answer.trim()}
              aria-label="Send your answer"
              className="flex size-8 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-border/60 text-muted-foreground transition-[background-color,color,border-color] duration-150 ease-out enabled:hover:bg-accent/60 enabled:hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <ArrowUp className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
          </div>

          <button
            type="button"
            onClick={() => onResolve(request, { approved: false })}
            disabled={resolving}
            className="mb-1 mt-0.5 self-start rounded-lg px-1.5 py-1 text-[length:var(--t-11)] text-muted-foreground/80 transition-colors duration-150 hover:bg-accent/40 hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            Skip this question
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2 px-3.5 pb-2.5 pt-2">
          {request.allowAlways && !escalated && (
            <button
              type="button"
              aria-pressed={always}
              onClick={() => setAlways((a) => !a)}
              disabled={expired || resolving}
              className={cn(
                "mr-auto inline-flex h-6 items-center gap-1.5 rounded-[var(--shape-control)] border px-2 text-[length:var(--t-11)] font-medium transition-colors duration-150 disabled:opacity-50",
                always
                  ? "border-ring/40 bg-ring/10 text-ring"
                  : "border-border/70 text-muted-foreground hover:bg-accent/40 hover:text-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-2.5 rounded-[3px] border",
                  always ? "border-ring bg-ring" : "border-border",
                )}
              />
              Remember{request.grantFolder ? " this folder" : ""}
            </button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onResolve(request, { approved: false })}
            disabled={resolving}
            className="h-7 px-2.5 text-[length:var(--t-12)] text-muted-foreground"
          >
            Deny
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() =>
              onResolve(request, {
                approved: true,
                ...(always ? { always: true } : {}),
              })
            }
            disabled={!canAllow || resolving}
            title={
              escalated
                ? "Escalated approvals need a verified approver identity"
                : expired
                  ? "This request has expired"
                  : undefined
            }
            className="h-7 px-3 text-[length:var(--t-12)]"
          >
            {always ? "Always allow" : "Allow once"}
          </Button>
        </div>
      )}

      {/* the honest footer: lifetime, tool, and whose task this is */}
      <footer className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/60 px-3.5 py-1.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        <Clock3 className="size-3 shrink-0" strokeWidth={1.8} aria-hidden />
        {expired ? (
          <span className="text-warning/90">
            expired · the agent was told no answer arrived
          </span>
        ) : Number.isFinite(remaining) ? (
          <span className={expiring ? "text-warning/90" : undefined}>
            expires in {formatRemaining(remaining)}
          </span>
        ) : (
          <span>no expiry reported</span>
        )}
        {!question && (
          <>
            <span aria-hidden className="text-muted-foreground/30">·</span>
            <span className="truncate">{request.tool}</span>
          </>
        )}
        {taskId && request.taskId !== taskId && (
          <>
            <span aria-hidden className="text-muted-foreground/30">·</span>
            <span className="truncate">task {request.taskId}</span>
          </>
        )}
        {expired && (
          <button
            type="button"
            onClick={() => onDismiss(request.id)}
            className="ml-auto rounded-md px-1.5 py-0.5 font-sans text-[length:var(--t-11)] text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            Dismiss
          </button>
        )}
      </footer>
    </motion.section>
  );
}

/* ============================================================================
   Work engine waiting gate
   ----------------------------------------------------------------------------
   The Work engine parks a run in two waiting shapes of its own: a proposed
   plan awaiting review, and permission questions its broker is holding. Both
   are answered through the work-engine IPC (coworkAgentApprovePlan / RejectPlan /
   RespondPermission), and both had no surface at all - the run sat waiting
   with nothing to click. This gate reads the run view the service already
   exposes (coworkAgentState) on the same quiet beat as the rest of the live
   surface and answers with the engine's own vocabulary.
   ========================================================================= */

/** Same quiet beat as the other live pollers in the session view. */
const COWORK_POLL_MS = 2000;

/** The four choices the Work permission IPC accepts, labelled. */
const PERMISSION_LABELS: Record<string, string> = {
  allow_once: "Allow once",
  allow_session: "Allow for session",
  allow_always_rule: "Always allow",
  deny: "Deny",
};

type PermissionChoice = "allow_once" | "allow_session" | "allow_always_rule" | "deny";

/** One honest tint per engine risk tier. */
function coworkRiskTone(risk: string): string {
  if (risk === "high" || risk === "critical") {
    return "border-destructive/30 bg-destructive/10 text-destructive";
  }
  if (risk === "medium") {
    return "border-warning/30 bg-warning/10 text-warning";
  }
  return "border-success/25 bg-success/10 text-success";
}

/** The engine already redacted these; keep one long line readable. */
function argsPreviewText(args: Record<string, unknown>): string {
  try {
    const text = JSON.stringify(args);
    if (!text || text === "{}") return "";
    return text.length > 600 ? `${text.slice(0, 600)}…` : text;
  } catch {
    return "";
  }
}

/** Plan step statuses are free-form engine strings; map the known ones onto
 *  the trace dot and leave anything else pending (the honest unknown). */
function planStepTraceStatus(status: string): SiTraceStatus {
  switch (status) {
    case "done":
    case "completed":
    case "complete":
    case "succeeded":
      return "complete";
    case "running":
    case "in_progress":
      return "running";
    case "failed":
    case "error":
      return "error";
    default:
      return "pending";
  }
}

/** The task's Work run view, polled; `refresh` re-reads immediately. */
function useCoWorkRunView(taskId: string | undefined): {
  view: CoWorkRunView | null;
  refresh: () => void;
} {
  /* The view is stored with the task it came from: a poll for the previous
     task must never render under a new one. */
  const [held, setHeld] = useState<{ taskId: string; view: CoWorkRunView } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!taskId) {
      setHeld(null);
      return;
    }
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (typeof api?.coworkAgentState !== "function") return;
    let cancelled = false;
    const poll = async () => {
      try {
        const next = await api.coworkAgentState(taskId);
        if (cancelled) return;
        /* the gate polls for the run's lifetime: an unchanged view keeps the
           previous object so nothing repaints between real transitions */
        setHeld((prev) => {
          if (
            prev &&
            prev.taskId === taskId &&
            JSON.stringify(prev.view) === JSON.stringify(next)
          ) {
            return prev;
          }
          return { taskId, view: next };
        });
      } catch {
        /* the gate is a hint, never a correctness input */
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), COWORK_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [taskId, tick]);
  return {
    view: held && held.taskId === taskId ? held.view : null,
    refresh: () => setTick((value) => value + 1),
  };
}

/** The waiting shapes of a Work run: plan review and held permissions. */
function CoWorkWaitingGate({ taskId }: { taskId?: string }) {
  const { view, refresh } = useCoWorkRunView(taskId);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");

  if (!taskId || !view) return null;
  const awaitingPlan = view.status === "awaiting_plan_approval";
  const pending = view.pending ?? [];
  if (!awaitingPlan && pending.length === 0) return null;

  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
  const act = async (key: string, work: () => Promise<unknown>, failure: string) => {
    setBusy(key);
    try {
      await work();
      refresh();
    } catch (err) {
      toast.error(failure, {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <motion.section
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.24, ease: [0.22, 0.8, 0.2, 1] }}
      aria-label="A work run is waiting for you"
      className="relative overflow-hidden rounded-2xl border border-warning/25 bg-secondary/25 shadow-[0_1px_0_0_rgb(255_255_255/0.04)_inset]"
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-foreground/12 to-transparent"
      />

      {awaitingPlan && (
        <div className="space-y-2 px-3.5 py-3">
          <header className="flex items-center gap-2">
            <ShieldCheck className="size-3.5 shrink-0 text-warning" strokeWidth={1.8} />
            <p className="text-[length:var(--t-11)] font-medium text-foreground/70">
              Plan waiting for your review
            </p>
          </header>
          {view.plan.length > 0 && (
            /* the plan is the run's lightweight inline trace: one status-first
               dot per step on the catalog spine. The step's own engine status
               stays readable as the entry body - the adapter only maps it onto
               the four dot states. */
            <SiTrace className="[&_[data-testid=trace-entry]]:pb-2">
              {view.plan.map((step) => (
                <SiTraceEntry
                  key={step.id}
                  title={step.title}
                  status={planStepTraceStatus(step.status)}
                >
                  <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {step.status}
                  </span>
                </SiTraceEntry>
              ))}
            </SiTrace>
          )}
          {view.openQuestions.length > 0 && (
            <ul className="space-y-1 rounded-xl border border-border/70 bg-background/40 px-3 py-2">
              {view.openQuestions.map((question) => (
                <li key={question} className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                  Open question: {question}
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center gap-1.5">
            <input
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              maxLength={280}
              placeholder="Why the plan should change (sent with Reject)"
              aria-label="Rejection feedback"
              className="h-8 min-w-0 flex-1 rounded-xl border border-border/60 bg-background/40 px-3 text-[length:var(--t-12)] text-foreground outline-none composer-quiet transition-[border-color] duration-150 placeholder:text-muted-foreground focus:border-ring/40"
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy !== null || !api}
              onClick={() =>
                void act(
                  "reject",
                  () =>
                    api!.coworkAgentRejectPlan({
                      taskId,
                      feedback: feedback.trim() || "Revise the plan before executing it.",
                    }),
                  "The plan was not rejected",
                )
              }
              className="h-7 px-2.5 text-[length:var(--t-12)] text-muted-foreground"
            >
              Reject
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || !api}
              onClick={() =>
                void act("approve", () => api!.coworkAgentApprovePlan({ taskId }), "The plan was not approved")
              }
              className="h-7 px-3 text-[length:var(--t-12)]"
            >
              Approve plan
            </Button>
          </div>
        </div>
      )}

      {pending.length > 0 && (
        <div className={cn("divide-y divide-border/60", awaitingPlan && "border-t border-border/60")}>
          {pending.map((question) => {
            const options = question.options.filter(
              (option): option is PermissionChoice => Object.hasOwn(PERMISSION_LABELS, option),
            );
            const preview = argsPreviewText(question.argsPreview);
            return (
              <div key={question.questionId} className="space-y-2 px-3.5 py-3">
                <header className="flex items-center gap-2">
                  <MessageCircleQuestion className="size-3.5 shrink-0 text-ring" strokeWidth={1.8} />
                  <p className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
                    {question.tool} wants permission
                  </p>
                  <span
                    className={cn(
                      "shrink-0 rounded-[var(--shape-control)] border px-2 py-0.5 text-[length:var(--t-11)] font-medium",
                      coworkRiskTone(question.riskLevel),
                    )}
                  >
                    {question.riskLevel} risk
                  </span>
                </header>
                <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                  {question.consequence}
                </p>
                {preview && (
                  /* generic tool chrome for the call this permission guards:
                     the domain view (risk chip, consequence, answer buttons)
                     stays the rich one, and the card is open by default so
                     the preview is as visible as the plain pane it replaces.
                     "running" is the call's honest state - it is in flight,
                     parked on this person's decision. */
                  <SiToolCard
                    tool={question.tool}
                    args={question.argsPreview}
                    status="running"
                    defaultOpen
                  />
                )}
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  {options.map((option) => (
                    <Button
                      key={option}
                      type="button"
                      variant={option === "deny" ? "ghost" : "secondary"}
                      size="sm"
                      disabled={busy !== null || !api}
                      onClick={() =>
                        void act(
                          `${question.questionId}:${option}`,
                          () =>
                            api!.coworkAgentRespondPermission({
                              taskId,
                              questionId: question.questionId,
                              choice: option,
                            }),
                          "The permission answer did not reach the engine",
                        )
                      }
                      className={cn(
                        "h-7 px-2.5 text-[length:var(--t-12)]",
                        option === "deny" && "text-muted-foreground",
                      )}
                    >
                      {PERMISSION_LABELS[option]}
                    </Button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </motion.section>
  );
}

/* ——— the mounted gate — every pending request, newest last, one clock ——— */

export interface ApprovalQueueProps {
  /** the session's backend task, when known (labels other tasks' requests) */
  taskId?: string;
  /** Reports whether a person's answer is pending for this task: the status
   *  line's "Waiting" is earned by this, never by a settled reply. */
  onPendingChange?: (pending: boolean) => void;
}

export function ApprovalQueue({ taskId, onPendingChange }: ApprovalQueueProps) {
  const { requests: all, resolve, dismiss, resolvingId } = usePendingApprovals();
  /* another chat's question is answered in that chat; the sidebar and the
     bell already say it is there */
  const requests = all.filter((r) => !r.taskId || r.taskId === taskId);
  const [now, setNow] = useState(() => Date.now());

  /* a request from another task (or an expired one) is not this session's ask */
  const pendingForTask = requests.some(
    (r) =>
      (!taskId || r.taskId === taskId) &&
      !(r.expiresAt && Date.parse(r.expiresAt) <= now),
  );
  useEffect(() => {
    onPendingChange?.(pendingForTask);
  }, [pendingForTask, onPendingChange]);

  const hasExpiry = requests.some((r) => r.expiresAt);
  useEffect(() => {
    if (!hasExpiry) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasExpiry]);

  return (
    <>
      <CoWorkWaitingGate taskId={taskId} />
      {requests.length > 0 && (
        <div
          aria-live="polite"
          aria-label="Pending approvals"
          className="flex flex-col gap-2"
        >
          <AnimatePresence initial={false}>
            {requests.map((request) => (
              <ApprovalCard
                key={request.id}
                request={request}
                taskId={taskId}
                now={now}
                resolving={resolvingId === request.id}
                onResolve={(r, decision) => void resolve(r, decision)}
                onDismiss={dismiss}
              />
            ))}
          </AnimatePresence>
        </div>
      )}
    </>
  );
}
