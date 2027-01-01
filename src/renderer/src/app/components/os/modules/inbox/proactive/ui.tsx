"use client";

/* ============================================================================
   INBOX A PROACTIVE HUB PRIMITIVES
   ----------------------------------------------------------------------------
   Hub-specific panels and buttons. The field, chip and confirm vocabulary is
   shared with settings through os/shared/vocab.
   ========================================================================= */

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { type ReactNode } from "react";
import { type LucideIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

export {
  ConfirmDialog,
  FieldLabel,
  InfoChip,
  TextInput,
  ToggleChip,
} from "../../../shared/vocab";

export function PanelCard({
  title,
  description,
  actions,
  children,
  className,
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-xl border border-border/70 bg-card/30 p-4 sm:p-5", className)}>
      {(title || actions) && (
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h3 className="text-[length:var(--t-15)] font-semibold tracking-tight text-foreground">
                {title}
              </h3>
            )}
            {description && (
              <p className="mt-1.5 max-w-2xl text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {actions && <div className="shrink-0">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

const BUTTON_BASE =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--shape-control)] px-3.5 text-[length:var(--t-13)] font-medium transition-[background-color,color,border-color,transform] duration-200 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] active:duration-100 disabled:pointer-events-none disabled:opacity-50";

export function PrimaryButton({
  icon: Icon,
  spinning,
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  spinning?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        BUTTON_BASE,
        "bg-foreground text-background hover:bg-foreground/90",
        className,
      )}
    >
      {Icon && <Icon className="size-3.5" aria-hidden />}
      <span>{spinning && typeof children === "string" ? <LiveWord text={children} /> : children}</span>
    </button>
  );
}

export function QuietButton({
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        BUTTON_BASE,
        "border border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        className,
      )}
    />
  );
}
