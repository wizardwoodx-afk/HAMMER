"use client";

/* ============================================================================
   APPS — Build log panel
   ----------------------------------------------------------------------------
   The pipeline's own words: the deploy command's build log rendered in a
   terminal-style block. "✓" lines are tinted success, "$" command lines are
   muted, "warn" lines carry the warning register — the exact vocabulary the
   pipelines themselves print. Nothing is simulated while the registry holds
   still.
   ========================================================================= */

import type { OsApp } from "@/lib/types/selfimpulse";
import { SectionHeading } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { formatBuildSeconds } from "./shared";

/* ——— line tinting — the pipeline's own registers ——— */

function logLineClass(line: string): string {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("✓")) return "text-[var(--success)]";
  if (trimmed.startsWith("$")) return "opacity-60";
  if (trimmed.startsWith("warn")) return "text-[var(--warning)]";
  return "";
}

export function BuildLogPanel({ app }: { app: OsApp }) {
  const log = app.buildLog ?? [];
  return (
    <section aria-label="Build log" className="space-y-2.5">
      <SectionHeading
        label="Build log"
        count={`${log.length} lines`}
        actions={
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {formatBuildSeconds(app.buildSeconds)} · rev {app.commitSha}
          </span>
        }
      />

      <div
        role="log"
        aria-label={`Build log for ${app.name}`}
        className={cn(
          "scrollbar-minimal max-h-96 overflow-y-auto rounded-xl border border-white/10 p-3.5",
          "bg-[var(--terminal-surface)] font-mono text-[length:var(--t-12)] leading-[1.7] text-[var(--terminal-fg)]",
        )}
      >
        {log.length === 0 ? (
          <p className="opacity-60">The pipeline recorded no log lines for this build.</p>
        ) : (
          log.map((line, i) => (
            <div key={i} className={cn("whitespace-pre-wrap break-words", logLineClass(line))}>
              {line}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
