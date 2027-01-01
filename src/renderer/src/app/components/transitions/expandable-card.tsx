"use client";

import { useId, useState } from "react";
import type { HTMLAttributes } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { DUR_BASE, DUR_FAST, EASE_SMOOTH, EASE_SWIFT, SPRING_SOFT } from "./transition-tokens";
import { PanelCollapse } from "./panel-collapse";
import { StaggerGroup } from "./stagger";

/* ============================================================================
   ExpandableCard — production pattern for tool-call / thinking cards.
   Header always visible (icon, title, micro label, rotating chevron).
   Body expands via animated height; its content staggers in on every open.
   The container warms its border (border-border → border-primary/40) and
   raises a 2px accent bar on its leading edge while open.

   This is the exact shape the chat module consumes — do not re-shape.
   ========================================================================= */

export type ExpandableAccent = "primary" | "success" | "warning";

const BAR_TONE: Record<ExpandableAccent, string> = {
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
};

// `title` collides with the intrinsic HTML tooltip attribute — ours is content.
type ExpandableCardBaseProps = Omit<HTMLAttributes<HTMLDivElement>, "title">;

export interface ExpandableCardProps extends ExpandableCardBaseProps {
  /** Whether the body is expanded. */
  open: boolean;
  /** Called when the header is activated (click / keyboard). */
  onToggle?: () => void;
  /** Header title — keep it a single line of content. */
  title: React.ReactNode;
  /** Leading icon, e.g. a lucide glyph at size 14. */
  icon?: React.ReactNode;
  /** Accent bar tone for the open state. Defaults to "primary". */
  accent?: ExpandableAccent;
  /** Micro label shown in the header while collapsed, e.g. "2 steps". */
  defaultCollapsedLabel?: string;
}

export function ExpandableCard({
  open,
  onToggle,
  title,
  icon,
  accent = "primary",
  defaultCollapsedLabel,
  className,
  children,
  ...props
}: ExpandableCardProps) {
  const bodyId = useId();

  // Re-stagger the body on every closed→open transition. The epoch only
  // increments on open, so closing never remounts content mid-collapse.
  // (Adjust-state-on-prop-change — the React-blessed pattern.)
  const [epoch, setEpoch] = useState(0);
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) setEpoch((e) => e + 1);
  }

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-lg border bg-card transition-colors",
        open ? "border-primary/40" : "border-border",
        className
      )}
      {...props}
    >
      {/* Leading accent bar — scales in from the top edge while open. */}
      <motion.span
        className={cn("absolute left-0 top-0 h-full w-0.5 origin-top rounded-r", BAR_TONE[accent])}
        initial={false}
        animate={{ scaleY: open ? 1 : 0, opacity: open ? 1 : 0 }}
        transition={{ duration: DUR_BASE, ease: EASE_SWIFT }}
        aria-hidden="true"
      />

      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-accent/30"
      >
        {icon ? (
          <span className="shrink-0 text-muted-foreground [&_svg]:h-3.5 [&_svg]:w-3.5">{icon}</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{title}</span>
        <AnimatePresence initial={false}>
          {!open && defaultCollapsedLabel ? (
            <motion.span
              key="collapsed-label"
              className="text-micro shrink-0 text-muted-foreground"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR_FAST, ease: EASE_SMOOTH }}
            >
              {defaultCollapsedLabel}
            </motion.span>
          ) : null}
        </AnimatePresence>
        <motion.span
          className="shrink-0 text-muted-foreground"
          initial={false}
          animate={{ rotate: open ? 180 : 0 }}
          transition={SPRING_SOFT}
        >
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </motion.span>
      </button>

      <PanelCollapse open={open} id={bodyId}>
        <StaggerGroup key={epoch} stagger={0.05} className="px-4 pb-4 pt-1">
          {children}
        </StaggerGroup>
      </PanelCollapse>
    </div>
  );
}
