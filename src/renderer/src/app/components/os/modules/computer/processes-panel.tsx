"use client";

/* ============================================================================
   COMPUTER module — processes panel
   ----------------------------------------------------------------------------
   There is no process-table bridge for a machine in this build. The panel
   does not invent pids, cpu percentages, or memory numbers: it says the
   table is unavailable and waits for a real source.
   ========================================================================= */

import type { JSX } from "react";
import { Activity } from '@/components/ui/icons';
import { EmptyState } from "@/components/os/primitives";

export function ProcessesPanel(): JSX.Element {
  return (
    <EmptyState
      icon={Activity}
      title="No process bridge"
      description="Running programs can't be listed on this computer yet."
    />
  );
}
