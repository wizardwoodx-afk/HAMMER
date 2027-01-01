"use client";

/* ============================================================================
   WHAT'S NEW — Module root
   ----------------------------------------------------------------------------
   The release record as a surface. The desktop backend exposes no release
   record (no changelog IPC), so there is nothing honest to list: the module
   renders an empty state instead of inventing releases. When a record is
   connected, the timeline of release cards belongs here again.
   ========================================================================= */

import { History } from '@/components/ui/icons';
import {
  EmptyState,
  PageBody,
  PageHeader,
  PageScroll,
} from "@/components/os/primitives";

export function WhatsNewModule() {
  return (
    <PageScroll>
      <PageBody>
        <PageHeader
          title="What's new"
          subtitle="What changed in each version, newest first."
        />
        <EmptyState
          icon={History}
          title="No release notes yet"
          description="The changelog is published from the release record. Nothing has been published in this build."
        />
      </PageBody>
    </PageScroll>
  );
}

export default WhatsNewModule;
