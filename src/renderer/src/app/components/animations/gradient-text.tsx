"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export type GradientStop = "primary" | "success" | "warning" | "destructive";

const STOPS: Record<GradientStop, string> = {
  primary: "from-primary",
  success: "from-success",
  warning: "from-warning",
  destructive: "from-destructive",
};

export interface GradientTextProps {
  from?: GradientStop;
  to?: GradientStop;
  className?: string;
  children?: ReactNode;
}

/** Two-stop token gradient text (default primary → success). */
export function GradientText({ from = "primary", to = "success", className, children }: GradientTextProps) {
  return (
    <span className={cn("bg-gradient-to-r bg-clip-text text-transparent", STOPS[from], STOPS[to], className)}>
      {children}
    </span>
  );
}
