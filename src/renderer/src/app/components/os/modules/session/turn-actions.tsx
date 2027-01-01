"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  Copy,
  Download,
  MoreHorizontal,
  Pencil,
  Quote,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
} from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { LiveTurn } from "./use-live-session";
import { copyText, downloadTranscript, transcriptFilename } from "./transcript";

/* ============================================================================
   SESSION MODULE — message actions
   ----------------------------------------------------------------------------
   The quiet action vocabulary both voices speak once a turn has settled:
   agents get copy, thumbs, regenerate and a catch-all more menu; users get
   copy and edit-and-resend. The rows stay invisible until the pointer or
   keyboard focus arrives (group-hover / group-focus-within) — the thread
   reads clean, the affordances wait one hover away. Every action is real:
   copy writes the clipboard (with the legacy execCommand fallback so locked-
   down contexts still work), edit truncates the log and hands the text to
   the composer, regenerate re-streams the last agent turn.
   ========================================================================= */

/* ——— shared vocabulary ——— */

/** the reveal — actions wait for a pointer or a Tab stop before showing */
const REVEAL =
  "opacity-0 transition-opacity duration-200 ease-out group-hover:opacity-100 group-focus-within:opacity-100";

/** one quiet action button — a 28px disc with the house hover */
const ACTION_BTN =
  "flex size-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-accent hover:text-foreground active:scale-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

/** what a pressed toggle wears instead of the quiet idle */
const ACTION_PRESSED =
  "flex size-7 items-center justify-center rounded-[var(--shape-control)] bg-secondary text-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

/** the copy gesture both rows share — robust clipboard, check swap, toast */
function useMessageCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* release the check when the component goes away */
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async (text: string, label?: string): Promise<boolean> => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
      toast.success(label ? "Copied as quote" : "Message copied", {
        description: label,
      });
    } else {
      toast.error("Copy failed", {
        description: "The clipboard is unavailable in this context.",
      });
    }
    return ok;
  };

  return { copied, copy };
}

/* ——— agent actions ——— */

export interface AgentTurnActionsProps {
  /** the settled turn the actions ride under (content must be non-empty) */
  turn: LiveTurn;
  /** whose voice this is — names the download and the toasts */
  agentName: string;
  /** re-stream this reply (only ever offered on the last agent turn) */
  onRegenerate?: () => void;
  /**
   * Replaces the built-in "more" menu (null renders none). The thread passes
   * its fuller per-message menu here so a message never wears two "…" dots;
   * omitted, the original quote/download menu stays exactly as it was.
   */
  overflow?: ReactNode;
}

/** Copy · thumbs · regenerate · more — under a settled agent answer. */
export function AgentTurnActions({
  turn,
  agentName,
  onRegenerate,
  overflow,
}: AgentTurnActionsProps) {
  const { copied, copy } = useMessageCopy();

  /* feedback rides local — a pressed thumb is its own confirmation, the
     other cancels, pressing the same one again releases it */
  const [vote, setVote] = useState<"up" | "down" | null>(null);

  const copyAsQuote = async () => {
    const quoted = turn.content
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    await copy(quoted, agentName);
  };

  const downloadMessage = () => {
    downloadTranscript(
      `${agentName} reply`,
      `## ${agentName}\n\n${turn.content}\n`,
    );
    toast.success("Export started", {
      description: transcriptFilename(`${agentName} reply`),
    });
  };

  return (
    <div
      className={cn(
        REVEAL,
        "flex items-center gap-0.5 pt-0.5",
        "focus-within:opacity-100",
      )}
    >
      {/* copy — the icon trades places with the check for a beat */}
      <button
        type="button"
        onClick={() => void copy(turn.content, agentName)}
        aria-label="Copy message"
        title="Copy"
        className={ACTION_BTN}
      >
        {copied ? (
          <Check className="size-3.5 text-ring" strokeWidth={2.2} aria-hidden />
        ) : (
          <Copy className="size-3.5" strokeWidth={1.8} aria-hidden />
        )}
      </button>

      {/* thumbs — one vote per answer, togglable both ways */}
      <button
        type="button"
        onClick={() => setVote((v) => (v === "up" ? null : "up"))}
        aria-label="Good answer"
        aria-pressed={vote === "up"}
        title="Good answer"
        className={vote === "up" ? ACTION_PRESSED : ACTION_BTN}
      >
        <ThumbsUp
          className="size-3.5"
          strokeWidth={vote === "up" ? 2.2 : 1.8}
          aria-hidden
        />
      </button>
      <button
        type="button"
        onClick={() => setVote((v) => (v === "down" ? null : "down"))}
        aria-label="Needs work"
        aria-pressed={vote === "down"}
        title="Needs work"
        className={vote === "down" ? ACTION_PRESSED : ACTION_BTN}
      >
        <ThumbsDown
          className="size-3.5"
          strokeWidth={vote === "down" ? 2.2 : 1.8}
          aria-hidden
        />
      </button>

      {/* regenerate — a fresh take on the same question, last turn only */}
      {onRegenerate && (
        <button
          type="button"
          onClick={onRegenerate}
          aria-label="Regenerate the answer"
          title="Regenerate"
          className={ACTION_BTN}
        >
          <RotateCcw className="size-3.5" strokeWidth={1.8} aria-hidden />
        </button>
      )}

      {/* more — the quiet catches: quote, download (or the caller's own menu) */}
      {overflow !== undefined ? (
        overflow
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More message actions"
              title="More"
              className={ACTION_BTN}
            >
              <MoreHorizontal className="size-3.5" strokeWidth={1.8} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" style={{ borderRadius: 8 }} className="w-52 rounded-lg p-1">
            <DropdownMenuItem
              onClick={() => void copyAsQuote()}
              className="gap-2.5 rounded-md"
            >
              <Quote className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Copy as quote
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={downloadMessage}
              className="gap-2.5 rounded-md"
            >
              <Download
                className="size-3.5 shrink-0"
                strokeWidth={1.8}
                aria-hidden
              />
              Download as .md
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/* ——— user actions ——— */

export interface UserTurnActionsProps {
  /** the user turn the actions ride under */
  turn: LiveTurn;
  /** edit-and-resend: truncate the log at this turn, hand its text back */
  onEdit: (turnId: string) => void;
  /** edit waits for a quiet thread — never mid-stream */
  disabled?: boolean;
}

/** Copy · edit — under a user bubble, right-aligned like the bubble. */
export function UserTurnActions({ turn, onEdit, disabled }: UserTurnActionsProps) {
  const { copied, copy } = useMessageCopy();

  return (
    <div
      className={cn(
        REVEAL,
        "flex items-center gap-0.5 pt-0.5",
        "focus-within:opacity-100",
      )}
    >
      <button
        type="button"
        onClick={() => void copy(turn.content)}
        aria-label="Copy message"
        title="Copy"
        className={ACTION_BTN}
      >
        {copied ? (
          <Check className="size-3.5 text-ring" strokeWidth={2.2} aria-hidden />
        ) : (
          <Copy className="size-3.5" strokeWidth={1.8} aria-hidden />
        )}
      </button>

      <button
        type="button"
        onClick={() => onEdit(turn.id)}
        disabled={disabled}
        aria-label="Edit and resend"
        title={disabled ? "Edit waits for the stream to settle" : "Edit and resend"}
        className={cn(
          ACTION_BTN,
          "disabled:pointer-events-none disabled:opacity-40",
        )}
      >
        <Pencil className="size-3.5" strokeWidth={1.8} aria-hidden />
      </button>
    </div>
  );
}
