"use client";

/* ============================================================================
   REVIEW — CR detail header
   ----------------------------------------------------------------------------
   Back to the queue, the CR identity (#number + title + status), the branch
   chip with one-tap copy, the who/when meta, the people row (author agent and
   reviewer member), and the decision actions: Approve / Request changes /
   Merge. Merge stays locked until a reviewer approves — every disabled state
   says why, in a tooltip.
   ========================================================================= */

import { ArrowLeft, Check, Copy, GitMerge, MessageSquareWarning, PenLine, ShieldCheck } from '@/components/ui/icons';
import {
  AgentAvatar,
  formatDate,
  StatusBadge,
  timeAgo,
} from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/lib/orbit-toast";
import type {
  ChangeRequestStatus,
  OsAgent,
  OsChangeRequest,
} from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { copyToClipboard } from "./diff-utils";
import { AuthorAvatar, type AuthorRef } from "./author-avatar";

/* ————————————————————————————————————————————————————————
   Action enablement — one status machine, explained in tooltips
   ———————————————————————————————————————————————————————— */

/** Terminal states — the CR is part of history and can no longer move. */
function isLocked(status: ChangeRequestStatus): boolean {
  return status === "merged" || status === "closed";
}

/** A locked-or-terminal tooltip wrapper so disabled buttons still explain themselves. */
function DisabledTooltip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex cursor-not-allowed">{children}</span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/* ————————————————————————————————————————————————————————
   Branch chip — mono, one tap copies
   ———————————————————————————————————————————————————————— */

async function copyBranch(branch: string) {
  const ok = await copyToClipboard(branch);
  if (ok) toast("Branch copied to clipboard", { description: branch });
  else toast.error("Copy failed — clipboard unavailable", { description: branch });
}

/* ————————————————————————————————————————————————————————
   People card — author on the left, reviewer on the right
   ———————————————————————————————————————————————————————— */

