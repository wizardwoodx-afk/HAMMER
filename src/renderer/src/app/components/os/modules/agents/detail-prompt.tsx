"use client";

/* ============================================================================
   AGENTS module — detail pane: Prompt & permissions
   ----------------------------------------------------------------------------
   The constitution of the agent: the system prompt (verbatim, mono), the
   permission table (which tools, which mode, who approves), a legend that
   explains each mode in plain language, and the skills note card.
   ========================================================================= */

import { FileCode2, ShieldCheck, Sparkles } from '@/components/ui/icons';
import type { OsAgent, OsSkill } from "@/lib/types/selfimpulse";
import { formatCost } from "@/components/os/primitives";
import {
  MODE_LEGEND,
  PERMISSION_MODES,
  MicroLabel,
  ModeBadge,
} from "./shared";

export function DetailPrompt({ agent, skills }: { agent: OsAgent; skills: OsSkill[] }) {
  const linkedSkills = skills.filter((sk) => (agent.skills ?? []).includes(sk.slug));

  return (
    <div className="space-y-6">
      {/* ——— system prompt ——— */}
      <section aria-label="System prompt">
        <div className="mb-2.5 flex items-baseline justify-between">
          <MicroLabel>
            <FileCode2 className="mr-1 -translate-y-px" size={11} strokeWidth={1.7} aria-hidden />
            System prompt
          </MicroLabel>
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            excerpt · {agent.prompt.split(/\s+/).length} words · editable by change request
          </span>
        </div>
        <div className="overflow-hidden rounded-xl border border-border">
          <div className="flex items-center justify-between border-b border-border bg-secondary/50 px-3.5 py-2">
            <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
              prompt · {agent.slug}
            </span>
            <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
              {agent.modelId} · temp {agent.temperature.toFixed(1)}
            </span>
          </div>
          <div className="bg-secondary/50 p-3.5">
            <pre className="whitespace-pre-wrap font-mono text-[length:var(--t-12)] leading-relaxed text-foreground/90">
              {agent.prompt}
            </pre>
          </div>
        </div>
      </section>

      {/* ——— permissions ——— */}
      <section aria-label="Permissions">
        <div className="mb-2.5 flex items-baseline justify-between">
          <MicroLabel count={(agent.permissions ?? []).length}>
            <ShieldCheck className="mr-1 -translate-y-px" size={11} strokeWidth={1.7} aria-hidden />
            Permissions
          </MicroLabel>
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            budget ceiling {formatCost(agent.budgetPerSession)}/session before it asks
          </span>
        </div>
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border bg-secondary/40">
                <th
                  scope="col"
                  className="px-3.5 py-2 text-[length:var(--t-11)] font-medium text-muted-foreground"
                >
                  Tool
                </th>
                <th
                  scope="col"
                  className="px-3.5 py-2 text-[length:var(--t-11)] font-medium text-muted-foreground"
                >
                  Mode
                </th>
                <th
                  scope="col"
                  className="px-3.5 py-2 text-[length:var(--t-11)] font-medium text-muted-foreground"
                >
                  Approved by
                </th>
              </tr>
            </thead>
            <tbody>
              {(agent.permissions ?? []).map((p) => (
                <tr
                  key={p.name}
                  className="border-b border-border/60 last:border-0 transition-colors hover:bg-accent/40"
                >
                  <td className="px-3.5 py-2 font-mono text-[length:var(--t-12)] text-foreground/90">
                    {p.name}
                  </td>
                  <td className="px-3.5 py-2">
                    <ModeBadge mode={p.mode} />
                  </td>
                  <td className="px-3.5 py-2 text-[length:var(--t-12)] capitalize text-muted-foreground">
                    {p.approver}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* mode legend */}
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {PERMISSION_MODES.map((mode) => (
            <div
              key={mode}
              className="flex items-start gap-2.5 rounded-xl border border-border bg-secondary/30 p-2.5"
            >
              <span className="mt-0.5 shrink-0">
                <ModeBadge mode={mode} />
              </span>
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {MODE_LEGEND[mode]}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* ——— skills note card ——— */}
      <section aria-label="Skills it may use">
        <div className="rounded-xl border border-ring/25 bg-ring/5 p-4">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <MicroLabel count={linkedSkills.length}>
              <Sparkles className="mr-1 -translate-y-px" size={11} strokeWidth={1.7} aria-hidden />
              Skills it may use
            </MicroLabel>
            <span className="text-[length:var(--t-11)] text-muted-foreground">installed from the library</span>
          </div>
          {linkedSkills.length > 0 ? (
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {linkedSkills.map((sk) => (
                <li
                  key={sk.id}
                  className="flex items-baseline justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5"
                >
                  <span className="truncate font-mono text-[length:var(--t-12)] text-foreground/90">
                    {sk.name}
                  </span>
                  <span className="shrink-0 tabular-nums text-[length:var(--t-11)] text-muted-foreground">
                    v{sk.version}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[length:var(--t-12)] italic text-muted-foreground">
              No skills installed — every capability this agent has lives in its prompt, tools,
              and permissions.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
