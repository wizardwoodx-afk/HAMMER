"use client";

/* ============================================================================
   APPS — Change history
   ----------------------------------------------------------------------------
   The change requests that reference this app, fuzzy-matched over the CR's
   title + summary against the app's name, slug and repo path (matcher lives
   in shared.tsx — no random, no hardcoding). If nothing references the app,
   the panel says so honestly instead of padding with noise.
   ========================================================================= */

import { ChevronRight, GitPullRequest } from '@/components/ui/icons';
import type { OsAgent, OsApp, OsChangeRequest } from "@/lib/types/selfimpulse";
import { StatusBadge, timeAgo } from "@/components/os/primitives";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { changeRequestsForApp } from "./shared";
import { AgentFace } from "@/components/os/modules/session/agent-face";

export function ChangeHistory({
  app,
  changeRequests,
  agentById,
}: {
  app: OsApp;
  changeRequests: OsChangeRequest[];
  agentById: Map<string, OsAgent>;
}) {
  const matches = changeRequestsForApp(changeRequests, app, 5);
  const setActiveChangeRequestId = useSelfImpulse((s) => s.setActiveChangeRequestId);
  const setModule = useSelfImpulse((s) => s.setModule);

  const openChangeRequest = (cr: OsChangeRequest) => {
    setActiveChangeRequestId(cr.id);
    setModule("review");
  };

  return (
    <section aria-label="Change history" className="space-y-2.5">
      {/* heading carries the match count — truthful, not decorative */}
      <p className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
        Change history
        <span className="ml-2 text-[length:var(--t-11)] font-normal tabular-nums text-muted-foreground">
          {matches.length === 0
            ? "referencing this app"
            : `${matches.length}${matches.length === 5 ? "+" : ""} referencing this app`}
        </span>
      </p>

      {matches.length === 0 ? (
        /* the honest row — no padding with loosely-related requests */
        <div className="panel-surface flex items-center gap-3 rounded-xl px-4 py-3.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/50 text-muted-foreground">
            <GitPullRequest className="size-4" strokeWidth={1.6} aria-hidden />
          </span>
          <p className="text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
            No change requests reference this app yet
            <span className="mt-0.5 block text-[length:var(--t-12)] text-muted-foreground">
              Every change lands through a request that names its target — nothing in the review
              queue mentions {app.name} or {app.repoPath}.
            </span>
          </p>
        </div>
      ) : (
        <ul className="panel-surface divide-y divide-border/70 overflow-hidden rounded-xl" role="list">
          {matches.map((cr) => {
            const agent = agentById.get(cr.agentId);
            return (
              <li key={cr.id}>
                <button
                  type="button"
                  onClick={() => openChangeRequest(cr)}
                  className={cn(
                    "group flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-accent/40",
                    "focus-visible:outline-none focus-visible:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30",
                  )}
                >
                  <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    #{cr.number}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[length:var(--t-13)] font-medium text-foreground">
                    {cr.title}
                  </span>
                  <span className="hidden items-center gap-1.5 sm:inline-flex">
                    {agent && (
                      <AgentFace agent={agent} size={18} />
                    )}
                    <StatusBadge status={cr.status} />
                  </span>
                  <span
                    className="hidden shrink-0 items-center gap-1 text-[length:var(--t-11)] tabular-nums md:inline-flex"
                    aria-label={`${cr.additions} additions, ${cr.deletions} deletions`}
                  >
                    <span className="text-success">+{cr.additions}</span>
                    <span className="text-destructive">−{cr.deletions}</span>
                  </span>
                  <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {timeAgo(cr.updatedAt)}
                  </span>
                  <ChevronRight
                    className="size-3.5 shrink-0 text-muted-foreground/80 transition duration-200 ease-out group-hover:translate-x-0.5 group-hover:text-foreground"
                    strokeWidth={1.7}
                    aria-hidden
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
