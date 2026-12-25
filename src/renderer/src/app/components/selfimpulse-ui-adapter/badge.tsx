/**
 * SelfImpulse - badge adapter.
 *
 * Bridges the app's status-pill vocabulary (`tone`, `dot`, `count`) onto the
 * selfimpulse-ui Badge. The tone union is the app's own StatusPill language
 * (neutral / success / warning / danger / accent) plus the selfimpulse-ui extras a
 * module header can legitimately need (info, outline); an unknown tone at
 * runtime degrades to neutral instead of rendering an unstyled pill.
 *
 * A11y: selfimpulse-ui's badge is a plain span with no role of its own - the adapter
 * keeps it that way and leaves the decorative dot `aria-hidden`, so the
 * badge's text stays the whole accessible content.
 */
import type { ReactNode } from "react";
import { Badge } from "@renderer/selfimpulse-ui/components/ui/badge";
import type { BadgeSize, BadgeVariant } from "@renderer/selfimpulse-ui/components/ui/badge";
import { SiScope } from "./scope";

/** The app's badge tones: StatusPill's five plus the two selfimpulse-ui display extras. */
export type SiBadgeTone =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "outline";

/** App tone -> selfimpulse-ui variant. Total over the union; unknown values fall back. */
const TONE_TO_VARIANT: Record<SiBadgeTone, BadgeVariant> = {
  neutral: "neutral",
  accent: "accent",
  success: "success",
  warning: "warning",
  danger: "danger",
  info: "info",
  outline: "outline",
};

export interface SiBadgeProps {
  /** Badge text (or any inline node). */
  children?: ReactNode;
  /** Semantic tone. Default `neutral`; unknown runtime values render neutral. */
  tone?: SiBadgeTone;
  /** `md` is the 22px pill, `sm` the 18px counter. Default `md`. */
  size?: BadgeSize;
  /** Renders the leading status dot (decorative, `aria-hidden`). */
  dot?: boolean;
  /** Numeric content; wins over `children` and formats through `max`. */
  count?: number;
  /** Upper cap before the `+` suffix. Only affects numeric content. */
  max?: number;
  /** Layout-only class pass-through, applied to the selfimpulse-ui root (the scope has no box). */
  className?: string;
}

export function SiBadge({
  children,
  tone = "neutral",
  size = "md",
  dot = false,
  count,
  max,
  className,
}: SiBadgeProps) {
  const variant = TONE_TO_VARIANT[tone] ?? "neutral";
  return (
    <SiScope>
      <Badge variant={variant} size={size} withDot={dot} max={max} className={className}>
        {count ?? children}
      </Badge>
    </SiScope>
  );
}
