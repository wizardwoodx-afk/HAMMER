"use client";

/* ============================================================================
   SUPPORT — Module root
   ----------------------------------------------------------------------------
   The customer-facing queue. The desktop backend exposes no support tickets:
   there is no ticket source in the bridge contract, so the module shows an
   honest empty state instead of an invented queue. When a queue is connected,
   the table, thread sheet, and SLA rollup belong here again.
   ========================================================================= */

import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { StartHere, type Starter } from "@/components/os/start-here";

/* jobs worth giving an agent while this page is empty */
const STARTERS: Starter[] = [
  {
    title: "Answer a customer",
    prompt: "Write a kind, clear reply to this customer message: [paste it here]",
  },
  {
    title: "Handle a complaint",
    prompt: "A customer is unhappy about [what happened]. Write a reply that says sorry, says what we will do, and by when.",
  },
  {
    title: "Common questions",
    prompt: "Read the messages in [folder] and list the ten questions customers ask most, with a good answer for each.",
  },
];

export function SupportModule() {
  return (
    <PageScroll>
      <PageBody>
        <PageHeader
          title="Support"
          subtitle="Customer questions. Agents answer first, you step in when needed."
        />
        <StartHere
          title="No support queue connected"
          description="Customer questions arrive here once a channel is connected. Your agents can still help with one you paste in."
          starters={STARTERS}
        />
      </PageBody>
    </PageScroll>
  );
}

export default SupportModule;
