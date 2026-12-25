"use client";

import type { JSX } from "react";
import { cn } from "@/lib/utils";

/* ============================================================================
   SESSION INSPECTOR — artifact previews
   ----------------------------------------------------------------------------
   Inline previews for whatever the session's artifacts shelf holds: markdown
   as paragraph rows, tables as micro-caps grids, charts as token-colored SVG
   bars, code as numbered mono lines, diagrams as boxes-and-edges. The view
   adapts its rows to ArtifactLike — this file only knows how to render one.
   Every preview degrades to a quiet empty note, never a crash.
   ========================================================================= */

/* ——— the shape the shelf's rows are adapted into ——— */

export interface ArtifactLike {
  id: string;
  name: string;
  kind: string;
  /** markdown-ish source lines (doc kind) */
  lines?: string[];
  /** table header + body (data kind) */
  columns?: string[];
  rows?: string[][];
  /** labeled numbers (chart kind) */
  series?: { label: string; value: number }[];
  /** raw source (code kind) */
  code?: string;
}

/** Dispatch — kind switches the preview, unknown kinds read as code. */
export function ArtifactPreview({ artifact }: { artifact: ArtifactLike }): JSX.Element {
  switch (artifact.kind) {
    case "doc":
    case "markdown":
      return <MarkdownPreview artifact={artifact} />;
    case "data":
    case "table":
      return <TablePreview artifact={artifact} />;
    case "chart":
      return <ChartPreview artifact={artifact} />;
    case "diagram":
      return <DiagramPreview artifact={artifact} />;
    case "code":
    default:
      return <CodePreview artifact={artifact} />;
  }
}

/* ——— the quiet empty — shown when a preview has nothing to say ——— */

function PreviewEmpty() {
  return (
    <p className="rounded-lg border border-dashed border-border px-2.5 py-3 text-center text-[length:var(--t-11)] text-muted-foreground">
      no preview content yet
    </p>
  );
}

/* ————————————————————————————————————————————————————————
   Markdown — the first ~12 lines, each a paragraph row
   ———————————————————————————————————————————————————————— */

function MarkdownPreview({ artifact }: { artifact: ArtifactLike }) {
  const lines = (artifact.lines ?? []).slice(0, 12);
  if (lines.length === 0) return <PreviewEmpty />;
  return (
    <div className="flex flex-col gap-1.5">
      {lines.map((line, i) => {
        /* blank lines render as breathers, not as empty paragraphs */
        if (line.trim().length === 0) {
          return <span key={i} aria-hidden className="h-1.5" />;
        }
        const isHeading = line.startsWith("#");
        const isQuote = line.startsWith(">");
        const isBullet = line.startsWith("-");
        const body = line.replace(/^[#>-]\s*/, "");
        return (
          <p
            key={i}
            className={cn(
              "border-l-2 border-border pl-3 text-[length:var(--t-12)] leading-relaxed",
              isHeading
                ? "font-semibold text-foreground"
                : isQuote
                  ? "italic text-foreground/90"
                  : "text-muted-foreground",
            )}
          >
            {isBullet ? "· " : ""}
            {body}
          </p>
        );
      })}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Table — the first 4 rows under a micro-caps header
   ———————————————————————————————————————————————————————— */

function TablePreview({ artifact }: { artifact: ArtifactLike }) {
  const columns = artifact.columns ?? [];
  const rows = (artifact.rows ?? []).slice(0, 4);
  if (columns.length === 0 || rows.length === 0) return <PreviewEmpty />;
  const template = `repeat(${columns.length}, minmax(0, 1fr))`;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      {/* header row — micro-caps over a secondary wash */}
      <div className="grid bg-secondary/60" style={{ gridTemplateColumns: template }}>
        {columns.map((column) => (
          <span
            key={column}
            className="truncate border-b border-border px-2 py-1 text-[length:var(--t-11)] font-medium text-muted-foreground"
          >
            {column}
          </span>
        ))}
      </div>
      {/* body rows — first four, numbers that sit still */}
      {rows.map((row, i) => (
        <div
          key={`${artifact.id}-row-${i}`}
          className="grid transition-colors duration-200 ease-out hover:bg-accent/40"
          style={{ gridTemplateColumns: template }}
        >
          {columns.map((column, j) => (
            <span
              key={`${column}-${j}`}
              className={cn(
                "truncate border-b border-border/60 px-2 py-1 text-[length:var(--t-11)] tabular-nums last:border-b-0",
                j === 0 ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {row[j] ?? ""}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Chart — 4–8 horizontal SVG bars, tokens through currentColor
   ———————————————————————————————————————————————————————— */

function formatChartValue(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function ChartPreview({ artifact }: { artifact: ArtifactLike }) {
  const series = (artifact.series ?? []).slice(0, 8);
  if (series.length === 0) return <PreviewEmpty />;
  const max = Math.max(...series.map((point) => point.value), 1);
  const barHeight = 10;
  const gap = 7;
  const labelWidth = 54;
  const trackWidth = 150;
  const viewBoxWidth = labelWidth + trackWidth + 34;
  const viewBoxHeight = series.length * (barHeight + gap);
  return (
    <div className="rounded-lg border border-border bg-secondary/40 p-2.5">
      <svg
        viewBox={`0 0 ${viewBoxWidth} ${viewBoxHeight}`}
        className="w-full"
        role="img"
        aria-label={`${artifact.name} — ${series.length} series`}
      >
        {series.map((point, i) => {
          const y = i * (barHeight + gap);
          const width = Math.max(3, (trackWidth * point.value) / max);
          return (
            <g key={`${point.label}-${i}`}>
              <text x="0" y={y + barHeight - 2} fontSize="8" className="fill-muted-foreground">
                {point.label}
              </text>
              <rect
                x={labelWidth}
                y={y}
                width={width}
                height={barHeight}
                rx="2"
                className={i === 0 ? "fill-ring" : "fill-ring/50"}
              />
              <text
                x={labelWidth + width + 4}
                y={y + barHeight - 2}
                fontSize="8"
                className="fill-foreground"
              >
                {formatChartValue(point.value)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Code — the first 8 lines with line numbers, mono all the way
   ———————————————————————————————————————————————————————— */

function CodePreview({ artifact }: { artifact: ArtifactLike }) {
  const source = artifact.code ?? (artifact.lines ?? []).join("\n");
  if (source.trim().length === 0) return <PreviewEmpty />;
  const lines = source.split("\n").slice(0, 8);
  return (
    <div className="scrollbar-minimal overflow-x-auto rounded-lg border border-border bg-secondary/40 p-2">
      {lines.map((line, i) => (
        <div key={`${artifact.id}-line-${i}`} className="flex gap-2 font-mono text-[length:var(--t-11)] leading-relaxed">
          <span className="w-4 shrink-0 select-none text-right text-muted-foreground">
            {i + 1}
          </span>
          <span className="whitespace-pre text-foreground/90">{line.length > 0 ? line : " "}</span>
        </div>
      ))}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Diagram — the artifact's own source, never a fixed example graph.
   ArtifactLike carries no diagram structure, so the honest preview is the
   real source text when the artifact has one, and the quiet empty otherwise.
   ———————————————————————————————————————————————————————— */

function DiagramPreview({ artifact }: { artifact: ArtifactLike }) {
  const source = artifact.code ?? (artifact.lines ?? []).join("\n");
  if (source.trim().length === 0) return <PreviewEmpty />;
  return <CodePreview artifact={{ ...artifact, code: source }} />;
}
