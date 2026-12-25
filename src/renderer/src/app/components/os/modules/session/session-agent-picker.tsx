"use client";

import { Check, ChevronDown } from "@/components/ui/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { COMPOSER_KEY } from "../home/composer-controls";
import { AgentFace } from "./agent-face";

/* ============================================================================
   SESSION MODULE — the composer's agent key
   ----------------------------------------------------------------------------
   Who answers the next send. The trigger and every roster row wear the
   agent's real Blobatar face (AgentFace), never an initials chip: the face is
   grown from the agent id and its resolved colour/shape, so the key, the
   header and the thread all show the same identity. The roster and the switch
   callback are the caller's - this component only draws and reports.
   ========================================================================= */

export interface SessionAgentPickerProps {
  agents: OsAgent[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** the face alone, for a place where the name is already said beside it */
  faceOnly?: boolean;
  /** part of the composer's sentence */
  words?: boolean;
  className?: string;
}

export function SessionAgentPicker({
  agents,
  selectedId,
  onSelect,
  faceOnly = false,
  words = false,
  className,
}: SessionAgentPickerProps) {
  const selected =
    agents.find((agent) => agent.id === selectedId) ??
    agents.find((agent) => agent.isPrimary) ??
    agents[0];
  if (agents.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Switch agent, currently ${selected?.name ?? "none"}`}
          title="Switch agent"
          className={words ? "si-word" : cn(
            COMPOSER_KEY,
            faceOnly
              ? "size-8 justify-center px-0"
              : "min-w-0 max-w-[150px] text-[length:var(--t-12)] font-medium",
            className,
          )}
        >
          {words && selected && (
            <>
              <span className="si-word-face"><AgentFace agent={selected} size={18} /></span>
              {selected.name}
            </>
          )}
          {!words && selected && <AgentFace agent={selected} size={faceOnly ? 24 : 18} />}
          {!words && !faceOnly && (
            <>
              <span className="truncate">{selected?.name ?? "Agent"}</span>
              <ChevronDown className="size-3 shrink-0 opacity-50" strokeWidth={1.8} aria-hidden />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64 rounded-xl">
        <DropdownMenuLabel className="px-2 text-[length:var(--t-11)] font-medium text-muted-foreground">
          Who answers
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <div className="max-h-72 overflow-y-auto scrollbar-minimal">
          {agents.map((agent) => {
            const on = agent.id === selected?.id;
            return (
              <DropdownMenuItem
                key={agent.id}
                onSelect={() => onSelect(agent.id)}
                className={cn(
                  "gap-2.5 rounded-lg focus:bg-secondary",
                  on && "bg-secondary/70 focus:bg-secondary",
                )}
              >
                <AgentFace agent={agent} size={24} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[length:var(--t-13)] font-medium">
                    {agent.name}
                  </span>
                  <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                    {agent.title}
                  </span>
                </span>
                {on && (
                  <Check
                    className="size-3.5 shrink-0 text-foreground"
                    strokeWidth={2}
                    aria-hidden
                  />
                )}
              </DropdownMenuItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
