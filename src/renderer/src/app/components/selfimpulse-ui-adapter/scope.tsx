/**
 * SelfImpulse - selfimpulse-ui adapter scope.
 *
 * Every adapter in this folder mounts its selfimpulse-ui family inside this container:
 * the selfimpulse-ui catalog's base layer is scoped to `.si-ui-scope` (see
 * src/renderer/src/selfimpulse-ui/styles/global.css), so an selfimpulse-ui surface rendered
 * outside it loses its token mapping and its focus/scrollbar treatment.
 * Families that portal (combobox listbox, hover card, modals, toasts) leave
 * this subtree; the shared layer root carries the same scope for them (see
 * ./layer-root and main.tsx).
 *
 * The wrapper is `display: contents` by default: it exists in the DOM (so
 * `.si-ui-scope` inheritance, descendant selectors and `closest()` queries all
 * work) without becoming a flex/grid item or adding a box around an inline
 * atom such as a badge. Pass any display utility through `className` when the
 * selfimpulse-ui root genuinely needs a box of its own (`block`, `flex`, ...).
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SiScopeProps {
  /** The selfimpulse-ui surface(s) to mount inside the scope. */
  children: ReactNode;
  /** Layout classes for the wrapper - merged over the default `contents`. */
  className?: string;
}

export function SiScope({ children, className }: SiScopeProps) {
  return (
    <div data-si-ui-scope="" className={cn("si-ui-scope contents", className)}>
      {children}
    </div>
  );
}
