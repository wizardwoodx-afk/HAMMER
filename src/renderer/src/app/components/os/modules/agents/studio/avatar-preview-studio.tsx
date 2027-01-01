"use client";

/* ============================================================================
   AGENT STUDIO — Live Avatar Preview Studio
   ----------------------------------------------------------------------------
   Machined smoked-bronze portrait stage with Swiss drafting crosshairs,
   cursor-tracking AgentAvatar (gaze="track"), clickable live expression
   chips driven by AVATAR_EXPRESSIONS, clean randomize control, and compact
   FacePicker controls.
   ========================================================================= */

import { useMemo } from "react";
import { RefreshCw } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import {
  AVATAR_EXPRESSIONS,
  AgentAvatar,
  expressionMeta,
  type AvatarExpression,
} from "../agent-avatar";
import { FacePicker } from "../faces/face-picker";
import { DYES, followsName, readFace } from "../faces/spec";

const FOCUS =
  "focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--accent-signal,var(--ring))] focus-visible:ring-offset-1 focus-visible:ring-offset-background";

export interface AvatarPreviewStudioProps {
  face: string;
  liveName: string;
  disabled?: boolean;
  onFaceChange: (next: string) => void;
  onRandomize: () => void;
  /** Currently previewed live expression. */
  expression?: AvatarExpression;
  /** Called when the user selects an expression chip. */
  onExpressionChange?: (next: AvatarExpression) => void;
}

export function AvatarPreviewStudio({
  face,
  liveName,
  disabled = false,
  onFaceChange,
  onRandomize,
  expression = "idle",
  onExpressionChange,
}: AvatarPreviewStudioProps) {
  const worn = useMemo(() => readFace(face), [face]);
  const isNameDriven = followsName(face);
  const dyeInfo = worn ? DYES[worn.dye] : undefined;
  const activeMeta = useMemo(() => expressionMeta(expression), [expression]);

  return (
    <aside
      aria-label="Avatar preview studio"
      className="si-plate si-studio-rail"
    >
      {/* Top machined telemetry rail */}
      <div className="si-portrait-meta">
        <span className="si-telemetry inline-flex items-center gap-1.5">
          <span
            className="inline-block size-2 rounded-full border border-white/20"
            style={dyeInfo ? { backgroundColor: dyeInfo.hex } : undefined}
            aria-hidden
          />
          {worn ? `${worn.body} · ${worn.coat}` : "specimen"}
        </span>
        <span className="si-telemetry">
          {isNameDriven ? "name-linked" : dyeInfo?.label ?? "custom"}
        </span>
      </div>

      {/* Portrait stage with Swiss drafting crosshairs */}
      <div className="si-portrait-stage">
        <span className="si-drafting-mark left-3 top-3" aria-hidden />
        <span className="si-drafting-mark right-3 top-3" aria-hidden />
        <span className="si-drafting-mark bottom-3 left-3" aria-hidden />
        <span className="si-drafting-mark bottom-3 right-3" aria-hidden />

        {/* Keyed on face only so switching expression animates in place */}
        <span key={face} className="si-hop inline-flex">
          <AgentAvatar
            size="3xl"
            gaze="track"
            face={face}
            expression={expression}
            label={`Avatar preview for ${liveName}`}
          />
        </span>

        <div className="mt-5 flex w-full items-center justify-between gap-2 px-1">
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-foreground">
              {liveName}
            </p>
            <p className="si-telemetry truncate text-[10.5px] text-muted-foreground">
              gaze: track · {activeMeta.id}
            </p>
          </div>
          <button
            type="button"
            disabled={disabled}
            onClick={onRandomize}
            aria-label="Randomize avatar"
            title="Generate a fresh random avatar"
            className={cn("si-ghost-btn h-7 shrink-0 px-2.5 text-[11px]", FOCUS)}
          >
            <RefreshCw className="size-3" strokeWidth={1.9} aria-hidden />
            Randomize
          </button>
        </div>
      </div>

      {/* Live expression preview chips */}
      {onExpressionChange && (
        <div
          role="group"
          aria-label="Preview expression"
          className="si-expression-strip"
        >
          <div className="mb-1 w-full space-y-0.5">
            <span className="si-telemetry block whitespace-nowrap text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground">
              Live expression
            </span>
            <p className="text-[11px] leading-snug text-muted-foreground">
              {activeMeta.note}
            </p>
          </div>
          {AVATAR_EXPRESSIONS.map((item) => {
            const active = expression === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                title={item.note}
                onClick={() => onExpressionChange(item.id)}
                className={cn("si-expr-chip", FOCUS)}
              >
                <span className="si-expr-dot" aria-hidden />
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Existing FacePicker controls (From name / Ready-made / Make your own / Colour) */}
      <div className="si-face-controls">
        <FacePicker
          value={face}
          name={liveName}
          disabled={disabled}
          onChange={onFaceChange}
        />
      </div>
    </aside>
  );
}
