"use client";

/* ============================================================================
   COMPUTER module — machine card
   ----------------------------------------------------------------------------
   One sandbox in the fleet grid: owner agent, template, status, specs,
   region, uptime/cost, session link, and forwarded ports. The card opens the
   machine detail (setActiveComputerId); the session link inside stops the
   propagation and jumps to the owning session instead.
   ========================================================================= */

import { memo } from "react";
import { ArrowUpRight, Clock3, MapPin, ServerCog } from '@/components/ui/icons';
import type { OsAgent, OsComputer } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  AgentAvatar,
  StatusBadge,
  formatCost,
  formatDuration,
} from "@/components/os/primitives";
import { cn } from "@/lib/utils";

/** "3h 34m" style uptime; sub-minute stays on the shared formatDuration. */
export function formatUptime(minutes: number): string {
  if (minutes <= 0) return "—";
  if (minutes < 60) return formatDuration(minutes * 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function MachineCard({
  computer,
  agent,
  active,
}: {
  computer: OsComputer;
  agent: OsAgent | undefined;
  active: boolean;
}) {
  const setActiveComputerId = useSelfImpulse((s) => s.setActiveComputerId);
  const openSession = useSelfImpulse((s) => s.openSession);

  const asleep = computer.status === "sleeping" || computer.status === "stopped";
  const openPorts = computer.ports ?? []; // sleeping machines carry no ports in the fleet data

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Open machine ${computer.id} — ${agent?.name ?? "unassigned"}, ${computer.template}, ${computer.status}`}
      onClick={() => setActiveComputerId(computer.id)}
      onKeyDown={(e) => {
        /* The inner "view session" button owns its own Enter/Space — the
         * card handler must not also fire for keystrokes aimed at it. */
        if ((e.target as HTMLElement).closest('button, a, [role="switch"]')) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setActiveComputerId(computer.id);
        }
      }}
      className={cn(
        "panel-surface group flex cursor-pointer flex-col gap-3 rounded-xl p-4 text-left transition duration-200 ease-out active:scale-[0.99]",
        "hover:border-foreground/20 hover:bg-accent/40",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        active && "border-ring/40 bg-ring/5",
      )}
    >
      {/* ——— owner + status ——— */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <AgentAvatar
            glyph={agent?.glyph ?? "?"}
            name={agent?.name ?? "no agent"}
            accentIndex={agent?.accentIndex ?? 0}
            size="md"
            status={agent?.status}
          />
          <div className="min-w-0">
            <p className="truncate text-[length:var(--t-13)] font-medium leading-tight text-foreground">
              {agent?.name ?? "Unassigned"}
            </p>
            <p className="mt-0.5 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
              {computer.id}
            </p>
          </div>
        </div>
        <StatusBadge status={computer.status} />
      </div>

      {/* ——— template + region ——— */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] font-medium text-foreground/80">
          <ServerCog className="size-3 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          {computer.template}
        </span>
        <span className="inline-flex items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
          <MapPin className="size-3" strokeWidth={1.7} aria-hidden />
          {computer.region}
        </span>
      </div>

      {/* ——— specs ——— */}
      <p className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {computer.specs.vcpu} vCPU · {computer.specs.ramGb} GB · {computer.specs.diskGb} GB
      </p>

      {/* ——— uptime · cost · session ——— */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--t-12)] tabular-nums">
        <span className="flex items-center gap-1 text-muted-foreground">
          <Clock3 className="size-3" strokeWidth={1.7} aria-hidden />
          {asleep ? "sleeping" : formatUptime(computer.uptimeMinutes)}
        </span>
        <span className="text-muted-foreground/40" aria-hidden>/</span>
        <span className="font-medium text-foreground/85">{formatCost(computer.costPerHour)}/hr</span>
        {computer.sessionId && (
          <>
            <span className="text-muted-foreground/40" aria-hidden>/</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openSession(computer.sessionId!);
              }}
              onKeyDown={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-0.5 rounded-[var(--shape-control)] font-medium text-ring underline-offset-2 transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              view session
              <ArrowUpRight className="size-3" strokeWidth={1.8} aria-hidden />
            </button>
          </>
        )}
      </div>

      {/* ——— ports ——— */}
      {openPorts.length > 0 && (
        <>
          <div className="h-px w-full bg-border" role="separator" />
          <div className="flex flex-wrap gap-1.5">
            {openPorts.map((p) => (
              <span
                key={p.port}
                className="rounded-[var(--shape-control)] border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground transition-colors duration-150 group-hover:text-foreground/80"
              >
                {p.port}<span className="text-muted-foreground">→</span>{p.service}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export const MachineCardMemo = memo(MachineCard);
