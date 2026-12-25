/* SelfImpulse motion system. All rights reserved. */

import type { SVGProps } from "react";
import { cn } from "../../lib/utils";
import { useSpinPhase } from "./spin-phase";
import "./ring-loader.css";

export interface RingLoaderProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height"> {
  /** Square size in px. Default 16. */
  size?: number;
}

/**
 * The non-AI loading ring: one SVG, a faint track and a dash-array arc
 * rotating on the shared spin phase. Use it for work that is not agent
 * activity; agent activity uses RadarSpinner.
 */
export function RingLoader({ size = 16, className, ...rest }: RingLoaderProps) {
  const ref = useSpinPhase<SVGSVGElement>();

  return (
    <svg
      {...rest}
      ref={ref}
      className={cn("text-muted-foreground", className)}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-component="ring-loader"
      aria-hidden={rest["aria-hidden"] ?? "true"}
    >
      <circle cx="8" cy="8" r="6" data-slot="ring-loader-background" strokeWidth="2" />
      <circle
        cx="8"
        cy="8"
        r="6"
        data-slot="ring-loader-progress"
        pathLength="100"
        strokeWidth="2"
        strokeDasharray="33 67"
      />
    </svg>
  );
}
