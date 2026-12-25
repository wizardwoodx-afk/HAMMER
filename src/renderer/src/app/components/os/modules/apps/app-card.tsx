"use client";

/* ============================================================================
   APPS — App card
   ----------------------------------------------------------------------------
   One artifact of the app mesh, one card: the 2px status accent strip on the
   top edge, name + mono url, a two-line description, framework chip + owner
   agent, and the stats footer (requests / size / build / deployed).

   Interaction law: the CARD is one real <button> (an inset hit-area beneath
   the content layer), so keyboard tab order reads naturally. The url chip and
   the owner agent are SIBLING overlay buttons (buttons cannot nest) — they
   sit above the hit-area with z-10 and stop the card's click.
   ========================================================================= */

import { memo } from "react";
import { Activity, Clock3, Copy, Timer, User } from '@/components/ui/icons';
import type { OsAgent, OsApp } from "@/lib/types/selfimpulse";
import {
  StatusBadge,
  TagChip,
  formatNumber,
  timeAgo,
} from "@/components/os/primitives";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/lib/orbit-toast";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import {
  STATUS_ACCENT,
  appHost,
  formatBuildSeconds,
  formatKb,
  frameworkLabel,
  statusPulses,
} from "./shared";
import { AgentFace } from "@/components/os/modules/session/agent-face";

function AppCardImpl({
  app,
  agent,
}: {
  app: OsApp;
  agent: OsAgent | undefined;
}) {
  const setActiveAppId = useSelfImpulse((s) => s.setActiveAppId);
  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);
  const setModule = useSelfImpulse((s) => s.setModule);

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(app.url);
      toast(`Copied ${appHost(app)} to clipboard`, { description: app.url });
    } catch {
      toast(`App URL — ${app.url}`, { description: "Clipboard unavailable." });
    }
  };

  const openOwner = () => {
    if (!agent) return;
    setActiveAgentId(agent.id);
    setModule("agents");
  };

  return (
    <article
      className={cn(
        "panel-surface group relative isolate overflow-hidden rounded-xl transition-colors duration-200",
        "hover:border-foreground/20 focus-within:border-foreground/20",
      )}
    >
      {/* the 2px status accent — the card's own status edge */}
      <span
        aria-hidden
        className={cn("absolute inset-x-0 top-0 z-10 h-0.5", STATUS_ACCENT[app.status])}
      />

      {/* the card itself — one hit-area button under the content layer */}
      <button
        type="button"
        onClick={() => setActiveAppId(app.id)}
        className="absolute inset-0 z-0 rounded-xl text-left focus-visible:outline-none focus-visible:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:ring-offset-1"
      >
        <span className="sr-only">
          Open app: {app.name} — {app.status}, {formatNumber(app.requestsLast7d)} requests in 7d
        </span>
      </button>

      <div className="flex h-full flex-col gap-3 p-4">
        {/* ——— identity: name + url chip ——— */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="truncate text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
              {app.name}
            </h3>
            <StatusBadge
              status={app.status}
              pulse={statusPulses(app.status)}
            />
          </div>

          {/* the url chip — copies the address; opening the host is not wired */}
          <button
            type="button"
            onClick={() => void copyUrl()}
            title={`Copy ${app.url}`}
            aria-label={`Copy ${app.name} url — ${appHost(app)}`}
            className={cn(
              "relative z-10 inline-flex max-w-[11rem] shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground",
              "transition duration-200 ease-out hover:border-foreground/25 hover:bg-accent/60 hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            )}
          >
            <Copy className="size-3 shrink-0" strokeWidth={1.7} aria-hidden />
            <span className="truncate">{appHost(app)}</span>
          </button>
        </div>

        {/* ——— description (2 lines) ——— */}
        <p className="line-clamp-2 min-h-[2.4em] text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
          {app.description}
        </p>

        {/* ——— framework + owner agent ——— */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <TagChip>{frameworkLabel(app.framework)}</TagChip>
          <button
            type="button"
            onClick={openOwner}
            disabled={!agent}
            title={agent ? `Owner — ${agent.name}` : "Owner agent not loaded"}
            aria-label={agent ? `Open owner agent ${agent.name}` : "Owner agent not loaded"}
            className={cn(
              "relative z-10 inline-flex min-w-0 items-center gap-1.5 rounded-[var(--shape-control)] py-0.5 pr-2 text-[length:var(--t-11)] font-medium text-muted-foreground",
              "transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
              !agent && "cursor-default opacity-60",
            )}
          >
            {agent ? (
              <AgentFace agent={agent} size={18} />
            ) : (
              <User className="size-5 text-muted-foreground/80" strokeWidth={1.6} aria-hidden />
            )}
            <span className="truncate">{agent?.name ?? "unassigned"}</span>
          </button>
        </div>

        {/* ——— stats footer ——— */}
        <div className="mt-auto flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border pt-2.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="relative z-10 inline-flex items-center gap-1">
                <Activity
                  className={cn(
                    "size-3 text-muted-foreground/80",
                    app.requestsLast7d > 0 && "text-ring/80",
                  )}
                  strokeWidth={1.7}
                  aria-hidden
                />
                <span className="font-medium text-foreground/80">
                  {formatNumber(app.requestsLast7d)}
                </span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">Requests · last 7 days</TooltipContent>
          </Tooltip>

          <span aria-hidden className="text-border">·</span>
          <span title={`${app.sizeKb} KB`} className="tabular-nums">
            {formatKb(app.sizeKb)}
          </span>
          <span aria-hidden className="text-border">·</span>
          <span title="Build time" className="inline-flex items-center gap-1 tabular-nums">
            <Timer className="size-3 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
            {formatBuildSeconds(app.buildSeconds)}
          </span>
          <span aria-hidden className="text-border">·</span>
          <span className="ml-auto inline-flex items-center gap-1 tabular-nums">
            <Clock3 className="size-3 text-muted-foreground/80" strokeWidth={1.7} aria-hidden />
            {timeAgo(app.deployedAt)}
          </span>
        </div>
      </div>
    </article>
  );
}

export const AppCard = memo(AppCardImpl);
