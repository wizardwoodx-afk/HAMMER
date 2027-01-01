"use client";

import { ArrowUpRight, CircleAlert, FileText } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/* ============================================================================
   AGENT UI · sources list
   ----------------------------------------------------------------------------
   The answer's footnotes as a readable list: one numbered row per source with
   its title, where it lives, the supporting passage and any honest trailing
   detail. A row is a link when it has an href, a button when the host can open
   it, and plain text otherwise - nothing looks clickable that is not.
   The list speaks its four states: loading (bounded skeleton rows), error (the
   bridge's own message), empty (one quiet line) and ready.
   ========================================================================= */

export interface SourceItem {
  id: string;
  title: string;
  /** 1-based marker number; the list position when omitted */
  index?: number;
  /** where it came from: a URL, a path, a document name */
  locator?: string;
  href?: string;
  /** the supporting passage; clamped to two lines */
  snippet?: string;
  /** short origin word: web, file, memory, connector */
  kind?: string;
  /** any honest trailing detail (page, section, captured date) */
  meta?: string;
}

export interface SourcesListProps {
  sources?: SourceItem[];
  title?: string;
  loading?: boolean;
  /** the bridge's own message; a non-empty string paints the error state */
  error?: string | null;
  onOpenSource?: (source: SourceItem) => void;
  emptyLabel?: string;
  className?: string;
}

function SourceNumber({ children }: { children: number }) {
  return (
    <span className="mt-0.5 inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-[var(--shape-chip)] border border-border/60 bg-secondary/50 px-1 font-mono text-[length:var(--t-11)] leading-none tabular-nums text-muted-foreground">
      {children}
    </span>
  );
}

function SourceMeta({ source, onOpenSource }: { source: SourceItem; onOpenSource?: (source: SourceItem) => void }) {
  const titleClass =
    "min-w-0 truncate text-left text-[length:var(--t-12)] font-medium text-foreground";
  const focusClass =
    "rounded-[2px] underline-offset-2 transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none";

  if (source.href) {
    return (
      <a
        href={source.href}
        target="_blank"
        rel="noreferrer"
        className={cn(titleClass, focusClass, "inline-flex items-center gap-1 hover:underline")}
      >
        <span className="truncate">{source.title}</span>
        <ArrowUpRight className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
      </a>
    );
  }
  if (onOpenSource) {
    return (
      <button
        type="button"
        onClick={() => onOpenSource(source)}
        className={cn(titleClass, focusClass, "block hover:underline")}
      >
        {source.title}
      </button>
    );
  }
  return <span className={titleClass}>{source.title}</span>;
}

export function SourcesList({
  sources = [],
  title = "Sources",
  loading = false,
  error = null,
  onOpenSource,
  emptyLabel = "No sources yet",
  className,
}: SourcesListProps) {
  return (
    <section
      aria-label={title}
      aria-busy={loading || undefined}
      className={cn("flex w-full min-w-0 flex-col gap-2", className)}
    >
      <header className="flex items-baseline justify-between gap-3">
        <h3 className="text-[length:var(--t-12)] font-medium text-foreground">{title}</h3>
        {!loading && !error && sources.length > 0 && (
          <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {sources.length} {sources.length === 1 ? "source" : "sources"}
          </span>
        )}
      </header>

      {loading ? (
        <div role="status" aria-label="Loading sources" className="flex flex-col gap-2">
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              aria-hidden
              className="flex items-start gap-2.5 rounded-[var(--shape-control)] border border-border/50 p-2.5"
            >
              <span className="mt-0.5 h-4 w-4 shrink-0 rounded-[var(--shape-chip)] bg-secondary" />
              <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="h-2.5 w-2/3 rounded-full bg-secondary motion-safe:animate-pulse" />
                <span className="h-2 w-1/3 rounded-full bg-secondary/70 motion-safe:animate-pulse" />
              </span>
            </div>
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-[length:var(--t-11)] leading-relaxed text-destructive"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.9} aria-hidden />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      ) : sources.length === 0 ? (
        <p className="flex items-center gap-2 rounded-[var(--shape-control)] border border-dashed border-border/70 px-2.5 py-3 text-[length:var(--t-11)] text-muted-foreground">
          <FileText className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
          {emptyLabel}
        </p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-1 p-0">
          {sources.map((source, position) => (
            <li
              key={source.id}
              className="group flex min-w-0 items-start gap-2.5 rounded-[var(--shape-control)] px-1.5 py-1.5 transition-colors duration-150 hover:bg-accent/30 motion-reduce:transition-none"
            >
              <SourceNumber>{source.index ?? position + 1}</SourceNumber>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <SourceMeta source={source} onOpenSource={onOpenSource} />
                  {source.kind && (
                    <span className="shrink-0 rounded-full border border-border/60 bg-secondary/40 px-1.5 py-0.5 text-[length:var(--t-11)] leading-none text-muted-foreground">
                      {source.kind}
                    </span>
                  )}
                </span>
                {source.locator && (
                  <span
                    className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
                    title={source.locator}
                  >
                    {source.locator}
                  </span>
                )}
                {source.snippet && (
                  <span className="line-clamp-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                    {source.snippet}
                  </span>
                )}
                {source.meta && (
                  <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {source.meta}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
