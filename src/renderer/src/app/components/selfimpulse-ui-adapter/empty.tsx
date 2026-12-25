/**
 * SelfImpulse - empty-state adapter.
 *
 * Keeps the app's existing `EmptyState` API (icon / title / description /
 * action / actionLabel / onAction / size) and renders it through the
 * selfimpulse-ui EmptyState, so the dashed hairline frame and centered composition come
 * from the catalog while every current call site keeps working unchanged.
 *
 * Precedence matches the original: a custom `action` node wins over
 * `actionLabel` + `onAction`. `size="compact"` tightens the catalog's default
 * padding through a child selector because selfimpulse-ui's own class composer does not
 * merge conflicting spacing utilities.
 */
import type { ReactNode } from "react";
import type { LucideIcon } from "@/components/ui/icons";
import { EmptyState } from "@renderer/selfimpulse-ui/components/ui/empty";
import { cn } from "@/lib/utils";
import { SiScope } from "./scope";

export interface SiEmptyProps {
  /** Leading glyph from the app's icon bridge (rendered decorative). */
  icon: LucideIcon;
  /** One-line headline. */
  title: string;
  /** Supporting copy one step quieter than the title. */
  description?: string;
  /** Custom action node; wins over actionLabel/onAction. */
  action?: ReactNode;
  /** House action button label, used when no custom action is given. */
  actionLabel?: string;
  /** House action handler, used when no custom action is given. */
  onAction?: () => void;
  /** `compact` fits inside a panel or widget. Default `default`. */
  size?: "default" | "compact";
  /** Layout-only class pass-through. */
  className?: string;
}

export function SiEmpty({
  icon: Icon,
  title,
  description,
  action,
  actionLabel,
  onAction,
  size = "default",
  className,
}: SiEmptyProps) {
  const compact = size === "compact";
  const resolvedAction =
    action ??
    (actionLabel !== undefined && onAction !== undefined ? (
      <button
        type="button"
        onClick={onAction}
        className={cn(
          "rounded-[var(--shape-control)] border border-border bg-card font-medium text-muted-foreground",
          "transition-[background-color,color,transform] duration-150 hover:bg-accent/60 hover:text-foreground active:scale-[0.97]",
          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
          compact
            ? "h-7 px-2.5 text-[length:var(--t-11)]"
            : "h-8 px-3 text-[length:var(--t-12)]",
        )}
      >
        {actionLabel}
      </button>
    ) : undefined);

  return (
    <SiScope className={compact ? "[&>*]:gap-3 [&>*]:p-6" : undefined}>
      <EmptyState
        glyph={<Icon aria-hidden strokeWidth={1.5} className={compact ? "size-5" : "size-[22px]"} />}
        title={title}
        description={description}
        action={resolvedAction}
        className={className}
      />
    </SiScope>
  );
}
