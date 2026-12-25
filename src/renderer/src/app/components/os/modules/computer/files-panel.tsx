"use client";

/* ============================================================================
   COMPUTER module — files panel
   ----------------------------------------------------------------------------
   There is no filesystem bridge for a machine in this build, so the panel
   says exactly that instead of painting a virtual /workspace. When a real
   file API lands, this is the surface that reads it.
   ========================================================================= */

import type { JSX } from "react";
import { Folder } from '@/components/ui/icons';
import { EmptyState } from "@/components/os/primitives";

export function FilesPanel(): JSX.Element {
  return (
    <EmptyState
      icon={Folder}
      title="No file bridge"
      description="Files can't be listed on this computer yet."
    />
  );
}
