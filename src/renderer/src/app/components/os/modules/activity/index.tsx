"use client";

import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { AuditRecord } from "../audit/audit-record";

/** The audit page. It keeps the module id "activity", which links and
 *  shortcuts already use. */
export function ActivityModule() {
  return (
    <PageScroll>
      <PageBody>
        <div className="space-y-6">
          <PageHeader title="Audit" subtitle="Everything your agents did. Each ring is a day, and today is on the outside." />
          <AuditRecord />
        </div>
      </PageBody>
    </PageScroll>
  );
}

export default ActivityModule;
