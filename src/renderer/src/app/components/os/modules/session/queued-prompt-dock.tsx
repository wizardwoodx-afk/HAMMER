"use client";

import { Clock, CornerDownLeft, Pencil, Trash2 } from "@/components/ui/icons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { QueuedPrompt } from "./queued-prompts";

/* ============================================================================
   SESSION MODULE — the queued-prompt dock
   ----------------------------------------------------------------------------
   Prompts typed while the agent is replying wait directly above the composer,
   in plain sight, oldest first. Each row carries its own three verbs: send it
   now, pull it back into the field to rework it, or withdraw it. Every verb is
   a real button with a spoken label, so the whole dock is reachable from the
   keyboard (Tab to a row, Enter to act) as well as the pointer. Withdrawing a
   prompt asks for confirmation first, so a stray click never loses a thought.
   ========================================================================= */

export interface QueuedPromptDockProps {
  items: QueuedPrompt[];
  /** send one held prompt now (steers the running turn, or sends when idle) */
  onSendNow: (id: string) => void;
  /** pull one held prompt back into the composer field */
  onEdit: (id: string) => void;
  /** withdraw one held prompt */
  onDelete: (id: string) => void;
  /** a turn is running: held prompts deliver when it settles. Parked (after
      a stop) they wait for the person instead. */
  busy?: boolean;
  className?: string;
}

/** one verb of a queue row: icon-only, but never unnamed to assistive tech */
const ROW_ACTION = cn(
  "flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)]",
  "text-muted-foreground transition-colors duration-150 ease-out",
  "hover:bg-accent hover:text-foreground",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
  "motion-reduce:transition-none",
);

export function QueuedPromptDock({
  items,
  onSendNow,
  onEdit,
  onDelete,
  busy = true,
  className,
}: QueuedPromptDockProps) {
  if (items.length === 0) return null;
  return (
    <section
      aria-label="Queued prompts"
      className={cn(
        "overflow-hidden rounded-[14px] border border-border/80 bg-card/90 shadow-[0_1px_2px_-1px_var(--elev-shade)]",
        className,
      )}
    >
      <div className="flex items-center gap-1.5 border-b border-border/60 bg-secondary/30 px-2.5 py-1.5 text-[length:var(--t-11)] text-muted-foreground">
        <Clock className="size-3 shrink-0" strokeWidth={1.8} aria-hidden />
        <span className="font-medium tabular-nums text-foreground">
          {items.length} queued
        </span>
        <span className="truncate">
          {busy ? "· sends when this turn finishes" : "· waiting for you"}
        </span>
      </div>
      <ul className="flex flex-col gap-1 p-1">
        {items.map((item, index) => (
          <li
            key={item.id}
            className={cn(
              "flex min-h-9 w-full items-center gap-1.5 rounded-[var(--shape-control)] border border-border/60 bg-background/50 pl-1.5 pr-1",
              "transition-[border-color,background-color] duration-150 ease-out",
              "hover:border-border hover:bg-secondary/30 focus-within:border-border focus-within:bg-secondary/30",
              "motion-reduce:transition-none",
            )}
          >
            <span
              aria-hidden
              className="flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary font-mono text-[10px] tabular-nums text-muted-foreground"
            >
              {index + 1}
            </span>
            <span
              title={item.content}
              className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-foreground"
            >
              {item.content}
            </span>
            {item.attachments && item.attachments.length > 0 ? (
              <span
                className="shrink-0 rounded-[var(--shape-chip)] border border-border/70 bg-secondary/60 px-1.5 py-0.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground"
                title={`${item.attachments.length} attached file${item.attachments.length === 1 ? "" : "s"}`}
              >
                +{item.attachments.length} file
                {item.attachments.length === 1 ? "" : "s"}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => onSendNow(item.id)}
              aria-label={`Send queued prompt now: ${item.content}`}
              title="Send this prompt now"
              className={cn(
                "inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-card px-2",
                "text-[length:var(--t-11)] font-medium text-foreground",
                "transition-[background-color,border-color] duration-150 ease-out",
                "hover:border-foreground/25 hover:bg-secondary/70",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                "motion-reduce:transition-none",
              )}
            >
              <CornerDownLeft className="size-3" strokeWidth={1.8} aria-hidden />
              Send now
            </button>
            <button
              type="button"
              onClick={() => onEdit(item.id)}
              aria-label={`Edit queued prompt: ${item.content}`}
              title="Edit in the message field"
              className={ROW_ACTION}
            >
              <Pencil className="size-3" strokeWidth={1.8} aria-hidden />
            </button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button
                  type="button"
                  aria-label={`Delete queued prompt: ${item.content}`}
                  title="Delete queued prompt"
                  className={cn(ROW_ACTION, "hover:text-destructive")}
                >
                  <Trash2 className="size-3" strokeWidth={1.8} aria-hidden />
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete this queued prompt?</AlertDialogTitle>
                  <AlertDialogDescription>
                    "{item.content.trim()}" will be removed from the queue and will not be sent.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep it</AlertDialogCancel>
                  <AlertDialogAction
                    className={cn(buttonVariants({ variant: "destructive", size: "sm" }))}
                    onClick={() => onDelete(item.id)}
                  >
                    Delete prompt
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </li>
        ))}
      </ul>
    </section>
  );
}
