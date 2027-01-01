"use client";

/* ============================================================================
   INBOX · WORK QUEUES
   ----------------------------------------------------------------------------
   One lane that gathers the decision-shaped queues the inbox already fronts:
   work opportunities discovered from granted folders, Harmonia decision
   cards, and the Promey brief, triage and approvals.
   ========================================================================= */

import { HarmoniaDecisionsPanel } from "./harmonia-decisions";
import { PromeyBriefPanel } from "./promey-brief";
import { WorkOpportunitiesPanel } from "./work-opportunities";

export function WorkQueues() {
  return (
    <div className="space-y-6">
      <WorkOpportunitiesPanel />
      <HarmoniaDecisionsPanel />
      <PromeyBriefPanel />
    </div>
  );
}

export { WorkOpportunitiesPanel } from "./work-opportunities";
export { HarmoniaDecisionsPanel } from "./harmonia-decisions";
export { PromeyBriefPanel } from "./promey-brief";
export type { WorkDiscoveryCard, WorkCardStatus } from "./work-opportunities";
