"use client";

import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { ArrowUp, MessageCircleQuestion, Minus, X } from '@/components/ui/icons';
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import type { LiveToolCall } from "./use-live-session";
import { cn } from "@/lib/utils";

/* ============================================================================
   SESSION MODULE — the question card
   ----------------------------------------------------------------------------
   When the agent's turn ends in ask.question, this card carries the fork to
   the operator: the question in plain words, one line of why it matters, and
   the routes out — one button per option plus a free-text field. Answering
   sends the choice as an ordinary user turn, and the thread continues from
   there. Once answered (any newer turn exists below it) the card settles
   into a quiet receipt: what was asked, what you chose. The buttons are
   shortcuts, never constraints — typing your own answer is always open.
   ========================================================================= */

/* ——— parsing (the tool's machine-readable output) ——— */

interface ParsedQuestion {
  question: string;
  context: string;
  options: string[];
}

function parseQuestion(output: string): ParsedQuestion | null {
  const lines = output.split("\n");
  let question = "";
  let context = "";
  const options: string[] = [];
  for (const line of lines) {
    const q = /^question:\s*(.+)$/.exec(line.trim());
    if (q) question = q[1]!.trim();
    const c = /^context:\s*(.+)$/.exec(line.trim());
    if (c) context = c[1]!.trim();
    const o = /^option:\s*(.+)$/.exec(line.trim());
    if (o) options.push(o[1]!.trim());
  }
  /* an options-less question is still a question — the card then offers
     only its free-text route, which is exactly how the approval queue
     renders a clarify with no choices */
  if (!question) return null;
  return { question, context, options: options.slice(0, 4) };
}

/** A/B/C — the option markers, mono and quiet */
const OPTION_MARKS = ["A", "B", "C", "D"];

export interface QuestionCardProps {
  call: LiveToolCall;
  /** answering sends the choice as an ordinary user turn */
  onAnswer: (choice: string) => void;
  /** answering waits for a quiet thread — never offered mid-stream */
  canAnswer: boolean;
  /** once answered, the card settles into its receipt form */
  answered?: string;
}

