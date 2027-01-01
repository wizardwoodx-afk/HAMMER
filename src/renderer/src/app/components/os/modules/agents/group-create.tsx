"use client";

/* ============================================================================
   AGENTS module - the group builder
   ----------------------------------------------------------------------------
   One small page: name the group and tick the agents that belong to it. The
   stack in the header follows the ticks. Creating writes to the module store
   (which persists this window's groups) and opens the new group's page.
   ========================================================================= */

import { useState } from "react";
import { Check, ChevronLeft, Users } from "@/components/ui/icons";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-avatar";
import { agentToRow } from "./agent-sidebar-row";
import { GroupAvatarStack, type GroupMemberMark } from "./group-avatar-stack";
import { useAgentsView } from "./agents-view-store";

export interface AgentGroupCreateProps {
  agents: OsAgent[];
  onCancel: () => void;
}

export function AgentGroupCreate({ agents, onCancel }: AgentGroupCreateProps) {
  const createGroup = useAgentsView((state) => state.createGroup);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const marks: GroupMemberMark[] = agents
    .filter((agent) => selected.has(agent.id))
    .map((agent) => {
      const row = agentToRow(agent);
      return { id: agent.id, name: agent.name, colour: row.colour, shape: row.shape };
    });

  const trimmed = name.trim();
  const create = () => {
    if (!trimmed) return;
    createGroup({ name: trimmed, memberIds: [...selected] });
    onCancel();
  };

  return (
    <section aria-labelledby="new-group-title" className="min-w-0">
      <header className="flex items-start justify-between gap-3 border-b border-border/60 pb-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
            <Users className="size-3.5" strokeWidth={1.7} aria-hidden />
          </span>
          <div className="min-w-0">
            <h1
              id="new-group-title"
              className="truncate text-[length:var(--t-16)] font-semibold tracking-tight text-foreground"
            >
              New group
            </h1>
            <p className="truncate text-[length:var(--t-11)] text-muted-foreground">
              Name it and pick the agents that belong to it.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--shape-control)] px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <ChevronLeft className="size-3.5" strokeWidth={1.8} aria-hidden />
          Cancel
        </button>
      </header>

      <div className="mx-auto mt-6 w-full max-w-xl space-y-6 pb-10">
        <div className="flex items-center gap-3.5">
          <GroupAvatarStack members={marks} size={44} max={3} />
          <div className="min-w-0">
            <p className="truncate text-[length:var(--t-18)] font-semibold tracking-tight text-foreground">
              {trimmed || "Unnamed group"}
            </p>
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              {selected.size} member{selected.size === 1 ? "" : "s"} selected
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="new-group-name"
            className="text-[length:var(--t-12)] font-medium text-foreground"
          >
            Group name
          </label>
          <input
            id="new-group-name"
            autoFocus
            value={name}
            maxLength={48}
            placeholder="e.g. Release crew"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                create();
              }
            }}
            className="h-9 w-full rounded-[var(--shape-control)] border border-border bg-card px-3 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/20"
          />
        </div>

        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="mb-2 flex w-full items-baseline justify-between gap-2 text-[length:var(--t-12)] font-medium text-foreground">
            Members
            <span className="font-normal text-muted-foreground">
              {agents.length} available
            </span>
          </legend>
          {agents.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border/80 bg-background/40 p-3 text-[length:var(--t-12)] text-muted-foreground">
              No agents in the roster yet. A group can be created empty and filled later.
            </p>
          ) : (
            <ul aria-label="Agents for the new group" className="grid gap-1 sm:grid-cols-2">
              {agents.map((agent) => {
                const row = agentToRow(agent);
                const on = selected.has(agent.id);
                return (
                  <li key={agent.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      aria-label={`${on ? "Remove" : "Add"} ${agent.name}`}
                      onClick={() => toggle(agent.id)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-[var(--shape-control)] border px-2 py-1.5 text-left",
                        "transition-[background-color,border-color] duration-150",
                        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                        on
                          ? "border-ring/40 bg-ring/10"
                          : "border-border/60 bg-secondary/20 hover:border-ring/30 hover:bg-accent/50",
                      )}
                    >
                      <AgentAvatar
                        size={24}
                        colour={row.colour}
                        shape={row.shape}
                        seed={agent.id}
                      />
                      <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
                        {agent.name}
                      </span>
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-full border",
                          on
                            ? "border-ring bg-ring text-background"
                            : "border-border text-transparent",
                        )}
                      >
                        <Check className="size-2.5" strokeWidth={3} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>

        <button
          type="button"
          onClick={create}
          disabled={!trimmed}
          className="inline-flex h-9 w-full items-center justify-center rounded-[var(--shape-control)] si-key-primary bg-primary text-[length:var(--t-13)] font-medium text-primary-foreground transition-[background-color,transform] duration-150 hover:bg-primary/90 active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          Create group
        </button>
      </div>
    </section>
  );
}
