"use client";

import type { ReactNode, SVGProps } from "react";
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — CHAT ACTIVITY · activity glyphs
   ----------------------------------------------------------------------------
   One compact pure-CSS animated glyph per agent activity kind — the "what is
   the agent doing" visuals for the transcript. Stroke-based SVG or minimal
   div compositions on a 16-grid, hairline strokes (1.5–1.9), currentColor
   everywhere, motion from the globals.css act-* section (transform/opacity
   only, so long transcripts stay cheap). Crisp from 12px; scale via `size`.
   ========================================================================= */

export interface GlyphProps {
  /** square render size in px — legible from 12 (default 14) */
  size?: number;
  className?: string;
}

/* ——— shared bits ——— */

/** svg defaults for stroke glyphs: 16-grid, hairline ink, round joins */
function glyphSvgProps(
  size: number,
  className?: string,
): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    className: cn("act-root", className),
  };
}

/** div-composition canvas: a relative box the glyph layers position into */
function GlyphFrame({
  size,
  className,
  children,
}: GlyphProps & { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn("act-root", className)}
      style={{ width: size, height: size }}
    >
      <span className="act-glyph">{children}</span>
    </span>
  );
}

/** the shared document outline (folded top-right corner) */
const FILE_PATH =
  "M9 1.8H4.2c-.66 0-1.2.54-1.2 1.2v10c0 .66.54 1.2 1.2 1.2h7.6c.66 0 1.2-.54 1.2-1.2V5.8L9 1.8Z";

/* ——— Thinking — three neural dots breathing in a staggered triangle ——— */

export function ThinkingGlyph({ size = 14, className }: GlyphProps) {
  return (
    <GlyphFrame size={size} className={className}>
      <i className="act-neural" />
      <i className="act-neural" />
      <i className="act-neural" />
    </GlyphFrame>
  );
}

/* ——— Web search — a globe with a radar arc sweeping around it ——— */

export function WebSearchGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <circle cx="8" cy="8" r="4.4" />
      <ellipse cx="8" cy="8" rx="1.9" ry="4.4" />
      <circle
        cx="8"
        cy="8"
        r="6.8"
        pathLength={100}
        strokeDasharray="24 76"
        className="act-sweep"
      />
    </svg>
  );
}

/* ——— File read — a document whose lines light up in sequence ——— */

export function FileReadGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <path d={FILE_PATH} />
      <path d="M9 1.8v4h4" />
      <line x1="5.2" y1="8.2" x2="10.8" y2="8.2" className="act-scan" />
      <line x1="5.2" y1="10.4" x2="10.8" y2="10.4" className="act-scan" />
      <line x1="5.2" y1="12.6" x2="10.8" y2="12.6" className="act-scan" />
    </svg>
  );
}

/* ——— File write — a line types itself across the page, caret blinking ——— */

export function FileWriteGlyph({ size = 14, className }: GlyphProps) {
  return (
    <GlyphFrame size={size} className={className}>
      <svg
        className="absolute inset-0 h-full w-full"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d={FILE_PATH} />
        <path d="M9 1.8v4h4" />
      </svg>
      <i className="act-typeline" />
      <i className="act-caret" />
    </GlyphFrame>
  );
}

/* ——— Code edit — brackets with the changed token sliding between them ——— */

export function CodeEditGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <path d="M6.1 4.6 3.4 8l2.7 3.4" />
      <path d="M9.9 4.6 12.6 8l-2.7 3.4" />
      <line
        x1="7.5"
        y1="8"
        x2="8.5"
        y2="8"
        strokeWidth={1.9}
        className="act-diff"
      />
    </svg>
  );
}

/* ——— Terminal — a prompt chevron with a blinking block cursor ——— */

export function TerminalGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <rect x="2" y="3.2" width="12" height="9.6" rx="2" />
      <path d="M4.9 6.5 6.5 8l-1.6 1.5" strokeWidth={1.5} />
      <rect
        x="7.8"
        y="6.3"
        width="1.6"
        height="3.4"
        rx="0.4"
        fill="currentColor"
        stroke="none"
        className="act-blinking"
      />
    </svg>
  );
}

/* ——— Memory — stacked banks pulsing in a wave, bottom to top ——— */

