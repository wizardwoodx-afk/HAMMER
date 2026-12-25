"use client";

/* ============================================================================
   SESSION · INSPECTOR · CONTEXT
   ----------------------------------------------------------------------------
   What the model actually sees: every turn in the session's log, oldest
   first, as one compact line each — role, id, timestamp. Expanding a row
   shows the content preview and the honest meta the turn carries (tool
   calls, reasoning, attachments). Roles are normalized to the wire
   vocabulary: an agent turn is the assistant, system and tool rows are
   synthetic. The id is the backend's when one is known.
   ========================================================================= */

import { useState } from "react";
import { ChevronRight } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import type { LiveTurn } from "../../use-live-session";

type ContextRole = "user" | "assistant" | "synthetic";

function roleOf(turn: LiveTurn): ContextRole {
  if (turn.role === "user") return "user";
  if (turn.role === "agent") return "assistant";
  return "synthetic";
}

const ROLE_TONE: Record<ContextRole, string> = {
  user: "text-foreground/75",
  assistant: "text-ring",
  synthetic: "text-muted-foreground",
};

function stamp(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const date = new Date(t);
  const now = new Date();
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;
  const day = date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day}, ${time}`;
}

/** The full stamp for the row's tooltip, never shortened. */
function fullStamp(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function ContextTurnRow({ turn }: { turn: LiveTurn }) {
  const [open, setOpen] = useState(false);
  const role = roleOf(turn);
  const id = turn.backendId ?? turn.id;
  const calls = turn.toolCalls ?? [];
  const files = turn.attachments ?? [];
  const meta = [
    calls.length > 0 ? `${calls.length} tool${calls.length === 1 ? "" : "s"}` : "",
    turn.thinking ? "thinking" : "",
    files.length > 0 ? `${files.length} file${files.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  const preview = turn.content.trim();
  const hasDetail = preview.length > 0 || meta.length > 0;

  return (
    <li className="rounded-lg border border-border/50 bg-foreground/[0.02]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        disabled={!hasDetail}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-150 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30 disabled:pointer-events-none"
      >
        <span
          className={cn(
            "w-[4.5rem] shrink-0 truncate font-mono text-[length:var(--t-11)]",
            ROLE_TONE[role],
          )}
        >
          {role}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
          {id}
        </span>
        <span
          title={fullStamp(turn.startedAt)}
          className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground"
        >
          {stamp(turn.startedAt)}
        </span>
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-muted-foreground/60 transition-transform duration-150 ease-out motion-reduce:transition-none",
            open && "rotate-90",
            !hasDetail && "opacity-0",
          )}
          strokeWidth={1.8}
          aria-hidden
        />
      </button>
      {open && hasDetail && (
        <div className="animate-fade-in space-y-1.5 border-t border-border/40 px-2.5 py-2">
          {preview && (
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[length:var(--t-12)] leading-relaxed text-foreground/85 [overflow-wrap:anywhere]">
              {preview}
            </p>
          )}
          {meta.length > 0 && (
            <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">
              {meta.join(" · ")}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

export function ContextView({ turns }: { turns: LiveTurn[] }) {
  if (turns.length === 0) {
    return (
      <p className="px-3 py-6 text-center text-[length:var(--t-12)] text-muted-foreground">
        No turns yet. Every message in this session will be listed here.
      </p>
    );
  }
  return (
    <ol aria-label="Context turns" className="space-y-1 p-2">
      {turns.map((turn) => (
        <ContextTurnRow key={turn.id} turn={turn} />
      ))}
    </ol>
  );
}
