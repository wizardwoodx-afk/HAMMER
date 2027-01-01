"use client";

/* ============================================================================
   APPS — App detail
   ----------------------------------------------------------------------------
   The full operating file of one artifact: header (identity, status, owner,
   commit, actions), the pipeline's own build log, the stack card, trailing
   traffic, and the change requests that reference the app. Open app opens the
   app's validated URL through the external-link bridge; View repo and Rebuild
   stay disabled until the backend exposes a handler for them.
   ========================================================================= */

import {
  ArrowLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderGit2,
  RefreshCw,
} from '@/components/ui/icons';
import type { OsAgent, OsApp, OsChangeRequest } from "@/lib/types/selfimpulse";
import {
  KeyValue,
  SectionHeading,
  StatusBadge,
  TagChip,
  formatDate,
  formatNumber,
} from "@/components/os/primitives";
import { toast } from "@/lib/orbit-toast";
import { openExternalUrl } from "@/lib/open-external";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { BuildLogPanel } from "./build-log";
import { ChangeHistory } from "./change-history";
import {
  MonoChip,
  formatBuildSeconds,
  formatKb,
  frameworkLabel,
  statusPulses,
} from "./shared";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* ————————————————————————————————————————————————————————
   Breadcrumb (module-local — the shell has no shared one)
   ———————————————————————————————————————————————————————— */

function Crumb({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) {
  return (
    <span className="flex items-center gap-1 text-[length:var(--t-11)] text-muted-foreground">
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          className="rounded-[var(--shape-control)] transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          {children}
        </button>
      ) : (
        <span className="truncate">{children}</span>
      )}
      <ChevronRight className="size-3 opacity-50" strokeWidth={1.6} aria-hidden />
    </span>
  );
}

/* ————————————————————————————————————————————————————————
   Traffic panel — the real trailing-7d total, nothing more
   The backend reports one request count for the window, not a daily
   split, so the panel shows the total and says what is missing instead
   of inventing seven bars.
   ———————————————————————————————————————————————————————— */

