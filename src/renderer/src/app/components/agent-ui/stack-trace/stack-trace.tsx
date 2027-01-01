"use client";

import { useId, useState } from "react";
import { ChevronRight, CircleAlert, Copy } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/* ============================================================================
   AGENT UI · stack trace
   ----------------------------------------------------------------------------
   A failure read top-down: the error's own name, message and optional code,
   then its frames as an ordered list. A frame opens to the source excerpt
   that was captured around it; app frames and dependency frames are labelled
   (never colour alone) and long traces fold behind one honest count.
   Copy hands the host the exact text it renders - no invented frames.
   ========================================================================= */

export interface StackSourceLine {
  line: number;
  text: string;
}

export interface StackFrame {
  id?: string;
  functionName?: string;
  file: string;
  line?: number;
  column?: number;
  /** true → app code; false → dependency/runtime; undefined → not classified */
  inApp?: boolean;
  /** the source excerpt around the frame, 1-based line numbers */
  source?: StackSourceLine[];
}

export interface StackTraceProps {
  error: { name: string; message: string; code?: string };
  frames: StackFrame[];
  /** frames open on mount, top first; default 0 */
  defaultOpen?: number;
  /** frames shown before the "show more" toggle; default 6 */
  visibleFrames?: number;
  onCopy?: (text: string) => void;
  className?: string;
}

/** The exact text Copy hands out: the header, then one line per frame. */
export function stackTraceText(
  error: StackTraceProps["error"],
  frames: StackFrame[],
): string {
  const head = `${error.name}: ${error.message}${error.code ? ` (${error.code})` : ""}`;
  const lines = frames.map((frame) => {
    const functionName = frame.functionName ?? "<anonymous>";
    const position =
      frame.line !== undefined
        ? `:${frame.line}${frame.column !== undefined ? `:${frame.column}` : ""}`
        : "";
    return `    at ${functionName} (${frame.file}${position})`;
  });
  return [head, ...lines].join("\n");
}

export function StackTrace({
  error,
  frames,
  defaultOpen = 0,
  visibleFrames = 6,
  onCopy,
  className,
}: StackTraceProps) {
  const uid = useId();
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(
    () => new Set(frames.slice(0, Math.max(0, defaultOpen)).map((frame, index) => frame.id ?? `${index}`)),
  );
  const [showAll, setShowAll] = useState(false);

  const limit = showAll ? frames.length : Math.max(0, visibleFrames);
  const shown = frames.slice(0, limit);
  const hidden = frames.length - shown.length;

  const toggle = (id: string) => {
    setOpenIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <section
      aria-label={`Stack trace: ${error.name}`}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-[var(--shape-control)] border border-destructive/25 bg-destructive/[0.04] p-2.5",
        className,
      )}
    >
      <header className="flex min-w-0 items-start gap-2">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" strokeWidth={1.9} aria-hidden />
        <p className="min-w-0 flex-1 text-[length:var(--t-12)] leading-snug text-foreground">
          <span className="font-medium text-destructive">{error.name}</span>
          {error.code && (
            <span className="ml-1.5 inline-block rounded-full border border-border/60 bg-secondary/50 px-1.5 py-0.5 align-[1px] font-mono text-[length:var(--t-11)] font-normal text-muted-foreground">
              {error.code}
            </span>
          )}
          <span className="text-muted-foreground">: </span>
          <span className="break-words">{error.message}</span>
        </p>
        {onCopy && (
          <button
            type="button"
            aria-label="Copy stack trace"
            title="Copy stack trace"
            onClick={() => onCopy(stackTraceText(error, frames))}
            className="flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-chip)] text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
          >
            <Copy className="size-3.5" strokeWidth={1.8} aria-hidden />
          </button>
        )}
      </header>

      {frames.length === 0 ? (
        <p className="px-1 text-[length:var(--t-11)] text-muted-foreground">No frames were captured.</p>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {shown.map((frame, index) => {
            const id = frame.id ?? `${index}`;
            const open = openIds.has(id);
            const panelId = `${uid}-frame-${index}`;
            const position =
              frame.line !== undefined
                ? `:${frame.line}${frame.column !== undefined ? `:${frame.column}` : ""}`
                : "";
            return (
              <li key={id} className="min-w-0">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => toggle(id)}
                  className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded-[var(--shape-chip)] px-1.5 py-1 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
                >
                  <ChevronRight
                    className={cn(
                      "size-3 shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
                      open && "rotate-90",
                    )}
                    strokeWidth={1.8}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-11)] text-foreground/85">
                    {frame.functionName ?? "(anonymous)"}
                  </span>
                  <span
                    className="max-w-[45%] min-w-0 truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
                    title={`${frame.file}${position}`}
                  >
                    {frame.file}
                    {position}
                  </span>
                  {frame.inApp !== undefined && (
                    <span
                      className={cn(
                        "shrink-0 rounded-full border px-1.5 py-0.5 text-[length:var(--t-11)] leading-none",
                        frame.inApp
                          ? "border-ring/25 bg-ring/10 text-foreground/80"
                          : "border-border/60 bg-secondary/40 text-muted-foreground",
                      )}
                    >
                      {frame.inApp ? "app" : "dependency"}
                    </span>
                  )}
                </button>
                {open && (
                  <div
                    id={panelId}
                    className="ml-5 mr-1.5 mt-0.5 overflow-hidden rounded-[var(--shape-chip)] border border-border/60 bg-secondary/20"
                  >
                    {frame.source && frame.source.length > 0 ? (
                      <pre className="overflow-x-auto px-2 py-1.5 font-mono text-[length:var(--t-11)] leading-relaxed">
                        {frame.source.map((sourceLine) => (
                          <span
                            key={sourceLine.line}
                            className={cn(
                              "flex gap-3",
                              sourceLine.line === frame.line
                                ? "bg-destructive/10 text-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            <span className="w-8 shrink-0 select-none text-right text-muted-foreground">
                              {sourceLine.line}
                            </span>
                            <span className="whitespace-pre">{sourceLine.text}</span>
                          </span>
                        ))}
                      </pre>
                    ) : (
                      <p className="px-2 py-1.5 text-[length:var(--t-11)] text-muted-foreground">
                        No source excerpt was captured for this frame.
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {frames.length > visibleFrames && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll((value) => !value)}
          className="self-start rounded-[var(--shape-chip)] px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
        >
          {showAll ? "Show fewer frames" : `Show ${hidden} more ${hidden === 1 ? "frame" : "frames"}`}
        </button>
      )}
    </section>
  );
}
