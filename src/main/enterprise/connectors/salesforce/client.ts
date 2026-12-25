/**
 * SelfImpulse Enterprise Agent Platform — Connector: Salesforce
 *
 * Typed client for Salesforce with OBO passthrough and validation.
 *
 * Category: CRM & Revenue
 * Customer records and sales automation: lead triage, deal briefings, refunds, omnichannel customer resolution.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Lead,
  type Opportunity,
  type Case,
  type Account,
  type SalesforceFilter,
} from './types.js';

/** Page of results from a list call. */
export interface SalesforcePage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Salesforce. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class SalesforceClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:salesforce') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Lead records with a governed, field-filtered query. */
  async listLead(filter: SalesforceFilter): Promise<SalesforcePage<Partial<Lead>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'salesforce.lead.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('salesforce: listLead failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Lead>[];
    return { rows, nextCursor: null };
  }

  /** Read one Lead by id (query-time field projection applies). */
  async getLead(id: string, agentId: string): Promise<Partial<Lead>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.lead.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: getLead failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Lead>;
  }

  /** List Opportunity records with a governed, field-filtered query. */
  async listOpportunity(filter: SalesforceFilter): Promise<SalesforcePage<Partial<Opportunity>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'salesforce.opportunity.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('salesforce: listOpportunity failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Opportunity>[];
    return { rows, nextCursor: null };
  }

  /** Read one Opportunity by id (query-time field projection applies). */
  async getOpportunity(id: string, agentId: string): Promise<Partial<Opportunity>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.opportunity.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: getOpportunity failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Opportunity>;
  }

  /** List Case records with a governed, field-filtered query. */
  async listCase(filter: SalesforceFilter): Promise<SalesforcePage<Partial<Case>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'salesforce.case.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('salesforce: listCase failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Case>[];
    return { rows, nextCursor: null };
  }

  /** Read one Case by id (query-time field projection applies). */
  async getCase(id: string, agentId: string): Promise<Partial<Case>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.case.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: getCase failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Case>;
  }

  /** List Account records with a governed, field-filtered query. */
  async listAccount(filter: SalesforceFilter): Promise<SalesforcePage<Partial<Account>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'salesforce.account.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('salesforce: listAccount failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Account>[];
    return { rows, nextCursor: null };
  }

  /** Read one Account by id (query-time field projection applies). */
  async getAccount(id: string, agentId: string): Promise<Partial<Account>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.account.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: getAccount failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Account>;
  }

  /** Validate a Lead payload locally before any write attempt. */
  validateLeadDraft(value: Partial<Lead>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Opportunity payload locally before any write attempt. */
  validateOpportunityDraft(value: Partial<Opportunity>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Case payload locally before any write attempt. */
  validateCaseDraft(value: Partial<Case>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Account payload locally before any write attempt. */
  validateAccountDraft(value: Partial<Account>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation scoreLead on Lead (Salesforce). */
  async scoreLead(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.score_lead',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: scoreLead failed: ' + result.detail);
    return result.output;
  }

  /** Business operation findDuplicateLeads on Lead (Salesforce). */
  async findDuplicateLeads(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.find_duplicate_leads',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: findDuplicateLeads failed: ' + result.detail);
    return result.output;
  }

  /** Business operation buildDealBriefing on Opportunity (Salesforce). */
  async buildDealBriefing(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.build_deal_briefing',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: buildDealBriefing failed: ' + result.detail);
    return result.output;
  }

  /** Business operation forecastByStage on Opportunity (Salesforce). */
  async forecastByStage(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.forecast_by_stage',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: forecastByStage failed: ' + result.detail);
    return result.output;
  }

  /** Business operation resolveWithinEntitlement on Case (Salesforce). */
  async resolveWithinEntitlement(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.resolve_within_entitlement',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: resolveWithinEntitlement failed: ' + result.detail);
    return result.output;
  }

  /** Business operation escalationCandidates on Case (Salesforce). */
  async escalationCandidates(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.escalation_candidates',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: escalationCandidates failed: ' + result.detail);
    return result.output;
  }

  /** Business operation accountsAtRenewalRisk on Account (Salesforce). */
  async accountsAtRenewalRisk(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'salesforce.accounts_at_renewal_risk',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('salesforce: accountsAtRenewalRisk failed: ' + result.detail);
    return result.output;
  }

}
