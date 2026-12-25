"use client";

/* ============================================================================
   REVIEW — Change-request row
   ----------------------------------------------------------------------------
   One CR, one row, everything scannable in a single line: number chip, title,
   agent, branch, status, files, checks, +/- lines, note count and age.
   Interaction law: the ROW itself is a <button> — an inset overlay hit-area
   beneath the content layer so the whole row is one keyboard target.
   ========================================================================= */

import { memo } from "react";
import { Check, FileDiff, MessageSquare, X } from '@/components/ui/icons';
import {
  StatusBadge,
  timeAgo,
} from "@/components/os/primitives";
import type { OsAgent, OsChangeRequest } from "@/lib/types/selfimpulse";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* ————————————————————————————————————————————————————————
   Check summary — one mini icon per check, pass ✓ / fail ✗ / running ◌
   ———————————————————————————————————————————————————————— */

const CHECK_ICON_LIMIT = 4;

function CheckSummary({ checks }: { checks: OsChangeRequest["checks"] }) {
  if (!checks || checks.length === 0) return null;
  const visible = checks.slice(0, CHECK_ICON_LIMIT);
  const overflow = checks.length - visible.length;

  return (
    <span
      className="inline-flex items-center gap-0.5"
      aria-label={`${checks.filter((c) => c.status === "pass").length} of ${checks.length} checks passing`}
    >
      {visible.map((check) =>
        check.status === "pass" ? (
          <Check
            key={check.name}
            aria-hidden
            className="size-3 text-success"
            strokeWidth={2.2}
          />
        ) : check.status === "fail" ? (
          <X
            key={check.name}
            aria-hidden
            className="size-3 text-destructive"
            strokeWidth={2.2}
          />
        ) : (
          <span
            key={check.name}
            aria-hidden
            className="shine-text text-[length:var(--t-11)] leading-none text-ring"
          >
            ···
          </span>
        ),
      )}
      {overflow > 0 && (
        <span className="ml-0.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          +{overflow}
        </span>
      )}
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Metadata separator — hairline middot between numeric columns
   ———————————————————————————————————————————————————————— */

function MetaSep() {
  return <span aria-hidden className="text-border">·</span>;
}

/* ————————————————————————————————————————————————————————
   The row
   ———————————————————————————————————————————————————————— */

function CrRowImpl({
  cr,
  agent,
  onOpen,
}: {
  cr: OsChangeRequest;
  agent: OsAgent | undefined;
  onOpen: (id: string) => void;
}) {
  return (
    <div className="group relative isolate flex items-center gap-3 rounded-xl py-3 pr-2 pl-3 transition-colors duration-150 hover:bg-accent/40">
      {/* the row itself — one hit-area button under the content layer */}
      <button
        type="button"
        onClick={() => onOpen(cr.id)}
        className="absolute inset-0 z-0 rounded-xl text-left focus-visible:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
      >
        <span className="sr-only">
          Open change request #{cr.number}: {cr.title} — {cr.status.replace(/_/g, " ")},
          {" "}{cr.files?.length ?? 0} files, {cr.comments?.length ?? 0} notes
        </span>
      </button>

      {/* ——— number chip ——— */}
      <span
        aria-hidden
        className="shrink-0 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-semibold tabular-nums text-muted-foreground transition-colors duration-200 group-hover:border-foreground/20 group-hover:text-foreground"
      >
        #{cr.number}
      </span>

      {/* ——— title + branch ——— */}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--t-13)] font-medium tracking-tight text-foreground">
          {cr.title}
        </span>
        <span className="mt-0.5 hidden truncate font-mono text-[length:var(--t-11)] text-muted-foreground md:block">
          {cr.branch}
        </span>
      </span>

      {/* ——— agent ——— */}
      <span className="hidden min-w-0 items-center gap-1.5 md:inline-flex md:w-28">
        {agent && (
          <AgentFace agent={agent} size={18} />
        )}
        <span className="truncate text-[length:var(--t-12)] text-muted-foreground">
          {agent?.name ?? "Unassigned"}
        </span>
      </span>

      {/* ——— status ——— */}
      <StatusBadge status={cr.status} className="shrink-0" />

      {/* ——— files + checks ——— */}
      <span className="hidden shrink-0 items-center gap-2 text-[length:var(--t-12)] tabular-nums text-muted-foreground lg:flex">
        <span className="inline-flex items-center gap-1" title={`${cr.files?.length ?? 0} files changed`}>
          <FileDiff className="size-3.5" strokeWidth={1.7} aria-hidden />
          {cr.files?.length ?? 0}
        </span>
        <MetaSep />
        <CheckSummary checks={cr.checks} />
      </span>

      {/* ——— +adds / −dels ——— */}
      <span
        className="hidden shrink-0 font-mono text-[length:var(--t-11)] tabular-nums sm:inline-flex sm:gap-1"
        title={`${cr.additions} additions, ${cr.deletions} deletions`}
      >
        <span className="text-success">+{cr.additions}</span>
        <span className="text-destructive">−{cr.deletions}</span>
      </span>

      {/* ——— notes ——— */}
      <span
        className="hidden shrink-0 items-center gap-1 text-[length:var(--t-12)] tabular-nums text-muted-foreground sm:inline-flex"
        title={`${cr.comments?.length ?? 0} review notes`}
      >
        <MessageSquare className="size-3.5" strokeWidth={1.7} aria-hidden />
        {cr.comments?.length ?? 0}
      </span>

      {/* ——— age ——— */}
      <span className="shrink-0 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
        {timeAgo(cr.updatedAt)}
      </span>
    </div>
  );
}

export const CrRow = memo(CrRowImpl);
