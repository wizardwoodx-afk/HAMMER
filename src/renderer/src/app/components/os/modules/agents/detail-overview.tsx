"use client";

/* ============================================================================
   AGENTS module — detail pane: Overview
   ----------------------------------------------------------------------------
   The human-readable operating file: bio, the one-line brief, the vitals
   grid, and the three vocabularies — tools, slash commands, connectors.
   ========================================================================= */

import { Plug, Terminal, Wrench } from '@/components/ui/icons';
import type { OsAgent, OsConnector, OsSkill } from "@/lib/types/selfimpulse";
import {
  KeyValue,
  formatCost,
  formatDate,
  formatNumber,
  timeAgo,
} from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { BioProse, DotChip, MicroLabel, MonoChip } from "./shared";

const CONNECTOR_DOTS: Record<OsConnector["status"], string> = {
  connected: "bg-success",
  error: "bg-destructive",
  disconnected: "bg-muted-foreground/60",
  available: "bg-muted-foreground/35",
};

export function DetailOverview({
  agent,
  skills,
  connectors,
}: {
  agent: OsAgent;
  skills: OsSkill[];
  connectors: OsConnector[];
}) {
  const successTone =
    agent.stats.successRate >= 0.95
      ? "text-success"
      : agent.stats.successRate < 0.9
        ? "text-warning"
        : "text-foreground";

  const agentConnectors = (agent.connectors ?? [])
    .map((id) => connectors.find((c) => c.id === id))
    .filter((c): c is OsConnector => c != null);

  const linkedSkills = skills.filter((sk) => (agent.skills ?? []).includes(sk.slug));

  return (
    <div className="space-y-6">
      {/* ——— bio + one-liner ——— */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section aria-label="Operating bio" className="lg:col-span-2">
          <MicroLabel className="mb-2.5">Operating bio</MicroLabel>
          <BioProse bio={agent.bio} />
          <div className="mt-4 rounded-xl border border-border bg-secondary/40 p-3.5">
            <MicroLabel className="mb-1">In one line</MicroLabel>
            <p className="text-[length:var(--t-13)] leading-relaxed text-foreground/90">{agent.description}</p>
          </div>
        </section>

        {/* ——— vitals ——— */}
        <section aria-label="Agent vitals">
          <MicroLabel className="mb-2.5">Vitals</MicroLabel>
          <KeyValue
            columns={1}
            items={[
              { key: "Model", value: <span className="font-mono text-[length:var(--t-12)]">{agent.modelId}</span> },
              {
                key: "Temperature",
                value: <span className="tabular-nums">{agent.temperature.toFixed(1)}</span>,
              },
              {
                key: "Budget / session",
                value: <span className="tabular-nums">{formatCost(agent.budgetPerSession)}</span>,
              },
              { key: "Created", value: formatDate(agent.createdAt) },
              { key: "Last active", value: timeAgo(agent.stats.lastActiveAt) },
              {
                key: "Sessions completed",
                value: <span className="tabular-nums">{formatNumber(agent.stats.sessionsCompleted)}</span>,
              },
              {
                key: "Success rate",
                value: (
                  <span className={cn("font-medium tabular-nums", successTone)}>
                    {Math.round(agent.stats.successRate * 100)}%
                  </span>
                ),
              },
            ]}
          />
        </section>
      </div>

      {/* ——— vocabularies: tools, commands, connectors, skills ——— */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <section aria-label="Tools">
            <div className="mb-2.5 flex items-baseline justify-between">
              <MicroLabel count={(agent.tools ?? []).length}>
                <Wrench className="mr-1 -translate-y-px" size={11} strokeWidth={1.7} aria-hidden />
                Tools
              </MicroLabel>
              <span className="text-[length:var(--t-11)] text-muted-foreground">
                callable without a connector
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(agent.tools ?? []).map((tool) => (
                <MonoChip key={tool}>{tool}</MonoChip>
              ))}
            </div>
          </section>

          <section aria-label="Slash commands">
            <div className="mb-2.5 flex items-baseline justify-between">
              <MicroLabel count={(agent.commands ?? []).length}>
                <Terminal
                  className="mr-1 -translate-y-px"
                  size={11}
                  strokeWidth={1.7}
                  aria-hidden
                />
                Commands
              </MicroLabel>
              <span className="text-[length:var(--t-11)] text-muted-foreground">typed in any session</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(agent.commands ?? []).map((cmd) => (
                <MonoChip key={cmd} tone="accent">
                  {cmd}
                </MonoChip>
              ))}
            </div>
          </section>
        </div>

        <div className="space-y-6">
          <section aria-label="Connectors">
            <div className="mb-2.5 flex items-baseline justify-between">
              <MicroLabel count={agentConnectors.length}>
                <Plug className="mr-1 -translate-y-px" size={11} strokeWidth={1.7} aria-hidden />
                Connectors
              </MicroLabel>
              <span className="text-[length:var(--t-11)] text-muted-foreground">apps it may reach</span>
            </div>
            {agentConnectors.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {agentConnectors.map((c) => (
                  <DotChip key={c.id} dotClass={CONNECTOR_DOTS[c.status]}>
                    {c.name}
                  </DotChip>
                ))}
              </div>
            ) : (
              <p className="text-[length:var(--t-12)] italic text-muted-foreground">
                No connectors attached — this agent works the local estate only.
              </p>
            )}
          </section>

          <section aria-label="Skills at a glance">
            <div className="mb-2.5 flex items-baseline justify-between">
              <MicroLabel count={linkedSkills.length}>Skills at a glance</MicroLabel>
              <span className="text-[length:var(--t-11)] text-muted-foreground">full detail on the tab</span>
            </div>
            {linkedSkills.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {linkedSkills.map((sk) => (
                  <MonoChip key={sk.id}>
                    {sk.name} · v{sk.version}
                  </MonoChip>
                ))}
              </div>
            ) : (
              <p className="text-[length:var(--t-12)] italic text-muted-foreground">
                No installed skills — this agent runs on its prompt alone.
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
