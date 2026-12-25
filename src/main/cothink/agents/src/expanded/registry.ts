import { RoutingStandardFiveTemplate_SPEC, routingStandardFiveMeta } from './routing-standard-five.js';
import { RoutingResearchDuoTemplate_SPEC, routingResearchDuoMeta } from './routing-research-duo.js';
import { RoutingShippingSquadTemplate_SPEC, routingShippingSquadMeta } from './routing-shipping-squad.js';
import { RoutingAuditTrioTemplate_SPEC, routingAuditTrioMeta } from './routing-audit-trio.js';
import { RoutingWatchTemplate_SPEC, routingWatchMeta } from './routing-watch.js';
import { RoutingSoloBriefTemplate_SPEC, routingSoloBriefMeta } from './routing-solo-brief.js';

export const AgentRoutingTemplatesRegistry: Readonly<Record<string, { readonly spec: unknown; readonly meta: { readonly key: string; readonly family: string; readonly module: string; readonly version: number } }>> = {
  'routing-standard-five': { spec: RoutingStandardFiveTemplate_SPEC, meta: routingStandardFiveMeta },
  'routing-research-duo': { spec: RoutingResearchDuoTemplate_SPEC, meta: routingResearchDuoMeta },
  'routing-shipping-squad': { spec: RoutingShippingSquadTemplate_SPEC, meta: routingShippingSquadMeta },
  'routing-audit-trio': { spec: RoutingAuditTrioTemplate_SPEC, meta: routingAuditTrioMeta },
  'routing-watch': { spec: RoutingWatchTemplate_SPEC, meta: routingWatchMeta },
  'routing-solo-brief': { spec: RoutingSoloBriefTemplate_SPEC, meta: routingSoloBriefMeta },
};

export function agentRoutingTemplatesKeys(): readonly string[] {
  return Object.keys(AgentRoutingTemplatesRegistry).sort();
}

export function agentRoutingTemplatesCount(): number {
  return Object.keys(AgentRoutingTemplatesRegistry).length;
}