export function QuestionCard({
  call,
  onAnswer,
  canAnswer,
  answered,
}: QuestionCardProps) {
  const parsed = useMemo(() => parseQuestion(call.output), [call.output]);
  const [draft, setDraft] = useState("");
  const [chosen, setChosen] = useState<string | null>(answered ?? null);
  const [minimized, setMinimized] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const reducedMotion = useAppReducedMotion();

  if (!parsed || dismissed) return null;

  const settledChoice = chosen ?? answered ?? null;
  const open = canAnswer && !settledChoice;

  const choose = (choice: string) => {
    if (!open) return;
    setChosen(choice);
    onAnswer(choice);
  };

  const submitDraft = () => {
    const clean = draft.trim();
    if (!clean || !open) return;
    setChosen(clean);
    setDraft("");
    onAnswer(clean);
  };

  return (
    <motion.section
      initial={reducedMotion ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={
        reducedMotion ? { duration: 0 } : { duration: 0.26, ease: [0.22, 0.8, 0.2, 1] }
      }
      aria-label="The agent needs one answer"
      className={cn(
        "relative overflow-hidden rounded-2xl border bg-secondary/25",
        open
          ? "border-ring/25 shadow-[0_1px_0_0_rgb(255_255_255/0.04)_inset]"
          : "border-border/70",
      )}
    >
      {/* the mirror edge — 1px inset light catching the top, quiet luxury */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-3 top-0 h-px bg-gradient-to-r from-transparent via-foreground/12 to-transparent"
      />

      {/* header — a quiet ask line + clean minimize & dismiss controls */}
      <header className="flex items-center gap-2 px-3.5 pb-1.5 pt-3">
        <MessageCircleQuestion
          className={cn(
            "size-3.5 shrink-0",
            open ? "text-ring" : "text-muted-foreground",
          )}
          strokeWidth={1.8}
        />
        <p
          className={cn(
            "min-w-0 flex-1 truncate text-[length:var(--t-11)] font-medium",
            open ? "text-foreground/75" : "text-muted-foreground",
          )}
        >
          {minimized ? parsed.question : open ? "One answer decides the route" : "You answered"}
        </p>
        {open && !minimized && (
          <span className="hidden font-mono text-[length:var(--t-11)] text-muted-foreground sm:inline">
            Human only
          </span>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setMinimized((v) => !v)}
            aria-label={minimized ? "Expand question" : "Minimize question"}
            aria-expanded={!minimized}
            title={minimized ? "Expand" : "Minimize"}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <Minus className="size-3.5" strokeWidth={1.9} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss question card"
            title="Close"
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <X className="size-3.5" strokeWidth={1.9} aria-hidden />
          </button>
        </div>
      </header>

      {!minimized && (
        <>
          {/* the question itself + its why */}
          <div className="space-y-1 px-3.5 pb-1">
            <p className="text-[length:var(--t-14)] font-medium leading-snug text-foreground">
              {parsed.question}
            </p>
            {parsed.context && (
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {parsed.context}
              </p>
            )}
          </div>

          {/* the routes out — one button per option, staggered entrance */}
          {open ? (
        <div className="flex flex-col gap-1 px-3.5 pt-2">
          {parsed.options.map((option, i) => (
            <motion.button
              key={option}
              type="button"
              initial={reducedMotion ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                delay: reducedMotion ? 0 : 0.05 + i * 0.06,
                duration: reducedMotion ? 0 : 0.22,
                ease: [0.22, 0.8, 0.2, 1],
              }}
              onClick={() => choose(option)}
              className="group/opt flex items-center gap-2.5 rounded-xl border border-border/70 bg-background/40 px-3 py-2 text-left transition-[background-color,border-color,transform] duration-150 ease-out hover:border-ring/30 hover:bg-accent/50 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border/80 bg-secondary/40 font-mono text-[length:var(--t-11)] font-semibold text-muted-foreground transition-colors duration-150 group-hover/opt:border-ring/40 group-hover/opt:text-foreground">
                {OPTION_MARKS[i] ?? "?"}
              </span>
              <span className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground/90">
                {option}
              </span>
            </motion.button>
          ))}

          {/* the free-text route — typing your own is always open */}
          <div className="flex items-center gap-1.5 pt-0.5">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitDraft();
                }
              }}
              maxLength={280}
              placeholder="…or type your own answer"
              aria-label="Type your own answer"
              className="h-8 min-w-0 flex-1 rounded-xl border border-border/60 bg-background/40 px-3 text-[length:var(--t-12)] text-foreground outline-none composer-quiet transition-[border-color] duration-150 placeholder:text-muted-foreground focus:border-ring/40"
            />
            <button
              type="button"
              onClick={submitDraft}
              disabled={!draft.trim()}
              aria-label="Send your answer"
              className="flex size-8 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-border/60 text-muted-foreground transition-[background-color,color,border-color] duration-150 ease-out enabled:hover:bg-accent/60 enabled:hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <ArrowUp className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
          </div>
        </div>
      ) : (
        /* the receipt — what was asked, what you chose */
        <div className="px-3.5 pb-3 pt-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {settledChoice ? (
              <span className="rounded-[var(--shape-control)] bg-accent/50 px-2.5 py-0.5 text-[length:var(--t-11)] font-medium text-foreground ring-1 ring-inset ring-ring/20">
                {settledChoice}
              </span>
            ) : (
              <span className="text-[length:var(--t-12)] text-muted-foreground">
                the thread moved on
              </span>
            )}
            <span className="truncate font-mono text-[length:var(--t-11)] tracking-tight text-muted-foreground">
              ask.question
              {(call.durationMs ?? 0) > 0 ? ` · ${call.durationMs}ms` : ""}
            </span>
          </div>
        </div>
      )}
        </>
      )}
    </motion.section>
  );
}