export function MemoryGlyph({ size = 14, className }: GlyphProps) {
  return (
    <GlyphFrame size={size} className={className}>
      <i className="act-layer" />
      <i className="act-layer" />
      <i className="act-layer" />
    </GlyphFrame>
  );
}

/* ——— Browser — a window whose address line runs an indeterminate sweep ——— */

export function BrowserGlyph({ size = 14, className }: GlyphProps) {
  return (
    <GlyphFrame size={size} className={className}>
      <svg
        className="absolute inset-0 h-full w-full"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <rect x="1.8" y="3" width="12.4" height="10" rx="2" />
        <path d="M1.8 5.8h12.4" />
      </svg>
      <i className="act-addrtrack">
        <i className="act-load" />
      </i>
    </GlyphFrame>
  );
}

/* ——— Sub-agents — satellites orbit the hub on an elliptical plane ——— */

export function SubAgentsGlyph({ size = 14, className }: GlyphProps) {
  return (
    <GlyphFrame size={size} className={className}>
      <span className="act-orbit-plane">
        <span className="act-orbit">
          <i className="act-sat" />
        </span>
        <span className="act-orbit act-orbit-2">
          <i className="act-sat" />
        </span>
      </span>
      <i className="act-core" />
    </GlyphFrame>
  );
}

/* ——— Planning — checklist rows checking off in sequence ——— */

export function PlanningGlyph({ size = 14, className }: GlyphProps) {
  return (
    <GlyphFrame size={size} className={className}>
      <i className="act-check" />
      <i className="act-check" />
      <i className="act-check" />
    </GlyphFrame>
  );
}

/* ——— Connecting — two arcs approaching, a spark firing between them ——— */

export function ConnectingGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <g className="act-approach-a">
        <path d="M6.2 5.2c1.3 1.2 1.3 4.4 0 5.6" />
      </g>
      <g className="act-approach-b">
        <path d="M9.8 5.2c-1.3 1.2-1.3 4.4 0 5.6" />
      </g>
      <circle
        cx="8"
        cy="8"
        r="0.9"
        fill="currentColor"
        stroke="none"
        className="act-spark"
      />
    </svg>
  );
}

/* ——— Question — a speech bubble whose reply dots alternate, waiting ——— */

export function QuestionGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <path d="M3 3.2h10a1.4 1.4 0 0 1 1.4 1.4v5.4a1.4 1.4 0 0 1-1.4 1.4H8.6L5 14v-2.6H3a1.4 1.4 0 0 1-1.4-1.4V4.6A1.4 1.4 0 0 1 3 3.2Z" />
      <circle cx="5.4" cy="7.3" r="0.85" fill="currentColor" stroke="none" className="act-ask-a" />
      <circle cx="8" cy="7.3" r="0.85" fill="currentColor" stroke="none" className="act-ask-b" />
      <circle cx="10.6" cy="7.3" r="0.85" fill="currentColor" stroke="none" className="act-ask-c" />
    </svg>
  );
}

/* ——— Upload — a document lifts off the tray in a repeating cycle ——— */

export function UploadGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <path d="M8.6 1.9H4.4c-.66 0-1.2.54-1.2 1.2v5.2" />
      <path d="M8.6 1.9l3.8 3.8v2.6" />
      <path d="M8.6 1.9v3.8h3.8" />
      <g className="act-upload-lift">
        <path d="M8 15V9.4" />
        <path d="M6 11.2 8 9.2l2 2" />
      </g>
    </svg>
  );
}

/* ——— Writing — a pen tilts along as its line is drawn underneath ——— */

export function WritingGlyph({ size = 14, className }: GlyphProps) {
  return (
    <svg {...glyphSvgProps(size, className)}>
      <g className="act-pen">
        <path d="M3.8 12.6 6.1 12.1 11.2 7 9.4 5.2 4.3 10.3Z" />
        <path d="M6.1 12.1 4.3 10.3" strokeWidth={1.5} />
      </g>
      <rect
        x="3.2"
        y="13.5"
        width="9.6"
        height="1.3"
        rx="0.65"
        fill="currentColor"
        stroke="none"
        className="act-drawline"
      />
    </svg>
  );
}
