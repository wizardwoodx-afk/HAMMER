"use client";

import { motion } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface ConnectionWiresProps {
  className?: string;
}

interface Wire {
  d: string;
  /** Port position the wire leaves from. */
  port: { x: number; y: number };
  dash: string;
  delay: string;
}

const WIRES: Wire[] = [
  { d: "M 8 36 H 148 L 188 76 H 312", port: { x: 8, y: 36 }, dash: "4 12", delay: "0s" },
  { d: "M 8 76 H 312", port: { x: 8, y: 76 }, dash: "6 42", delay: "-0.6s" },
  { d: "M 8 116 H 116 L 156 76", port: { x: 8, y: 116 }, dash: "3 13", delay: "-1.1s" },
  { d: "M 8 156 H 252 L 292 116", port: { x: 8, y: 156 }, dash: "6 42", delay: "-0.3s" },
];

const NODES = [
  { x: 148, y: 36, delay: "0s" },
  { x: 188, y: 76, delay: "0.7s" },
  { x: 156, y: 76, delay: "1.4s" },
  { x: 116, y: 116, delay: "2.1s" },
  { x: 252, y: 156, delay: "2.8s" },
];

/**
 * Backplane ornament — 45°-bent copper runs with traveling dash overlays and
 * pulsing junction nodes; one junction occasionally arcs a spark. Pure
 * SVG + CSS (the spark is a single spring-driven line).
 */
export function ConnectionWires({ className }: ConnectionWiresProps) {
  const reduced = useAppReducedMotion();

  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0", className)}>
      <svg className="h-full w-full" viewBox="0 0 320 176" fill="none">
        {WIRES.map((wire) => (
          <g key={wire.d}>
            <path d={wire.d} stroke="var(--border)" strokeWidth="1.5" />
            <path
              d={wire.d}
              stroke="var(--primary)"
              strokeWidth="1"
              strokeDasharray={wire.dash}
              opacity="0.55"
              className={cn(!reduced && "animate-trail-dash")}
              style={{ animationDelay: reduced ? undefined : wire.delay }}
            />
          </g>
        ))}

        {NODES.map((node) => (
          <g key={`${node.x}-${node.y}`}>
            <circle cx={node.x} cy={node.y} r="5.5" stroke="var(--border)" strokeWidth="1" />
            <circle
              cx={node.x}
              cy={node.y}
              r="2.25"
              fill="var(--primary)"
              className={cn(!reduced && "animate-pulse-dot")}
              style={{ animationDelay: reduced ? undefined : node.delay, animationDuration: "2.6s" }}
            />
          </g>
        ))}

        {WIRES.map((wire) => (
          <circle key={`port-${wire.d}`} cx={wire.port.x} cy={wire.port.y} r="1.75" fill="var(--muted-foreground)" opacity="0.7" />
        ))}

        <motion.line
          x1={188}
          y1={76}
          x2={188}
          y2={62}
          stroke="var(--primary)"
          strokeWidth="1.5"
          strokeLinecap="round"
          style={{ transformBox: "fill-box", transformOrigin: "bottom center" }}
          initial={{ scale: 0, opacity: 0 }}
          animate={reduced ? { scale: 0, opacity: 0 } : { scale: [0, 1, 1, 0], opacity: [0, 1, 1, 0] }}
          transition={{ duration: 3, repeat: Infinity, times: [0, 0.07, 0.15, 0.23], ease: "easeOut" }}
        />
      </svg>
    </div>
  );
}
