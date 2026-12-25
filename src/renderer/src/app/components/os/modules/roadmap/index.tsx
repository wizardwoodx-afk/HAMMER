"use client";

/* ============================================================================
   ROADMAP module — the company plan
   ----------------------------------------------------------------------------
   What is planned, and what is running late. The desktop
   backend exposes no roadmap source, so the module shows an honest empty
   state instead of an invented plan. Nothing here fabricates an initiative,
   an owner, or a status.
   ========================================================================= */

import { Map as MapIcon } from '@/components/ui/icons';
import { EmptyState, PageBody, PageHeader } from "@/components/os/primitives";

export function RoadmapModule() {
  return (
    <div className="scrollbar-minimal h-full overflow-y-auto">
      <PageBody className="max-w-6xl">
        <PageHeader
          title="Roadmap"
          subtitle="What is planned, and what is running late."
        />

        <EmptyState
          icon={MapIcon}
          title="Nothing planned yet"
          description="For what you are working toward yourself, use Goals."
          className="py-16"
        />
      </PageBody>
    </div>
  );
}

export default RoadmapModule;