function PersonCard({
  icon: Icon,
  caption,
  name,
  title,
  glyph,
  accentIndex,
  kind,
}: {
  icon: typeof PenLine;
  caption: string;
  name: string;
  title: string;
  glyph: string;
  accentIndex: number;
  kind: "agent" | "member" | "unknown";
}) {
  return (
    <div className="flex items-center gap-2.5 px-3.5 py-3">
      {kind === "agent" ? (
        <AgentAvatar glyph={glyph} name={name} accentIndex={accentIndex} size="md" />
      ) : (
        <AuthorAvatar author={{ id: name, name, glyph, accentIndex, kind, title }} size="md" />
      )}
      <div className="min-w-0 leading-tight">
        <p className="flex items-center gap-1 text-[length:var(--t-11)] font-medium text-muted-foreground">
          <Icon className="size-3" strokeWidth={1.7} aria-hidden />
          {caption}
        </p>
        <p className="mt-0.5 truncate text-[length:var(--t-13)] font-medium text-foreground">{name}</p>
        <p className="truncate text-[length:var(--t-11)] text-muted-foreground">{title}</p>
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The header
   ———————————————————————————————————————————————————————— */

export function CrHeader({
  cr,
  status,
  agent,
  reviewer,
  reviewAvailable,
  applyAvailable,
  pending,
  onBack,
  onApprove,
  onRequestChanges,
  onMerge,
}: {
  cr: OsChangeRequest;
  /** effective status from the backend */
  status: ChangeRequestStatus;
  agent: OsAgent | undefined;
  reviewer: AuthorRef;
  reviewAvailable: boolean;
  applyAvailable: boolean;
  pending: "review" | "apply" | null;
  onBack: () => void;
  onApprove: () => void;
  onRequestChanges: () => void;
  onMerge: () => void;
}) {
  const locked = isLocked(status);
  const busy = pending !== null;
  const canApprove =
    reviewAvailable && !busy && (status === "open" || status === "changes_requested");
  const canRequest =
    reviewAvailable &&
    !busy &&
    (status === "open" || status === "changes_requested" || status === "approved");
  const canMerge = applyAvailable && !busy && status === "approved";

  const lockReason =
    status === "merged"
      ? "Already merged to main — the CR is the audit record now."
      : "Closed change requests are locked.";
  const reviewReason = !reviewAvailable
    ? "The review backend is unavailable in this build."
    : busy
      ? "A decision is already in flight."
      : undefined;
  const applyReason = !applyAvailable
    ? "The merge backend is unavailable in this build."
    : busy
      ? "A decision is already in flight."
      : undefined;

  return (
    <header className="flex flex-col gap-4">
      <div className="flex items-start gap-1.5">
        {/* — back to the queue — */}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onBack}
          aria-label="Back to review queue"
          className="mt-0.5 size-8 shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" strokeWidth={1.8} />
        </Button>

        {/* — identity + meta — */}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden
              className="shrink-0 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-semibold tabular-nums text-muted-foreground"
            >
              #{cr.number}
            </span>
            <h1 className="min-w-0 truncate text-[length:var(--t-15)] font-semibold tracking-tight text-foreground">
              {cr.title}
            </h1>
            <StatusBadge status={status} />
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
            {/* branch chip — copy on tap */}
            <button
              type="button"
              onClick={() => void copyBranch(cr.branch)}
              title="Copy branch name"
              aria-label={`Copy branch name ${cr.branch}`}
              className="inline-flex h-6 max-w-full items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2 font-mono text-[length:var(--t-11)] text-muted-foreground transition-[background-color,color,box-shadow,transform] duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-[0.97]"
            >
              <span className="truncate">{cr.branch}</span>
              <Copy className="size-3 shrink-0 opacity-60" strokeWidth={1.7} aria-hidden />
            </button>

            <span className="font-mono text-[length:var(--t-11)] tabular-nums" title={`${cr.additions} additions, ${cr.deletions} deletions`}>
              <span className="text-success">+{cr.additions}</span>
              <span className="text-destructive"> −{cr.deletions}</span>
            </span>

            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              opened {formatDate(cr.createdAt)}
            </span>
            <span aria-hidden className="text-border">·</span>
            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              updated {timeAgo(cr.updatedAt)}
            </span>
          </div>
        </div>

        {/* — decision actions — */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {canApprove ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  onClick={onApprove}
                  className="h-8 gap-1.5 border border-success/25 bg-success/10 px-2.5 text-[length:var(--t-12)] font-medium text-success shadow-none hover:bg-success/15 hover:text-success active:scale-[0.97]"
                >
                  <Check className="size-3.5" strokeWidth={1.9} />
                  Approve
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Approve this change request
              </TooltipContent>
            </Tooltip>
          ) : (
            <DisabledTooltip
              label={
                reviewReason ??
                (status === "approved"
                  ? "Already approved."
                  : lockReason)
              }
            >
              <Button
                type="button"
                size="sm"
                disabled
                className="h-8 gap-1.5 border border-success/25 bg-success/10 px-2.5 text-[length:var(--t-12)] font-medium text-success/70 opacity-70"
              >
                <Check className="size-3.5" strokeWidth={1.9} />
                Approve
              </Button>
            </DisabledTooltip>
          )}

          {canRequest ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRequestChanges}
                  className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] font-medium text-warning hover:bg-warning/10 hover:text-warning active:scale-[0.97]"
                >
                  <MessageSquareWarning className="size-3.5" strokeWidth={1.8} />
                  Request changes
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Record a rejection so the branch owner picks it up
              </TooltipContent>
            </Tooltip>
          ) : (
            <DisabledTooltip label={reviewReason ?? lockReason}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled
                className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] font-medium opacity-60"
              >
                <MessageSquareWarning className="size-3.5" strokeWidth={1.8} />
                Request changes
              </Button>
            </DisabledTooltip>
          )}

          {canMerge ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  onClick={onMerge}
                  className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] font-medium active:scale-[0.97]"
                >
                  <GitMerge className="size-3.5" strokeWidth={1.9} />
                  Merge
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Apply this change request to its target branch
              </TooltipContent>
            </Tooltip>
          ) : (
            <DisabledTooltip
              label={
                applyReason ??
                (status === "merged"
                  ? "Already merged to main."
                  : status === "closed"
                    ? "Closed change requests are locked."
                    : "Approve first — merge unlocks once a reviewer approves.")
              }
            >
              <Button
                type="button"
                size="sm"
                disabled
                className={cn(
                  "h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] font-medium",
                  !locked && "opacity-60",
                )}
              >
                <GitMerge className="size-3.5" strokeWidth={1.9} />
                Merge
              </Button>
            </DisabledTooltip>
          )}
        </div>
      </div>

      {/* — people row — */}
      <div className="panel-surface grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <PersonCard
          icon={PenLine}
          caption="Authored by"
          name={agent?.name ?? "Unassigned"}
          title={agent?.title ?? "no author agent reported"}
          glyph={agent?.glyph ?? "–"}
          accentIndex={agent?.accentIndex ?? 0}
          kind="agent"
        />
        <PersonCard
          icon={ShieldCheck}
          caption="Reviewed by"
          name={reviewer.name}
          title={reviewer.kind === "member" ? `${reviewer.title} — approves the merge` : reviewer.title}
          glyph={reviewer.glyph}
          accentIndex={reviewer.accentIndex}
          kind={reviewer.kind}
        />
      </div>
    </header>
  );
}
