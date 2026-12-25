"use client";

/* ============================================================================
   SESSION — labels dialog
   ----------------------------------------------------------------------------
   Organising labels are a real task field (`Task.labels`, written through
   `setTaskLabels`, max 20 labels of 64 characters). The header menu opens this
   dialog; save sends the trimmed, de-duplicated list and only claims success
   when the backend accepted it. A live session with no backend task yet says
   so instead of writing to nothing.
   ========================================================================= */

import { useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Plus, X } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export const MAX_TASK_LABELS = 20;
export const MAX_LABEL_LENGTH = 64;

/** Trim, drop empties, and fold case-insensitive duplicates in input order. */
export function normalizeLabels(labels: readonly string[]): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const raw of labels) {
    const label = raw.trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(label);
  }
  return next;
}

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

export interface SessionLabelsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** backend task the labels are written to; absent on a live draft */
  taskId?: string;
  labels: readonly string[];
  /** the labels the backend kept, after a successful save */
  onSaved?: (labels: string[]) => void;
}

export function SessionLabelsDialog({
  open,
  onOpenChange,
  taskId,
  labels,
  onSaved,
}: SessionLabelsDialogProps) {
  const api = bridge();
  const unavailableReason = !taskId
    ? "This session is not saved to the backend yet."
    : typeof api?.setTaskLabels !== "function"
      ? "Task labels are unavailable in this build."
      : null;

  const [draft, setDraft] = useState<string[]>(() => normalizeLabels(labels));
  const [input, setInput] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /* a fresh open always starts from what the task currently carries */
  useEffect(() => {
    if (!open) return;
    setDraft(normalizeLabels(labels));
    setInput("");
    setProblem(null);
    setSaving(false);
    // labels is a stable array from the session view; key by content so a
    // same-content rerender never wipes an in-progress edit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, labels.join("\u0000")]);

  const addLabel = () => {
    const label = input.trim();
    if (!label) return;
    if (label.length > MAX_LABEL_LENGTH) {
      setProblem(`A label can be at most ${MAX_LABEL_LENGTH} characters.`);
      return;
    }
    if (draft.length >= MAX_TASK_LABELS) {
      setProblem(`A session can carry at most ${MAX_TASK_LABELS} labels.`);
      return;
    }
    if (draft.some((existing) => existing.toLowerCase() === label.toLowerCase())) {
      setProblem("That label is already on this session.");
      return;
    }
    setDraft([...draft, label]);
    setInput("");
    setProblem(null);
  };

  const removeLabel = (label: string) => {
    setDraft(draft.filter((existing) => existing !== label));
    setProblem(null);
  };

  const save = () => {
    if (saving) return;
    if (!taskId || typeof api?.setTaskLabels !== "function") {
      setProblem(unavailableReason ?? "Task labels are unavailable in this build.");
      return;
    }
    setSaving(true);
    setProblem(null);
    void api
      .setTaskLabels(taskId, draft)
      .then((task) => {
        const kept = normalizeLabels(task.labels ?? draft);
        onSaved?.(kept);
        toast.success("Labels saved");
        onOpenChange(false);
      })
      .catch((err: unknown) => {
        setProblem(
          err instanceof Error && err.message
            ? err.message
            : "The labels could not be saved.",
        );
      })
      .finally(() => setSaving(false));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit labels</DialogTitle>
          <DialogDescription>
            Labels are searchable from the sessions toolbar. Up to {MAX_TASK_LABELS}{" "}
            labels, {MAX_LABEL_LENGTH} characters each.
          </DialogDescription>
        </DialogHeader>

        {unavailableReason ? (
          <p
            role="status"
            className="rounded-[var(--shape-control)] border border-border/70 bg-secondary/40 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground"
          >
            {unavailableReason}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5" aria-label="Current labels">
              {draft.length === 0 ? (
                <p className="text-[length:var(--t-12)] text-muted-foreground">
                  No labels on this session yet.
                </p>
              ) : (
                draft.map((label) => (
                  <span
                    key={label}
                    className="inline-flex h-6 items-center gap-1 rounded-full border border-border/70 bg-secondary/50 pl-2 pr-1 text-[length:var(--t-11)] font-medium text-foreground"
                  >
                    {label}
                    <button
                      type="button"
                      onClick={() => removeLabel(label)}
                      disabled={saving}
                      aria-label={`Remove label ${label}`}
                      className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40"
                    >
                      <X className="size-2.5" strokeWidth={2} aria-hidden />
                    </button>
                  </span>
                ))
              )}
            </div>

            <form
              onSubmit={(event) => {
                event.preventDefault();
                addLabel();
              }}
              className="flex items-center gap-1.5"
            >
              <label htmlFor="session-label-input" className="sr-only">
                Add a label
              </label>
              <input
                id="session-label-input"
                value={input}
                onChange={(event) => {
                  setInput(event.target.value);
                  setProblem(null);
                }}
                maxLength={MAX_LABEL_LENGTH}
                placeholder="Add a label"
                disabled={saving || draft.length >= MAX_TASK_LABELS}
                className="h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-13)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-50"
              />
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                disabled={saving || !input.trim() || draft.length >= MAX_TASK_LABELS}
                className="h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <Plus className="size-3.5" strokeWidth={1.8} aria-hidden />
                Add
              </Button>
            </form>
          </>
        )}

        {problem && (
          <p role="alert" className="text-[length:var(--t-12)] text-destructive">
            {problem}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={saving}
            className={cn("h-8 text-[length:var(--t-12)]")}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={save}
            disabled={Boolean(unavailableReason) || saving}
            className="h-8 text-[length:var(--t-12)]"
          >
            {saving ? "Saving…" : "Save labels"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
