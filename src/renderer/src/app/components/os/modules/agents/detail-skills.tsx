"use client";

/* ============================================================================
   AGENTS module — detail pane: Skills
   ----------------------------------------------------------------------------
   The skill stack behind one agent, looked up by slug. Every card is a
   button: collapsed it reads as a summary, expanded it shows the skill's
   own SKILL.md front-matter, verbatim, in mono.
   ========================================================================= */

import { useState } from "react";
import { BadgeCheck, ChevronDown, PackageOpen, Puzzle } from '@/components/ui/icons';
import type { OsAgent, OsSkill } from "@/lib/types/selfimpulse";
import { SectionHeading, EmptyState, formatNumber, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { MicroLabel, MonoChip } from "./shared";

export function DetailSkills({ agent, skills }: { agent: OsAgent; skills: OsSkill[] }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const installed = (agent.skills ?? [])
    .map((slug) => skills.find((sk) => sk.slug === slug))
    .filter((sk): sk is OsSkill => sk != null);
  const missing = (agent.skills ?? []).filter(
    (slug) => !skills.some((sk) => sk.slug === slug),
  );

  const toggle = (id: string) => setOpen((prev) => ({ ...prev, [id]: !prev[id] }));

  if (installed.length === 0 && missing.length === 0) {
    return (
      <EmptyState
        icon={Puzzle}
        title="No skills installed"
        description={`${agent.name} runs on prompt, tools, and permissions alone — nothing from the skill library.`}
        className="panel-surface"
      />
    );
  }

  return (
    <div className="space-y-4">
      <SectionHeading
        label="Skill stack"
        count={
          missing.length > 0
            ? `${installed.length} installed · ${missing.length} unresolved`
            : `${installed.length} installed`
        }
        actions={<MonoChip>agent · {agent.slug}</MonoChip>}
      />

      {installed.length > 0 && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {installed.map((skill) => {
            const expanded = open[skill.id] === true;
            return (
              <button
                key={skill.id}
                type="button"
                onClick={() => toggle(skill.id)}
                aria-expanded={expanded}
                className={cn(
                  "panel-surface flex h-full flex-col gap-2.5 p-4 text-left transition-[border-color,background-color,box-shadow] duration-200 ease-out",
                  "hover:border-foreground/20 hover:bg-accent/60",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                )}
              >
                {/* title row */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate font-mono text-[length:var(--t-13)] font-semibold text-foreground">
                        {skill.name}
                      </span>
                      <span className="shrink-0 tabular-nums text-[length:var(--t-11)] text-muted-foreground">
                        v{skill.version}
                      </span>
                    </div>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
                      {skill.official ? (
                        <>
                          <BadgeCheck className="size-3 text-ring" strokeWidth={1.7} aria-hidden />
                          official
                        </>
                      ) : (
                        <span className="capitalize">{skill.author}</span>
                      )}
                      · {formatNumber(skill.installs)} installs · updated {timeAgo(skill.updatedAt)}
                    </p>
                  </div>
                  <ChevronDown
                    className={cn(
                      "mt-0.5 size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-200",
                      expanded && "rotate-180",
                    )}
                    strokeWidth={1.8}
                    aria-hidden
                  />
                </div>

                {/* summary — always visible */}
                <p
                  className={cn(
                    "text-[length:var(--t-13)] leading-relaxed text-muted-foreground",
                    !expanded && "line-clamp-2",
                  )}
                >
                  {skill.description}
                </p>

                {/* expanded — the skill's own front-matter */}
                {expanded && (
                  <div className="overflow-hidden rounded-xl border border-border">
                    <div className="flex items-center justify-between border-b border-border bg-secondary/50 px-3 py-1.5">
                      <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                        SKILL.md · front-matter
                      </span>
                      <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                        {skill.tools.length} tools
                      </span>
                    </div>
                    <div className="bg-secondary/50 p-3">
                      <pre className="scrollbar-minimal overflow-x-auto whitespace-pre font-mono text-[length:var(--t-12)] leading-relaxed text-foreground/90">
                        {skill.yaml}
                      </pre>
                    </div>
                  </div>
                )}

                {/* footer meta */}
                <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-2.5">
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {expanded ? "collapse" : "expand for SKILL.md"}
                  </span>
                  <span className="truncate text-[length:var(--t-11)] text-muted-foreground">
                    on {skill.installedOn.length} agents
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* unresolved slugs — listed, not hidden */}
      {missing.length > 0 && (
        <div className="rounded-xl border border-border bg-secondary/30 p-4">
          <MicroLabel count={missing.length} className="mb-2">
            <PackageOpen className="mr-1 -translate-y-px" size={11} strokeWidth={1.7} aria-hidden />
            Referenced but not in the library
          </MicroLabel>
          <div className="flex flex-wrap gap-1.5">
            {missing.map((slug) => (
              <MonoChip key={slug}>{slug}</MonoChip>
            ))}
          </div>
          <p className="mt-2 text-[length:var(--t-12)] text-muted-foreground">
            These slugs are declared on {agent.name} but resolve to nothing in the company skill
            library — likely a rename pending a change request.
          </p>
        </div>
      )}
    </div>
  );
}