function TrafficPanel({ app }: { app: OsApp }) {
  const total = app.requestsLast7d;

  return (
    <section aria-label="Traffic" className="panel-surface rounded-xl p-4">
      <div className="flex items-baseline justify-between">
        <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
          Traffic
          <span className="ml-2 text-[length:var(--t-11)] font-normal text-muted-foreground">trailing 7d</span>
        </h3>
        <span className="text-[length:var(--t-13)] font-semibold tabular-nums text-foreground">
          {formatNumber(total)}
          <span className="ml-1 text-[length:var(--t-11)] font-normal text-muted-foreground">requests</span>
        </span>
      </div>

      <p className="mt-3.5 border-t border-border pt-2.5 text-[length:var(--t-11)] leading-relaxed tabular-nums text-muted-foreground">
        {total > 0
          ? `avg ${formatNumber(Math.round(total / 7))}/day across the window.`
          : "No requests recorded in the window."}{" "}
        The backend reports a 7-day total only, so there is no daily split to draw.
      </p>
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   The detail view
   ———————————————————————————————————————————————————————— */

export function AppDetail({
  app,
  agent,
  changeRequests,
  agentById,
}: {
  app: OsApp;
  agent: OsAgent | undefined;
  changeRequests: OsChangeRequest[];
  agentById: Map<string, OsAgent>;
}) {
  const setActiveAppId = useSelfImpulse((s) => s.setActiveAppId);
  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);
  const setModule = useSelfImpulse((s) => s.setModule);

  /* ——— actions the backend actually owns: clipboard + navigation.
     Open / View repo / Rebuild have no IPC handler yet, so they stay
     disabled with the reason instead of toasting a success they never had. ——— */

  const copyCommit = async () => {
    try {
      await navigator.clipboard.writeText(app.commitSha);
      toast(`Copied ${app.commitSha} to clipboard`);
    } catch {
      toast(`Commit ${app.commitSha} — clipboard unavailable`);
    }
  };

  const openOwner = () => {
    if (!agent) return;
    setActiveAgentId(agent.id);
    setModule("agents");
  };

  return (
    <div className="space-y-5">
      {/* ——— breadcrumb ——— */}
      <div className="flex items-center gap-1.5">
        <Crumb onClick={() => setActiveAppId(null)}>Apps</Crumb>
        <span className="truncate text-[length:var(--t-11)] font-medium text-foreground">{app.name}</span>
      </div>

      {/* ——— header ——— */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 items-start gap-3.5">
          <button
            type="button"
            onClick={() => setActiveAppId(null)}
            aria-label="Back to the app registry"
            className={cn(
              "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-card text-muted-foreground transition duration-200 ease-out",
              "hover:bg-accent/60 hover:text-foreground active:scale-90",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            )}
          >
            <ArrowLeft className="size-4" strokeWidth={1.7} aria-hidden />
          </button>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
                {app.name}
              </h1>
              <StatusBadge status={app.status} pulse={statusPulses(app.status)} />
              <TagChip>{frameworkLabel(app.framework)}</TagChip>
              <MonoChip>:{app.port}</MonoChip>
            </div>

            <p className="mt-1.5 max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
              {app.description}
            </p>

            {/* meta: owner, deployed, commit */}
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[length:var(--t-11)] text-muted-foreground">
              <button
                type="button"
                onClick={openOwner}
                disabled={!agent}
                title={agent ? `Owner — ${agent.name}` : "Owner agent not loaded"}
                aria-label={agent ? `Open owner agent ${agent.name}` : "Owner agent not loaded"}
                className={cn(
                  "inline-flex min-w-0 items-center gap-1.5 rounded-[var(--shape-control)] py-0.5 pr-2 font-medium text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  !agent && "cursor-default opacity-60",
                )}
              >
                {agent ? (
                  <AgentFace agent={agent} size={24} />
                ) : null}
                <span className="truncate">{agent?.name ?? "unassigned"}</span>
                <span className="text-[length:var(--t-11)] text-muted-foreground/80">
                  owner
                </span>
              </button>

              <span aria-hidden className="text-border">·</span>
              <span className="tabular-nums">deployed {formatDate(app.deployedAt)}</span>

              <span aria-hidden className="text-border">·</span>
              <span className="inline-flex items-center gap-1">
                <MonoChip tone="accent">{app.commitSha}</MonoChip>
                <button
                  type="button"
                  onClick={copyCommit}
                  aria-label={`Copy commit ${app.commitSha}`}
                  className={cn(
                    "inline-flex size-5 items-center justify-center rounded-full border border-border bg-secondary/60 text-muted-foreground transition duration-200 ease-out",
                    "hover:border-foreground/25 hover:bg-accent/60 hover:text-foreground active:scale-90",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  )}
                >
                  <Copy className="size-3" strokeWidth={1.7} aria-hidden />
                </button>
              </span>
            </div>
          </div>
        </div>

        {/* ——— actions — real ones enabled, the rest honestly disabled ——— */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!app.url}
            title={
              app.url
                ? `Open ${app.url}`
                : "This app has no hosted URL to open."
            }
            onClick={() => {
              if (!app.url) return;
              void openExternalUrl(app.url).then((opened) => {
                if (!opened) {
                  toast.error("Couldn't open that app", { description: app.url });
                }
              });
            }}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3.5 text-[length:var(--t-13)] font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            )}
          >
            <ExternalLink className="size-3.5" strokeWidth={1.7} aria-hidden />
            Open app
          </button>

          <button
            type="button"
            disabled
            title="Opening the app's repo is not wired to the backend yet."
            className={cn(
              "inline-flex h-8 cursor-not-allowed items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-3.5 text-[length:var(--t-13)] font-medium text-foreground opacity-50",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            )}
          >
            <FolderGit2 className="size-3.5" strokeWidth={1.7} aria-hidden />
            View repo
          </button>

          <button
            type="button"
            disabled
            title="Rebuilding is not exposed by the backend yet."
            className={cn(
              "inline-flex h-8 cursor-not-allowed items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-3.5 text-[length:var(--t-13)] font-medium text-foreground opacity-50",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
            )}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.7} aria-hidden />
            Rebuild
          </button>
        </div>
      </div>

      {/* ——— build log (the registry's own lines) ——— */}
      <BuildLogPanel app={app} />

      {/* ——— stack + traffic ——— */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <section aria-label="Stack" className="space-y-2.5 lg:col-span-7">
          <SectionHeading label="Stack" count={`${(app.stack ?? []).length} deps`} />
          <KeyValue
            columns={2}
            items={[
              { key: "Framework", value: frameworkLabel(app.framework) },
              { key: "Port", value: <span className="font-mono text-[length:var(--t-12)] tabular-nums">:{app.port}</span> },
              { key: "Size", value: <span className="tabular-nums">{formatKb(app.sizeKb)}</span> },
              { key: "Build time", value: <span className="tabular-nums">{formatBuildSeconds(app.buildSeconds)}</span> },
              { key: "Repo path", value: <span className="font-mono text-[length:var(--t-12)]">{app.repoPath}</span> },
              { key: "Deployed", value: <span className="tabular-nums">{formatDate(app.deployedAt)}</span> },
              { key: "Commit", value: <span className="font-mono text-[length:var(--t-12)]">{app.commitSha}</span> },
            ]}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {(app.stack ?? []).map((dep) => (
              <TagChip key={dep}>{dep}</TagChip>
            ))}
          </div>
        </section>

        <div className="lg:col-span-5">
          <TrafficPanel app={app} />
        </div>
      </div>

      {/* ——— change history ——— */}
      <ChangeHistory app={app} changeRequests={changeRequests} agentById={agentById} />
    </div>
  );
}
