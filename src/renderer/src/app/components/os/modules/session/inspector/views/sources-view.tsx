"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Database,
  FileText,
  GitBranch as Github,
  Globe,
  Inbox,
} from '@/components/ui/icons';
import { timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";

/* ============================================================================
   SESSION INSPECTOR — sources view
   ----------------------------------------------------------------------------
   Everything the session drew from, grouped by kind and ordered the way work
   actually happens: the web pages scouted (clustered under micro-caps domain
   headers), the workspace files read, the memories recalled. Each row is a
   40px hit target with a favicon-ish icon tile (sniffed from the source
   itself — GitHub reads as GitHub, everything else reads as the globe) and a
   copy-citation button. Rows enter on a staggered fade (60ms per index,
   inline delay). Nothing in the rail navigates: the row states what was read.
   ========================================================================= */

export interface SourceRef {
  id: string;
  kind: "web" | "file" | "memory";
  title: string;
  /** domain for web, path for file, slot for memory */
  detail: string;
  at: number;
}

/* ——— group metadata: fixed display order + label (icons are per-source now) ——— */
const GROUPS: ReadonlyArray<{ kind: SourceRef["kind"]; label: string }> = [
  { kind: "web", label: "Web" },
  { kind: "file", label: "Files" },
  { kind: "memory", label: "Memory" },
];

/* ——— per-source favicon glyph — kind first, then url/title sniffing ——— */

/** The sniffed glyph, as static branches (never a component built mid-render). */
function SourceGlyph({ source }: { source: SourceRef }) {
  if (source.kind === "file") {
    return <FileText className="size-3.5" strokeWidth={1.7} aria-hidden />;
  }
  if (source.kind === "memory") {
    return <Database className="size-3.5" strokeWidth={1.7} aria-hidden />;
  }
  if (`${source.detail} ${source.title}`.toLowerCase().includes("github")) {
    return <Github className="size-3.5" strokeWidth={1.7} aria-hidden />;
  }
  return <Globe className="size-3.5" strokeWidth={1.7} aria-hidden />;
}

/* ——— the citation a row copies: "{title} — {url-or-detail}" ——— */

function citationFor(source: SourceRef): string {
  const where =
    source.kind === "web"
      ? `https://${source.detail.replace(/^https?:\/\//, "")}`
      : source.detail;
  return `${source.title} — ${where}`;
}

/* ————————————————————————————————————————————————————————
   The copy-citation button — writes the citation to the
   clipboard, swaps to a check for a beat, then settles back.
   ———————————————————————————————————————————————————————— */

const COPY_SETTLE_MS = 1600;

function CopyCitationButton({ citation }: { citation: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  /* pending settle timers never outlive the row */
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const onCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard
      .writeText(citation)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), COPY_SETTLE_MS);
      })
      .catch(() => {
        /* clipboard denied — the button simply stays a button */
      });
  };

  return (
    <button
      type="button"
      aria-label={copied ? "Citation copied" : "Copy citation"}
      title={`Copy citation — ${citation}`}
      onClick={onCopy}
      className={cn(
        "shrink-0 cursor-pointer rounded-md p-0.5 transition duration-150",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:opacity-100",
        copied
          ? "text-success opacity-100"
          : "text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100",
      )}
    >
      {copied ? (
        <Check className="size-3" strokeWidth={2.2} aria-hidden />
      ) : (
        <Copy className="size-3" strokeWidth={1.8} aria-hidden />
      )}
    </button>
  );
}

/* ————————————————————————————————————————————————————————
   One source row — icon tile, title + detail, time and the copy
   citation action. The whole row is hoverable (bg-accent/40);
   nothing in the row pretends to navigate.
   ———————————————————————————————————————————————————————— */

function SourceRow({ source, index }: { source: SourceRef; index: number }) {
  return (
    <div
      className="group flex min-h-10 animate-fade-in cursor-default items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors duration-150 hover:bg-accent/40"
      style={{ animationDelay: `${index * 60}ms` }}
    >
      {/* favicon-ish icon tile — sniffed from the source itself */}
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/60 text-muted-foreground">
        <SourceGlyph source={source} />
      </span>
      {/* title + detail (domain / path / slot) */}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[length:var(--t-13)] font-medium leading-tight text-foreground">
          {source.title}
        </p>
        <p className="truncate font-mono text-[length:var(--t-11)] leading-tight text-muted-foreground">
          {source.detail}
        </p>
      </div>
      {/* relative time · copy citation */}
      <span className="flex shrink-0 items-center gap-1">
        <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {timeAgo(new Date(source.at).toISOString())}
        </span>
        <CopyCitationButton citation={citationFor(source)} />
      </span>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The empty rack — quiet tile, quiet copy. Never ugly, never loud.
   ———————————————————————————————————————————————————————— */

function EmptySources() {
  return (
    <div className="animate-fade-in flex flex-col items-center justify-center gap-2.5 px-6 py-6 text-center">
      <span className="flex size-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
        <Inbox className="size-3.5" strokeWidth={1.5} aria-hidden />
      </span>
      <div className="space-y-0.5">
        <p className="text-[length:var(--t-12)] font-medium text-foreground">No sources drawn yet</p>
        <p className="text-[length:var(--t-11)] text-muted-foreground">
          Web pages, files and memories the session reads land here
        </p>
      </div>
    </div>
  );
}

/* ——— group header — micro-caps label on the left, count on the right ——— */
function GroupHeader({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex items-baseline justify-between px-1">
      <span className="text-micro text-muted-foreground">{label}</span>
      <span className="text-micro tabular-nums text-muted-foreground">{count}</span>
    </div>
  );
}

/* ——— domain header — a smaller, quieter micro-caps label for web clusters ——— */
function DomainHeader({ domain }: { domain: string }) {
  return (
    <p className="px-2 text-[length:var(--t-11)] font-medium text-muted-foreground">
      {domain}
    </p>
  );
}

/** Clusters web sources by domain, first-seen order preserved. */
function clusterByDomain(sources: SourceRef[]): Array<[string, SourceRef[]]> {
  const map = new Map<string, SourceRef[]>();
  for (const source of sources) {
    const domain = source.detail.length > 0 ? source.detail : "web";
    const bucket = map.get(domain);
    if (bucket) {
      bucket.push(source);
    } else {
      map.set(domain, [source]);
    }
  }
  return [...map.entries()];
}

export function SourcesView({ sources }: { sources: SourceRef[] }) {
  if (sources.length === 0) return <EmptySources />;

  /* a running row index drives the stagger across group and domain boundaries */
  let rowIndex = 0;

  return (
    <div className="flex flex-col gap-4 p-3">
      {GROUPS.map(({ kind, label }) => {
        const group = sources.filter((s) => s.kind === kind);
        if (group.length === 0) return null;

        /* web sources cluster under micro-caps domain headers */
        if (kind === "web") {
          return (
            <section key={kind} className="flex flex-col gap-1.5">
              <GroupHeader label={label} count={group.length} />
              {clusterByDomain(group).map(([domain, cluster]) => (
                <div key={domain} className="flex flex-col gap-0.5">
                  <DomainHeader domain={domain} />
                  {cluster.map((source) => (
                    <SourceRow key={source.id} source={source} index={rowIndex++} />
                  ))}
                </div>
              ))}
            </section>
          );
        }

        /* files and memories keep their flat kind groups */
        return (
          <section key={kind} className="flex flex-col gap-1.5">
            <GroupHeader label={label} count={group.length} />
            {group.map((source) => (
              <SourceRow key={source.id} source={source} index={rowIndex++} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
